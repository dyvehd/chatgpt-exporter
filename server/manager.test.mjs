import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { createStore, DAY } from './store.mjs';
import { createManager } from './http.mjs';
import { renderZIP } from '../viewer/render.mjs';
import { project } from '../viewer/model.mjs';
import { markdown } from '../viewer/transcript.js';
import { downloadImage } from './images.mjs';

const identity = { account:'person-a',workspace:'personal',email:'person@example.test' };
const item = (id,update_time=1) => ({ id,title:id,update_time });
const node = (id,parent,children,role,text,metadata={}) => ({id,parent,children,message:role?{id,author:{role},content:{content_type:'text',parts:[text]},metadata}:null});
function graph(id,{ revision=1, text='First answer', childOf, variants=false, file=false }={}) {
  const mapping={
    root:node('root',null,['question']), question:node('question','root',variants?['answer','retry']:['answer'],'user','First question'),
    answer:node('answer','question',childOf?['next']:[],'assistant',text,{
      ...(childOf?{branching_from_conversation_id:childOf}:{}), ...(file?{attachments:[{id:'file_test',name:'document.txt'}]}:{})
    })
  };
  if(variants)mapping.retry=node('retry','question',[],'assistant','Different answer');
  if(childOf){mapping.next=node('next','answer',['more'],'user','Follow-up');mapping.more=node('more','next',[],'assistant','Second answer');}
  return {id,title:id,update_time:revision,current_node:childOf?'more':'answer',mapping};
}
const put=(s,p,g)=>s.saveGraph({scope:p.scope,revision:p.revision,graph:g});

test('global BM25 search ranks titles and returns one best visible message per workspace and chat',t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  const p=s.catalog({identity,items:[item('same'),item('Quasar'),{...item('archived'),is_archived:true}]});
  put(s,p,graph('same',{text:'A quasar with multiple lines and stars',variants:true}));
  put(s,p,graph('archived',{text:'quasar'}));
  const other=s.catalog({identity:{...identity,account:'person-b'},items:[item('same')]});
  const g=graph('same',{text:'Quasar in Hà Nội',variants:true});
  g.mapping.retry.message.content.parts=['Second quasar in another version'];
  put(s,other,g);
  const third=s.catalog({identity:{...identity,workspace:'business'},items:[item('same')]});
  const hidden=graph('same',{text:'quasar'});
  hidden.mapping.answer.message.metadata.is_visually_hidden_from_conversation=true;
  put(s,third,hidden);
  const hits=s.search({query:'quas'});
  assert.equal(hits.total,3);
  assert.equal(hits.items[0].title,'Quasar');
  assert.deepEqual(new Set(hits.items.slice(1).map(r=>r.scope)),new Set([p.scope,other.scope]));
  assert.equal(s.search({query:'quasar',archived:true}).total,4);
  assert.equal(s.search({query:'quasar',scope:p.scope}).total,2);
  assert.equal(s.search({query:'\"ha noi\"'}).items[0].scope,other.scope);
  const retry=s.search({query:'\"another version\"'}).items[0];
  assert.equal(retry.node,'retry');
  assert.match(retry.excerpt,/\x01another version\x02/);
  assert.equal(s.search({query:'\"\" () ! : *'}).total,0);
  assert.equal(s.search({query:'quasar OR \"absent\"'}).total,0);
});

test('search updates renamed titles and replaced graphs, preserving unlisted results and saved versions',t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  let plan=s.catalog({identity,items:[item('Orchid')]});
  put(s,plan,graph('Orchid',{text:'Jupiter'}));
  plan=s.catalog({identity,items:[{...item('Orchid',2),title:'Dahlia'}]});
  assert.equal(s.search({query:'orchid'}).total,0);
  assert.equal(s.search({query:'dahlia'}).total,1);
  assert.throws(()=>put(s,plan,graph('Orchid',{text:'Neptune'})),{status:422});
  assert.equal(s.search({query:'jupiter'}).total,1);
  put(s,plan,graph('Orchid',{text:'Neptune',revision:2}));
  s.catalog({identity,items:[]});
  assert.equal(s.search({query:'jupiter'}).total,0);
  assert.equal(s.search({query:'neptune'}).items[0].listed,0);
});

