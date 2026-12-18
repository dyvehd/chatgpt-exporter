const $ = id => document.getElementById(id);
const dateFormat = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const date = ms => dateFormat.format(ms);
function el(tag,text,className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function theme(light) {
  document.documentElement.classList.toggle('light',light);
  $('theme').textContent = light?'Dark mode':'Light mode';
}
theme(localStorage.getItem('theme')==='light');
$('theme').onclick = ()=>{
  const light = !document.documentElement.classList.contains('light');
  theme(light);
  localStorage.setItem('theme',light?'light':'dark');
};
let scope, chats=[], request;
let searching=false, searchRequest, debounce, browseSort='new';
const allAccounts=new Option('All accounts','');
const relevance=$('order').querySelector('[value=relevance]');
const workspaceName=s=>`${s.email||'Account'} · ${s.label||'Workspace'} · ${s.workspace.slice(0,8)}`;
const byId = new Map(), children = new Map();
const params = new URLSearchParams(location.search);
const initial = history.state ?? {scope:params.get('scope'),chat:params.get('chat')};
function link(c,zip=false) {
  const a = el('a',zip?'ZIP':c.title,zip?'zip':'');
  a.href = `/${zip?'export':'view'}/${c.scope??scope.id}/${encodeURIComponent(c.id)}`;
  if (!zip && c.node) {
    const match=c.excerpt.match(/\x01([^\x02]+)\x02/)?.[1]??'';
    a.hash=new URLSearchParams({message:c.node,match});
  }
  a.title = zip?'Export this chat, descendant branches and saved files':c.node?'Open matching turn':'Open turn tree';
  a.onclick = ()=>history.replaceState({...history.state,chat:c.id,hitScope:c.scope},'');
  return a;
}
function highlighted(text) {
  const out=document.createDocumentFragment();
  // SQLite inserts delimiters; all actual title and message text stays inert.
  text.split(/[\x01\x02]/).forEach((part,i)=>out.append(i%2?el('mark',part):part));
  return out;
}
const fileStages = {lookup:'URL lookup',download:'Signed download',validation:'Invalid file response','size-limit':'Over 16 MiB'};
function row(c) {
  const article = el('article');
  const body = el('div');
  const title = el('h2');
  const name=c.ready?link(c):el('span',c.title);
  if (c.excerpt && !c.node) name.replaceChildren(highlighted(c.excerpt));
  title.append(name);
  const facts = c.scope?[workspaceName(c)]:[];
  if (c.archived) facts.push('Archived');
  if (c.last_message!=null) facts.push('Last message '+date(c.last_message*1000));
  else if (c.updated!=null) facts.push('Updated '+date(c.updated*1000));
  if (c.created!=null) facts.push('Created '+date(c.created*1000));
  if (c.last_message==null && c.updated==null && c.created==null) facts.push('Chat date unknown');
  if (c.files) facts.push(`${c.saved}/${c.files} files saved`);
  const meta = el('p',facts.join(' · '));
  if (c.verified_at!=null) meta.title='Local copy verified '+date(c.verified_at);
  body.append(title,meta);
  if (c.node) {
    const excerpt=el('p',null,'excerpt');
    excerpt.append(highlighted(c.excerpt));
    body.append(excerpt);
  }
  const warning = c.error ? 'Last sync failed: '+c.error : !c.listed ? 'Not in the last catalog' : !c.ready ? 'No local copy' : c.changed ? 'Catalog changed since last verification' : '';
  if (warning) body.append(el('p',warning+(c.ready?' · Showing saved copy':''),'warn'));
  if (c.fileIssues?.length) {
    const details=el('details',null,'issues');
    details.append(el('summary',`File issues (${c.fileIssues.length})`));
    for (const issue of c.fileIssues) {
      const stage=fileStages[issue.stage]??'Stage unknown';
      details.append(el('p',`${issue.status} · ${stage} · ${date(issue.checkedAt)} · ${issue.id}`));
    }
    body.append(details);
  }
  const parent = byId.get(c.parent);
  const branches = c.scope?null:children.get(c.id);
  if (c.parent || branches) {
    const links = el('div',null,'links');
    if (c.parent) {
      const from = el('span','From: ');
      from.append(parent?.ready?link(parent):parent?.title??'Parent not saved');
      links.append(from);
    }
    if (branches) {
      const details = el('details');
      details.append(el('summary',branches.length+(branches.length===1?' branch':' branches')));
      for (const child of branches) {
        const p = el('p');
        p.append(link(child));
        details.append(p);
      }
      links.append(details);
    }
    body.append(links);
  }
  article.append(body);
  if (c.ready) article.append(link(c,true));
  return article;
}
function remember(focus) {
  history.replaceState({scope:scope?.id,search:$('search').value,archived:$('archive').checked,
    sort:browseSort,chat:focus,filter:$('scope').value,order:$('order').value},'','/');
}
function render(focus) {
  const archived = $('archive').checked, sort = $('order').value;
  const shown = chats.filter(c=>archived || !c.archived);
  // The manager returns newest first. Undated chats stay last in both directions.
  if (sort==='title') shown.sort((a,b)=>a.title.localeCompare(b.title));
  if (sort==='old') shown.sort((a,b)=>{
    const left=a.last_message??a.updated??a.created, right=b.last_message??b.updated??b.created;
    if (left==null || right==null) return (left==null)-(right==null);
    return left-right;
  });
  $('catalog').textContent = scope ? `${shown.length} of ${chats.length} chats · Manual sync · Catalog checked ${date(scope.catalog_at)}`+
    (scope.files?` · ${scope.saved}/${scope.files} files saved · ${scope.files-scope.checked} unchecked`:'') : 'No accounts synced';
  const out = document.createDocumentFragment();
  let target;
  for (const c of shown) {
    const article = row(c);
    if (c.id===focus) target=article;
    out.append(article);
  }
  if (!shown.length) out.append(el('p',scope?'No chats match this view.':'No local conversations yet.'));
  $('chats').replaceChildren(out);
  remember(focus);
  if (target) {
    target.scrollIntoView({block:'nearest'});
    target.querySelector('h2 a')?.focus({preventScroll:true});
  }
}
function cancelSearch() {
  clearTimeout(debounce);
  searchRequest?.abort();
}
async function findChats(offset=0,restore) {
  cancelSearch();
  searchRequest=new AbortController();
  const {signal}=searchRequest;
  const params=new URLSearchParams({q:$('search').value.trim(),scope:$('scope').value,
    archived:$('archive').checked?'1':'0',order:$('order').value,offset});
  $('more').disabled=true;
  $('error').hidden=true;
  try {
    const {items,total}=await json('/api/search?'+params,signal);
    if (signal.aborted) return;
    const out=document.createDocumentFragment();
    let target;
    for (const hit of items) {
      const article=row(hit);
      out.append(article);
      if (hit.id===restore?.chat && hit.scope===restore.hitScope) target=article;
    }
    if (!offset) $('chats').replaceChildren();
    if (!offset && !items.length) out.append(el('p','No matching titles or messages.'));
    $('chats').append(out);
    const count=offset+items.length;
    $('more').hidden=count>=total;
    $('catalog').textContent=`${count} of ${total} matching chats · ${params.get('scope')?'Selected workspace':'All accounts'}`;
    remember();
    target?.querySelector('h2 a')?.focus();
  } catch (error) {
    if (signal.aborted) return;
    $('error').textContent=error.message;
    $('error').hidden=false;
    $('catalog').textContent='Search unavailable';
  } finally {
    if (!signal.aborted) $('more').disabled=false;
  }
}
function update(delay=0,restore) {
  cancelSearch();
  const query=$('search').value.trim();
  if (Boolean(query)!==searching || restore) {
    searching=Boolean(query);
    allAccounts.hidden=allAccounts.disabled=relevance.hidden=relevance.disabled=!searching;
    $('scope').value=searching?(restore?.filter??''):(scope?.id??'');
    $('order').value=searching?(restore?.order??'relevance'):browseSort;
  }
  $('more').hidden=true;
  $('error').hidden=true;
  if (!searching) return render(restore?.chat);
  $('catalog').textContent='Searching…';
  if (delay) debounce=setTimeout(()=>findChats(),delay);
  else return findChats(0,restore);
}
async function json(url,signal) {
  const response = await fetch(url,{signal});
  if (!response.ok) throw Error(`Manager request failed (${response.status})`);
  return response.json();
}
async function load(id,restore) {
  request?.abort();
  cancelSearch();
  request = new AbortController();
  const {signal} = request;
  $('reload').disabled=true;
  $('error').hidden=true;
  try {
    const scopes = await json('/api/scopes',signal);
    const next = scopes.find(s=>s.id===id)??scopes[0];
    const results = next?await json('/api/chats/'+next.id,signal):[];
    if (signal.aborted) return;
    const changed = scope?.id!==next?.id;
    scope=next;
    chats=results;
    byId.clear(); children.clear();
    for (const c of chats) {
      byId.set(c.id,c);
      if (c.parent) {
        if (!children.has(c.parent)) children.set(c.parent,[]);
        children.get(c.parent).push(c);
      }
    }
    const filter=searching?$('scope').value:next?.id;
    $('scope').replaceChildren(allAccounts,...scopes.map(s=>new Option(workspaceName(s),s.id)));
    $('scope').disabled=!scope;
    $('scope').value=filter??'';
    if (changed || restore) {
      $('search').value=restore?.search??'';
      $('archive').checked=restore?.archived??Boolean(byId.get(restore?.chat)?.archived);
      browseSort=restore?.sort??'new';
    }
    await update(0,restore);
  } catch(error) {
    if (signal.aborted) return;
    if (scope) $('scope').value=scope.id;
    else $('catalog').textContent='Library unavailable';
    $('error').textContent=error.message;
    $('error').hidden=false;
  } finally {
    if (!signal.aborted) $('reload').disabled=false;
  }
}
$('scope').onchange=()=>searching?update():load($('scope').value);
$('reload').onclick=()=>load(scope?.id);
$('order').onchange=()=>{
  if (!searching) browseSort=$('order').value;
  update();
};
$('archive').onchange=()=>update();
$('search').oninput=()=>update(160);
$('search').onkeydown=e=>{if (e.key==='Enter') update();};
$('more').onclick=()=>findChats($('chats').childElementCount);
document.addEventListener('keydown',event=>{
  if (event.key==='/' && event.target!==$('search') && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    $('search').focus();
  }
});
load(initial.scope,initial);
