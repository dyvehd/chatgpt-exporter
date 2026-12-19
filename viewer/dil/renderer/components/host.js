/**
 * Host components — PascalCase tags the model can reference but not define.
 *
 * The compiler stamps each occurrence with `__resolutionId`; appData ships the
 * outcome in `opGenui.componentResults[id]`. A widget mounts only when that
 * indirection says `resolved` and the name matches the registered factory.
 */
import { el, esc, applyCommon } from '../dom.js';
import { iconSvg } from '../icons.js';

function resolved(tag, props, ctx) {
  const id = props && props.__resolutionId;
  const result = id && ctx.componentResults ? ctx.componentResults[id] : null;
  const factory = HOST[tag];
  if (factory && result && result.status === 'resolved' && result.componentName === tag) {
    return { id, result, factory };
  }
  return null;
}

const safeWebUrl = value => typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
const safeImageUrl = value => {
  if (typeof value !== 'string') return null;
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(value)) return value;
  return null;
};

function citationText(state) {
  const payload = state.file_action_payload || {};
  const name = state.file_name || payload.file_name || payload.event_data?.refid || 'File';
  const start = payload.input_pointer?.line_range_start;
  const end = payload.input_pointer?.line_range_end;
  return {
    name: String(name),
    detail: start != null ? `lines ${start}${end != null ? `–${end}` : ''}` : (state.file_type_label || ''),
    title: [state.file_name || payload.file_name, payload.snippet || payload.text].filter(Boolean).join('\n\n')
  };
}

function imageElement(image, state, imageUrl) {
  const source = image?.content_url || image?.url;
  const src = safeImageUrl(source) || imageUrl?.(source);
  const alt = String(image?.alt || image?.title || image?.image_search_query || state.alt || 'Artifact image');
  const unavailable = () => {
    const note = el('span', 'dil-image-missing');
    note.textContent = `${alt} · image unavailable offline`;
    return note;
  };
  if (!src) return unavailable();
  const img = el('img');
  img.src = src;
  img.alt = alt;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  const cap = /^\d+(?:px|%)$/.test(String(state.frame_max_width || '')) ? String(state.frame_max_width) : '';
  if (cap) img.style.width = cap;
  img.style.maxWidth = '100%';
  if (['contain','cover'].includes(state.image_fit)) img.style.objectFit = state.image_fit;
  const ratio = state.frame_aspect_ratio || state.aspect_ratio;
  if (/^[1-9]\d*:[1-9]\d*$/.test(String(ratio))) {
    img.style.aspectRatio = String(ratio).replace(':', ' / ');
  }
  img.addEventListener('error', () => img.replaceWith(unavailable()), { once: true });
  return img;
}