test('search pages have stable boundaries, including chats with no graph',t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  s.catalog({identity,items:Array.from({length:52},(_,i)=>item('result-'+i,i))});
  const first=s.search({query:'result',order:'old'});
  const second=s.search({query:'result',order:'old',offset:first.items.length});
  assert.equal(first.total,52);
  assert.equal(first.items[0].id,'result-0');
  assert.deepEqual(second.items.map(c=>c.id),['result-50','result-51']);
  assert.equal(s.search({query:'result',order:'new'}).items[0].id,'result-51');
  assert.equal(s.search({query:'result',order:'title'}).items[2].id,'result-10');
});

test('search upgrades raw DIL documents and follows fallback Markdown on sync',t=>{
  const dir=mkdtempSync(join(tmpdir(),'tree-search-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'archive.sqlite');
  const s=createStore(file);
  const plan=s.catalog({identity,items:[item('chat')]});
  const g=graph('chat',{text:'InternalProgram'});
  put(s,plan,g);
  s.close();
  const db=new DatabaseSync(file);
  const saved=JSON.parse(db.prepare('SELECT graph FROM chats').get().graph);
  saved.mapping.answer.message.metadata.model_dil_v2={fallbackMarkdown:'Readable chart'};
  db.prepare('UPDATE chats SET graph=?').run(JSON.stringify(saved));
  db.exec('PRAGMA user_version=0');
  db.close();
  const upgraded=createStore(file);t.after(()=>upgraded.close());
  assert.equal(upgraded.search({query:'internalprogram'}).total,0);
  assert.equal(upgraded.search({query:'readable'}).items[0].node,'answer');
  g.mapping.answer.message.metadata.model_dil_v2={fallbackMarkdown:'New graph'};
  put(upgraded,plan,g);
  assert.equal(upgraded.search({query:'readable'}).total,0);
  assert.equal(upgraded.search({query:'new graph'}).items[0].node,'answer');
});

test('ISO catalog dates detect drift; sort actual messages across retries ahead of catalog-only dates',t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  const created='2026-12-01T00:00:00Z', updated='2026-12-14T12:00:14.765917Z';
  const entry={...item('chat',updated),create_time:created};
  const items=[entry,item('older',1796100000),item('unknown',null)];
  const plan=s.catalog({identity,items});
  const g={...graph('chat',{revision:updated,variants:true}),create_time:created};
  g.mapping.question.message.create_time=1796083200;
  g.mapping.answer.message.create_time=1796090000;
  g.mapping.retry.message.create_time='2026-12-05T12:34:00+01:00';
  put(s,plan,g);
  const rows=s.chats(plan.scope);
  assert.deepEqual(rows.map(c=>c.id),['chat','older','unknown']);
  assert.equal(rows[0].last_message,Date.parse('2026-12-05T11:34:00Z')/1000);
  assert.equal(rows[0].created,Date.parse(created)/1000);
  assert.equal(rows[0].updated,Date.parse(updated)/1000);
  assert.equal(s.tree(plan.scope,'chat').conversations.chat.updateTime,rows[0].updated);
  assert.ok(!s.catalog({identity,items}).wanted.includes('chat'));
  entry.update_time='2026-12-14T13:00:00Z';
  const next=s.catalog({identity,items});
  assert.ok(next.wanted.includes('chat'));
  assert.throws(()=>put(s,next,g),{status:422});
});

test('upgrade recovers dates from cached messages without using verification or hidden records',t=>{
  const dir=mkdtempSync(join(tmpdir(),'tree-dates-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'archive.sqlite');
  const old=createStore(file);
  const plan=old.catalog({identity,items:[item('a',null),item('b',null)]});
  for (const id of ['a','b']) {
    const g=graph(id,{revision:null});
    g.mapping.question.message.create_time=id==='a'?100:200;
    g.mapping.answer.message.create_time=900;
    g.mapping.answer.message.metadata.is_visually_hidden_from_conversation=true;
    put(old,plan,g);
  }
  old.close();
  const db=new DatabaseSync(file);
  db.exec('ALTER TABLE chats DROP COLUMN last_message');
  db.close();
  const s=createStore(file);t.after(()=>s.close());
  assert.deepEqual(s.chats(plan.scope).map(c=>[c.id,c.last_message]),[['b',200],['a',100]]);
  const g=graph('a',{revision:null});
  g.mapping.answer.message.create_time=300;
  put(s,plan,g);
  assert.equal(s.chats(plan.scope)[0].last_message,300);
});

test('watch old chats, discover detached children without changing the parent, and repair silent drift',t=>{
  let time=1_000_000;
  const s=createStore(':memory:',()=>time);t.after(()=>s.close());
  let p=s.catalog({identity,items:[item('old'),item('stable')]});
  put(s,p,graph('old'));put(s,p,graph('stable'));
  time+=1000;
  p=s.catalog({identity,items:[item('old',2),item('stable'),item('fork')]});
  assert.deepEqual(new Set(p.wanted),new Set(['old','fork']));
  put(s,p,graph('old',{revision:2,text:'Updated answer'}));
  put(s,p,graph('fork',{childOf:'stable'}));
  const tree=s.tree(p.scope,'stable');
  assert.equal(tree.detachedBranches[0].childConversationId,'fork');
  assert.equal(tree.detachedBranches[0].verified,true);
  time+=DAY+1;
  p=s.catalog({identity,items:[item('old',2),item('stable'),item('fork')]});
  assert.ok(p.wanted.includes('stable'));
  assert.equal(put(s,p,graph('stable',{text:'Silent edit, same timestamp and tip'})).changed,true);
  assert.equal(s.tree(p.scope,'stable').conversations.stable.mapping.answer.message.content.parts[0],'Silent edit, same timestamp and tip');
});

test('reject stale batches, keep unlisted copies, and isolate account and workspace graphs',t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  const original=s.catalog({identity,items:[item('same')]});
  put(s,original,graph('same',{text:'First account'}));
  const vanished=s.catalog({identity,items:[]});
  const otherAccount=s.catalog({identity:{...identity,account:'person-b'},items:[item('same')]});
  const otherWorkspace=s.catalog({identity:{...identity,workspace:'business'},items:[item('same')]});
  put(s,otherAccount,graph('same',{text:'Second account'}));
  assert.throws(()=>put(s,original,graph('same',{text:'Out of order'})),{status:409});
  assert.throws(()=>s.tree(otherWorkspace.scope,'same'),{status:404});
  assert.equal(s.tree(vanished.scope,'same').conversations.same.mapping.answer.message.content.parts[0],'First account');
  assert.equal(s.chats(vanished.scope)[0].listed,0);
  assert.equal(s.tree(otherAccount.scope,'same').conversations.same.mapping.answer.message.content.parts[0],'Second account');
});

test('bad graphs cannot replace expanded history and skipped files remain queued',t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  const p=s.catalog({identity,items:[item('chat')]});
  put(s,p,graph('chat',{file:true}));
  const next=s.catalog({identity,items:[item('chat',2)]});
  assert.deepEqual(next.attachmentIds,['file_test']);
  assert.throws(()=>put(s,next,graph('chat',{revision:1})),{status:422});
  assert.throws(()=>put(s,next,{...graph('chat',{revision:2}),coverage:'conversation'}),{status:422});
  assert.equal(s.tree(p.scope,'chat').conversations.chat.coverage,'expanded-catalog');
});

test('image backfill uses current resolved metadata, isolates scopes and never queues CDN IDs as files',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'tree-images-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'archive.sqlite');
  const old=createStore(file);
  const p=old.catalog({identity,items:[item('chat')]});
  const g=graph('chat');
  const url='https://images.openai.com/static-rsc-4/example?purpose=full';
  const state={images:[{content_url:url},{url:'https://example.org/third-party'}]};
  const image={componentName:'AsyncImage',status:'resolved',state};
  g.mapping.answer.message.metadata.model_dil_v2={appData:{opGenui:{componentResults:{
    image,group:{...image,componentName:'AsyncImageGroup'},
    unresolved:{...image,status:'pending',state:{images:[{url:url+'2'}]}}
  }}}};
  put(old,p,g);
  old.close();
  const db=new DatabaseSync(file);
  db.exec('DELETE FROM chat_assets; PRAGMA user_version=1');
  db.close();
  const s=createStore(file);t.after(()=>s.close());
  const plan=s.catalog({identity,items:[item('chat')]});
  assert.deepEqual(plan.wanted,[]);
  assert.deepEqual(plan.attachmentIds,[]);
  const ids=s.pendingImages(plan);
  assert.equal(ids.length,1);
  const id=ids[0];
  const other=s.catalog({identity:{...identity,workspace:'other'},items:[]});
  await assert.rejects(s.cacheImage({...other,id}),{status:404});
  await assert.rejects(s.cacheImage({...p,id}),{status:409});
  await s.cacheImage({...plan,id},async (requested,opts)=>{
    assert.equal(requested,url);
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'manual');
    return new Response('not an image',{headers:{'Content-Type':'image/png'}});
  });
  assert.equal(s.tree(plan.scope,'chat').attachments[id].failureStage,'validation');
  assert.deepEqual(s.pendingImages(plan),[]);
  state.images[0].content_url=url+'3';
  put(s,plan,g);
  const [replacement]=s.pendingImages(plan);
  assert.ok(replacement && replacement!==id);
  await assert.rejects(s.cacheImage({...plan,id:replacement},async()=>{
    s.catalog({identity,items:[item('chat')]});
    return new Response(null,{status:403});
  }),{status:409});
  assert.equal(s.tree(plan.scope,'chat').attachments[replacement].availability,'not-fetched');
});

