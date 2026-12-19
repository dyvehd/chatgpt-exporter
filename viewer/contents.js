const titleSizes=['xl','lg','md','sm','xs'];

// Use rendered nodes, not slugs: duplicate headings are common and the URL
// fragment already selects the conversation path and turn.
function sections(transcript) {
  const rows=[];
  const replies=transcript.querySelectorAll('.message[data-role="assistant"]:has(> .message-head)');
  let previousTurn,number;
  for (const reply of replies) {
    const turn=reply.closest('.turn-detail');
    const prose=reply.querySelector(':scope > .prose');
    const preview=reply.querySelector(':scope > .artifact-preview:not([hidden]) .dil-root');
    // DIL compiles Markdown headings to top-level titles. Titles inside
    // grids and cards are usually labels or metrics, not sections.
    const headings=preview ? preview.querySelectorAll(':scope > .dil-title, :scope > .dil-column:only-child > .dil-title') :
      prose.hidden ? [] : prose.querySelectorAll('h1,h2,h3,h4,h5,h6');
    const parents=[];
    if (replies.length>1 || transcript.childElementCount>1) {
      number=turn===previousTurn?number+1:1;
      previousTurn=turn;
      const label='Turn '+turn.dataset.turnNumber+(number>1?' · Reply '+number:'');
      const row={target:reply,reply,label,level:0};
      rows.push(row);
      parents.push(row);
    }
    for (const target of headings) {
      const label=target.innerText.trim().replace(/\s+/g,' ');
      if (!label) continue;
      const level=preview ? Math.max(1,titleSizes.findIndex(size=>target.classList.contains('dil-title-'+size))+1) : Number(target.tagName[1]);
      while (parents.length && parents.at(-1).level>=level) parents.pop();
      const row={target,reply,label,level,parent:parents.at(-1)};
      parents.push(row);
      rows.push(row);
    }
  }
  return rows;
}

