import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes, X509Certificate } from 'node:crypto';
import { BlockList, isIPv4 } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { createStore } from './store.mjs';
import { createLanReader, createManager } from './http.mjs';

const data = process.env.CHATGPT_MANAGER_DIR ?? join(process.env.XDG_DATA_HOME ?? join(homedir(),'.local','share'),'chatgpt-tree-manager');
const port = Number(process.env.PORT ?? 4520);
process.umask(0o077);
mkdirSync(data,{recursive:true,mode:0o700});
function credential(name) {
  const file=join(data,name);
  try { writeFileSync(file,randomBytes(24).toString('base64url'),{flag:'wx',mode:0o600}); }
  catch(err){ if(err.code!=='EEXIST')throw err; }
  const value=readFileSync(file,'utf8').trim();
  if(value.length<24)throw Error('Invalid credential; remove '+file+' and restart');
  return value;
}
const token=credential('pairing-code');
const store=createStore(join(data,'manager.sqlite'));
const server=createManager(store,token);
server.listen(port,'127.0.0.1',()=>{
  console.log('ChatGPT tree manager → http://127.0.0.1:'+server.address().port);
  console.log('Extension pairing code file: '+join(data,'pairing-code'));
});
const listeners=[server];
function startReader(host,subnet,network) {
  const cert=readFileSync(join(data,network+'-cert.pem'));
  const certificate=new X509Certificate(cert);
  if(!certificate.checkIP(host))throw Error('Reader certificate does not cover '+host);
  const reader=createLanReader(store,{subnet,cert,key:readFileSync(join(data,network+'-key.pem')),password:credential('lan-password')});
  listeners.push(reader);
  reader.listen(port,host,()=>{
    console.log('Read-only manager → https://'+host+':'+reader.address().port);
    console.log('Certificate SHA-256: '+certificate.fingerprint256);
    console.log('Username: reader · Password file: '+join(data,'lan-password'));
  });
}
const host=process.env.LAN_HOST;
const peer=process.env.TAILSCALE_PEER;
if(host && peer)throw Error('Choose either LAN_HOST or TAILSCALE_PEER, not both');
if(peer) {
  const address=networkInterfaces().tailscale0?.find(i=>i.family==='IPv4')?.address;
  if(!address)throw Error('Connect Tailscale first: no IPv4 address on tailscale0');
  const tailnet=new BlockList();
  tailnet.addSubnet('100.64.0.0',10);
  if(!isIPv4(peer) || !tailnet.check(peer))throw Error('TAILSCALE_PEER must be the other device’s Tailscale IPv4 address');
  // A Tailscale interface is a /32. Allow the selected peer, not the entire tailnet.
  const allowed=new BlockList();
  allowed.addAddress(peer);
  allowed.addAddress(address);
  startReader(address,allowed,'tailscale');
} else if(host) {
  const iface=Object.values(networkInterfaces()).flat().find(i=>i.address===host && i.family==='IPv4' && !i.internal);
  if(!iface?.cidr || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host))
    throw Error('LAN_HOST must be an assigned private IPv4 address');
  const subnet=new BlockList();
  subnet.addSubnet(host,Number(iface.cidr.split('/')[1]));
  startReader(host,subnet,'lan');
}
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,async()=>{
  await Promise.all(listeners.map(listener=>new Promise(resolve=>listener.close(resolve))));
  store.close();
});
