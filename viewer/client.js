import { graphView } from './graph.js';
import { markdown, readable, source } from './transcript.js';
import { renderText } from './rich.js';
import { artifactOf } from './artifact.mjs';
import { createDilPreview } from './dil/client.js';
import { setupContents } from './contents.js';

const $ = id=>document.getElementById(id);
const data = JSON.parse($('turn-data').textContent);
const root = document.documentElement;
const title = data.chats[data.root].title;
document.title = $('tree-title').title = $('tree-title').textContent = title;
const {make,ordered,rowUI,routesAt,routes,mark,attachment,imageUrl} = graphView(data,{choose,pick,hover});
const picked = new Map();
const positions = new Map(ordered.map((t,i)=>[t.id,i]));
const paths = new Map(data.routes.map(route=>[route,route.steps.map((step,index)=>({route,step,index}))]));
const byTurn = new Map([...paths].map(([route,groups])=>[route,new Map(groups.map(g=>[g.step.turn,g]))]));
let active, current, mode, anchor;
function groupFor(id) {
  const route = byTurn.get(active).has(id)?active:routesAt.get(id)[0];
  return byTurn.get(route).get(id);
}
function nodes(group) {
  const chat=data.chats[group.route.chat];
  return group.step.messages.map(id=>chat.nodes[id]);
}

// Reading preferences are local to this browser. A file viewer can have storage disabled.
function load(key) {
  try {return localStorage.getItem(key);} catch {return null;}
}
function store(key,value) {
  try {localStorage.setItem(key,value);} catch { /* private file origin */ }
}
function values(form) {
  const out={};
  for (const field of form.elements) if (field.name) out[field.name]=field.type==='checkbox'?field.checked:field.value;
  return out;
}
function restore(form) {
  const saved=load(form.id);
  if (!saved) return;
  const options=JSON.parse(saved);
  for (const field of form.elements) if (Object.hasOwn(options,field.name)) {
    if (field.type==='checkbox') field.checked=options[field.name];
    else field.value=options[field.name];
  }
}
function theme(light) {
  root.classList.toggle('light',light);
  $('theme').textContent=light?'Dark mode':'Light mode';
}
theme(load('theme')==='light');
$('theme').onclick=()=>{
  theme(!root.classList.contains('light'));
  store('theme',root.classList.contains('light')?'light':'dark');
};
const appearance=$('appearance'),format=$('format');
restore(appearance); restore(format);
const widthValue=$('width-value');
let reading;
function restoreCustomWidth() {
  widthValue.value=reading.customWidth;
  appearance.elements.widthUnit.value=reading.widthUnit;
}
function applyReading() {
  const custom=appearance.elements.width.value==='custom';
  if (!custom && reading) restoreCustomWidth();
  $('custom-width').hidden=widthValue.disabled=!custom;
  widthValue.max=appearance.elements.widthUnit.value==='%'?'100':'';
  const next=values(appearance);
  if (!widthValue.validity.valid) {
    next.customWidth=reading.customWidth;
    next.widthUnit=reading.widthUnit;
  }
  reading=next;
  root.style.setProperty('--font',reading.font);
  root.style.setProperty('--measure',custom?Number(reading.customWidth)+reading.widthUnit:reading.width);
  root.style.setProperty('--size',reading.size+'px');
  root.classList.toggle('wrap',reading.wrap);
}
applyReading();
$('settings').onclick=()=>$('reading').showModal();
$('reading').onclose=restoreCustomWidth;
appearance.oninput=()=>{
  const raw=reading.raw;
  applyReading();
  store(appearance.id,JSON.stringify(reading));
  if (raw!==reading.raw) {draw(); search();}
};
const split=$('split'),stacked=matchMedia('(max-width:680px)');
let share;
function resize(value) {
  share=Math.max(20,Math.min(75,Math.round(value)));
  root.style.setProperty('--share',share+'%');
  split.setAttribute('aria-valuenow',share);
}
function orient() {
  split.setAttribute('aria-orientation',stacked.matches?'horizontal':'vertical');
  resize(Number(load('tree-width-'+stacked.matches))||35);
}
const saveSize=()=>store('tree-width-'+stacked.matches,share);
orient(); stacked.onchange=orient;
split.onpointerdown=e=>{
  if (e.button!==0) return;
  split.setPointerCapture(e.pointerId);
  split.classList.add('dragging');
};
split.onpointermove=e=>{
  if (!split.hasPointerCapture(e.pointerId)) return;
  const box=split.parentElement.getBoundingClientRect();
  resize(100*(stacked.matches?(e.clientY-box.top)/box.height:(e.clientX-box.left)/box.width));
};
split.onlostpointercapture=()=>{split.classList.remove('dragging');saveSize();};
split.ondblclick=()=>{resize(35);saveSize();};
split.onkeydown=e=>{
  if (!e.key.startsWith('Arrow')) return;
  e.preventDefault();resize(share+(['ArrowLeft','ArrowUp'].includes(e.key)?-3:3));saveSize();
};

