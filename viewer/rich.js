import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';

const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
// Recognize delimiters before Markdown eats backslashes. Code spans and fences
// are separate tokens, so examples in source code aren't typeset.
const parser = new Marked({
  renderer:{html:token=>escape(token.raw)},
  extensions:[{
    name:'math',level:'inline',
    start(src) {return src.search(/\\[\[(]|\$/);},
    tokenizer(src) {
      const match = /^(?:\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d))/.exec(src);
      if (match) return {type:'math',raw:match[0],text:match[1]??match[2]??match[3]??match[4],block:Boolean(match[1]||match[3])};
    },
    renderer(t) {return `<span class="${t.block?'math-block':'math-inline'}">${escape(t.text)}</span>`;}
  }]
});
const allowed = 'a b blockquote br code del div em h1 h2 h3 h4 h5 h6 hr i li ol p pre s span strong sub sup table tbody td th thead tr ul'.split(' ');
let diagramId=0;
async function diagram(pre,text) {
  const api = globalThis.mermaid;
  if (!api) return;
  if (!diagramId) api.initialize({startOnLoad:false,securityLevel:'strict',htmlLabels:false,theme:'neutral',suppressErrorRendering:true});
  const id='diagram-'+(++diagramId);
  // Conversation text cannot configure the renderer or register click actions.
  const definition=text.replace(/^---\s*\n[\s\S]*?\n---\s*\n/,'').replace(/%%\{[\s\S]*?\}%%/g,'');
  try {
    const {svg} = await api.render(id,definition);
    if (!pre.isConnected) return;
    const img = document.createElement('img');
    img.className='diagram';
    img.alt='Mermaid diagram';
    // SVG stays in an image context, never interactive transcript DOM.
    img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
    const details=document.createElement('details');
    const summary=document.createElement('summary');
    summary.textContent='Mermaid source';
    pre.replaceWith(img,details);
    details.append(summary,pre);
  } catch {
    const note=document.createElement('p');
    note.textContent='Could not render this diagram. Showing Mermaid source.';
    pre.before(note);
  }
}
export function renderText(text,copy) {
  const content=DOMPurify.sanitize(parser.parse(text),{RETURN_DOM_FRAGMENT:true,ALLOWED_TAGS:allowed,
    ALLOWED_ATTR:['class','href','start'],ALLOW_DATA_ATTR:false});
  for (const a of content.querySelectorAll('a')) {
    if (!/^https?:\/\//i.test(a.getAttribute('href')??'')) a.removeAttribute('href');
    else {a.rel='noopener noreferrer'; a.target='_blank';}
  }
  for (const math of content.querySelectorAll('.math-block,.math-inline')) {
    katex.render(math.textContent,math,{displayMode:math.classList.contains('math-block'),output:'mathml',throwOnError:false,trust:false,maxSize:20});
  }
  for (const pre of content.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const text = code.textContent;
    const button = document.createElement('button');
    button.textContent='Copy code';
    button.onclick=()=>copy(text);
    pre.prepend(button);
    if (code.classList.contains('language-mermaid')) diagram(pre,text);
  }
  return content;
}
