import { pageRequest } from './provider.mjs';
import { syncAccount } from './sync.mjs';

const $=id=>document.getElementById(id);
const tabId=Number(new URLSearchParams(location.search).get('tab'));
const fallback='http://127.0.0.1:4520';
const status=message=>{$('status').textContent=message;};
const actions=['sync','reconcile','export'];
const error=(message,statusCode)=>Object.assign(new Error(message),{status:statusCode});
let active=false;
const saved=await chrome.storage.local.get(['address','token']);
$('address').value=saved.address??fallback;
$('manager').href=$('address').value;
if(saved.token)$('token').value=saved.token;
function settings(){
  const url=new URL($('address').value);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/'||url.search||url.hash){
    throw Error('Use a loopback address such as '+fallback+'.');
  }
  const token=$('token').value.trim();
  if(!token)throw Error('Enter the local manager pairing code.');
  return {address:url.origin,token};
}
$('pair').addEventListener('submit',async e=>{
  e.preventDefault();
  try {const config=settings();await chrome.storage.local.set(config);$('manager').href=config.address;status('Pairing saved.');}
  catch(err){status(err.message);}
});
async function provider(input){
  if(!Number.isInteger(tabId)||tabId<=0)throw Error('Open the extension from a signed-in ChatGPT tab.');
  let reply;
  try { const [entry]=await chrome.scripting.executeScript({target:{tabId},world:'MAIN',func:pageRequest,args:[input]});reply=entry?.result; }
  catch { throw Error('Cannot access the original tab. Click the extension again from the signed-in ChatGPT tab.'); }
  if(!reply||reply.error)throw error(reply?.error??'The ChatGPT tab did not respond.',reply?.status);
  return reply;
}
async function run(mode){
  if(active)return;
  active=true;
  for(const id of actions)$(id).disabled=true;
  $('saved-export').hidden=true;
  if($('saved-export').href.startsWith('blob:')) URL.revokeObjectURL($('saved-export').href);
  $('saved-export').removeAttribute('href');
  try {
    const {address,token}=settings();
    const post=async(path,data)=>{
      let res;
      try{res=await fetch(address+'/api/sync/'+path,{method:'POST',headers:{Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data)});}
      catch{throw error('Could not connect to the local manager at '+address+'.',503);}
      if(path==='export'&&res.ok)return res.blob();
      const reply=await res.json().catch(()=>({}));if(!res.ok)throw error(reply.error??'Manager error ('+res.status+')',res.status);
      return reply;
    };
    const result=await syncAccount({provider,post,reconcile:mode==='reconcile',focus:mode==='export',attachments:$('files').checked,progress:status});
    $('manager').href=address;
    status(result.listed+' listed · '+result.verified+' verified · '+result.changed+' updated · '+result.failed+
      ' failed · '+result.downloaded+' files saved'+(result.unavailable?' · '+result.unavailable+' files unavailable':'')+
      (result.denied?` (${result.denied} forbidden, HTTP 403). See file issues in the manager.`:'')+
      (result.paused?` Attachment checks paused after ${result.consecutive} consecutive denials. ${result.remaining} left unchecked. Saved chats and files were kept.`:''));
    if(result.exportChat){
      const archive=await post('export',{scope:result.scope,id:result.exportChat});
      const link=$('saved-export');link.href=URL.createObjectURL(archive);
      link.download='chatgpt-'+result.exportChat+'-tree.zip';link.hidden=false;
    }
  } catch(err){status(err.message);}
  finally{active=false;for(const id of actions)$(id).disabled=false;}
}
for(const id of actions)$(id).onclick=()=>run(id);
