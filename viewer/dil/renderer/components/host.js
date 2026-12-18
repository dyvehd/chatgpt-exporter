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
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    if (url.hostname === 'images.openai.com' || url.hostname.endsWith('.oaiusercontent.com')) return url.href;
  } catch { /* invalid URL */ }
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

function imageElement(image, state) {
  const src = safeImageUrl(image.content_url || image.url);
  if (!src) return null;
  const img = el('img');
  img.src = src;
  img.alt = String(image.alt || image.title || image.image_search_query || state.alt || 'Artifact image');
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  const cap = /^\d+(?:px|%)$/.test(String(state.frame_max_width || '')) ? String(state.frame_max_width) : '';
  img.style.maxWidth = cap || '100%';
  if (state.image_fit === 'cover') img.style.objectFit = 'cover';
  if (/^\d+:\d+$/.test(String(state.aspect_ratio || ''))) {
    img.style.aspectRatio = String(state.aspect_ratio).replace(':', ' / ');
  }
  img.addEventListener('error', () => {
    const note = el('span', 'dil-image-missing');
    note.textContent = img.alt || 'Image unavailable';
    img.replaceWith(note);
  }, { once: true });
  return img;
}

const HOST = {
  MemoryCite() {
    const node = el('span', 'dil-memory-cite');
    node.innerHTML = iconSvg('sparkles', 12);
    const memory = el('span');
    memory.textContent = 'Memory';
    node.append(memory);
    node.title = 'This answer cites saved memory';
    node.setAttribute('role', 'note');
    return { node, update() {} };
  },

  FileCite(props, result) {
    const node = el('span', 'dil-host-cite');
    node.innerHTML = iconSvg('file-search', 12);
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
    node.innerHTML = iconSvg('user', 12);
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

  AsyncImage(props, result) {
    const wrap = el('figure', 'dil-host-image');
    const images = el('div', 'dil-host-image-row');
    wrap.append(images);
    let signature = null;
    function update() {
      const state = result.state || {};
      const list = Array.isArray(state.images) ? state.images : [];
      const next = JSON.stringify([list, state.frame_max_width, state.image_fit, state.aspect_ratio]);
      if (next === signature) return;
      signature = next;
      images.replaceChildren();
      for (const image of list.slice(0, 6)) {
        const img = imageElement(image, state);
        if (img) images.append(img);
      }
      wrap.hidden = !images.childElementCount;
    }
    update();
    return { node: wrap, update };
  },

  AsyncImageGroup(props, result) {
    const wrap = el('figure', 'dil-host-image-group');
    const grid = el('div', 'dil-host-image-grid');
    wrap.append(grid);
    let signature = null;
    function update() {
      const state = result.state || {};
      const list = Array.isArray(state.images) ? state.images : [];
      const next = JSON.stringify([list, state.layout, state.aspect_ratio]);
      if (next === signature) return;
      signature = next;
      grid.replaceChildren();
      for (const image of list.slice(0, 9)) {
        const img = imageElement(image, state);
        if (img) grid.append(img);
      }
      wrap.hidden = !grid.childElementCount;
    }
    update();
    return { node: wrap, update };
  }
};

export function defineHost(name, factory) {
  HOST[name] = factory;
}

export { safeImageUrl, safeWebUrl };

export function createHostComponent(tag, props, ctx) {
  const match = resolved(tag, props, ctx);
  if (match) {
    const handle = match.factory(props, match.result);
    handle.node.setAttribute('data-d-resolution', match.id);
    return handle;
  }
  ctx.onMissingComponent?.(tag, props && props.__resolutionId ? ctx.componentResults[props.__resolutionId] : null);
  const node = el('div', 'dil-widget dil-widget-unresolved');
  node.innerHTML =
    `<span class="dil-widget-icon">${iconSvg('layers', 16)}</span>` +
    `<span class="dil-widget-body"><b>${esc(tag)}</b><small>Not available in this preview</small></span>`;
  return { node, update: p => applyCommon(node, p) };
}
