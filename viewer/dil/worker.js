// Loaded only in the frame's dedicated worker. The broker appends the compiled
// function declaration to the worker Blob, outside this runtime's lexical scope.
(() => {
  'use strict';
  const send = self.postMessage.bind(self);
  const slots = new Map();
  const handlers = new Map();
  const fragment = {};
  let inputs, args, root, index, effects, nodes, scheduled = false, handling = false, action;

  function fail(error) {
    send(JSON.stringify({error:String(error?.message || error).slice(0, 300)}));
    self.close();
  }
  function schedule() {
    if (scheduled || handling) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      try { render(null); } catch (error) { fail(error); }
    });
  }
  function useState(initial, options) {
    const position = index++;
    const named = typeof options?.key === 'string';
    const key = named ? 'k:' + options.key : 'i:' + position;
    if (!slots.has(key)) {
      const value = named && Object.hasOwn(inputs.initialState, options.key)
        ? inputs.initialState[options.key] : typeof initial === 'function' ? initial() : initial;
      slots.set(key, value);
    }
    return [slots.get(key), next => {
      const prev = slots.get(key);
      const value = typeof next === 'function' ? next(prev) : next;
      if (Object.is(value, prev)) return;
      slots.set(key, value);
      schedule();
    }];
  }
  function useRef(initial) {
    const key = 'r:' + index++;
    if (!slots.has(key)) slots.set(key, {current:initial});
    return slots.get(key);
  }
  function useMemo(factory, deps) {
    const key = 'm:' + index++;
    const prev = slots.get(key);
    if (Array.isArray(deps) && prev?.deps?.length === deps.length && deps.every((d, i) => Object.is(d, prev.deps[i]))) return prev.value;
    const value = factory();
    slots.set(key, {deps, value});
    return value;
  }
  const jsx = (type, props, ...children) => ({element:true, type, props:props || {}, children});
  const runtime = {Fragment:fragment, jsx};
  const DIL = {
    ...runtime, render:el => { root = el; }, useState, useRef, useMemo,
    useCallback:(fn, deps) => useMemo(() => fn, deps),
    useEffect(effect, deps) {
      const record = useRef(null);
      useMemo(() => effects.push(() => {
        if (typeof record.current === 'function') record.current();
        record.current = effect();
      }), deps);
    },
    useConstants:() => inputs.constants,
    useAppData:selector => typeof selector === 'function' ? selector(inputs.appData) : inputs.appData,
    useNow:() => 0
  };
  function request(name, value) {
    if (handling && !action) action = {name, value:String(value ?? '')};
  }
  const GenUI = {
    copy:text => request('copy', text), openUrl:url => request('openUrl', url),
    issueNewTurn:() => request('newTurn', '')
  };

  function serialize(node, depth) {
    if (node == null || typeof node === 'boolean') return null;
    if (++nodes > 10000 || depth > 64) throw Error('Artifact tree too large');
    if (typeof node === 'string' || typeof node === 'number') return node === '' ? null : {t:'#text', v:String(node)};
    if (!Array.isArray(node) && !node.element) return null;
    const {type, props} = node;
    if (typeof type === 'function' && !type.host) return serialize(type(props), depth + 1);
    const p = {};
    for (const [key, value] of Object.entries(props || {})) {
      if (typeof value === 'function') {
        const id = 'fn' + (handlers.size + 1);
        handlers.set(id, value);
        p[key] = {__dilFn:id};
      } else p[key] = value;
    }
    const c = [];
    for (const item of Array.isArray(node) ? node : node.children) {
      const child = serialize(item, depth + 1);
      if (child) c.push(child);
    }
    if (type === fragment || Array.isArray(node)) return c.length ? {t:'#frag', c} : null;
    return {t:String(type.host || type), p, c};
  }

  function render(ticket) {
    index = nodes = 0;
    effects = [];
    handlers.clear();
    root = null;
    compiled(...args);
    const tree = serialize(root, 0);
    if (!tree) throw Error('Artifact produced no content');
    // Preserve serializable useState values, including unkeyed slots. Effects,
    // closures and cached computations always belong to the current worker.
    const state = [];
    for (const [key, value] of slots) {
      if (key.startsWith('k:') || key.startsWith('i:')) state.push([key, value]);
    }
    const output = JSON.stringify({kind:'snapshot', ticket, tree, state, action});
    if (output.length > 1024 * 1024) throw Error('Artifact output too large');
    send(output);
    action = null;
    for (const effect of effects) effect();
  }

  setInterval(() => send('heartbeat'), 1000);
  self.onmessage = ({data}) => {
    try {
      if (!inputs) {
        inputs = data;
        for (const [key, value] of inputs.state || []) slots.set(key, value);
        const hosts = inputs.hosts.map(name => Object.assign(() => null, {host:name}));
        args = [DIL, runtime, GenUI, ...hosts];
      } else {
        const fn = handlers.get(data.fnId);
        if (!fn) throw Error('Artifact control is no longer available');
        handling = true;
        try { fn(...data.args); } finally { handling = false; }
      }
      render(data.ticket);
    } catch (error) { fail(error); }
  };
})();
