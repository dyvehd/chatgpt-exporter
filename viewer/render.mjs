import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { strToU8, zipSync } from 'fflate';
import { project } from './model.mjs';
import { hasArtifact } from './artifact.mjs';
import { buildDilFrame } from './dil/frame.mjs';

const css=readFileSync(new URL('./styles.css',import.meta.url),'utf8')+'\n'+
  readFileSync(new URL('./dil/dil.css',import.meta.url),'utf8');
const template=readFileSync(new URL('./template.html',import.meta.url),'utf8').replace('/*STYLES*/',()=>css);
const bundle = name => buildSync({
  entryPoints:[fileURLToPath(new URL(name,import.meta.url))],bundle:true,write:false,
  platform:'browser',target:'es2022',minify:true,charset:'utf8',legalComments:'inline'
}).outputFiles[0].text.replace(/<\/script/gi,'<\\/script');
let script, tokenizer, mermaid;
const payload=data=>JSON.stringify(data).replace(/</g,'\\u003c');
export function renderHTML(tree, asset, scope) {
  const view=project(tree);
  const blocks=[];
  for (const [id,file] of Object.entries(view.files)) if (file.available) {
    const row=asset(id);
    if (!row?.bytes?.length) {file.available=false;continue;}
    blocks.push('<script type="application/octet-stream" id="asset-'+id+'">'+Buffer.from(row.bytes).toString('base64')+'</script>');
  }
  script ??= bundle('./client.js');
  tokenizer ??= bundle('./tokens.js');
  const json=payload(view);
  if (/(?:```|~~~)\s*mermaid\b/i.test(json)) {
    mermaid ??= readFileSync(new URL(import.meta.resolve('mermaid/dist/mermaid.min.js')),'utf8').replace(/<\/script/gi,'<\\/script');
    blocks.push('<script>'+mermaid+'\n</script>');
  }
  const artifacts=hasArtifact(view);
  const frame=artifacts?'<script type="application/json" id="dil-frame">'+payload(buildDilFrame())+'</script>':'';
  const inline='<script type="application/json" id="turn-data">'+json+'</script>'+frame+blocks.join('')+
    '<script type="text/plain" id="tokenizer">'+tokenizer+'</script><script>'+script+'\n</script>';
  const csp=artifacts
    ? "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data: https://images.openai.com https://*.oaiusercontent.com; worker-src blob: data:; frame-src 'self' blob: data:; base-uri 'none'; form-action 'none'"
    : "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; worker-src blob:; base-uri 'none'; form-action 'none'";
  const library = scope ? `<a href="/?scope=${encodeURIComponent(scope)}&amp;chat=${encodeURIComponent(tree.rootConversationId)}">← Library</a>` : '';
  return template.replace('<!--CSP-->',csp).replace('<!--LIBRARY-->',library).replace('<!--EXPORT-->',()=>inline);
}
export function renderZIP(tree, asset) {
  const paths = { 'tree.json':strToU8(JSON.stringify(tree)+'\n') };
  for (const [id,info] of Object.entries(tree.attachments)) if (info.archivePath) {
    const row=asset(id);
    if (!row?.bytes?.length) throw Error('Indexed attachment bytes are missing');
    paths[info.archivePath]=[row.bytes,{level:0}];
  }
  paths['tree.html']=strToU8(renderHTML(tree,asset));
  return zipSync(paths,{level:5});
}
