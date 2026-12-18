import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const workerSource = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');

// Only this fixed, hashed broker runs in the opaque-origin document. The program
// is part of a dedicated worker script, never HTML or eval input in the reader.
function broker() {
  'use strict';
  let worker, port, url, watchdog, idle;
  const limit = 1024 * 1024;
  const pending = new Map();
  let lastBeat, windowStart, messages, bytes, nodes;

  function stop() {
    clearInterval(watchdog);
    clearTimeout(idle);
    worker?.terminate();
    worker = null;
    if (url) URL.revokeObjectURL(url);
    url = null;
    port?.close();
  }
  function finish(kind, error) {
    port.postMessage({kind, error});
    stop();
  }
  function resetIdle() {
    clearTimeout(idle);
    // Only parent input extends the lease, never worker activity. The reader
    // retains the last rendered controls and wakes them on the next input.
    idle = setTimeout(() => finish('idle'), 30000);
  }
  function validTree(node, depth) {
    if (++nodes > 10000 || depth > 64 || typeof node?.t !== 'string') return false;
    if (node.t === '#text') return typeof node.v === 'string';
    return Array.isArray(node.c) && node.c.every(child => validTree(child, depth + 1));
  }
  function receive({data}) {
    if (!worker) return;
    const now = performance.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      bytes = messages = 0;
    }
    // Check the wire format before parsing, and validate even if the worker
    // bypasses the runtime's own serializer. Bound total output, not just nodes.
    if (typeof data !== 'string' || data.length > limit || ++messages > 120 || (bytes += data.length) > 8 * limit) {
      return finish('failure', 'Artifact exceeded its output budget');
    }
    if (data === 'heartbeat') { lastBeat = now; return; }
    let result;
    try { result = JSON.parse(data); } catch { return finish('failure', 'Invalid artifact output'); }
    if (typeof result?.error === 'string') return finish('failure', result.error.slice(0, 300));
    nodes = 0;
    if (result?.kind !== 'snapshot' || !validTree(result.tree, 0)) return finish('failure', 'Empty or oversized artifact');
    if (result.ticket != null && !pending.delete(result.ticket)) return finish('failure', 'Unexpected artifact response');
    port.postMessage(result);
  }
  window.addEventListener('pagehide', stop);
  window.addEventListener('message', event => {
    if (event.source !== parent || port || !event.ports[0]) return;
    port = event.ports[0];
    const {code, hosts, ...inputs} = event.data;
    try {
      const source = document.getElementById('artifact-worker-source').content.textContent;
      const params = ['DIL', '__dil', 'GenUI', ...hosts];
      url = URL.createObjectURL(new Blob([source, '\nfunction compiled(', params.join(','), ') {\n"use strict";\n', code, '\n}'], {type:'text/javascript'}));
      worker = new Worker(url, {name:'artifact-sandbox'});
      worker.onerror = () => finish('failure', 'Artifact worker failed');
      worker.onmessage = receive;
      lastBeat = windowStart = performance.now();
      bytes = messages = 0;
      const send = message => {
        if (pending.size >= 32) return finish('failure', 'Too many pending events');
        pending.set(message.ticket, performance.now() + 5000);
        worker.postMessage(message);
        resetIdle();
      };
      watchdog = setInterval(() => {
        const now = performance.now();
        for (const deadline of pending.values()) {
          if (now > deadline) return finish('failure', 'Artifact exceeded its render budget');
        }
        if (now - lastBeat > 5000) finish('failure', 'Artifact stopped responding');
      }, 500);
      port.onmessage = ({data}) => data.kind === 'dispose' ? stop() : send(data);
      send({...inputs, hosts, ticket:0});
    } catch { finish('failure', 'Cannot start artifact worker'); }
  });
}

const frameScript = `(${broker.toString()})();`;
const hash = createHash('sha256').update(frameScript, 'utf8').digest('base64');
const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function buildDilFrame() {
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; worker-src blob:; base-uri 'none'; form-action 'none'; frame-src 'none'`;
  return `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>Artifact sandbox</title>
<template id="artifact-worker-source">${escapeHtml(workerSource)}</template>
<script>${frameScript}</script>`;
}