const HOST = {
  MemoryCite() {
    const node = el('span', 'dil-memory-cite');
    node.append(iconSvg('sparkles', 12));
    const memory = el('span');
    memory.textContent = 'Memory';
    node.append(memory);
    node.title = 'This answer cites saved memory';
    node.setAttribute('role', 'note');
    return { node, update() {} };
  },

  FileCite(props, result) {
    const node = el('span', 'dil-host-cite');
    node.append(iconSvg('file-search', 12));
    const label = el('span');
    node.append(label);
    function update() {
      const data = citationText(result.state || {});
      label.textContent = data.name + (data.detail ? ' · ' + data.detail : '');
      node.title = data.title || data.name;
    }
    update();
    return { node, update };
  },

  Link(props, result) {
    const node = el('a', 'dil-link');
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    const auto = el('span', 'dil-link-label');
    node.append(auto);
    function update(p = {}) {
      applyCommon(node, p);
      const state = result.state || {};
      const href = safeWebUrl(state.url || p.url || p.href);
      if (href) node.setAttribute('href', href);
      else node.removeAttribute('href');
      auto.textContent = String(state.title || state.label || state.domain || href || 'Link');
      auto.hidden = Boolean(p.__hasChildren);
    }
    update(props);
    return { node, update };
  },

  Cite(props, result) {
    const node = el('span', 'dil-host-cites');
    function update() {
      node.replaceChildren();
      const items = Array.isArray(result.state?.items) ? result.state.items : [];
      for (const [index, item] of items.slice(0, 8).entries()) {
        const href = safeWebUrl(item.url);
        const link = el(href ? 'a' : 'span', 'dil-host-cite-link');
        link.textContent = String(index + 1);
        link.title = [item.title || item.source_name, item.metadata_label].filter(Boolean).join(' · ') || 'Source';
        if (href) {
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        }
        node.append(link);
      }
      node.hidden = !node.childElementCount;
    }
    update();
    return { node, update };
  },

  Entity(props, result) {
    const node = el('span', 'dil-host-entity');
    node.append(iconSvg('user', 12));
    const label = el('span');
    node.append(label);
    function update() {
      const state = result.state || {};
      const value = String(state.value || props.value || 'Entity');
      label.textContent = value;
      node.title = String(state.view_details_label || state.action_payload?.category || value);
    }
    update();
    return { node, update };
  },

  Reddit(props, result) {
    const node = el('div', 'dil-host-reddit');
    function update() {
      node.replaceChildren();
      const items = Array.isArray(result.state?.items) ? result.state.items : [];
      for (const item of items.slice(0, 5)) {
        const card = el('div', 'dil-reddit-item');
        const quote = el('blockquote', 'dil-reddit-quote');
        quote.textContent = String(item.quote || '');
        const meta = el('div', 'dil-reddit-meta');
        const href = safeWebUrl(item.source_url);
        const source = el(href ? 'a' : 'span');
        source.textContent = String(item.source_title || item.subreddit || 'Reddit');
        if (href) {
          source.href = href;
          source.target = '_blank';
          source.rel = 'noopener noreferrer';
        }
        meta.append(source);
        const detail = [item.subreddit, item.metadata_label].filter(Boolean).join(' · ');
        if (detail) {
          const detailNode = el('span');
          detailNode.textContent = detail;
          meta.append(detailNode);
        }
        card.append(quote, meta);
        node.append(card);
      }
      node.hidden = !node.childElementCount;
    }
    update();
    return { node, update };
  },

  AsyncImage: imageHost('dil-host-image', 'dil-host-image-row', 6),
  AsyncImageGroup: imageHost('dil-host-image-group', 'dil-host-image-grid', 9)
};

// Resolved state is immutable for the lifetime of a handle. The patcher
// recreates it on resolution changes. Blob URLs never enter the sandbox.
function imageHost(className, layout, limit) {
  return (_props, result, ctx) => {
    const wrap = el('figure', className);
    const images = el('div', layout);
    const state = result.state || {};
    if (Array.isArray(state.images)) {
      for (const image of state.images.slice(0,limit)) images.append(imageElement(image,state,ctx.imageUrl));
    }
    wrap.append(images);
    wrap.hidden = !images.childElementCount;
    return { node:wrap, update() {} };
  };
}

export function defineHost(name, factory) {
  HOST[name] = factory;
}

export { safeImageUrl, safeWebUrl };

export function createHostComponent(tag, props, ctx) {
  const match = resolved(tag, props, ctx);
  if (match) {
    const handle = match.factory(props, match.result, ctx);
    handle.node.setAttribute('data-d-resolution', match.id);
    return handle;
  }
  ctx.onMissingComponent?.(tag, props && props.__resolutionId ? ctx.componentResults[props.__resolutionId] : null);
  const node = el('div', 'dil-widget dil-widget-unresolved');
  const icon = el('span', 'dil-widget-icon');
  icon.append(iconSvg('layers', 16));
  node.innerHTML = `<span class="dil-widget-body"><b>${esc(tag)}</b><small>Not available in this preview</small></span>`;
  node.prepend(icon);
  return { node, update: p => applyCommon(node, p) };
}
