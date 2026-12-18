/** Components used by current ChatGPT artifacts but absent from the original demo. */
import katex from 'katex';
import layout from './layout.js';
import { el, cls, applyCommon, space } from '../dom.js';

function safeSize(value, fallback = 20) {
  const match = /^(\d+(?:\.\d+)?)px$/.exec(String(value || ''));
  if (!match) return fallback;
  return Math.max(12, Math.min(48, Number(match[1])));
}

export default {
  col: layout.column,

  form(props) {
    const node = el('form', 'dil-form');
    function update(p) {
      applyCommon(node, p);
      node.style.gap = space(p.gap) || '';
      node.noValidate = true;
    }
    update(props);
    return { node, update };
  },

  favicon(props) {
    const node = el('span', 'dil-favicon');
    let signature = null;
    function update(p) {
      applyCommon(node, p);
      const size = safeSize(p.size);
      const next = `${p.url || ''}|${size}`;
      if (next === signature) return;
      signature = next;
      let label = '?', title = '';
      try {
        const url = new URL(String(p.url || ''));
        label = (url.hostname.replace(/^www\./, '')[0] || '?').toUpperCase();
        title = url.hostname;
      } catch { /* invalid URL */ }
      node.textContent = label;
      node.title = title;
      node.style.width = node.style.height = `${size}px`;
      node.style.fontSize = `${Math.max(10, Math.round(size * 0.52))}px`;
    }
    update(props);
    return { node, update };
  },

  __chatgptClientDefinedWidget(props) {
    const node = el('span', 'dil-client-widget');
    node.textContent = 'Client widget';
    node.title = 'This client-defined widget was not saved with the conversation.';
    return { node, update: p => applyCommon(node, p) };
  },

  italic(props) {
    const node = el('em', 'dil-italic');
    function update(p) {
      applyCommon(node, p);
      node.className = cls('dil-italic', [p.color, `dil-color-${p.color}`], [p.weight, `dil-weight-${p.weight}`]);
    }
    update(props);
    return { node, update };
  },

  blockquote(props) {
    const node = el('blockquote', 'dil-blockquote');
    return { node, update: p => applyCommon(node, p) };
  },

  pressable(props, ctx) {
    const node = el('div', 'dil-pressable');
    let latest = props;
    function update(p) {
      applyCommon(node, p);
      latest = p;
      const hasClick = Boolean(!p.disabled && p.onClick?.__dilFn);
      node.className = cls('dil-pressable', [hasClick, 'dil-pressable-active']);
      node.setAttribute('role', hasClick ? 'button' : 'group');
      node.tabIndex = hasClick ? 0 : -1;
      if (p.disabled) node.setAttribute('aria-disabled', 'true');
      else node.removeAttribute('aria-disabled');
    }
    node.addEventListener('keydown', event => {
      if (latest.disabled || (event.key !== 'Enter' && event.key !== ' ')) return;
      const fnId = latest.onClick && latest.onClick.__dilFn;
      if (!fnId) return;
      event.preventDefault();
      ctx.onEvent(fnId, [], { type: 'keydown', trusted: event.isTrusted });
    });
    update(props);
    return { node, update };
  },

  math(props) {
    const node = el('span', 'dil-math');
    let signature = null;
    function update(p) {
      applyCommon(node, p);
      node.className = cls('dil-math', [p.block, 'dil-math-block']);
      const value = String(p.value ?? p.text ?? '');
      const next = `${Boolean(p.block)}:${value}`;
      if (next === signature) return;
      signature = next;
      try {
        katex.render(value, node, {
          displayMode: Boolean(p.block), output: 'mathml', throwOnError: false, trust: false, maxSize: 20
        });
      } catch {
        node.textContent = value;
      }
    }
    update(props);
    return { node, update };
  },
};