let hoverTimer;
const treeToggle=$('toggle-tree'), treePane=$('tree-pane');
function showTree(show) {
  treePane.hidden=split.hidden=!show;
  treeToggle.setAttribute('aria-expanded',String(show));
  treeToggle.title=show?'Hide tree':'Show tree';
  treeToggle.setAttribute('aria-label',treeToggle.title);
  if (!show) hover(null);
  else if (current && !$('tree').hidden) rowUI.get(current.step.turn).button.scrollIntoView({block:'nearest'});
}
treeToggle.onclick=()=>{
  showTree(treePane.hidden);
  store('tree-hidden',String(treePane.hidden));
};
showTree(load('tree-hidden')!=='true');
const updateContents=setupContents({make,load,store});
function hover(id,button) {
  const box=$('hover');
  clearTimeout(hoverTimer);
  box.hidden=true;
  if (!id || stacked.matches) return;
  hoverTimer=setTimeout(()=>{
    box.replaceChildren();
    const messages=nodes(groupFor(id)).filter(n=>n.visible);
    for (const role of ['user','assistant']) {
      const node=messages.findLast(n=>n.message.author.role===role);
      if (!node) continue;
      const text=readable(node)||node.files.map(id=>data.files[id].name).join(', ');
      const limit=role==='user'?380:650;
      box.append(make('b',role==='user'?'User':'Assistant'),make('p',text.length>limit?text.slice(0,limit)+'…':text));
    }
    if (!box.childElementCount) return;
    const rect=button.getBoundingClientRect();
    box.hidden=false;
    box.style.left=Math.max(8,Math.min(rect.right+12,innerWidth-box.offsetWidth-10))+'px';
    box.style.top=Math.max(8,Math.min(rect.top,innerHeight-box.offsetHeight-10))+'px';
  },240);
}
$('graph-scroll').onscroll=()=>hover(null);
let toastTimer;
function notify(text) {
  const toast=$('toast');
  ($('output').open?$('output'):document.body).append(toast);
  toast.textContent=text; toast.hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.hidden=true,1800);
}
async function copy(text) {
  try {await navigator.clipboard.writeText(text);}
  catch {
    const field=make('textarea');
    field.value=text;
    ($('output').open?$('output'):document.body).append(field);
    field.select();
    const ok=document.execCommand('copy');
    field.remove();
    if (!ok) {notify('Clipboard unavailable. Select the source text instead.');return;}
  }
  notify('Copied');
}
function action(label,fn) {
  const button=make('button',label);
  button.onclick=fn;
  return button;
}
// The worker can propose an action, never execute one. Show the exact payload
// in reader-owned UI and require a separate click, even for a trusted event.
function approveAction({name,value}) {
  if (document.querySelector('dialog[open]') || typeof value!=='string') return;
  const dialog=$('artifact-action'), confirm=$('approve');
  if (name==='newTurn') return notify('Starting ChatGPT turns is unavailable in this preview.');
  if (name==='openUrl') {
    let url;
    try { url=new URL(value); } catch { return; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    value=url.href;
  } else if (name!=='copy') return;
  $('action-title').textContent=name==='copy'?'Copy this artifact text?':'Open this external link?';
  $('action-value').textContent=value;
  confirm.textContent=name==='copy'?'Copy':'Open link';
  confirm.onclick=e=>{
    if (!e.isTrusted) return;
    dialog.close();
    if (name==='copy') copy(value);
    else window.open(value,'_blank','noopener,noreferrer');
  };
  dialog.onclose=()=>{confirm.onclick=null;$('action-value').textContent='';};
  dialog.showModal();
}
const previews=new Set();
function cleanupPreviews() {
  $('artifact-action').close();
  for (const preview of previews) preview.destroy();
  previews.clear();
}
function record(n,files) {
  const m=n.message, role=m.author?.role??'record';
  const article=make('article',null,'message');
  article.dataset.messageId=m.id;
  article.dataset.role=role;
  if (!n.visible && !reading.raw) {
    article.append(make('strong','Attachments','muted'));
  } else if (!n.visible) {
    const details=make('details');
    details.append(make('summary',role+' · '+(m.content?.content_type??'record')));
    details.ontoggle=()=>{
      if (details.open && !details.querySelector('pre')) details.append(action('Copy JSON',()=>copy(source(n))),make('pre',source(n)));
    };
    article.append(details);
  } else {
    const artifact=artifactOf(n);
    const head=make('header',null,'message-head');
    const body=make('div',null,'prose');
    const text=readable(n);
    body.append(renderText(text,copy));
    const original=make('pre',null,'source');
    original.hidden=true;
    let previewPanel, previewStage, notice, previewToggle, previewOn=Boolean(artifact), showingSource=false, controller;
    const syncView=()=>{
      body.hidden=showingSource || (previewOn && Boolean(previewPanel));
      original.hidden=!showingSource;
      if (!previewPanel) return;
      previewPanel.hidden=showingSource || !previewOn;
      previewToggle.setAttribute('aria-pressed',String(!previewPanel.hidden));
      notice.hidden=showingSource || previewOn || !notice.textContent;
      controller?.setEnabled(!previewPanel.hidden);
    };
    const setSource=show=>{
      if (show) original.textContent=source(n);
      messageCopy.textContent=show?'Copy source':'Copy message';
      showingSource=show;
      syncView();
      toggle.setAttribute('aria-pressed',String(show));
      toggle.textContent=show?'Rendered':'Source';
    };
    const startPreview=()=>{
      notice.textContent='';
      controller=createDilPreview({
        container:previewStage,artifact,message:m,onAction:approveAction,imageUrl,
        onError:reason=>{
          previews.delete(controller);
          controller=null;
          notice.textContent=`Preview unavailable: ${reason}. Showing text. Select Preview to retry.`;
          previewOn=false;
          syncView();
        }
      });
      previews.add(controller);
    };
    const toggle=action('Source',()=>setSource(!showingSource));
    const messageCopy=action('Copy message',()=>copy((showingSource?source(n):text)||n.files.map(id=>data.files[id].name).join('\n')));
    if (artifact) {
      previewToggle=action('Preview',()=>{
        previewOn=showingSource || !previewOn;
        if (previewOn && !controller) startPreview();
        setSource(false);
      });
      previewToggle.title='Toggle the interactive artifact preview';
      previewToggle.setAttribute('aria-pressed','true');
      head.append(make('strong',role),previewToggle,toggle,messageCopy);
      previewPanel=make('div',null,'artifact-preview');
      const bar=make('div',null,'artifact-bar');
      bar.append(make('span','Artifact preview','artifact-title'),make('span','Sandboxed · interactive','muted artifact-note'));
      notice=make('p',null,'warn artifact-notice');
      previewStage=make('div',null,'artifact-stage');
      previewPanel.append(bar,previewStage);
      notice.hidden=true;
      article.append(head,notice,previewPanel,body,original);
      startPreview();
      syncView();
      article.showText=()=>{
        previewOn=false;
        syncView();
      };
    } else {
      head.append(make('strong',role),toggle,messageCopy);
      article.append(head,body,original);
    }
  }
  for (const id of files) article.append(attachment(id));
  return article;
}
let searchTarget;
function visibleFiles(node,seen) {
  const files = node.visible ? node.files : node.files.filter(id=>data.files[id].available && !seen.has(id));
  for (const id of files) seen.add(id);
  return files;
}
function draw() {
  cleanupPreviews();
  mark(active,current.step.turn);
  $('branch').value=active.id;
  $('branch').title=active.label;
  $('turn-mode').setAttribute('aria-pressed',mode==='turn');
  $('path-mode').setAttribute('aria-pressed',mode==='path');
  const frag=document.createDocumentFragment();
  let target;
  for (const group of mode==='path'?paths.get(active):[current]) {
    const section=make('section',null,'turn-detail');
    section.dataset.turnNumber=group.index+1;
    if (group===current) target=section;
    const head=make('div',null,'turn-head');
    head.append(make('span',`Turn ${group.index+1} of ${active.steps.length}`),action('Copy turn',()=>copy(build([group]))));
    section.append(head);
    const seen = new Set();
    for (const node of nodes(group)) {
      const files=visibleFiles(node,seen);
      if (node.visible || reading.raw || files.length) section.append(record(node,files));
    }
    if (section.childElementCount===1) section.append(make('p','No transcript messages. Enable non-transcript records in Reading to inspect this turn.','muted'));
    frag.append(section);
  }
  $('transcript').replaceChildren(frag);
  if (mode==='path') target.scrollIntoView({block:'start'});
  else $('detail-scroll').scrollTop=0;
  if (searchTarget) {
    const article=target.querySelector('[data-message-id="'+CSS.escape(searchTarget)+'"]');
    if (article) {
      const details=article.querySelector(':scope > details');
      if (details) {
        details.open=true;
        details.ontoggle();
      }
      article.showText?.();
      highlight(article,new URLSearchParams(location.hash.slice(1)).get('match')??searchBox.value);
    }
    searchTarget=null;
  }
  updateContents();
}
function navigate(group,nextMode=mode) {
  hover(null);
  const hash='#'+new URLSearchParams({path:group.route.id,turn:group.step.turn,view:nextMode});
  if (hash===location.hash) draw();
  else location.hash=hash;
}
function choose(id) {navigate(groupFor(id));}
function openFromHash() {
  const params=new URLSearchParams(location.hash.slice(1));
  const prev=active;
  const message=params.get('message');
  const chat=params.get('chat')??data.root;
  // A global hit can belong to a retry that isn't on the current path.
  const matching=message && data.routes.find(r=>r.chat===chat && r.steps.some(s=>s.messages.includes(message)));
  active=routes.get(params.get('path'))??(matching||data.routes.find(r=>r.chat===chat))??data.routes[0];
  current=byTurn.get(active).get(params.get('turn'))??paths.get(active).find(g=>g.step.messages.includes(message))??paths.get(active)[0];
  if (matching) searchTarget=data.chats[chat].nodes[message].message.id;
  mode=params.get('view')==='path'?'path':'turn';
  draw();
  if (prev!==active) updateCopy();
}
$('branch').onchange=()=>navigate(paths.get(routes.get($('branch').value)).at(-1));
$('turn-mode').onclick=()=>navigate(current,'turn');
$('path-mode').onclick=()=>navigate(current,'path');
window.addEventListener('hashchange',openFromHash);

// Search each turn once, not once for every path sharing its prefix.
const searchBox=$('search');
function highlight(section,text) {
  const query=text.trim();
  if (!query) return;
  const pattern=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
  const walker=document.createTreeWalker(section,NodeFilter.SHOW_TEXT);
  const hits=[];
  while (walker.nextNode()) {
    const node=walker.currentNode;
    if (node.parentElement.closest('button,math,[hidden],summary')) continue;
    const matches=Array.from(node.data.matchAll(pattern));
    if (matches.length) hits.push([node,matches]);
  }
  for (const [node,matches] of hits) {
    for (const match of matches.reverse()) {
      const part=node.splitText(match.index);
      part.splitText(match[0].length);
      part.replaceWith(make('mark',part.data));
    }
  }
  const first=section.querySelector('mark');
  if (first) first.closest('details')?.setAttribute('open','');
  (first??section).scrollIntoView({block:'center'});
}
function search() {
  const q=searchBox.value.trim().toLowerCase();
  const results=$('results');
  $('tree').hidden=Boolean(q);
  results.hidden=!q;
  results.replaceChildren();
  for (const hit of $('transcript').querySelectorAll('mark')) hit.replaceWith(hit.textContent);
  if (!q) {mark(active,current.step.turn);updateCounts();return;}
  $('graph-scroll').scrollTop=0;
  for (const turn of ordered) {
    const group=groupFor(turn.id);
    const seen=new Set();
    for (const node of nodes(group)) {
      const files=visibleFiles(node,seen);
      if (!node.visible && !reading.raw && !files.length) continue;
      const text=(node.visible?readable(node):reading.raw?source(node):'')+' '+files.map(id=>data.files[id].name).join(' ');
      const pos=text.toLowerCase().indexOf(q);
      if (pos<0) continue;
      const result=action(null,()=>{searchTarget=node.message.id;navigate(group,'turn');});
      result.className='result';
      result.append(make('small',`Turn ${group.index+1} · ${node.message.author?.role} · ${group.route.label}`),
        text.slice(Math.max(0,pos-45),pos),make('mark',text.slice(pos,pos+q.length)),text.slice(pos+q.length,pos+q.length+90));
      results.append(result);
    }
  }
  $('counts').textContent=`${results.childElementCount} matching messages`;
  if (!results.childElementCount) results.append(make('p','No matching messages.','muted'));
}
searchBox.oninput=search;
searchBox.onkeydown=e=>{if (e.key==='Enter') $('results').querySelector('button')?.click();};
document.addEventListener('keydown',e=>{
  if (document.querySelector('dialog[open]')) return;
  if (((e.ctrlKey||e.metaKey) && e.key==='f') || (e.key==='/' && !e.target.closest('input,textarea,select,[contenteditable]'))) {
    e.preventDefault();
    if (treePane.hidden) treeToggle.click();
    searchBox.focus();searchBox.select();
  } else if (e.key==='Escape' && searchBox.value) {searchBox.value='';search();}
});

function pick(id,checked,shift) {
  const index=positions.get(id);
  const start=shift && anchor!=null?anchor:index;
  for (let i=Math.min(start,index);i<=Math.max(start,index);i++) {
    const key=ordered[i].id;
    rowUI.get(key).check.checked=checked;
    if (checked) picked.set(key,groupFor(key));
    else picked.delete(key);
  }
  anchor=index;
  updateCopy();
}
$('clear').onclick=()=>{
  for (const id of picked.keys()) rowUI.get(id).check.checked=false;
  picked.clear();anchor=null;updateCopy();
};
function groups(range) {
  if (range==='turn') return [current];
  if (range==='path') return paths.get(active);
  if (range==='picked') return ordered.flatMap(t=>picked.has(t.id)?[picked.get(t.id)]:[]);
  // Preserve graph order, using the original route for each shared prefix.
  return ordered.map(t=>byTurn.get(routesAt.get(t.id)[0]).get(t.id));
}
function build(groups) {
  const options=values(format);
  options.branches=groups.some(g=>g.route!==groups[0].route);
  return markdown(data,groups,options);
}
function tokenWorker() {
  const embedded=$('tokenizer');
  if (!embedded) return new Worker('/tokenizer.js');
  const url=URL.createObjectURL(new Blob([embedded.textContent],{type:'text/javascript'}));
  const worker=new Worker(url);
  URL.revokeObjectURL(url);
  return worker;
}
let job=0, timer, copyText, worker;
function count(text) {
  const id=++job;
  clearTimeout(timer);
  const output=$('output').open?$('export-count'):$('total');
  output.textContent='Counting…';
  timer=setTimeout(()=>{
    worker ??= tokenWorker();
    worker.onmessage=event=>{
      if (event.data.id===id) output.textContent=event.data.count.toLocaleString()+' tokens';
    };
    worker.onerror=()=>{
      worker=null;
      output.textContent='Token count unavailable';
    };
    worker.postMessage({id,text});
  },80);
}
function updateCounts() {
  if (!searchBox.value.trim()) $('counts').textContent=`${ordered.length} turns · ${data.routes.length} paths`;
  $('clear').hidden=!picked.size;
}
function updateCopy() {
  updateCounts();
  $('copy').textContent=picked.size?`Copy ${picked.size} picked`:'Copy path';
  copyText=build(groups(picked.size?'picked':'path'));
  count(copyText);
}
$('copy').onclick=()=>copy(copyText);
function preview() {
  $('source').value=build(groups($('range').value));
  count($('source').value);
}
$('export').onclick=()=>{
  $('range').querySelector('[value=picked]').disabled=!picked.size;
  $('range').value=picked.size?'picked':'path';
  $('output').showModal();preview();
};
$('range').onchange=preview;
format.oninput=preview;
format.onreset=()=>queueMicrotask(preview);
format.onsubmit=e=>e.preventDefault();
$('close-export').onclick=()=>$('output').close();
$('output').onclose=()=>{store(format.id,JSON.stringify(values(format)));updateCopy();};
$('copy-export').onclick=()=>copy($('source').value);
$('download').onclick=()=>{
  const link=make('a');
  link.href=URL.createObjectURL(new Blob([$('source').value],{type:'text/markdown;charset=utf-8'}));
  link.download=title.replace(/[^\p{L}\p{N} ._-]/gu,'-').slice(0,100)+'-'+$('range').value+'.md';
  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
openFromHash();