export function setupContents({make,load,store}) {
  const panel=document.getElementById('contents');
  const toggle=document.getElementById('toggle-contents');
  const list=document.getElementById('contents-list');
  const transcript=document.getElementById('transcript');
  const reader=document.getElementById('detail-scroll');
  const folded=new WeakSet();
  let rows=[],active,jump,frame,dirty,overlay,resize;
  let start=0,end=0;

  // Rows are in reading order. Locate both viewport edges without measuring
  // the entire transcript on every scroll.
  function lowerBound(y) {
    let lo=0,hi=rows.length;
    while (lo<hi) {
      const mid=(lo+hi)>>1;
      if (rows[mid].target.getBoundingClientRect().top<y) lo=mid+1;
      else hi=mid;
    }
    return lo;
  }

  function visible(row) {
    for (let parent=row.parent;parent;parent=parent.parent) if (folded.has(parent.target)) row=parent;
    return row;
  }

  function highlight(first,after,layout) {
    if (first===start && after===end && !layout) return;
    for (let i=start;i<end;i++) {
      if (i<first || i>=after) rows[i].button.classList.remove('in-view');
    }
    start=first;
    end=after;
    if (start===end) {
      list.style.removeProperty('--span');
      return;
    }
    // List-relative offsets keep one continuous marker beside wrapped labels
    // and across nesting levels, even when the list scrolls independently.
    const top=rows[start].button.offsetTop;
    const last=rows[end-1].button;
    const bottom=last.offsetTop+last.offsetHeight;
    const height=list.clientHeight;
    const scroll=list.scrollTop;
    for (let i=start;i<end;i++) rows[i].button.classList.add('in-view');
    list.style.setProperty('--start',top+'px');
    list.style.setProperty('--span',(bottom-top)+'px');
    if (top<scroll || bottom>scroll+height) {
      list.scrollTop=bottom-top+32>height ? top : top<scroll ? top-16 : bottom-height+16;
    }
  }

  function track(layout=false) {
    if (!rows.length) return;
    const {top,bottom}=reader.getBoundingClientRect();
    // A section continues until the next heading or the end of its reply.
    // Allow for the 16px of breathing room left by go().
    let first=Math.max(0,lowerBound(Math.min(top+17,bottom))-1);
    const after=lowerBound(bottom);
    if (first<after && rows[first].reply.getBoundingClientRect().bottom<=top) first++;
    const atEnd=reader.scrollTop>0 && reader.scrollTop+reader.clientHeight>=reader.scrollHeight-1;
    if (jump?.top!==reader.scrollTop) jump=null;
    // Keep a single accessible location even when several sections are in view.
    const row=first<after ? visible(jump?.row ?? rows[atEnd?after-1:first]) : null;
    if (row!==active) {
      active?.button.removeAttribute('aria-current');
      active=row;
      active?.button.setAttribute('aria-current','location');
    }
    if (first===after) highlight(0,0,layout);
    else highlight(visible(rows[first]).index,visible(rows[after-1]).index+1,layout);
  }

  function go(row) {
    if (overlay) show(false);
    reader.scrollTop+=row.target.getBoundingClientRect().top-reader.getBoundingClientRect().top-16;
    if (overlay) reader.focus({preventScroll:true});
    else {
      // Several headings near the end can share the same clamped scroll position.
      jump={row,top:reader.scrollTop};
      track();
    }
  }

  function addChildren(row) {
    const children=make('ul');
    const fold=make('button',null,'contents-fold');
    function update() {
      children.hidden=folded.has(row.target);
      fold.setAttribute('aria-expanded',String(!children.hidden));
      fold.setAttribute('aria-label',(children.hidden?'Expand ':'Collapse ')+row.label);
    }
    fold.onclick=()=>{
      if (children.hidden) folded.delete(row.target);
      else folded.add(row.target);
      update();
      track(true);
    };
    update();
    row.button.before(fold);
    row.item.append(children);
    return children;
  }

  function refresh() {
    const next=sections(transcript);
    if (rows.length && rows.length===next.length && next.every(({target,label,level},i)=>
      rows[i].target===target && rows[i].label===label && rows[i].level===level)) return;
    rows=next;
    active=jump=null;
    start=end=0;
    list.style.removeProperty('--span');
    const frag=document.createDocumentFragment();
    for (const [index,row] of rows.entries()) {
      row.index=index;
      const parent=row.parent;
      const group=parent ? (parent.children??=addChildren(parent)) : frag;
      const item=row.item=make('li');
      const button=row.button=make('button',row.label,'contents-link');
      button.dir='auto';
      button.onclick=()=>go(row);
      item.append(button);
      group.append(item);
    }
    if (!rows.length) frag.append(make('li','No headings in the displayed assistant reply.','muted'));
    list.replaceChildren(frag);
  }

  function schedule(rebuild=false) {
    if (panel.hidden) return;
    dirty ||= rebuild;
    frame ??= requestAnimationFrame(()=>{
      frame=null;
      if (dirty) refresh();
      dirty=false;
      track(resize);
      resize=false;
    });
  }
  // Preview snapshots are lazy and can change after interaction. Watch their
  // completion marker and representation switches only while the panel is open.
  const changes=new MutationObserver(()=>schedule(true));
  const sizes=new ResizeObserver(()=>{resize=true;schedule();});
  reader.addEventListener('scroll',()=>schedule());
  function show(open) {
    panel.hidden=!open;
    toggle.title=(open?'Hide':'Show')+' table of contents';
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-expanded',String(open));
    if (open) {
      changes.observe(transcript,{subtree:true,attributes:true,attributeFilter:['hidden','data-dil-ready']});
      sizes.observe(transcript);
      sizes.observe(reader);
      sizes.observe(list);
      schedule(true);
    } else {
      changes.disconnect();
      sizes.disconnect();
      cancelAnimationFrame(frame);
      frame=active=jump=null;
      rows=[];
      list.replaceChildren();
    }
  }
  toggle.onclick=()=>{
    show(panel.hidden);
    if (!overlay) store('contents-open',String(!panel.hidden));
  };
  document.getElementById('close-contents').onclick=()=>{toggle.click();toggle.focus();};
  document.addEventListener('pointerdown',event=>{
    if (overlay && !panel.hidden && !panel.contains(event.target) && !toggle.contains(event.target)) show(false);
  });
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !panel.hidden && (overlay || panel.contains(event.target))) {
      show(false);
      if (!overlay) store('contents-open','false');
      toggle.focus();
    }
  });
  // The adjustable tree, not just the window width, determines the space left.
  new ResizeObserver(()=>{
    const narrow=getComputedStyle(panel).position==='absolute';
    if (narrow===overlay) return;
    overlay=narrow;
    show(!overlay && load('contents-open')==='true');
  }).observe(reader.parentElement);
  return ()=>schedule(true);
}
