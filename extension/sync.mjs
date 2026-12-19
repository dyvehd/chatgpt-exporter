const LIMIT=20, OVERLAP=4;
const DENIAL_LIMIT=3;
const stop=err=>[401,403,409,429,503].includes(err.status);
async function pairs(items,fn) {
  for(let i=0;i<items.length;i+=2) {
    const results=await Promise.allSettled(items.slice(i,i+2).map(fn));
    const failure=results.find(r=>r.status==='rejected');
    if(failure)throw failure.reason;
  }
}

export async function syncAccount({provider,post,reconcile=false,focus=false,attachments=true,progress=()=>{}}) {
  const {identity,current}=await provider({kind:'identity'});
  if(focus&&!current)throw Error('Open the conversation you want to export in the original ChatGPT tab.');
  const request=input=>provider({...input,expected:identity});
  const catalog=new Map(), pages=[];
  const scopes=['regular','tpp'].flatMap(origin=>[false,true].map(archived=>({origin,archived})));
  progress('Listing active and archived chats…');
  await pairs(scopes,async scope=>{
    let lastPage;
    for(let offset=0;;offset+=LIMIT-OVERLAP){
      const page={...scope,offset,limit:LIMIT};
      const {items,count}=await request({kind:'catalog',page,expand:false});
      const key=JSON.stringify(items.map(x=>x.id));
      if(count===LIMIT&&key===lastPage)throw Error('ChatGPT catalog stopped advancing; retry the sync.');
      lastPage=key;
      pages.push({page,ids:items.map(item=>item.id)});
      for(const item of items)if(!catalog.has(item.id))catalog.set(item.id,item);
      if(count<LIMIT)break;
    }
  });
  const plan=await post('catalog',{identity,items:[...catalog.values()],reconcile,focus:focus?current:null});
  const batch={scope:plan.scope,revision:plan.revision};
  const pending=new Set(plan.wanted), confirmed=new Set(), fileIds=new Set(plan.attachmentIds), failures=new Map();
  let changed=0;
  const save=async graph=>{
    if(confirmed.has(graph.id))return;
    const result=await post('graph',{...batch,graph});
    confirmed.add(graph.id);pending.delete(graph.id);failures.delete(graph.id);
    if(result.changed)changed++;
    for(const id of result.missingAssets)fileIds.add(id);
    progress('Verified '+confirmed.size+' / '+plan.wanted.length+' chats…');
  };
  const assignments=[];
  const assigned=new Set();
  for(const {page,ids} of pages){
    const wanted=ids.filter(id=>pending.has(id)&&!assigned.has(id));
    if(!wanted.length)continue;
    for(const id of wanted)assigned.add(id);
    assignments.push({page,wanted});
  }
  await pairs(assignments,async ({page,wanted})=>{
    try {
      const {items}=await request({kind:'catalog',page,wanted,expand:true});
      for(const graph of items){
        try {await save(graph);}
        catch(err){if(stop(err))throw err;failures.set(graph.id,err.message);}
      }
    } catch(err){if(stop(err))throw err;for(const id of wanted)if(!confirmed.has(id))failures.set(id,err.message);}
  });
  // A chat can move between offset pages, or the explicitly opened chat may not be listed.
  await pairs([...pending],async id=>{
    try {const {graph}=await request({kind:'conversation',id});await save(graph);}
    catch(err){if(stop(err))throw err;failures.set(id,err.message);}
  });
  await post('failures',{...batch,failures:[...failures].map(([id,error])=>({id,error}))});
  let downloaded=0, unavailable=0, denied=0, consecutive=0, paused=false;
  const images=attachments?await post('images',batch):[];
  for(const id of images){
    progress('Artifact images: '+(downloaded+unavailable)+' / '+images.length+' checked…');
    const {status}=await post('image',{...batch,id});
    if(status===200)downloaded++;else unavailable++;
    if(status===429 || status===503)throw Object.assign(Error(`Image downloads paused (${status}). Graphs were saved.`),{status});
  }
  const total=images.length+fileIds.size;
  if(attachments)for(const id of fileIds){
    progress('Files: '+(downloaded+unavailable)+' / '+total+' checked…');
    let file;
    try {
      ({file}=await request({kind:'file',id}));
    } catch(err) {
      // A session or workspace failure is not a denial for just this file.
      if(stop(err))throw err;
      consecutive=0;
      unavailable++;
      continue;
    }
    if(file.status!==403 && stop(file)) {
      throw Object.assign(Error(`ChatGPT stopped attachment requests (${file.status}). Graphs were saved.`),{status:file.status});
    }
    // Commit even the denial that pauses this batch. Unattempted files stay queued.
    await post('asset',{...batch,id,...file});
    if(file.status===200)downloaded++;else unavailable++;
    if(file.status===403) {
      denied++;
      if(++consecutive===DENIAL_LIMIT) {paused=true;break;}
    } else consecutive=0;
  }
  const remaining=paused?total-downloaded-unavailable:0;
  return {scope:plan.scope,listed:plan.listed,verified:confirmed.size,changed,failed:failures.size,downloaded,unavailable,
    denied,paused,remaining,consecutive,
    exportChat:focus&&confirmed.has(current)?current:null};
}
