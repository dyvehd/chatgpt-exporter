import { mount } from './renderer/index.js';

const live = new Set(), waiting = new Set(), tracked = new Map();
const states = new WeakMap();
const maxLive = 3;
let frameHTML, paused = document.hidden;

function drain() {
  while (!paused && waiting.size) {
    if (live.size === maxLive) {
      // A tall viewport can fit more than three artifacts. Keep finished DOM
      // snapshots interactive on demand instead of leaving later ones blank.
      const ready = [...live].find(item => item.canYield);
      if (!ready) return;
      ready.suspend();
    }
    const preview = waiting.values().next().value;
    waiting.delete(preview);
    preview.start();
  }
}
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const preview = tracked.get(entry.target);
    if (!preview || paused) continue;
    if (entry.isIntersecting) {
      if (!live.has(preview)) waiting.add(preview);
    } else preview.suspend();
  }
  drain();
});
function pause() {
  paused = true;
  observer.disconnect();
  for (const preview of tracked.values()) preview.suspend();
}
function resume() {
  if (!paused || document.hidden) return;
  paused = false;
  for (const container of tracked.keys()) observer.observe(container);
}
window.addEventListener('pagehide', pause);
window.addEventListener('pageshow', resume);
document.addEventListener('visibilitychange', () => document.hidden ? pause() : resume());

// Keep the last DOM snapshot while suspended so scrolling doesn't change the
// height of the transcript. Only live previews own a frame and worker.
export function createDilPreview({container, artifact, message, onError, onAction, imageUrl}) {
  frameHTML ??= JSON.parse(document.getElementById('dil-frame').textContent);
  const root = document.createElement('div');
  root.className = 'dil-root';
  const activate = document.createElement('button');
  activate.textContent = 'Activate preview';
  container.append(root, activate);
  let frame, port, view, timer, enabled = false, ticket = 0;
  const pending = [];
  const approvals = new Set();

  function suspend() {
    waiting.delete(preview);
    live.delete(preview);
    clearTimeout(timer);
    preview.canYield = false;
    approvals.clear();
    pending.length = 0;
    port?.postMessage({kind:'dispose'});
    port?.close();
    frame?.remove();
    port = frame = null;
    activate.hidden = Boolean(view);
  }
  function destroy() {
    setEnabled(false);
    view?.destroy();
    container.replaceChildren();
  }
  function fail(reason) {
    destroy();
    onError(reason);
  }
  function receive({data}) {
    if (this !== port) return;
    clearTimeout(timer);
    if (data.kind === 'idle') {
      suspend();
      drain();
      return;
    }
    if (data.kind !== 'snapshot') return fail(data.error || 'Invalid preview');
    try {
      if (view) view.update(data.tree);
      else view = mount(root, data.tree, {appData:artifact.appData, onEvent, imageUrl});
      states.set(message, data.state);
      if (approvals.delete(data.ticket) && data.action && enabled) onAction(data.action);
      if (data.ticket === ticket) {
        preview.canYield = true;
        drain();
      }
    } catch (error) { fail(error.message); }
  }
  function start() {
    live.add(preview);
    ticket = 0;
    activate.hidden = true;
    const sandbox = document.createElement('iframe');
    sandbox.hidden = true;
    sandbox.title = 'Artifact sandbox';
    sandbox.setAttribute('sandbox', 'allow-scripts');
    sandbox.referrerPolicy = 'no-referrer';
    sandbox.onload = () => {
      if (frame !== sandbox || port) return;
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = receive;
      const {code, constants, hosts, appData, initialState} = artifact;
      sandbox.contentWindow.postMessage({code, constants, hosts, appData, initialState, state:states.get(message)}, '*', [channel.port2]);
      for (const event of pending) port.postMessage(event);
      pending.length = 0;
    };
    sandbox.srcdoc = frameHTML;
    frame = sandbox;
    timer = setTimeout(() => fail('Artifact sandbox did not respond'), 9000);
    document.body.append(frame);
  }
  function wake() {
    if (paused || !enabled || frame) return;
    waiting.delete(preview);
    if (live.size === maxLive) live.values().next().value.suspend();
    start();
  }
  function onEvent(fnId, args, event) {
    if (paused || !enabled || !event.trusted) return;
    wake();
    preview.canYield = false;
    const input = {fnId, args, ticket:++ticket};
    if (['click','submit','keydown','change'].includes(event.type)) approvals.add(ticket);
    if (port) port.postMessage(input);
    else if (pending.length < 32) pending.push(input);
    else fail('Too many pending events');
  }
  function setEnabled(value) {
    if (value === enabled) return;
    enabled = value;
    if (enabled) {
      tracked.set(container, preview);
      if (!paused) observer.observe(container);
    } else {
      tracked.delete(container);
      observer.unobserve(container);
      suspend();
      queueMicrotask(drain);
    }
  }
  const preview = {start, suspend, destroy, setEnabled};
  activate.onclick = wake;
  return preview;
}
