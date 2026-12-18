import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createStore } from './store.mjs';
import { createManager } from './http.mjs';

const data = process.env.CHATGPT_MANAGER_DIR ?? join(process.env.XDG_DATA_HOME ?? join(homedir(),'.local','share'),'chatgpt-tree-manager');
const port = Number(process.env.PORT ?? 4520);
process.umask(0o077);
mkdirSync(data,{recursive:true,mode:0o700});
const tokenFile=join(data,'pairing-code');
try { writeFileSync(tokenFile,randomBytes(24).toString('base64url'),{flag:'wx',mode:0o600}); }
catch(err){ if(err.code!=='EEXIST')throw err; }
const token=readFileSync(tokenFile,'utf8').trim();
if(token.length<24)throw Error('Pairing code is invalid; remove the pairing-code file and restart');
const store=createStore(join(data,'manager.sqlite'));
const server=createManager(store,token);
server.listen(port,'127.0.0.1',()=>{
  console.log('ChatGPT tree manager → http://127.0.0.1:'+server.address().port);
  console.log('Extension pairing code file: '+tokenFile);
});
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close(()=>store.close()));