test('artifact downloads reject foreign hosts, redirects, oversized responses and active content',async()=>{
  const url='https://images.openai.com/static-rsc-4/a';
  for (const target of ['http://images.openai.com/a','https://images.openai.com.evil.test/a','https://images.openai.com@evil.test/a']) {
    assert.equal((await downloadImage(target,()=>assert.fail('unexpected request'))).status,422);
  }
  const attempt=response=>downloadImage(url,async()=>response);
  assert.equal((await attempt(Response.redirect('https://example.org/'))).status,302);
  assert.equal((await attempt(new Response('<svg onload=\"alert(1)\"/>'))).status,422);
  assert.equal((await attempt(new Response(null,{headers:{'content-length':'20000000'}}))).status,413);
});

test('ZIP contains both branch types and includes cached bytes only once per file',t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  const p=s.catalog({identity,items:[item('chat'),item('other')]});
  put(s,p,graph('chat',{variants:true,file:true}));
  put(s,p,graph('other',{childOf:'chat',file:true}));
  s.saveAsset({...p,id:'file_test',status:200,mime:'text/plain',base64:Buffer.from('file payload').toString('base64')});
  const [{files,checked,saved}] = s.scopes();
  assert.deepEqual({files,checked,saved},{files:1,checked:1,saved:1});
  assert.deepEqual(s.chats(p.scope).map(c=>[c.files,c.saved]),[[1,1],[1,1]]);
  const tree=s.tree(p.scope,'chat');
  const projection=project(tree);
  assert.equal(projection.routes.length,3);
  assert.equal(projection.turns.length,3);
  assert.equal(projection.turns.filter(x=>x.marks.some(m=>m.kind==='version')).length,2);
  assert.equal(projection.turns.filter(x=>x.marks.some(m=>m.kind==='chat')).length,1);
  const zip=unzipSync(renderZIP(tree,id=>s.asset(p.scope,id)));
  assert.deepEqual(Object.keys(zip).sort(),['attachments/file_test','dil-LICENSE.txt','tree.html','tree.json']);
  assert.equal(strFromU8(zip['attachments/file_test']),'file payload');
  const parsed=JSON.parse(strFromU8(zip['tree.json']));
  assert.ok(parsed.conversations.chat.mapping.retry);
  assert.equal(parsed.detachedBranches[0].forkMessageId,'answer');
  const route=projection.routes.find(r=>r.chat==='chat' && r.id.endsWith(':retry'));
  const text=markdown(projection,[{route,step:route.steps[0],index:0}],{
    title:'{title}',user:'Me',assistant:'ChatGPT',header:'{n}: {name}',level:'2',separator:'---'
  });
  assert.match(text,/## 1: Me\n\nFirst question/);
  assert.match(text,/## 1: ChatGPT\n\nDifferent answer/);
  assert.doesNotMatch(text,/First answer|Follow-up/);
});

test('picked Markdown preserves code, marks gaps and exposes saved tool files without raw payloads',()=>{
  const node = (text,visible=true,files=[])=>({visible,files,message:{
    author:{role:visible?'assistant':'tool'},content:{parts:[text]}
  }});
  const data={root:'a',chats:{a:{title:'Chat',nodes:{
    first:node('# Heading\n```text\n# code\n```'),
    tool:node('Internal payload',false,['file_result']),last:node('End')
  }}},files:{file_result:{available:true,name:'Plot.png'}}};
  const route={chat:'a'};
  const groups=[{route,index:0,step:{messages:['first','tool']}},{route,index:3,step:{messages:['last']}}];
  const text=markdown(data,groups,{title:'',header:'{name}',assistant:'Answer',level:'2',separator:'',nest:true,files:true,gaps:true});
  assert.match(text,/### Heading\n```text\n# code\n```/);
  assert.match(text,/\[Plot.png\]\(attachments\/file_result\)/);
  assert.match(text,/2 skipped/);
  assert.doesNotMatch(text,/Internal payload/);
});

test('localhost manager rejects cross-origin reads and unpaired writes',async t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  const server=createManager(s,'local-test-token');server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port;
  const request={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identity,items:[item('a')]})};
  assert.equal((await fetch(url+'/api/sync/catalog',request)).status,401);
  assert.equal((await fetch(url+'/api/sync/catalog',{...request,headers:{...request.headers,authorization:'Bearer local-test-token',origin:'https://example.test'}})).status,403);
  const paired=await fetch(url+'/api/sync/catalog',{...request,headers:{...request.headers,authorization:'Bearer local-test-token',origin:'chrome-extension://'+'a'.repeat(32)}});
  assert.equal(paired.status,200);
  const plan=await paired.json();
  put(s,plan,graph('a',{variants:true}));
  const searchUrl=url+'/api/search?q=different';
  assert.equal((await fetch(searchUrl,{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal((await fetch(searchUrl+'&offset=-1')).status,400);
  const hits=await (await fetch(searchUrl)).json();
  assert.equal(hits.items[0].scope,plan.scope);
  assert.equal(hits.items[0].node,'retry');
  const viewUrl = url+'/view/'+plan.scope+'/a';
  assert.equal((await fetch(viewUrl,{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  const downloadPath='/export/'+plan.scope+'/a';
  assert.equal((await fetch(url+downloadPath,{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  const extensionZip=await fetch(url+'/api/sync/export',{...request,body:JSON.stringify({scope:plan.scope,id:'a'}),
    headers:{...request.headers,authorization:'Bearer local-test-token',origin:'chrome-extension://'+'a'.repeat(32)}});
  assert.equal(extensionZip.status,200);
  assert.equal(extensionZip.headers.get('content-type'),'application/zip');
  assert.ok(unzipSync(new Uint8Array(await extensionZip.arrayBuffer()))['tree.json']);
  assert.equal((await fetch(url+'/api/scopes',{headers:{origin:'https://example.test'}})).status,403);
  assert.equal((await fetch(url+'/api/scopes')).status,200);
});
