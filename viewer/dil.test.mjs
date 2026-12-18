import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Script, createContext } from 'node:vm';
import { MessageChannel } from 'node:worker_threads';
import test from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { artifactOf, hasArtifact } from './artifact.mjs';
import { buildDilFrame, frameScript, workerSource } from './dil/frame.mjs';
import { renderHTML, renderZIP } from './render.mjs';
import { project } from './model.mjs';
import { applySvgAttributes } from './dil/renderer/components/svg.js';
import { safeImageUrl, safeWebUrl } from './dil/renderer/components/host.js';

function bootWorker() {
  const snapshots = [];
  const failures = [];
  const clientActions = [];
  const stateWaiters = [];
  const fakeSelf = { onmessage: null, postMessage() {}, close() {} };
  const context = createContext({
    self: fakeSelf, console, Promise, Map, Set, WeakMap, JSON, Math, Date, Object, Array, String, Number,
    Boolean, RegExp, Error, TypeError, RangeError, SyntaxError, Symbol, isNaN, isFinite, parseInt,
    parseFloat, setTimeout, clearTimeout, queueMicrotask, structuredClone
  });
  context.globalThis = context;
  new Script(workerSource, { filename: 'dil-worker.js' }).runInContext(context);
  const send = (data, ports = []) => fakeSelf.onmessage({ data, ports });
  const control = new MessageChannel();
  control.port1.start();
  send({ __dilWorker: true, kind: 'initializeControl', protocolVersion: 1 }, [control.port2]);
  const data = new MessageChannel();
  data.port1.onmessage = event => {
    const message = event.data;
    if (!message || message.__dilWorker !== true) return;
    if (message.kind === 'snapshot') snapshots.push(message);
    else if (message.kind === 'clientAction') clientActions.push(message);
    else if (message.kind === 'failure') failures.push(message);
    else if (message.kind === 'stateSnapshot') stateWaiters.splice(0).forEach(resolve => resolve(message.state));
  };
  data.port1.start();
  return {
    snapshots, failures, clientActions,
    createRunner(payload) {
      send({ __dilWorker: true, kind: 'createRunner', protocolVersion: 1, runnerId: 'test', ...payload }, [data.port2]);
    },
    trigger(fnId, args = []) {
      send({ __dilWorker: true, kind: 'trigger', fnId, args });
    },
    requestState() {
      return new Promise(resolve => { stateWaiters.push(resolve); send({ __dilWorker: true, kind: 'stateSnapshotRequest' }); });
    },
    close() {
      for (const port of [control.port1, control.port2, data.port1, data.port2]) {
        try { port.close(); } catch { /* already closed */ }
      }
    }
  };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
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
  const api = bootWorker();
  try {
    api.createRunner({ compiledDil: code, constants: {}, appData: {}, hosts: ['FileCite'], initialState: { count: 4 } });
    await tick();
    assert.equal(api.failures.length, 0);
    let tree = api.snapshots.at(-1)?.tree;
    assert.ok(tree, 'worker should emit an initial tree');
    assert.equal(findNode(tree, node => node.t === 'bold')[0].c[0].v, '4');
    assert.equal(findNode(tree, node => node.t === 'math')[0].p.value, 'x^2');
    const cite = findNode(tree, node => node.t === 'FileCite')[0];
    assert.equal(cite.p.ref_id, 'turn0file0');
    assert.equal(cite.p.__resolutionId, 'r1');

    const button = findNode(tree, node => node.t === 'button')[0];
    api.trigger(button.p.onClick.__dilFn, []);
    await tick();
    tree = api.snapshots.at(-1)?.tree;
    assert.equal(findNode(tree, node => node.t === 'bold')[0].c[0].v, '5');
    assert.deepEqual(api.clientActions.map(action => [action.action, action.payload]), [['copy', { text: '5' }]]);
    assert.deepEqual(await api.requestState(), { count: 5 });
  } finally {
    api.close();
  }
});

test('sandbox frame pins its script with CSP and forbids network access', () => {
  const html = buildDilFrame();
  const hash = createHash('sha256').update(frameScript, 'utf8').digest('base64');
  assert.ok(html.includes(`script-src 'sha256-${hash}' 'unsafe-eval'`));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('worker-src blob: data:'));
  assert.match(html, /frame-src 'none'/);
  assert.doesNotMatch(html, /connect-src|https?:\/\//);
  assert.doesNotThrow(() => new Script(frameScript));
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.equal(script, frameScript);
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
  assert.match(meta(artifactHTML), /'unsafe-eval'/);
  assert.match(meta(artifactHTML), /frame-src 'self' blob: data:/);
  assert.match(meta(artifactHTML), /https:\/\/images\.openai\.com/);
  assert.doesNotMatch(meta(plainHTML), /unsafe-eval|frame-src/);
  const embedded = artifactHTML.match(/<script type="application\/json" id="dil-frame">([\s\S]*?)<\/script>/);
  assert.ok(embedded);
  const frame = JSON.parse(embedded[1]);
  assert.match(frame, /artifact-worker-source/);
  assert.match(frame, /Content-Security-Policy/);
  assert.equal(plainHTML.includes('id="dil-frame"'), false);
  const zip = unzipSync(renderZIP(artifactTree, () => null));
  assert.equal(strFromU8(zip['tree.html']), artifactHTML);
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
  assert.equal(safeImageUrl('https://images.openai.com/static/a.png'), 'https://images.openai.com/static/a.png');
  assert.equal(safeImageUrl('https://files.oaiusercontent.com/a.png'), 'https://files.oaiusercontent.com/a.png');
  assert.equal(safeImageUrl('https://evil.example/a.png'), null);
  assert.equal(safeImageUrl('javascript:alert(1)'), null);
  assert.equal(safeWebUrl('https://example.test/page'), 'https://example.test/page');
  assert.equal(safeWebUrl('javascript:alert(1)'), null);
});
