import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Script, createContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { artifactOf, hasArtifact } from './artifact.mjs';
import { buildDilFrame } from './dil/frame.mjs';
import { renderHTML, renderZIP } from './render.mjs';
import { project } from './model.mjs';
import { applySvgAttributes } from './dil/renderer/components/svg.js';
import { safeImageUrl, safeWebUrl } from './dil/renderer/components/host.js';

// Exercise the worker synchronously, then drain microtasks to detect a second
// render scheduled by a setter inside an already-rendering event handler.
function bootWorker(code) {
  const snapshots = [];
  const self = { postMessage:wire=>snapshots.push(JSON.parse(wire)), close() {} };
  const context = createContext({self, queueMicrotask, setInterval() {}});
  const source = readFileSync(new URL('./dil/worker.js',import.meta.url),'utf8');
  new Script(`${source}\nfunction compiled(DIL,__dil,GenUI,FileCite) { 'use strict';\n${code}\n}`).runInContext(context);
  const send = data=>self.onmessage({data});
  send({ticket:0,hosts:['FileCite'],initialState:{count:4}});
  return {snapshots,send};
}
function findNode(node, predicate, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) { node.forEach(item => findNode(item, predicate, out)); return out; }
  if (predicate(node)) out.push(node);
  (node.c || []).forEach(child => findNode(child, predicate, out));
  return out;
}

test('sandbox worker runs compiled DIL, seeds keyed state, resolves host tags and handles events', async () => {
  const code = `DIL.render(__dil.jsx(()=>{
    const [n,setN]=DIL.useState(0,{key:'count'});
    return __dil.jsx('box',{gap:2},
      __dil.jsx('button',{onClick:()=>{setN(n+1);GenUI.copy(n+1)}},__dil.jsx('bold',null,n)),
      __dil.jsx('math',{value:'x^2'}),
      __dil.jsx(FileCite,{ref_id:'turn0file0',__resolutionId:'r1'})
    );
  }));`;
  const {snapshots,send} = bootWorker(code);
  const tree = snapshots[0].tree;
  assert.equal(findNode(tree, node => node.t === 'bold')[0].c[0].v, '4');
  assert.equal(findNode(tree, node => node.t === 'math')[0].p.value, 'x^2');
  const cite = findNode(tree, node => node.t === 'FileCite')[0];
  assert.equal(cite.p.ref_id, 'turn0file0');
  assert.equal(cite.p.__resolutionId, 'r1');
  const button = findNode(tree, node => node.t === 'button')[0];
  send({ticket:1,fnId:button.p.onClick.__dilFn,args:[]});
  await Promise.resolve();
  assert.equal(snapshots.length,2);
  assert.equal(findNode(snapshots[1].tree, node => node.t === 'bold')[0].c[0].v, '5');
  assert.deepEqual(snapshots[1].action,{name:'copy',value:'5'});
  assert.deepEqual(snapshots[1].state,[['k:count',5]]);
});

