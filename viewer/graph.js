export function graphView(data, {choose,pick,hover}) {
  const $ = id=>document.getElementById(id);
  const make = (tag, text, className) => {
    const e = document.createElement(tag);
    if (text != null)
      e.textContent = text;
    if (className)
      e.className = className;
    return e;
  };
  const rows = new Map(data.turns.map((t) => [t.id, t])), routes = new Map(data.routes.map((r) => [r.id, r]));
  const continuation = new Map, routesAt = new Map, endings = new Map;
  for (const route of data.routes) {
    const end = route.steps.at(-1).turn;
    endings.set(end, (endings.get(end) ?? 0) + 1);
    for (const [i, s] of route.steps.entries()) {
      if (!routesAt.has(s.turn))
        routesAt.set(s.turn, []);
      routesAt.get(s.turn).push(route);
      if (i + 1 < route.steps.length && !continuation.has(s.turn))
        continuation.set(s.turn, route.steps[i + 1].turn);
    }
  }
  const ROW = 60, LANE = 16, PAD = 14, effective = new Map;
  function when(t) {
    if (!effective.has(t.id))
      effective.set(t.id, Math.max(Number.isFinite(t.stamp) ? t.stamp * 1000 : 0, t.parent ? when(rows.get(t.parent)) + 1 : 0));
    return effective.get(t.id);
  }
  const ordered = data.turns.slice().sort((a, b) => when(a) - when(b));
  const rowNumbers = new Map(ordered.map((t, i) => [t.id, i])), busy = [], lanes = new Map;
  for (const t of ordered) {
    if (t.parent && continuation.get(t.parent) === t.id)
      continue;
    const chain = [t.id];
    while (continuation.has(chain.at(-1)))
      chain.push(continuation.get(chain.at(-1)));
    const start = t.parent ? rowNumbers.get(t.parent) + 1 : rowNumbers.get(t.id);
    let lane = busy.findIndex((last) => last < start);
    if (lane < 0)
      lane = busy.length;
    busy[lane] = rowNumbers.get(chain.at(-1));
    for (const id of chain)
      lanes.set(id, lane);
  }
  const graph = $("tree"), gutter = PAD * 2 + (busy.length - 1) * LANE, x = (id) => PAD + lanes.get(id) * LANE, y = (id) => rowNumbers.get(id) * ROW + ROW / 2;
  const palette = ["#8979e8", "#19a59a", "#dd8845", "#5b95e8", "#e3709b", "#7c9d3a", "#b379cf"];
  const svg = (tag, atts, parent) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(atts))
      node.setAttribute(k, v);
    parent.append(node);
    return node;
  };
  const lines = svg("svg", { width: gutter, height: ROW * ordered.length, "aria-hidden": "true", class: "graph-lines" }, graph), list = make("ol", null, "turn-list"), rowUI = new Map;
  graph.style.setProperty("--gutter", gutter + "px");
  for (const t of ordered) {
    const color = palette[lanes.get(t.id) % palette.length];
    let edge = null;
    if (t.parent) {
      const a = x(t.parent), b = x(t.id), start = y(t.parent), end = y(t.id), cross = Math.min(start + ROW * 0.9, end);
      const d = a === b ? "M" + a + " " + start + "V" + end : "M" + a + " " + start + "C" + a + " " + (start + ROW * 0.55) + " " + b + " " + (start + ROW * 0.45) + " " + b + " " + cross + "V" + end;
      edge = svg("path", { d, stroke: color, fill: "none", class: t.marks.some((m) => m.kind === "chat") ? "edge detached" : "edge" }, lines);
    }
    const dot = svg("circle", { cx: x(t.id), cy: y(t.id), r: 4.5, fill: color, class: "dot" }, lines);
    const li = make("li"), button = make("button", null, "turn-row");
    button.type = "button";
    button.dataset.turnId = t.id;
    button.append(make("span", t.label, "prompt"));
    const meta = make("span", null, "turn-meta");
    const whenText = t.stamp ? new Date(t.stamp * 1000).toISOString().slice(5, 16).replace("T", " ") : "No timestamp";
    meta.append(make("span", whenText));
    for (const m of t.marks) {
      const mark = make("span", m.label, "badge " + m.kind);
      mark.dataset.kind = m.kind;
      meta.append(mark);
    }
    if (endings.has(t.id))
      meta.append(make("span", endings.get(t.id) > 1 ? endings.get(t.id) + " branch ends" : "Branch end", "badge end"));
    button.append(meta);
    const check = make('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label','Pick turn: '+t.label);
    check.title='Pick for export. Shift-click to pick a range.';
    check.onclick = event=>pick(t.id,check.checked,event.shiftKey);
    button.onpointerenter = event=>{if (event.pointerType==='mouse') hover(t.id,button);};
    button.onpointerleave = ()=>hover(null);
    li.append(button,check);
    list.append(li);
    rowUI.set(t.id, { button, edge, dot, check });
    button.onclick = ()=>choose(t.id);
  }
  graph.append(list);
  const select = $("branch");
  for (const r of data.routes) {
    const option = make("option", r.label);
    option.value = r.id;
    select.append(option);
  }
  function mark(active,selected) {
    const path = new Set(active.steps.map(s=>s.turn));
    for (const [id,{button,dot,edge}] of rowUI) {
      const on = path.has(id), here = id===selected;
      button.classList.toggle('on-path',on);
      button.classList.toggle('selected',here);
      if (here) button.setAttribute('aria-current','step');
      else button.removeAttribute('aria-current');
      dot.classList.toggle('on-path',on);
      dot.classList.toggle('selected',here);
      dot.setAttribute('r',here?'7':'4.5');
      edge?.classList.toggle('on-path',on);
    }
    rowUI.get(selected).button.scrollIntoView({block:'nearest'});
  }
  const assetURLs = new Map;
  const images = new Map();
  for (const [id,file] of Object.entries(data.files)) {
    if (file.imageSource && file.available) images.set(file.imageSource,id);
  }
  function imageUrl(source) {
    const id = images.get(source);
    if (id) return assetUrl(id,data.files[id]);
  }
  function assetUrl(id,f) {
    if (!assetURLs.has(id)) {
      const b64 = $("asset-" + id).textContent;
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(b64) : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      assetURLs.set(id, URL.createObjectURL(new Blob([bytes], { type: f.type || "application/octet-stream" })));
    }
    return assetURLs.get(id);
  }
  function attachment(id) {
    const f = data.files[id], figure = make("figure", null, "attachment");
    if (!f.available) {
      figure.append(make("figcaption", f.name + " · unavailable in export"));
      return figure;
    }
    const href = assetUrl(id,f);
    if (!f.imageSource && f.type?.startsWith("image/")) {
      const img = make("img");
      img.src = href;
      img.alt = f.name;
      img.loading = "lazy";
      figure.append(img);
    }
    const a = make("a", f.name);
    a.href = href;
    a.download = f.name;
    const cap = make("figcaption");
    cap.append(a);
    figure.append(cap);
    return figure;
  }
  return {make,ordered,rowUI,routesAt,routes,mark,attachment,imageUrl};
}
