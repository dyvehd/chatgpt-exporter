import { mount } from './renderer/index.js';

const PROTOCOL = 1;
let frameHTML;

function getFrameHTML() {
  if (frameHTML !== undefined) return frameHTML;
  const node = document.getElementById('dil-frame');
  frameHTML = null;
  if (!node) return null;
  try { frameHTML = JSON.parse(node.textContent); } catch { frameHTML = null; }
  return frameHTML;
}

function countNodes(tree) {
  let count = 0;
  const stack = [tree];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) { for (const item of node) stack.push(item); continue; }
    if (++count > 10000) return count;
    if (Array.isArray(node.c)) for (const child of node.c) stack.push(child);
  }
  return count;
}

/**
 * Mounts one artifact's sandbox and its rendered element tree.
 * The sandbox iframe is headless; it returns a plain JSON tree and model code
 * never gets access to this document.
 */
export function createDilPreview({ container, artifact, onError, onReady, onAction }) {
  const html = getFrameHTML();
  const root = document.createElement('div');
  root.className = 'dil-root';
  container.append(root);

  let frame = null, view = null, disposed = false, started = false;
  let hostTimer, frameReady = false;

  function cleanup() {
    disposed = true;
    clearTimeout(hostTimer);
    window.removeEventListener('message', onMessage);
    if (frame) {
      try { frame.contentWindow?.postMessage({ __artifactFrame: true, protocolVersion: PROTOCOL, kind: 'dispose' }, '*'); } catch { /* frame gone */ }
      frame.remove();
    }
    frame = null;
    view?.destroy();
    view = null;
  }

  function fail(error, stage) {
    if (disposed) return;
    cleanup();
    onError?.(error, stage);
  }

  function send(message) {
    if (disposed || !frame?.contentWindow) return;
    frame.contentWindow.postMessage({ __artifactFrame: true, protocolVersion: PROTOCOL, ...message }, '*');
  }

  function onMessage(event) {
    if (disposed || !frame || event.source !== frame.contentWindow) return;
    const message = event.data;
    if (!message || message.__artifactFrame !== true || message.protocolVersion !== PROTOCOL) return;
    if (message.kind === 'ready') {
      frameReady = true;
      send({
        kind: 'createRunner', runnerId: 'artifact', compiledDil: artifact.code,
        constants: artifact.constants, appData: artifact.appData, hosts: artifact.hosts,
        initialState: artifact.initialState
      });
      clearTimeout(hostTimer);
      hostTimer = setTimeout(() => fail({ name: 'Timeout', message: 'Artifact preview did not respond' }, 'timeout'), 9000);
    } else if (message.kind === 'snapshot') {
      clearTimeout(hostTimer);
      if (disposed) return;
      if (message.error) {
        fail(message.error, 'render');
        return;
      }
      if (!message.tree) return;
      if (countNodes(message.tree) > 10000) {
        fail({ name: 'Error', message: 'Artifact is too large to preview' }, 'render');
        return;
      }
      try {
        if (!view) {
          view = mount(root, message.tree, {
            appData: artifact.appData,
            onEvent: (fnId, args) => send({ kind: 'trigger', fnId, args })
          });
        } else {
          view.update(message.tree);
        }
        onReady?.();
      } catch (error) {
        fail(error, 'render');
      }
    } else if (message.kind === 'clientAction') {
      onAction?.(message.action, message.payload || {});
    } else if (message.kind === 'failure') {
      fail(message.error || { name: 'Error', message: 'Artifact preview failed' }, message.stage);
    }
  }

  window.addEventListener('message', onMessage);
  hostTimer = setTimeout(() => fail({ name: 'Timeout', message: 'Artifact sandbox did not start' }, 'start'), 9000);

  function start() {
    if (started || disposed) return;
    started = true;
    if (!html) {
      queueMicrotask(() => fail({ name: 'Error', message: 'Artifact sandbox template is missing' }, 'setup'));
      return;
    }
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.title = 'Artifact sandbox';
    frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
    frame.srcdoc = html;
    document.body.append(frame);
  }

  start();
  return { destroy: cleanup, get started() { return frameReady; } };
}
