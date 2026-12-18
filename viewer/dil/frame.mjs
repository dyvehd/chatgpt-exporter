import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const workerSource = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');

// Runs inside an opaque-origin, sandboxed iframe. It only brokers messages
// between the parent page and a worker; model code never receives the DOM.
const frameScript = `(function () {
  'use strict';
  var PROTOCOL = 1;
  var RENDER_BUDGET_MS = 5000;
  var BOOT_BUDGET_MS = 1500;
  var worker = null, workerUrl = null, dataPort = null, controlPort = null, runner = null;
  var renderTimer = null, bootTimer = null;

  function post(message) {
    try { parent.postMessage(Object.assign({ __artifactFrame: true, protocolVersion: PROTOCOL }, message), '*'); } catch (e) {}
  }
  function describe(error) {
    if (!error) return { name: 'Error', message: 'Unknown artifact error' };
    return { name: String(error.name || 'Error'), message: String(error.message || error) };
  }
  function fail(stage, error) {
    post({ kind: 'failure', stage: stage, error: describe(error) });
  }
  function clearRenderTimer() {
    if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
  }
  function clearBootTimer() {
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
  }
  function armRenderTimer(stage) {
    clearRenderTimer();
    renderTimer = setTimeout(function () {
      clearRenderTimer();
      stop();
      fail('timeout', { name: 'Timeout', message: 'Artifact exceeded its render budget' });
    }, RENDER_BUDGET_MS);
  }
  function stop() {
    clearBootTimer();
    clearRenderTimer();
    try { if (dataPort) dataPort.close(); } catch (e) {}
    try { if (controlPort) controlPort.close(); } catch (e) {}
    try { if (worker) worker.terminate(); } catch (e) {}
    try { if (workerUrl) URL.revokeObjectURL(workerUrl); } catch (e) {}
    worker = null; workerUrl = null; dataPort = null; controlPort = null;
  }
  function source() {
    var template = document.getElementById('artifact-worker-source');
    return template ? (template.content ? template.content.textContent : template.textContent) : '';
  }
  function spawn(attempt) {
    clearBootTimer();
    var code = source();
    if (!code) { fail('worker', { name: 'Error', message: 'Sandbox source is missing' }); return; }
    try {
      if (attempt === 0) {
        workerUrl = URL.createObjectURL(new Blob([
          '(self.URL||self.webkitURL).revokeObjectURL(self.location.href);', code
        ], { type: 'text/javascript;charset=utf-8' }));
        worker = new Worker(workerUrl, { name: 'artifact-sandbox' });
      } else {
        worker = new Worker('data:text/javascript;charset=utf-8,' + encodeURIComponent(code), { name: 'artifact-sandbox' });
      }
    } catch (error) {
      if (attempt === 0) spawn(1); else fail('worker', error);
      return;
    }
    // The control port only forwards diagnostics; the data port carries programs
    // and snapshots. Both stay inside the opaque-origin frame.
    var control = new MessageChannel();
    controlPort = control.port1;
    controlPort.onmessage = function () {};
    controlPort.start();
    var data = new MessageChannel();
    dataPort = data.port1;
    dataPort.onmessage = function (event) {
      var message = event.data;
      if (!message || message.__dilWorker !== true) return;
      if (message.kind === 'snapshot') {
        clearRenderTimer();
        post({ kind: 'snapshot', tree: message.tree, version: message.version, error: message.error || null, reason: message.reason || null });
      } else if (message.kind === 'clientAction') {
        post({ kind: 'clientAction', action: message.action, payload: message.payload || {} });
      } else if (message.kind === 'failure') {
        clearRenderTimer();
        fail(message.stage || 'evaluate', message.error);
      }
    };
    dataPort.start();
    worker.onmessage = function (event) {
      var message = event.data;
      if (message && message.__dilWorker === true && message.kind === 'ready') {
        clearBootTimer();
      }
    };
    worker.onerror = function (event) {
      clearBootTimer();
      fail('worker', { name: 'Error', message: event.message || 'Sandbox worker failed to load' });
    };
    worker.postMessage({ __dilWorker: true, kind: 'initializeControl', protocolVersion: PROTOCOL }, [control.port2]);
    worker.postMessage(Object.assign({ __dilWorker: true, kind: 'createRunner', protocolVersion: PROTOCOL }, runner), [data.port2]);
    armRenderTimer('evaluate');
    bootTimer = setTimeout(function () {
      bootTimer = null;
      if (attempt === 0) { stop(); spawn(1); armRenderTimer('evaluate'); }
    }, BOOT_BUDGET_MS);
  }

  window.addEventListener('message', function (event) {
    if (event.source !== parent) return;
    var message = event.data;
    if (!message || message.__artifactFrame !== true) return;
    if (message.protocolVersion !== PROTOCOL) return;
    if (message.kind === 'createRunner') {
      runner = {
        runnerId: message.runnerId, compiledDil: message.compiledDil, constants: message.constants || {},
        appData: message.appData || {}, hosts: message.hosts || [], initialState: message.initialState || null
      };
      stop();
      spawn(0);
    } else if (message.kind === 'trigger') {
      if (!worker) return;
      worker.postMessage({ __dilWorker: true, kind: 'trigger', fnId: message.fnId, args: message.args || [] });
      armRenderTimer('event');
    } else if (message.kind === 'dispose') {
      runner = null;
      stop();
    }
  });
  window.addEventListener('pagehide', stop);
  post({ kind: 'ready' });
})();`;

const hash = createHash('sha256').update(frameScript, 'utf8').digest('base64');
const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function buildDilFrame() {
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${hash}' 'unsafe-eval'`,
    'worker-src blob: data:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'"
  ].join('; ');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>Artifact sandbox</title>
<script>${frameScript}</script>
</head>
<body>
<template id="artifact-worker-source">${escapeHtml(workerSource)}</template>
</body>
</html>`;
}

export { frameScript, workerSource };
