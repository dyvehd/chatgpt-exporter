// Serialized by chrome.scripting. Access tokens never leave this function's page context.
export async function pageRequest(input) {
  if(location.origin!=='https://chatgpt.com')return {error:'Switch to the original signed-in ChatGPT tab and reopen the extension.'};
  try {
    const session=await fetch('/api/auth/session',{credentials:'same-origin',cache:'no-store'});
    if(!session.ok)return {error:'Could not read the ChatGPT session.',status:session.status};
    const {user,account,accessToken}=await session.json();
    if(!user?.id||!account?.id||!accessToken)return {error:'Sign into the ChatGPT workspace first.'};
    const identity={account:user.id,workspace:account.id,email:user.email??'',label:account.name??account.structure??''};
    if(input.expected&&(identity.account!==input.expected.account||identity.workspace!==input.expected.workspace)){
      return {error:'The ChatGPT account or workspace changed. Start a new sync.',status:409};
    }
    if(input.kind==='identity')return {identity,current:/^\/c\/([\w-]+)\/?$/.exec(location.pathname)?.[1]??null};
    const headers={Authorization:'Bearer '+accessToken,'ChatGPT-Account-ID':identity.workspace};
    const get=path=>fetch(path,{headers,credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(45_000)});
    if(input.kind==='catalog') {
      const {page,expand,wanted}=input;
      const q=new URLSearchParams({[page.origin==='tpp'?'conversation_origin':'exclude_conversation_origin']:'tpp',
        expand:String(expand),hide_snorlax:'false',is_archived:String(page.archived),limit:String(page.limit),order:'updated',offset:String(page.offset)});
      const r=await get('/backend-api/conversations?'+q);
      if(!r.ok)return {error:'ChatGPT catalog request failed.',status:r.status};
      const json=await r.json();
      if(!Array.isArray(json.items))return {error:'ChatGPT returned an unfamiliar catalog format.',status:422};
      const ids=expand?new Set(wanted):null;
      return {count:json.items.length,items:json.items.filter(x=>!ids||ids.has(x.id)).map(x=>({id:x.id,title:x.title,
        create_time:x.create_time,update_time:x.update_time,latest_assistant_turn_created_at:x.latest_assistant_turn_created_at,
        current_node:x.current_node,is_archived:x.is_archived,...(expand?{mapping:x.mapping,coverage:'expanded-catalog'}:{})}))};
    }
    if(input.kind==='conversation') {
      const r=await get('/backend-api/conversation/'+encodeURIComponent(input.id));
      if(!r.ok)return {error:'ChatGPT conversation request failed.',status:r.status};
      const x=await r.json();
      if(x.conversation_id!==input.id)return {error:'ChatGPT returned a different conversation.',status:422};
      return {graph:{id:x.conversation_id,title:x.title,create_time:x.create_time,update_time:x.update_time,
        current_node:x.current_node,mapping:x.mapping,coverage:'conversation'}};
    }
    if(input.kind==='file') {
      const first=await get('/backend-api/files/download/'+encodeURIComponent(input.id)+'?download_intent=false&inline=true');
      if(!first.ok)return {file:{status:first.status,stage:'lookup'}};
      const url=(await first.json()).download_url;
      if(!url)return {file:{status:422,stage:'validation'}};
      const signed=new URL(url,location.origin);
      const same=signed.origin===location.origin&&signed.pathname==='/backend-api/estuary/content';
      const cdn=signed.protocol==='https:'&&(signed.hostname==='files.oaiusercontent.com'||signed.hostname.endsWith('.oaiusercontent.com'));
      if(!same&&!cdn)return {file:{status:422,stage:'validation'}};
      const response=await fetch(signed,{credentials:same?'same-origin':'omit',signal:AbortSignal.timeout(45_000)});
      if(!response.ok)return {file:{status:response.status,stage:'download'}};
      const reader=response.body?.getReader();
      if(!reader)return {file:{status:422,stage:'validation'}};
      const chunks=[];let size=0;
      while(true){const {value,done}=await reader.read();if(done)break;if((size+=value.length)>16*1024*1024){await reader.cancel();return {file:{status:413,stage:'size-limit'}};}chunks.push(value);}
      if(!size)return {file:{status:422,stage:'validation'}};
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      let base64;
      if(bytes.toBase64)base64=bytes.toBase64();
      else {let text='';for(let i=0;i<bytes.length;i+=32768)text+=String.fromCharCode(...bytes.subarray(i,i+32768));base64=btoa(text);}
      return {file:{status:200,mime:response.headers.get('content-type')?.split(';')[0],base64}};
    }
    return {error:'Unknown ChatGPT operation.'};
  } catch(err) {
    return {error:err.name==='TimeoutError'?'ChatGPT request timed out.':'Could not read ChatGPT data in this tab.'};
  }
}
