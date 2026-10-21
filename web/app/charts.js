/* credit-profile report: small SVG chart kit. No dependencies, so it works offline
   and inside an extension. Every chart: thin marks, 2px surface gaps, recessive
   grid, a hover tooltip per mark, and a table view (toggle on the card).
   Colors are CSS variables (--s1.. --s5, --other, ...) so light/dark swap in CSS.
   All labels are inserted with textContent: titles and names come from user files. */
(function (UI) {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";

  UI.h = function (tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  };
  const s = (tag, attrs, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
    for (const c of kids.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  };
  UI.svgEl = s;

  /* ------------------------------------------------------------ tooltip */
  let tip;
  function tooltip() {
    if (tip) return tip;
    tip = UI.h("div", { class: "tip", role: "status" });
    document.body.append(tip);
    return tip;
  }
  /** rows: [{value, label, color?}] - value leads (strong), label follows. */
  UI.showTip = function (evt, title, rows) {
    const t = tooltip();
    t.replaceChildren(UI.h("div", { class: "tip-title" }, title),
      ...rows.map((r) => UI.h("div", { class: "tip-row" },
        r.color ? UI.h("span", { class: "tip-key", style: { background: r.color } }) : null,
        UI.h("strong", null, r.value), " ", UI.h("span", { class: "muted" }, r.label))));
    t.style.display = "block";
    const box = evt.target.getBoundingClientRect ? evt.target.getBoundingClientRect() : { left: 0, top: 0, width: 0 };
    const x = evt.clientX ?? box.left + box.width / 2, y = evt.clientY ?? box.top;
    const w = t.offsetWidth, hgt = t.offsetHeight;
    t.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x + 14)) + "px";
    t.style.top = Math.max(8, y - hgt - 12 < 0 ? y + 18 : y - hgt - 12) + "px";
  };
  UI.hideTip = () => { if (tip) tip.style.display = "none"; };

  /** Attach hover + keyboard focus to a hit target. */
  function hover(el, title, rows, onClick) {
    el.setAttribute("tabindex", "0");
    el.classList.add("hit");
    const show = (e) => { el.parentNode && el.parentNode.classList && el.parentNode.classList.add("lift"); UI.showTip(e, title, rows()); };
    const hide = () => { el.parentNode && el.parentNode.classList && el.parentNode.classList.remove("lift"); UI.hideTip(); };
    el.addEventListener("pointermove", show);
    el.addEventListener("pointerleave", hide);
    el.addEventListener("focus", (e) => { const b = el.getBoundingClientRect(); show({ target: el, clientX: b.left + b.width / 2, clientY: b.top }); });
    el.addEventListener("blur", hide);
    if (onClick) {
      el.style.cursor = "pointer";
      el.addEventListener("click", onClick);
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(e); } });
    }
  }

  const fmt = (n) => (n >= 10000 ? (n / 1000).toFixed(0) + "K" : n >= 1000 ? (n / 1000).toFixed(1) + "K" : String(Math.round(n * 100) / 100));
  UI.fmt = fmt;

  /** Nice tick step for 0..max with ~n ticks. */
  function ticks(max, n = 4) {
    if (max <= 0) return [0, 1];
    const raw = max / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
    const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p, out = [];
    for (let v = 0; v <= max + step * 0.001; v += step) out.push(+v.toFixed(10));
    if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
    return out;
  }

  /** Path for a bar with 4px rounded data-end and square baseline. dir: "up" | "right" */
  function barPath(x, y, w, h, r, dir) {
    r = Math.max(0, Math.min(r, (dir === "up" ? w : h) / 2, dir === "up" ? h : w));
    if (dir === "up") return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
    return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
  }

  function legend(series) {
    return UI.h("div", { class: "legend" }, series.map((se) =>
      UI.h("span", { class: "legend-item" }, UI.h("span", { class: "swatch", style: { background: se.color } }), se.label)));
  }
  UI.legend = legend;

  /* ------------------------------------------------------------ stacked columns (papers per year) */
  /** cats: [label]; series: [{key,label,color}]; value(ci, key) -> n */
  UI.columns = function (host, { cats, series, value, height = 220, onCat }) {
    const W = Math.max(280, host.clientWidth || 600), L = 34, R = 8, T = 10, B = 26, H = height;
    const totals = cats.map((_, i) => series.reduce((a, se) => a + (value(i, se.key) || 0), 0));
    const tk = ticks(Math.max(1, ...totals)), top = tk[tk.length - 1];
    const band = (W - L - R) / Math.max(cats.length, 1), bw = Math.min(24, band * 0.72);
    const Y = (v) => T + (H - T - B) * (1 - v / top);
    const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    for (const v of tk) svg.append(s("line", { class: "grid", x1: L, x2: W - R, y1: Y(v), y2: Y(v) }),
      s("text", { class: "axis", x: L - 6, y: Y(v) + 3.5, "text-anchor": "end" }, fmt(v)));
    const every = Math.ceil(cats.length / Math.max(1, Math.floor((W - L - R) / 38)));
    cats.forEach((c, i) => {
      const x = L + band * i + (band - bw) / 2, g = s("g");
      let acc = 0;
      const segs = series.map((se) => [se, value(i, se.key) || 0]).filter(([, v]) => v > 0);
      segs.forEach(([se, v], k) => {
        const y1 = Y(acc + v), y0 = Y(acc), last = k === segs.length - 1;
        const hgt = Math.max(0, y0 - y1 - (k ? 2 : 0));       // 2px surface gap between segments
        g.append(s("path", { d: last ? barPath(x, y1, bw, hgt, 4, "up") : `M${x},${y1}h${bw}v${hgt}h${-bw}Z`, fill: se.color }));
        acc += v;
      });
      const hitEl = s("rect", { x: L + band * i, y: T, width: band, height: H - T - B, fill: "transparent" });
      g.append(hitEl);
      hover(hitEl, String(c), () => [{ value: totals[i], label: "papers" }].concat(
        series.filter((se) => value(i, se.key)).map((se) => ({ value: value(i, se.key), label: se.label, color: se.color }))),
        onCat ? () => onCat(i) : null);
      svg.append(g);
      if (i % every === 0) svg.append(s("text", { class: "axis", x: L + band * i + band / 2, y: H - 8, "text-anchor": "middle" }, String(c)));
    });
    svg.append(s("line", { class: "baseline", x1: L, x2: W - R, y1: Y(0), y2: Y(0) }));
    host.replaceChildren(svg);
  };

  /* ------------------------------------------------------------ horizontal bars, optionally stacked */
  /** rows: [{label, parts:{key:n}, total, note, onClick}]; series: [{key,label,color}] */
  UI.hbars = function (host, { rows, series, max, labelW = 170, valueText }) {
    const W = Math.max(280, host.clientWidth || 600), L = Math.min(labelW, W * 0.42), R = 64, rowH = 26, bh = 14, T = 4;
    const H = T + rowH * rows.length + 4, top = max || Math.max(1, ...rows.map((r) => r.total));
    const X = (v) => ((W - L - R) * v) / top;
    const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    rows.forEach((r, j) => {
      const y = T + j * rowH + (rowH - bh) / 2, g = s("g");
      const lab = s("text", { class: "label", x: L - 8, y: y + bh - 3, "text-anchor": "end" }, clip(r.label, L));
      g.append(lab);
      let acc = 0;
      const segs = series.map((se) => [se, r.parts[se.key] || 0]).filter(([, v]) => v > 0);
      segs.forEach(([se, v], k) => {
        const x = L + X(acc) + (k ? 2 : 0), w = Math.max(0, X(v) - (k ? 2 : 0)), last = k === segs.length - 1;
        g.append(s("path", { d: last ? barPath(x, y, w, bh, 4, "right") : `M${x},${y}h${w}v${bh}h${-w}Z`, fill: se.color }));
        acc += v;
      });
      g.append(s("text", { class: "value", x: L + X(r.total) + 6, y: y + bh - 3 }, valueText ? valueText(r) : fmt(r.total)));
      const hitEl = s("rect", { x: 0, y: T + j * rowH, width: W, height: rowH, fill: "transparent" });
      g.append(hitEl);
      hover(hitEl, r.label, () => (r.tip ? r.tip() : [{ value: fmt(r.total), label: r.note || "" }].concat(
        segs.length > 1 ? segs.map(([se, v]) => ({ value: fmt(v), label: se.label, color: se.color })) : [])), r.onClick);
      svg.append(g);
    });
    host.replaceChildren(svg);
  };

  function clip(t, px) {
    const max = Math.floor(px / 6.6);
    t = String(t);
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  }

  /* ------------------------------------------------------------ dot + interval on a log scale */
  /** rows: [{label, pts:[{index, lo, hi, color, name, tip}]}] ; 1x reference line */
  UI.dotCI = function (host, { rows }) {
    const W = Math.max(300, host.clientWidth || 600), L = Math.min(170, W * 0.38), R = 60, T = 18, B = 22;
    const per = Math.max(1, ...rows.map((r) => r.pts.length)), rowH = per > 1 ? 30 : 24, H = T + rowH * rows.length + B;
    const lo = -3, hi = 3, X = (v) => L + ((Math.min(Math.max(Math.log2(Math.max(v, 1e-9)), lo), hi) - lo) / (hi - lo)) * (W - L - R);
    const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    for (const [v, lab] of [[0.125, "⅛×"], [0.25, "¼×"], [0.5, "½×"], [1, "1×"], [2, "2×"], [4, "4×"], [8, "8×"]]) {
      svg.append(s("line", { class: v === 1 ? "ref" : "grid", x1: X(v), x2: X(v), y1: T - 6, y2: H - B }),
        s("text", { class: "axis", x: X(v), y: H - 6, "text-anchor": "middle" }, lab));
    }
    svg.append(s("text", { class: "axis", x: X(1) + 4, y: T - 8 }, "typical"));
    rows.forEach((r, j) => {
      const yc = T + j * rowH + rowH / 2, g = s("g");
      g.append(s("text", { class: "label", x: L - 8, y: yc + 4, "text-anchor": "end" }, clip(r.label, L)));
      r.pts.forEach((p, m) => {
        const y = yc + (r.pts.length > 1 ? (m - (r.pts.length - 1) / 2) * 11 : 0);
        if (p.index == null) return;
        g.append(s("line", { x1: X(Math.max(p.lo, 0.125)), x2: X(p.hi), y1: y, y2: y, stroke: p.color, "stroke-width": 2, "stroke-linecap": "round", opacity: 0.5 }),
          s("circle", { class: "dot", cx: X(p.index > 0 ? p.index : 0.125), cy: y, r: 4.5, fill: p.color }));
      });
      const first = r.pts.find((p) => p.index != null);
      g.append(first ? s("text", { class: "value", x: W - R + 8, y: yc + 4 }, first.index.toFixed(2))
        : s("text", { class: "axis", x: W - R + 8, y: yc + 4 }, "no baseline"));
      const hitEl = s("rect", { x: 0, y: yc - rowH / 2, width: W, height: rowH, fill: "transparent" });
      g.append(hitEl);
      hover(hitEl, r.label, () => r.pts.filter((p) => p.index != null).map((p) => ({ value: p.index.toFixed(2) + "×", label: p.tip, color: p.color })));
      svg.append(g);
    });
    host.replaceChildren(svg);
  };

  /* ------------------------------------------------------------ heatmap (sequential, one hue) */
  /** rows: [label]; cols: [{label, n}]; value(r, c) -> 0..1 or null */
  UI.heatmap = function (host, { rows, cols, value, rowTip }) {
    const W = Math.max(300, host.clientWidth || 600), L = Math.min(170, W * 0.38), T = 6, B = 30, rowH = 22;
    const cw = Math.min(64, (W - L - 8) / Math.max(cols.length, 1)), H = T + rows.length * rowH + B;
    const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    rows.forEach((rlab, r) => {
      const y = T + r * rowH;
      svg.append(s("text", { class: "label", x: L - 8, y: y + rowH / 2 + 4, "text-anchor": "end" }, clip(rlab, L)));
      cols.forEach((c, k) => {
        const v = value(r, k), x = L + k * cw;
        const cell = s("rect", { x: x + 1, y: y + 1, width: cw - 2, height: rowH - 2, rx: 3,
          fill: v == null ? "var(--empty)" : `color-mix(in oklab, var(--seq-hi) ${Math.round(8 + 92 * v)}%, var(--seq-lo))` });
        svg.append(cell);
        hover(cell, rlab + " · " + c.label, () => [v == null ? { value: "–", label: "no covered papers" }
          : { value: Math.round(v * 100) + "%", label: "of " + c.n + " covered paper" + (c.n === 1 ? "" : "s") }]);
      });
    });
    cols.forEach((c, k) => svg.append(s("text", { class: "axis", x: L + k * cw + cw / 2, y: H - 14, "text-anchor": "middle" }, c.label)));
    host.replaceChildren(svg);
  };

  /* ------------------------------------------------------------ table view */
  UI.table = function (head, rows) {
    return UI.h("table", { class: "data" },
      UI.h("thead", null, UI.h("tr", null, head.map((x) => UI.h("th", null, x)))),
      UI.h("tbody", null, rows.map((r) => UI.h("tr", null, r.map((x) => UI.h("td", null, x))))));
  };
})(globalThis.UI = globalThis.UI || {});
