import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { problem } from './store.mjs';
import { renderHTML, renderZIP } from '../viewer/render.mjs';

const staticFiles = new Map(Object.entries({
  '/':'index.html', '/app.js':'app.js', '/styles.css':'styles.css'
}).map(([url,name])=>[url,readFileSync(new URL('../manager/'+name,import.meta.url))]));
const types = { '/':'text/html; charset=utf-8','/app.js':'text/javascript; charset=utf-8','/styles.css':'text/css; charset=utf-8' };
const sendJSON=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
async function body(req) {
  if (req.headers['content-type']?.split(';')[0]!=='application/json') throw problem(415,'Expected application/json');
  const limit=48*1024*1024;
  if (Number(req.headers['content-length'])>limit) throw problem(413,'Payload too large');
  const chunks=[];let n=0;
  for await (const chunk of req) { if ((n+=chunk.length)>limit) throw problem(413,'Payload too large'); chunks.push(chunk); }
  try { const data=JSON.parse(Buffer.concat(chunks,n));if(!data||typeof data!=='object'||Array.isArray(data))throw Error(); return data; }
  catch { throw problem(400,'Invalid JSON payload'); }
}
function sendZIP(res,store,scope,id) {
  const zip=renderZIP(store.tree(scope,id),file=>store.asset(scope,file));
  res.writeHead(200,{'content-type':'application/zip','content-disposition':'attachment; filename="chatgpt-'+id+'-tree.zip"'});
  res.end(zip);
}

export function createManager(store,token) {
  const expected=Buffer.from('Bearer '+token);
  return http.createServer(async(req,res)=>{
    res.setHeader('cache-control','no-store');res.setHeader('x-content-type-options','nosniff');
    res.setHeader('referrer-policy','no-referrer');res.setHeader('cross-origin-resource-policy','same-origin');
    res.setHeader('x-frame-options','DENY');
    try {
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host??'')) throw problem(403,'Manager only accepts loopback hosts');
      const local='http://'+req.headers.host;
      const url=new URL(req.url,local);
      if(url.origin!==local)throw problem(403,'Forbidden request target');
      const extension=/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin??'');
      if(url.pathname.startsWith('/api/sync/')) {
        if(req.headers.origin&&!extension)throw problem(403,'Only the paired browser extension can sync');
        if(extension){res.setHeader('access-control-allow-origin',req.headers.origin);res.setHeader('vary','Origin');}
        if(req.method==='OPTIONS'&&extension){res.writeHead(204,{'access-control-allow-methods':'POST','access-control-allow-headers':'authorization, content-type'});return res.end();}
        if(req.method!=='POST') throw problem(405,'Sync requires POST');
        const sent=Buffer.from(req.headers.authorization??'');
        if(sent.length!==expected.length||!timingSafeEqual(sent,expected))throw problem(401,'Invalid manager pairing code');
        if(url.pathname==='/api/sync/export') {
          const {scope,id}=await body(req);
          return sendZIP(res,store,scope,id);
        }
        const handler={ '/api/sync/catalog':store.catalog,'/api/sync/graph':store.saveGraph,
          '/api/sync/images':store.pendingImages,'/api/sync/image':store.cacheImage,
          '/api/sync/asset':store.saveAsset,'/api/sync/failures':store.recordFailures }[url.pathname];
        if(!handler)throw problem(404,'Unknown sync endpoint');
        return sendJSON(res,200,await handler(await body(req))??{ok:true});
      }
      const openingDashboard=url.pathname==='/'&&req.headers['sec-fetch-mode']==='navigate';
      if(!openingDashboard&&(req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin&&req.headers.origin!==local)))throw problem(403,'Cross-site access denied');
      if(req.method!=='GET')throw problem(405,'Method not allowed');
      const parts=url.pathname.split('/').slice(1).map(decodeURIComponent);
      if(url.pathname==='/api/scopes') return sendJSON(res,200,store.scopes());
      if(url.pathname==='/api/search') {
        const query=url.searchParams.get('q')??'';
        const offset=Number(url.searchParams.get('offset')??0);
        if(query.length>512 || !Number.isSafeInteger(offset) || offset<0) throw problem(400,'Invalid search query or offset');
        return sendJSON(res,200,store.search({
          query,offset,scope:url.searchParams.get('scope')||null,archived:url.searchParams.get('archived')==='1',
          order:url.searchParams.get('order')??'relevance'
        }));
      }
      if(parts[0]==='api'&&parts[1]==='chats'&&parts.length===3) return sendJSON(res,200,store.chats(parts[2]));
      if(parts[0]==='view'&&parts.length===3) {
        const [,scope,id]=parts;
        const html=renderHTML(store.tree(scope,id),file=>store.asset(scope,file),scope);
        res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(html);
      }
      if(parts[0]==='export'&&parts.length===3) return sendZIP(res,store,parts[1],parts[2]);
      const content=staticFiles.get(url.pathname);
      if(!content)throw problem(404,'Not found');
      res.writeHead(200,{'content-type':types[url.pathname], 'content-security-policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"});
      res.end(content);
    } catch(err) {
      if(res.headersSent) return res.destroy();
      if(err instanceof URIError) return sendJSON(res,400,{error:'Invalid URL'});
      if(!err.status)console.error(err.name,err.code??'');
      sendJSON(res,err.status??500,{error:err.status?err.message:'Manager request failed'});
    }
  });
}