test('sandbox frame pins its script with CSP and forbids network access', () => {
  const html = buildDilFrame();
  const frameScript = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = createHash('sha256').update(frameScript, 'utf8').digest('base64');
  assert.ok(html.includes(`script-src 'sha256-${hash}'`));
  assert.doesNotMatch(html,/unsafe-eval/);
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('worker-src blob:'));
  assert.match(html, /frame-src 'none'/);
  assert.doesNotMatch(html, /connect-src|https?:\/\//);
  assert.doesNotThrow(() => new Script(frameScript));
  assert.ok(html.includes('artifact-worker-source'));
  const template = html.match(/<template id="artifact-worker-source">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(template && !template.includes('<script'), 'worker source must stay escaped inside its template');
});

test('artifact extraction exposes only assistant DIL payloads and normalizes hosts and seeded state', () => {
  const metadata = {
    model_dil_v2: {
      code: 'DIL.render(null);', constants: { a: 1 }, requiredComponents: ['FileCite', 'bad-name', 'FileCite'],
      fallbackMarkdown: '# Fallback\n\nText',
      appData: { opGenui: { componentResults: {
        a: { componentName: 'Link' }, b: { componentName: 'not valid' }
      } } }
    },
    view_state: { root: { count: 2 } }
  };
  const assistant = { message: { author: { role: 'assistant' }, metadata } };
  const payload = artifactOf(assistant);
  assert.equal(payload.code, 'DIL.render(null);');
  assert.deepEqual(payload.hosts, ['FileCite', 'Link']);
  assert.deepEqual(payload.initialState, { count: 2 });
  assert.equal(payload.fallbackMarkdown, '# Fallback\n\nText');
  assert.equal(artifactOf({ message: { author: { role: 'user' }, metadata } }), null);
  assert.equal(artifactOf({ message: { author: { role: 'assistant' }, metadata: { model_dil_v2: { code: '  ' } } } }), null);
});

function previewTree(metadata) {
  const node = (id, parent, children, role, text, meta) => ({
    id, parent, children,
    message: role ? { id, author: { role }, content: { content_type: 'text', parts: [text] }, metadata: meta || {} } : null
  });
  return {
    format: 'chatgpt-conversation-tree', schemaVersion: 1, rootConversationId: 'chat', coverage: {},
    conversations: {
      chat: {
        id: 'chat', title: 'Artifact chat', current_node: 'answer',
        mapping: {
          root: node('root', null, ['question']),
          question: node('question', 'root', ['answer'], 'user', 'Question'),
          answer: node('answer', 'question', [], 'assistant', '# Fallback\n\nText', metadata)
        }
      }
    },
    detachedBranches: [], attachments: {}
  };
}

test('rendered pages and ZIPs include the sandbox frame only for artifact chats', () => {
  const artifactTree = previewTree({
    model_dil_v2: {
      code: 'DIL.render(null);', constants: {}, requiredComponents: [], appData: {},
      fallbackMarkdown: '# Fallback\n\nText'
    },
    view_state: { root: { count: 2 } }
  });
  const plainTree = previewTree({});
  const artifactView = project(artifactTree), plainView = project(plainTree);
  assert.equal(hasArtifact(artifactView), true);
  assert.equal(hasArtifact(plainView), false);
  const artifactHTML = renderHTML(artifactTree, () => null, null);
  const plainHTML = renderHTML(plainTree, () => null, null);
  const meta = html => html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.doesNotMatch(meta(artifactHTML), /unsafe-eval|https?:/);
  assert.match(meta(artifactHTML), /frame-src 'self'/);
  const license=readFileSync(new URL('./dil/LICENSE',import.meta.url),'utf8');
  assert.ok(artifactHTML.includes(license));
  const iconsLicense=readFileSync(new URL('../../LICENSE',import.meta.resolve('lucide')),'utf8');
  assert.ok(artifactHTML.includes(iconsLicense));
  assert.doesNotMatch(meta(plainHTML), /unsafe-eval|frame-src/);
  const embedded = artifactHTML.match(/<script type="application\/json" id="dil-frame">([\s\S]*?)<\/script>/);
  assert.ok(embedded);
  const frame = JSON.parse(embedded[1]);
  assert.match(frame, /artifact-worker-source/);
  assert.match(frame, /Content-Security-Policy/);
  assert.equal(plainHTML.includes('id="dil-frame"'), false);
  const zip = unzipSync(renderZIP(artifactTree, () => null));
  assert.equal(strFromU8(zip['tree.html']), artifactHTML);
  const notices=strFromU8(zip['dil-LICENSE.txt']);
  assert.ok(notices.includes(license));
  assert.ok(notices.includes(iconsLicense));
});

test('SVG attributes and host image/link URLs reject active content', () => {
  const fake = {
    attrs: {}, style: {},
    setAttribute(key, value) { this.attrs[key] = value; },
    removeAttribute(key) { delete this.attrs[key]; }
  };
  applySvgAttributes(fake, {
    viewBox: '0 0 10 10', strokeWidth: 2, markerWidth: 6, textAnchor: 'middle',
    onClick: 'alert(1)', onclick: 'alert(1)', href: 'javascript:alert(1)', fill: 'red'
  });
  assert.deepEqual(fake.attrs, { viewBox: '0 0 10 10', 'stroke-width': '2', markerWidth: '6', 'text-anchor': 'middle', fill: 'red' });
  assert.equal(fake.style.cursor, 'pointer');
  assert.equal(safeImageUrl('https://images.openai.com/static/a.png'), null);
  assert.equal(safeImageUrl('https://files.oaiusercontent.com/a.png'), null);
  assert.equal(safeImageUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(safeImageUrl('https://evil.example/a.png'), null);
  assert.equal(safeImageUrl('javascript:alert(1)'), null);
  assert.equal(safeWebUrl('https://example.test/page'), 'https://example.test/page');
  assert.equal(safeWebUrl('javascript:alert(1)'), null);
});
