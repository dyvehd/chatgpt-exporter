import assert from 'node:assert/strict';
import test from 'node:test';
import { syncAccount } from './sync.mjs';
import { createStore } from '../server/store.mjs';

const identity = {account:'browser-account',workspace:'workspace',email:'browser@example.test'};
function fixture(t,{files=[],download,clock=Date.now}={}){
  const s=createStore(':memory:',clock);t.after(()=>s.close());
  const data=Array.from({length:23},(_,i)=>({id:'chat-'+i,title:'Chat '+i,update_time:1}));
  const calls=[];
  function make(item){return {...item,current_node:'prompt',mapping:{root:{parent:null,children:['prompt'],message:null},
    prompt:{parent:'root',children:[],message:{id:'prompt',author:{role:'user'},content:{content_type:'text',parts:[item.title]},
      metadata:{attachments:item.id==='chat-1'?files.map(id=>({id})):[]}}}}};}
  let move=false, fail=false;
  async function provider(req){
    calls.push(req);
    if(req.kind==='identity')return {identity,current:'chat-1'};
    assert.deepEqual(req.expected,identity);
    if(req.kind==='file')return {file:await download(req.id)};
    if(req.kind==='catalog'){
      if(fail&&!req.expand)throw Error('catalog failed');
      const p=req.page;
      const page=p.archived||p.origin==='tpp'?[]:data.slice(p.offset,p.offset+p.limit);
      const items=req.expand?page.filter(i=>req.wanted.includes(i.id)&&(!move||i.id!=='chat-1')).map(make):page;
      return {items,count:page.length};
    }
    if(req.kind==='conversation')return {graph:{...make(data.find(x=>x.id===req.id)),coverage:'conversation'}};
    throw Error('unexpected request');
  }
  const post=(path,payload)=>({catalog:s.catalog,graph:s.saveGraph,failures:s.recordFailures,asset:s.saveAsset,images:s.pendingImages})[path](payload);
  return {data,s,calls,run:opts=>syncAccount({provider,post,...opts}),move:()=>{move=true;},fail:()=>{fail=true;}};
}

test('attachment opt-out defers resolved images until a sync with no changed graphs',async t=>{
  const s=createStore(':memory:');t.after(()=>s.close());
  const plan=s.catalog({identity,items:[]});
  const image={componentName:'AsyncImageGroup',status:'resolved',state:{images:[{content_url:'https://images.openai.com/static-rsc-4/a'}]}};
  s.saveGraph({...plan,graph:{id:'saved',current_node:'a',mapping:{a:{parent:null,children:[],message:{
    author:{role:'assistant'},content:{parts:['Image']},metadata:{model_dil_v2:{appData:{opGenui:{componentResults:{image}}}}}
  }}}}});
  const provider=async({kind})=>kind==='identity'?{identity}:{items:[],count:0};
  const post=(path,input)=>({catalog:s.catalog,failures:s.recordFailures,images:s.pendingImages,
    image:batch=>s.cacheImage(batch,async()=>new Response(null,{status:404}))})[path](input);
  await syncAccount({provider,post,attachments:false});
  assert.equal(s.scopes()[0].checked,0);
  const result=await syncAccount({provider,post});
  assert.equal(result.verified,0);
  assert.equal(result.unavailable,1);
  assert.equal(s.chats(plan.scope)[0].fileIssues[0].status,404);
});

test('overlapping catalog pages verify each chat once; later only changed graphs are downloaded',async t=>{
  const h=fixture(t);
  const first=await h.run({});
  assert.equal(first.listed,23);assert.equal(first.verified,23);
  const now=await h.run({});
  assert.equal(now.verified,0);
  h.data[1].update_time=2;h.data[1].title='Changed in place';
  const changed=await h.run({focus:true});
  assert.equal(changed.verified,1);assert.equal(changed.exportChat,'chat-1');
  assert.equal(h.s.tree(first.scope,'chat-1').conversations['chat-1'].title,'Changed in place');
});

test('catalog drift never replaces expanded history with the narrower fallback',async t=>{
  const h=fixture(t);
  const first=await h.run({});
  h.data[1].update_time=2;h.data[1].title='Changed while paging';h.move();
  const result=await h.run({focus:true});
  assert.equal(result.failed,1);
  assert.equal(result.exportChat,null);
  assert.ok(h.calls.some(c=>c.kind==='conversation'&&c.id==='chat-1'));
  const cached=h.s.tree(first.scope,'chat-1').conversations['chat-1'];
  assert.equal(cached.coverage,'expanded-catalog');
  assert.equal(cached.mapping.prompt.message.content.parts[0],'Chat 1');
  assert.equal(cached.stale,true);
});

test('a partial catalog request cannot mark chats unlisted',async t=>{
  const h=fixture(t);
  const r=await h.run({});h.fail();
  await assert.rejects(h.run({}),/catalog failed/);
  assert.equal(h.s.chats(r.scope).filter(c=>c.listed).length,23);
});

const saved={status:200,mime:'text/plain',base64:'b2s='};
test('only consecutive file denials pause downloads; a success or a 404 resets the count',async t=>{
  const statuses=[403,403,200,403,403,404,403,200];
  const files=statuses.map((_,i)=>'file_'+i);
  const h=fixture(t,{files,download:id=>{
    const status=statuses[files.indexOf(id)];
    return status===200?saved:{status,stage:'lookup'};
  }});
  const r=await h.run({});
  assert.equal(r.paused,false);
  assert.equal(r.denied,5);
  assert.equal(r.downloaded,2);
  assert.equal(r.unavailable,6);
  assert.ok(h.s.asset(r.scope,files.at(-1)));
});

test('store all three denials, export saved chats, resume untouched files and retry denied files after a day',async t=>{
  let now=1_000_000;
  const files=['file_a','file_b','file_c','file_d','file_e'];
  let blocked=true;
  const h=fixture(t,{files,clock:()=>now,download:id=>blocked&&id!=='file_a'
    ?{status:403,stage:id==='file_c'?'download':'lookup'}:saved});
  const r=await h.run({focus:true});
  assert.equal(r.paused,true);
  assert.equal(r.remaining,1);
  assert.equal(r.exportChat,'chat-1');
  const tree=h.s.tree(r.scope,r.exportChat);
  assert.equal(tree.attachments.file_c.failureStage,'download');
  assert.equal(tree.attachments.file_d.httpStatus,403);
  assert.equal(tree.attachments.file_e.availability,'not-fetched');
  const issues=()=>h.s.chats(r.scope).find(c=>c.id==='chat-1').fileIssues;
  assert.deepEqual(issues().find(f=>f.id==='file_d'),{id:'file_d',status:403,stage:'lookup',checkedAt:now});
  blocked=false;
  const resume=await h.run({});
  assert.equal(resume.downloaded,1);
  assert.ok(h.s.asset(r.scope,'file_e'));
  assert.equal(issues().length,3);
  now+=86_400_000;
  const retry=await h.run({});
  assert.equal(retry.downloaded,3);
  assert.deepEqual(issues(),[]);
  assert.equal(h.s.scopes()[0].saved,5);
});

test('session 403 and file rate limits still stop immediately and are not cached as file denials',async t=>{
  for (const status of [403,429]) {
    const h=fixture(t,{files:['file_a','file_b'],download:()=>{
      if(status===403)throw Object.assign(Error('Session denied'),{status});
      return {status};
    }});
    await assert.rejects(h.run({}),{status});
    assert.equal(h.calls.filter(c=>c.kind==='file').length,1);
    assert.equal(h.s.scopes()[0].checked,0);
  }
});
