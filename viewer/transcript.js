import { seconds } from '../messages.mjs';

// Use the original Markdown, not text scraped from rendered messages.
export function source(node) {
  const content = node.message.content;
  if (!node.visible) return JSON.stringify(node.message,null,2);
  return Array.isArray(content.parts) ? content.parts.filter(p=>typeof p==='string').join('\n\n') : '';
}

export function readable(node) {
  const refs = node.message.metadata?.content_references;
  const fallback = node.message.author?.role==='assistant' && node.message.metadata?.model_dil_v2?.fallbackMarkdown;
  const text = (typeof fallback==='string' && fallback.trim()) || source(node);
  if (!Array.isArray(refs) || !text.includes('\ue200')) return text;
  const byMarker = new Map(refs.map(r=>[r.matched_text,r]));
  return text.replace(/\ue200[^\ue201]*\ue201/g,marker=>{
    const ref = byMarker.get(marker);
    if (!ref) return marker;
    const items = ref.items ?? [ref];
    if (!Array.isArray(items)) return ref.alt || marker;
    return items.map(item=>{
      const url = item.url ?? item.cloud_doc_url;
      const label = item.title || item.name || item.alt || ref.alt || 'Source';
      return typeof url==='string' && /^https?:\/\//.test(url)
        ? `[${String(label).replace(/[\[\]]/g,'')}](${url.replaceAll(')','%29')})` : label;
    }).join(', ');
  });
}

function nested(text,level) {
  let fence;
  return text.replace(/^( {0,3})(`{3,}|~{3,}|#{1,6}(?=\s))(.*)$/gm,(line,indent,mark,tail)=>{
    if (fence) {
      if (mark[0]===fence[0] && mark.length>=fence.length && !tail.trim()) fence=null;
    } else if (mark[0]==='#') return indent+'#'.repeat(Math.min(6,level+mark.length))+tail;
    else fence=mark;
    return line;
  });
}
const fill = (pattern,vars) => pattern.replace(/\{(\w+)\}/g,(literal,k)=>Object.hasOwn(vars,k)?vars[k]:literal).trim();
export function markdown(data,groups,options) {
  const out = [];
  const title = fill(options.title,{title:data.chats[data.root].title});
  if (title) out.push('# '+title);
  const level = Number(options.level);
  const between = options.separator.trim() ? '\n\n'+options.separator.trim()+'\n\n' : '\n\n';
  let previous;
  const linked = new Set();
  for (const {route,step,index} of groups) {
    const chat = data.chats[route.chat];
    const rows = [];
    for (const id of step.messages) {
      const node = chat.nodes[id];
      const files = options.files ? node.files.filter(file=>node.visible || (data.files[file].available && !linked.has(file))) : [];
      const filesOnly = !node.visible && !options.raw;
      if (filesOnly && !files.length) continue;
      const m = node.message, role = m.author?.role || 'record';
      const name = role==='user'?options.user:role==='assistant'?options.assistant:role;
      const stamp = seconds(m.create_time);
      const time = stamp==null?'':new Date(stamp*1000).toISOString();
      const label = fill(options.header,{name,role,time,n:index+1,id,chat:chat.title});
      const parts = [];
      if (label && !filesOnly) parts.push((level?'#'.repeat(level)+' ':'')+label);
      const original = options.original && node.visible && role==='assistant' && m.metadata?.model_dil_v2;
      let body = filesOnly ? '' : node.visible && !original ? readable(node) : source(node);
      if (!node.visible && !filesOnly) {
        const fence = '`'.repeat(Math.max(3,...Array.from(body.matchAll(/`+/g),r=>r[0].length+1)));
        body = fence+'json\n'+body+'\n'+fence;
      } else if (options.nest && label && level) body=nested(body,level);
      if (body) parts.push(body);
      for (const fileId of files) {
        linked.add(fileId);
        const f = data.files[fileId];
        const label = f.name.replace(/([\\\[\]])/g,'\\$1');
        parts.push(f.available?`[${label}](attachments/${fileId})`:`${label} (unavailable)`);
      }
      if (parts.length) rows.push(parts.join('\n\n'));
    }
    if (!rows.length) continue;
    if (options.branches && route!==previous?.route) out.push('> Path: '+route.label);
    if (options.gaps && route===previous?.route && index>previous.index+1) out.push(`_… ${index-previous.index-1} skipped …_`);
    out.push(rows.join(between));
    previous = {route,index};
  }
  return out.join(between)+(out.length?'\n':'');
}
