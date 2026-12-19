import { ancestorPath } from '../server/store.mjs';
import { seconds, visible } from '../messages.mjs';

function promptLabel(message) {
  const parts = message.content.parts;
  const raw = Array.isArray(parts) && parts.find(p=>typeof p==='string' && p.trim());
  return raw ? raw.trim().split('\n',1)[0].replace(/\s+/g,' ').slice(0,180) : 'Attachment-only prompt';
}

export function project(tree) {
  const turns = new Map(), routes = [], chats = {}, byRef = new Map();
  const files = Object.fromEntries(Object.entries(tree.attachments).map(([id,a]) => {
    for (const r of a.references) {
      const key = r.conversation+'/'+r.messageId;
      if (!byRef.has(key)) byRef.set(key,new Set());
      byRef.get(key).add(id);
    }
    return [id,{ name:a.originalNames[0]||id, type:a.mimeType, available:a.availability==='included',
      imageSource:id.startsWith('image-') ? a.pointers[0] : undefined }];
  }));
  const routeByChat = new Map();
  const addMark = (id,mark) => {
    const marks = turns.get(id)?.marks;
    if (marks && !marks.some(m=>m.label===mark.label)) marks.push(mark);
  };
  for (const c of Object.values(tree.conversations)) {
    const mapping = c.mapping;
    const nodes = Object.fromEntries(Object.entries(mapping).map(([id,n])=>[id,{
      message:n.message, visible:Boolean(visible(n.message)), files:[...(byRef.get(c.id+'/'+id)??[])]
    }]));
    chats[c.id] = {nodes,title:c.title};
    const leafIds = [c.currentNodeId,...Object.keys(mapping).filter(id=>id!==c.currentNodeId&&!mapping[id].children.length)];
    const sameChat = [];
    for (const [index,leaf] of leafIds.entries()) {
      const path = ancestorPath(mapping,leaf), segments = [];
      let prompt=null, messages=[];
      for (const id of path) {
        const n = nodes[id];
        if (!n.message) continue;
        if (n.message.author?.role==='user' && n.visible) {
          if (prompt) { segments.push({prompt,messages}); messages=[]; }
          prompt=id;
        }
        messages.push(id);
      }
      if (prompt || messages.length) segments.push({prompt,messages});
      if (!segments.length) segments.push({prompt:null,messages:[]});
      let parent=null;
      const steps=segments.map(({prompt,messages})=>{
        const reply=messages.findLast(id=>nodes[id].visible && nodes[id].message.author?.role==='assistant');
        let id=(prompt??'trace')+':'+(reply??prompt??messages.at(-1)??c.id);
        // If a provider ever reuses IDs under different ancestry, keep separate turns.
        if (turns.has(id)&&turns.get(id).parent!==parent) id=c.id+':'+leaf+':'+id;
        if (!turns.has(id)) {
          const m=nodes[prompt]?.message;
          const label=prompt?promptLabel(m):'Records before a user turn';
          turns.set(id,{ id,parent,label,stamp:seconds(m?.create_time??nodes[messages[0]]?.message.create_time),marks:[] });
        }
        parent=id;
        return {turn:id,messages};
      });
      // A branched chat may retain exactly the same leaf ID as its source.
      const route={ id:c.id+':'+leaf, chat:c.id, label:c.title+' · '+c.id.slice(0,8)+
        (leafIds.length>1?' · '+(index===0?'Current':'Version '+index):''), steps };
      sameChat.push({route,path}); routes.push(route);
    }
    routeByChat.set(c.id,sameChat);
    for (const n of Object.values(mapping)) {
      if (n.children.length<2) continue;
      for (const [index,choice] of n.children.entries()) for (const {route,path} of sameChat) {
        if (!path.includes(choice)) continue;
        const step=route.steps.find(s=>s.messages.includes(choice));
        if (step) addMark(step.turn,{kind:'version',label:'Version '+(index+1)});
      }
    }
  }
  for (const edge of tree.detachedBranches) for (const {route} of routeByChat.get(edge.childConversationId)??[]) {
    const pos=route.steps.findIndex(s=>s.messages.includes(edge.forkMessageId));
    const markAt=pos>=0?route.steps[pos+1]??route.steps[pos]:route.steps[0];
    addMark(markAt.turn,{kind:'chat',label:'New chat · '+route.chat.slice(0,8)});
  }
  return { turns:[...turns.values()],routes,chats,files,root:tree.rootConversationId };
}
