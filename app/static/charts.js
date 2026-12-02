/* Defense Contract Tracker: the trend charts, the map and the rank chart (no chart library).
   Marks follow the same rules as viz.js: thin bars with a rounded data end, 2px surface gaps
   between stacked segments, hairline grid, one shared tooltip, direct labels. */
"use strict";

const Charts = (() => {
  const { money, num, attachTip, NS } = Viz;
  const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function svgEl(parent, tag, attrs = {}, text) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }
  function empty(box, text) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = text || "Nothing to show yet.";
    box.replaceChildren(p);
  }
  function niceMax(v) {
    const p10 = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1))));
    return [1, 2, 4, 6, 8, 10].map((k) => k * p10).find((x) => x >= v);
  }
  const fyLabel = (fy) => `FY${String(fy).slice(2)}`;

  /* -------------------------------------------- tween: animate numeric attributes */
  // Bars grow from their old size to the new one when a filter changes, so the eye can follow.
  function tween(node, to, ms = 450) {
    if (reduced()) { for (const [k, v] of Object.entries(to)) node.setAttribute(k, v); return; }
    const from = {};
    for (const k of Object.keys(to)) from[k] = Number(node.getAttribute(k)) || 0;
    const t0 = performance.now();
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    (function frame(now) {
      const t = Math.max(0, Math.min(1, (now - t0) / ms)), e = ease(t);
      for (const k of Object.keys(to)) node.setAttribute(k, from[k] + (to[k] - from[k]) * e);
      if (t < 1) requestAnimationFrame(frame);
    })(t0);
  }

  /* -------------------------------------------- stacked columns (by branch) */
  // groups: [{key, label, faded, parts: {branch: amount}, counts: {branch: n}}]
  // Re-rendering into the same box tweens each segment from where it was.
  function stacked(box, groups, opts) {
    if (!groups.length) { empty(box, opts.empty); box._segs = null; return; }
    const W = Math.max(box.clientWidth || 700, 320), H = opts.height || 260;
    const m = { t: 10, r: 6, b: 34, l: 52 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const totals = groups.map((g) => opts.order.reduce((s, b) => s + (g.parts[b] || 0), 0));
    const max = niceMax(Math.max(...totals, 1));
    const old = box._segs || new Map();
    const svg = svgEl(null, "svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.aria });
    for (let i = 0; i <= 4; i++) {
      const y = m.t + ih - (ih * i) / 4;
      svgEl(svg, "line", { x1: m.l, x2: W - m.r, y1: y, y2: y, class: i === 0 ? "base" : "grid" });
      svgEl(svg, "text", { x: m.l - 6, y: y + 4, "text-anchor": "end" }, (opts.axis || money)((max * i) / 4));
    }
    const step = iw / groups.length, bw = Math.min(opts.barMax || 34, Math.max(3, step - 4));
    const segs = new Map();
    groups.forEach((g, i) => {
      const x = m.l + i * step + (step - bw) / 2;
      let base = m.t + ih;
      const present = opts.order.filter((b) => g.parts[b] > 0);
      present.forEach((b, j) => {
        const h = (g.parts[b] / max) * ih;
        const top = j === present.length - 1;
        const y = base - h;
        const key = `${g.key}|${b}`;
        const prev = old.get(key);
        // the 2px gap between segments is a surface-colored stroke on the top edge
        const r = svgEl(svg, "rect", {
          x, width: bw, y: prev ? prev.y : m.t + ih, height: prev ? prev.h : 0,
          rx: top ? Math.min(3, bw / 2) : 0, class: "seg" + (g.faded ? " faded" : ""),
          style: `fill:var(${opts.colorVar(b)})`, tabindex: "-1",
        });
        tween(r, { y, height: Math.max(0, h) });
        segs.set(key, { y, h });
        attachTip(r, money(g.parts[b]), `${b} · ${g.label}`,
                  `${num(g.counts ? g.counts[b] : 0)} contracts${g.faded ? " · still filling in" : ""}`);
        base = y;
      });
      // one hit area per column for the whole total
      const hit = svgEl(svg, "rect", { x: m.l + i * step, y: m.t, width: step, height: ih, fill: "transparent", class: "hit" });
      attachTip(hit, money(totals[i]), g.label, opts.detail ? opts.detail(g) : null);
      if (g.showLabel !== false) {
        svgEl(svg, "text", { x: x + bw / 2, y: H - 18, "text-anchor": "middle" }, g.label);
        if (g.sub) svgEl(svg, "text", { x: x + bw / 2, y: H - 4, "text-anchor": "middle", class: "sub" }, g.sub);
      }
    });
    box.replaceChildren(svg);
    box._segs = segs;
  }

  /* -------------------------------------------- the recompete wave */
  function wave(box, rows, colorVar) {
    const keyOf = (r) => `${r.fy}-${r.q}`;
    const by = new Map();
    for (const r of rows) {
      const k = keyOf(r);
      if (!by.has(k)) by.set(k, { key: k, fy: r.fy, q: r.q, label: `Q${r.q}`, sub: r.q === 1 || !by.size ? fyLabel(r.fy) : "",
                                  parts: {}, counts: {}, n: 0, amount: 0 });
      const g = by.get(k);
      g.parts[r.branch] = (g.parts[r.branch] || 0) + Number(r.amount);
      g.counts[r.branch] = (g.counts[r.branch] || 0) + Number(r.n);
      g.n += Number(r.n); g.amount += Number(r.amount);
    }
    const groups = [...by.values()].sort((a, b) => a.fy - b.fy || a.q - b.q);
    if (groups.length) groups[0].sub = fyLabel(groups[0].fy);
    stacked(box, groups, {
      order: ["Navy", "Army", "Air Force", "DLA", "DISA", "Other DoD"], colorVar, height: 270,
      aria: "Contract dollars reaching their final end date in each fiscal quarter, by branch",
      empty: "No contracts end in this window.",
      detail: (g) => `${num(g.n)} contracts reach their final end date in fiscal ${g.fy}, quarter ${g.q}`,
    });
    return groups;
  }

  /* -------------------------------------------- new contracts each month */
  function newAwards(box, rows, colorVar) {
    const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const by = new Map();
    for (const r of rows) {
      const k = r.month.slice(0, 7);
      if (!by.has(k)) {
        const mi = Number(k.slice(5, 7)) - 1;
        by.set(k, { key: k, label: M[mi], showLabel: mi % 3 === 0, sub: mi === 0 ? k.slice(0, 4) : "",
                    faded: !r.complete, parts: {}, counts: {} });
      }
      const g = by.get(k);
      g.parts[r.branch] = (g.parts[r.branch] || 0) + Number(r.amount);
      g.counts[r.branch] = (g.counts[r.branch] || 0) + Number(r.n);
    }
    const groups = [...by.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
    stacked(box, groups, {
      order: ["Navy", "Army", "Air Force", "DLA", "DISA", "Other DoD"], colorVar, height: 240, barMax: 22,
      aria: "Value of new contracts by the month they started, by branch",
      empty: "No new contracts in the last two years for this place.",
      detail: (g) => {
        const n = Object.values(g.counts).reduce((s, v) => s + v, 0);
        return `${num(n)} new contracts${g.faded ? " · still filling in" : ""}`;
      },
    });
    return groups;
  }

  /* -------------------------------------------- branch small multiples */
  function branchMultiples(box, t, colorVar, fullName) {
    box.replaceChildren();
    if (!t.branches.length) { empty(box); return; }
    const max = Math.max(...t.branches.flatMap((b) => b.values), 1);
    for (const b of t.branches) {
      const fig = document.createElement("figure");
      fig.className = "sm";
      const cap = document.createElement("figcaption");
      const last = t.fys.indexOf(t.last_full_fy);
      const now = b.values[last], before = b.values[last - 1];
      cap.innerHTML = "";
      const name = document.createElement("b");
      name.textContent = b.branch;
      const ch = document.createElement("span");
      ch.className = "muted";
      ch.textContent = before ? ` ${now >= before ? "+" : "−"}${Math.abs(Math.round(100 * (now - before) / before))}% in fiscal ${t.last_full_fy}` : "";
      cap.append(name, ch);
      fig.appendChild(cap);
      const W = 240, H = 110, ml = 4, mb = 18, ih = H - mb - 6;
      const svg = svgEl(fig, "svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${fullName(b.branch)} by fiscal year` });
      const step = (W - ml * 2) / t.fys.length, bw = Math.min(26, step - 8);
      svgEl(svg, "line", { x1: 0, x2: W, y1: H - mb, y2: H - mb, class: "base" });
      t.fys.forEach((fy, i) => {
        const v = b.values[i], h = (v / max) * ih, x = ml + i * step + (step - bw) / 2;
        const partial = fy > t.last_full_fy;
        const r = svgEl(svg, "rect", { x, width: bw, y: H - mb, height: 0, rx: 2, class: "sm-bar" + (partial ? " faded" : ""),
                                       style: `fill:var(${colorVar(b.branch)})` });
        tween(r, { y: H - mb - h, height: h }, 600);
        attachTip(r, money(v), `${fullName(b.branch)} · fiscal ${fy}`, partial ? "Still filling in" : null);
        svgEl(svg, "text", { x: x + bw / 2, y: H - 4, "text-anchor": "middle" }, fyLabel(fy));
      });
      box.appendChild(fig);
    }
  }

  /* -------------------------------------------- this year's pace */
  // Running total of every DoD contract dollar by fiscal month: this year against the last four.
  function pace(box, monthly) {
    box.replaceChildren();
    if (!monthly.length) { empty(box); return; }
    const byFy = new Map();
    for (const r of monthly) {
      const fm = ((Number(r.month.slice(5, 7)) + 2) % 12);          // Oct = 0
      if (!byFy.has(r.fiscal_year)) byFy.set(r.fiscal_year, []);
      byFy.get(r.fiscal_year)[fm] = { amount: Number(r.amount), complete: r.complete };
    }
    const fys = [...byFy.keys()].sort();
    const lines = fys.map((fy) => {
      let run = 0;
      const pts = [];
      byFy.get(fy).forEach((p, i) => { if (p) { run += p.amount; pts.push({ i, v: run, complete: p.complete }); } });
      return { fy, pts };
    });
    const W = Math.max(box.clientWidth || 640, 320), H = 300, m = { t: 14, r: 64, b: 26, l: 56 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const max = niceMax(Math.max(...lines.flatMap((l) => l.pts.map((p) => p.v)), 1));
    const x = (i) => m.l + (iw * i) / 11, y = (v) => m.t + ih - (ih * v) / max;
    const svg = svgEl(box, "svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
      "aria-label": "Running total of Defense contract obligations through each fiscal year" });
    for (let i = 0; i <= 4; i++) {
      const yy = m.t + ih - (ih * i) / 4;
      svgEl(svg, "line", { x1: m.l, x2: W - m.r, y1: yy, y2: yy, class: i === 0 ? "base" : "grid" });
      svgEl(svg, "text", { x: m.l - 6, y: yy + 4, "text-anchor": "end" }, money((max * i) / 4));
    }
    ["Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep"].forEach((mo, i) =>
      svgEl(svg, "text", { x: x(i), y: H - 8, "text-anchor": "middle", class: i === 11 ? "strong" : "" }, mo));
    const current = fys[fys.length - 1];
    const labels = [];
    for (const l of lines) {
      const isNow = l.fy === current;
      const done = l.pts.filter((p) => p.complete), open = l.pts.filter((p, k) => !p.complete || (l.pts[k + 1] && !l.pts[k + 1].complete));
      const d = (pts) => pts.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
      if (done.length) svgEl(svg, "path", { d: d(done), class: "pace" + (isNow ? " cur" : "") });
      if (open.length > 1) svgEl(svg, "path", { d: d(open), class: "pace open" + (isNow ? " cur" : "") });
      const lastPt = l.pts[l.pts.length - 1];
      if (lastPt) {
        svgEl(svg, "circle", { cx: x(lastPt.i), cy: y(lastPt.v), r: isNow ? 4 : 2.5, class: "pace-dot" + (isNow ? " cur" : "") });
        labels.push({ x: x(lastPt.i) + 7, y: y(lastPt.v) + 4, cur: isNow, text: `${fyLabel(l.fy)}${lastPt.i < 11 ? " so far" : ""}` });
      }
    }
    // end labels: nudge apart so years that finish close together stay readable
    for (const group of [labels.filter((l) => l.x > W - m.r - 10), labels.filter((l) => l.x <= W - m.r - 10)]) {
      group.sort((a, b) => a.y - b.y);
      for (let k = 1; k < group.length; k++) if (group[k].y - group[k - 1].y < 13) group[k].y = group[k - 1].y + 13;
    }
    for (const l of labels) svgEl(svg, "text", { x: l.x, y: l.y, class: "pace-label" + (l.cur ? " cur" : "") }, l.text);
    // crosshair: every year's running total at the hovered month
    const cross = svgEl(svg, "line", { y1: m.t, y2: m.t + ih, class: "cross", visibility: "hidden" });
    const hit = svgEl(svg, "rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" });
    const names = ["October", "November", "December", "January", "February", "March", "April", "May", "June", "July", "August", "September"];
    hit.addEventListener("pointermove", (e) => {
      const bx = svg.getBoundingClientRect();
      const px = ((e.clientX - bx.left) / bx.width) * W;
      const i = Math.max(0, Math.min(11, Math.round(((px - m.l) / iw) * 11)));
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      const vals = lines.map((l) => { const p = l.pts.find((q) => q.i === i); return p ? `${fyLabel(l.fy)}: ${money(p.v)}${p.complete ? "" : " (filling in)"}` : null; })
        .filter(Boolean).reverse();
      Viz.showTip(e, `Through ${names[i]}`, vals.join(" · "));
    });
    hit.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); Viz.hideTip(); });
  }

  /* -------------------------------------------- top companies' ranks (bump chart) */
  function bump(box, t, onPick, niceName) {
    box.replaceChildren();
    const cos = t.companies;
    if (!cos.length) { empty(box); return; }
    const fys = t.fys.filter((fy) => fy <= t.last_full_fy);
    const idx = fys.map((fy) => t.fys.indexOf(fy));
    const W = Math.max(box.clientWidth || 700, 340), small = W < 600;
    const maxRank = 15, rowH = small ? 22 : 26;
    const m = { t: 22, r: small ? 120 : 230, b: 10, l: small ? 30 : 44 };
    const H = m.t + rowH * (maxRank - 1) + m.b + 16;
    const x = (k) => m.l + ((W - m.l - m.r) * k) / Math.max(fys.length - 1, 1);
    const y = (rank) => m.t + rowH * (Math.min(rank, maxRank + 0.6) - 1);
    const svg = svgEl(box, "svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
      "aria-label": `Rank of the ten largest Defense contractors by fiscal year, ${fys[0]} to ${fys[fys.length - 1]}` });
    fys.forEach((fy, k) => svgEl(svg, "text", { x: x(k), y: 12, "text-anchor": "middle", class: "strong" }, fyLabel(fy)));
    for (let r = 1; r <= maxRank; r++) {
      svgEl(svg, "text", { x: m.l - 12, y: y(r) + 4, "text-anchor": "end" }, String(r));
    }
    svgEl(svg, "text", { x: m.l - 12, y: y(maxRank + 0.6) + 4, "text-anchor": "end" }, "lower");
    const groups = [];
    cos.forEach((c) => {
      const g = svgEl(svg, "g", { class: "bump", tabindex: "0", role: "button",
                                  "aria-label": `${niceName(c.name)}: ranked ${c.ranks.filter(Boolean).join(", ")}` });
      const pts = idx.map((i, k) => ({ k, rank: c.ranks[i] || maxRank + 0.6, v: c.values[i] }));
      const d = pts.map((p, k) => `${k ? "L" : "M"}${x(p.k).toFixed(1)},${y(p.rank).toFixed(1)}`).join("");
      const path = svgEl(g, "path", { d, class: "bump-line" });
      pts.forEach((p) => {
        const dot = svgEl(g, "circle", { cx: x(p.k), cy: y(p.rank), r: 4.5, class: "bump-dot" });
        attachTip(dot, p.rank > maxRank ? "Not in the top 15" : `#${p.rank}`, `${niceName(c.name)} · fiscal ${fys[p.k]}`,
                  p.v ? money(p.v) : null);
      });
      const last = pts[pts.length - 1];
      svgEl(g, "text", { x: x(fys.length - 1) + 10, y: y(last.rank) + 4, class: "bump-name" },
            `${last.rank <= maxRank ? last.rank + ". " : ""}${niceName(c.name)}`.slice(0, small ? 16 : 34));
      g.addEventListener("pointerenter", () => { svg.classList.add("focus"); g.classList.add("on"); });
      g.addEventListener("pointerleave", () => { svg.classList.remove("focus"); g.classList.remove("on"); });
      g.addEventListener("focus", () => { svg.classList.add("focus"); g.classList.add("on"); });
      g.addEventListener("blur", () => { svg.classList.remove("focus"); g.classList.remove("on"); });
      g.addEventListener("click", () => onPick(c));
      g.addEventListener("keydown", (e) => { if (e.key === "Enter") onPick(c); });
      groups.push(path);
    });
    // draw the lines in once, the first time the chart scrolls into view
    if (!reduced() && "IntersectionObserver" in window) {
      for (const p of groups) {
        const len = p.getTotalLength();
        p.style.strokeDasharray = `${len}`;
        p.style.strokeDashoffset = `${len}`;
      }
      const io = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        groups.forEach((p, i) => {
          p.style.transition = `stroke-dashoffset 1.1s ease ${i * 60}ms`;
          p.style.strokeDashoffset = "0";
        });
        io.disconnect();
      }, { threshold: 0.1 });
      io.observe(svg);
    }
  }

  /* -------------------------------------------- kinds of work: grew and shrank */
  function industries(box, rows, sentence) {
    box.replaceChildren();
    if (!rows.length) { empty(box, "Needs two complete fiscal years of data."); return; }
    const sorted = [...rows].sort((a, b) => b.change - a.change);
    const max = Math.max(...sorted.map((r) => Math.abs(r.change)), 1);
    for (const r of sorted) {
      const row = document.createElement("div");
      row.className = "dv " + (r.change >= 0 ? "up" : "down");
      const lab = document.createElement("span");
      lab.className = "lab";
      lab.textContent = sentence(r.name);
      lab.title = r.name;
      const track = document.createElement("span");
      track.className = "track";
      const bar = document.createElement("i");
      const w = (30 * Math.abs(r.change)) / max;
      bar.style.width = `${w}%`;
      const val = document.createElement("span");
      val.className = "val";
      val.style[r.change >= 0 ? "left" : "right"] = `calc(${50 + w}% + 4px)`;
      val.textContent = `${r.change >= 0 ? "+" : "−"}${money(Math.abs(r.change))}`;
      track.append(bar, val);
      row.append(lab, track);
      attachTip(row, `${r.change >= 0 ? "+" : "−"}${money(Math.abs(r.change))}`, sentence(r.name),
                `${money(r.before)} → ${money(r.now)}`);
      box.appendChild(row);
    }
  }

  /* -------------------------------------------- the US tile map */
  const TILES = [
    ["AK", 0, 0], ["ME", 10, 0], ["VT", 9, 1], ["NH", 10, 1],
    ["WA", 0, 2], ["ID", 1, 2], ["MT", 2, 2], ["ND", 3, 2], ["MN", 4, 2], ["IL", 5, 2], ["WI", 6, 2], ["MI", 7, 2], ["NY", 8, 2], ["RI", 9, 2], ["MA", 10, 2],
    ["OR", 0, 3], ["NV", 1, 3], ["WY", 2, 3], ["SD", 3, 3], ["IA", 4, 3], ["IN", 5, 3], ["OH", 6, 3], ["PA", 7, 3], ["NJ", 8, 3], ["CT", 9, 3],
    ["CA", 0, 4], ["UT", 1, 4], ["CO", 2, 4], ["NE", 3, 4], ["MO", 4, 4], ["KY", 5, 4], ["WV", 6, 4], ["VA", 7, 4], ["MD", 8, 4], ["DE", 9, 4],
    ["AZ", 1, 5], ["NM", 2, 5], ["KS", 3, 5], ["AR", 4, 5], ["TN", 5, 5], ["NC", 6, 5], ["SC", 7, 5], ["DC", 8, 5],
    ["OK", 3, 6], ["LA", 4, 6], ["MS", 5, 6], ["AL", 6, 6], ["GA", 7, 6],
    ["HI", 0, 7], ["TX", 3, 7], ["FL", 8, 7], ["PR", 10, 7], ["GU", 0, 8], ["VI", 10, 8],
  ];

  // states: [{code, name, values[]}], fyIndex: which year
  function map(box, states, fys, fyIndex, lastFull, onPick) {
    const by = new Map(states.map((s) => [s.code, s]));
    const vals = states.map((s) => s.values[fyIndex]).filter((v) => v > 0);
    const max = Math.max(...vals, 1);
    const ranked = [...states].filter((s) => s.values[fyIndex] > 0).sort((a, b) => b.values[fyIndex] - a.values[fyIndex]);
    const rank = new Map(ranked.map((s, i) => [s.code, i + 1]));
    let svg = box.querySelector("svg");
    const S = 60, G = 4;
    if (!svg) {
      svg = svgEl(box, "svg", { viewBox: `0 0 ${11 * S} ${9 * S}`, role: "group", "aria-label": "Defense contract dollars by state" });
      for (const [code, c, r] of TILES) {
        const g = svgEl(svg, "g", { class: "tile", "data-code": code, tabindex: "0", role: "button" });
        svgEl(g, "rect", { x: c * S + G / 2, y: r * S + G / 2, width: S - G, height: S - G, rx: 5 });
        svgEl(g, "text", { x: c * S + S / 2, y: r * S + S / 2 - 2, "text-anchor": "middle", class: "code" }, code);
        svgEl(g, "text", { x: c * S + S / 2, y: r * S + S / 2 + 14, "text-anchor": "middle", class: "amt" }, "");
        g.addEventListener("click", () => onPick(code));
        g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(code); } });
      }
    }
    const fy = fys[fyIndex];
    for (const g of svg.querySelectorAll(".tile")) {
      const code = g.dataset.code, s = by.get(code), v = s ? s.values[fyIndex] : 0;
      const prev = s && fyIndex > 0 ? s.values[fyIndex - 1] : 0;
      const lvl = Viz.heatLevel(v, max);
      g.style.setProperty("--fill", v ? `var(--s${lvl})` : "var(--line-soft)");
      g.classList.toggle("dark", lvl >= 5);
      g.querySelector(".amt").textContent = v ? money(v) : "";
      const name = s ? s.name : code;
      g.setAttribute("aria-label", `${name}: ${v ? money(v) : "no data"} in fiscal ${fy}`);
      const change = v && prev ? `${v >= prev ? "+" : "−"}${Math.abs(Math.round((100 * (v - prev)) / prev))}% from fiscal ${fy - 1}` : null;
      g.onpointermove = (e) => !states.length ? Viz.showTip(e, name, "Waiting for the first nationwide download") : Viz.showTip(e, v ? money(v) : "No data", `${name} · fiscal ${fy}${fy > lastFull ? " so far" : ""}`,
                                          [rank.get(code) ? `#${rank.get(code)} of ${ranked.length}` : null, change].filter(Boolean).join(" · "));
      g.onpointerleave = Viz.hideTip;
    }
    return ranked;
  }

  return { stacked, wave, newAwards, branchMultiples, pace, bump, industries, map, tween, fyLabel };
})();
