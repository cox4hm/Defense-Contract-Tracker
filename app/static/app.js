/* Defense Contract Tracker: dashboard script (no framework, no chart library). */
"use strict";

const $ = (id) => document.getElementById(id);
const { money, num } = Viz;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const BRANCH_VAR = { "Navy": "--navy", "DLA": "--dla", "Army": "--army", "Air Force": "--af", "DISA": "--disa", "Other DoD": "--other" };
const BRANCH_NAME = { "DLA": "Defense Logistics Agency", "DISA": "Defense Information Systems Agency",
                      "Other DoD": "Other Defense agencies" };
const color = (branch) => `var(${BRANCH_VAR[branch] || "--other"})`;

const ALL_BRANCHES = Object.keys(BRANCH_VAR);
const state = { place: new URLSearchParams(location.search).get("place") || "", window: 24, size: 0, comp: "", q: "",
                branches: new Set(ALL_BRANCHES), sort: "final_end", shown: 25 };
let OV = null;        // /api/overview for the current place
let RW = null;        // /api/runway: the swarm (largest contracts) and the table page
let ROWS = [];        // table rows loaded so far
let TRENDS = null;

/* ------------------------------------------------------------------ text helpers */
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid);
  return n;
}
const parseDate = (iso) => {
  if (!iso) return null;
  if (iso instanceof Date) return iso;
  if (iso.length > 10) return new Date(iso);            // a timestamp: the reader's own time zone
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const monthYear = (iso) => { const d = parseDate(iso); return d ? `${MONTHS[d.getMonth()]} ${d.getFullYear()}` : "–"; };
const fullDate = (iso) => { const d = parseDate(iso); return d ? `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}` : "–"; };
function fromNow(days) {
  if (days === null || days === undefined) return "";
  if (days < 0) return "ended";
  if (days < 7) return "this week";
  if (days < 45) return `in ${days} days`;
  const m = Math.round(days / 30.4);
  return m < 24 ? `in ${m} months` : `in ${(days / 365).toFixed(1)} years`;
}
const ACRONYMS = new Set(["LLC", "LP", "LLP", "BAE", "HII", "CACI", "SAIC", "AECOM", "IT", "US", "USA", "JV", "II",
  "III", "IV", "DBA", "NV", "PC", "CGI", "GDIT", "KBR", "ADS", "MHI", "NNS", "GE", "BWXT", "L3HARRIS", "PAE", "AT&T", "SMS", "DLT"]);
const SMALL_WORDS = new Set(["OF", "AND", "THE", "FOR", "IN", "AT", "ON", "TO", "BY"]);
// "HUNTINGTON INGALLS INDUSTRIES, INC" -> "Huntington Ingalls Industries, Inc."
function nice(name) {
  if (!name) return "Unknown company";
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().split(/(\s+|-|\/)/).map((w, i) => {
    const bare = w.replace(/[^a-z0-9&]/g, "").toUpperCase();
    if (ACRONYMS.has(bare) || (bare.length > 1 && bare.length <= 4 && !/[AEIOUY]/.test(bare))) return w.toUpperCase();
    if (bare === "INC" || bare === "CORP" || bare === "CO" || bare === "LTD") return w.charAt(0).toUpperCase() + w.slice(1).replace(/\.?$/, ".").replace(/,\./, ",");
    if (i > 0 && SMALL_WORDS.has(bare)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join("").replace(/\.\./g, ".");
}
const KEEP = new Set(["USS", "USNS", "CVN", "DDG", "LPD", "LHD", "LHA", "SSN", "SSBN", "CG", "LCS", "ESB", "NAVSEA",
  "NAVFAC", "NAVSUP", "NAVAIR", "SPAWAR", "NAVWAR", "NIWC", "NSWC", "SUPSHIP", "MARMC", "HVAC", "IT", "DOD", "USN",
  "USMC", "USAF", "DLA", "DISA", "NASA", "JBLE", "NAS", "NSA", "NAB", "NNSY", "PSNS", "FFP", "IDIQ", "MATOC", "SATOC",
  "O&M", "R&D", "RDT&E", "C4I", "C5I", "ISR", "AV", "CIO", "ERP", "PM", "SOE", "UAS", "COVID", "II", "III", "IV", "JV"]);
// "IGF::OT::IGF USS SAN ANTONIO (LPD 17) DRYDOCK" -> "IGF::OT::IGF USS San antonio (LPD 17) drydock"
function sentence(s) {
  if (!s) return "";
  s = s.replace(/^IGF::\w+::IGF\s*/i, "");          // an internal accounting tag on many Navy descriptions
  if (s !== s.toUpperCase()) return s;
  let first = true;
  return s.split(/(\s+)/).map((w) => {
    if (/^\s+$/.test(w)) return w;
    const bare = w.replace(/[^A-Za-z0-9&]/g, "").toUpperCase();
    let out;
    if (KEEP.has(bare) || /\d/.test(w) || w.includes("::") || (bare.length >= 2 && bare.length <= 4 && !/[AEIOUY]/.test(bare))) out = w;
    else out = w.toLowerCase();
    if (first && out === w.toLowerCase()) out = out.charAt(0).toUpperCase() + out.slice(1);
    first = false;
    return out;
  }).join("");
}
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

/* ------------------------------------------------------------------ filters */
function matches(r) {
  if (r.days_left > state.window * 30.44) return false;
  if (!state.branches.has(r.branch)) return false;
  if (state.size && r.amount < state.size) return false;
  if (state.comp === "sole" && !r.sole_source) return false;
  if (state.comp === "competed" && (!r.has_detail || r.sole_source)) return false;
  if (state.comp === "setaside" && !r.set_aside_used) return false;
  if (state.q) {
    const hay = `${r.company} ${r.recipient_name} ${r.description} ${r.award_id} ${r.city}`.toLowerCase();
    if (!hay.includes(state.q)) return false;
  }
  return true;
}

/* ------------------------------------------------------------------ place */
const placeQS = () => (state.place ? `place=${encodeURIComponent(state.place)}` : "");
const withPlace = (url) => url + (state.place ? (url.includes("?") ? "&" : "?") + placeQS() : "");
const PLACE_PHRASE = { "": "across the US", hr: "in Hampton Roads", abroad: "performed outside the US" };
function placePhrase(o) { return PLACE_PHRASE[state.place] || `in ${o.place_name}`; }

function renderPlacePicker(o) {
  const sel = $("f-place");
  const keep = sel.value || state.place;
  sel.replaceChildren(
    el("option", { value: "", text: "All of the US (and abroad)" }),
    el("option", { value: "hr", text: "Hampton Roads, Virginia" }),
    el("optgroup", { label: "States" }, o.places.map((p) => el("option", { value: p.code, text: `${p.name} (${num(p.n)} ending)` }))),
    el("option", { value: "abroad", text: "Outside the US" }));
  sel.value = keep;
}

/* ------------------------------------------------------------------ hero */
function renderHero(o) {
  const h = o.headline;
  const n = Number(h.runway_count || 0);
  const end = new Date(); end.setMonth(end.getMonth() + o.runway_months);
  $("place-label").textContent = state.place ? o.place_name : "Every DoD contract, nationwide";
  if (!n && !state.place) {
    $("headline").textContent = "No contract data yet.";
    $("subline").textContent = "The first nationwide download is running. It takes one to two hours; the page fills in as it goes.";
  } else {
    $("headline").replaceChildren(
      el("span", { class: "amt", text: money(h.runway_amount) }),
      `of Defense contract work ${placePhrase(o)} comes up for renewal in the next ${o.runway_months === 24 ? "two years" : o.runway_months + " months"}.`);
    const parts = [`${num(n)} contracts of ${money(o.floor)} or more reach their final end date, options included, by ` +
                   `${MONTHS[end.getMonth()]} ${end.getFullYear()}; ${num(h.next6_count)} of them (${money(h.next6_amount)}) within six months.`];
    if (Number(h.detailed) >= 20) {
      parts.push(`Of those read in full, ${Math.round(100 * h.sole_source / h.detailed)}% weren't competed the last time and ` +
                 `${Math.round(100 * h.set_aside / h.detailed)}% were set aside for small businesses.`);
    }
    $("subline").textContent = parts.join(" ");
  }
  const run = o.last_run;
  const upd = run ? fullDate(run.finished_at) : "never";
  const pending = Number(h.details_pending);
  const notes = [`Updated ${upd} from USAspending.gov, covering ${num(h.scope_awards)} Defense contracts nationwide.`,
                 `Contracts appear about ${Math.round(o.lag_days / 30)} months after signing.`];
  if (!o.running && !o.nationwide_ready) notes.push("The first nationwide download starts when the app starts; until it finishes, only the contracts already loaded are shown.");
  if (o.running) notes.push(o.running.mode === "full" && !o.nationwide_ready
    ? "The first nationwide download is still running; figures grow as it goes."
    : "An update is running now.");
  else if (pending) notes.push(`Still reading ${num(pending)} contract pages; figures sharpen as they arrive.`);
  $("fresh").textContent = notes.join(" ");
}

/* ------------------------------------------------------------------ branch chips */
function renderChips() {
  const box = $("branch-chips");
  box.replaceChildren();
  const counts = {};
  for (const r of RW.branch_counts || []) counts[r.branch] = Number(r.n);
  for (const b of ALL_BRANCHES) {
    if (!counts[b]) continue;
    const chip = el("button", { type: "button", class: "chip", "aria-pressed": String(state.branches.has(b)),
                                title: BRANCH_NAME[b] || b },
      el("span", { class: "dot", style: `background:${color(b)}` }), b, el("span", { class: "n", text: num(counts[b]) }));
    chip.addEventListener("click", () => {
      // first click isolates a branch; clicking the only selected one shows them all again
      const all = state.branches.size === ALL_BRANCHES.length;
      if (all) state.branches = new Set([b]);
      else if (state.branches.has(b) && state.branches.size === 1) state.branches = new Set(ALL_BRANCHES);
      else state.branches.has(b) ? state.branches.delete(b) : state.branches.add(b);
      if (!state.branches.size) state.branches = new Set(ALL_BRANCHES);
      loadTable(true);
    });
    box.appendChild(chip);
  }
}

/* ------------------------------------------------------------------ the runway strip */
let STRIP = null;   // { circles: [[circle, row]], scale }
function radiusScale(maxAmt, k) { return (v) => Math.max(3, 24 * k * Math.sqrt(Math.max(v, 0) / maxAmt)); }

function renderStrip() {
  const box = $("strip");
  box.replaceChildren();
  const rows = RW.swarm || [];
  $("swarm-note").textContent = rows.length < Number(RW.swarm_total)
    ? `Showing the ${num(rows.length)} largest of ${num(RW.swarm_total)} contracts; pick a place or a size to see the rest. The table lists all of them.`
    : "";
  if (!rows.length) { box.appendChild(el("p", { class: "empty", text: "No contracts end in this window here." })); STRIP = null; return; }
  const W = Math.max(box.clientWidth || 900, 320);
  const small = W < 600;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const end = new Date(today); end.setMonth(end.getMonth() + OV.runway_months);
  const m = { l: 6, r: 6 };
  const x = (d) => m.l + (W - m.l - m.r) * (d - today) / (end - today);
  const maxAmt = Math.max(...rows.map((r) => Number(r.amount) || 0), 1);

  // beeswarm: biggest first, each circle as close to the center line as it fits
  let k = 1, placed, extent;
  for (let attempt = 0; attempt < 6; attempt++) {
    const R = radiusScale(maxAmt, k * (small ? 0.75 : 1));
    placed = []; extent = 0;
    const order = [...rows].sort((a, b) => b.amount - a.amount);
    for (const r of order) {
      const cx = x(parseDate(r.final_end)), rad = R(r.amount);
      const near = placed.filter((p) => Math.abs(p.cx - cx) < p.r + rad + 1);
      let y = 0;
      for (let step = 0; step < 400; step++) {
        const cand = step === 0 ? 0 : (step % 2 ? 1 : -1) * Math.ceil(step / 2) * 1.5;
        if (near.every((p) => (p.cx - cx) ** 2 + (p.cy - cand) ** 2 >= (p.r + rad + 0.8) ** 2)) { y = cand; break; }
      }
      placed.push({ cx, cy: y, r: rad, row: r });
      extent = Math.max(extent, Math.abs(y) + rad);
    }
    if (extent <= (small ? 120 : 170)) break;
    k *= 0.82;
  }
  const top = 34, mid = top + extent + 4, H = mid + extent + 34;
  const svg = document.createElementNS(Viz.NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const add = (parent, tag, attrs, text) => {
    const n = document.createElementNS(Viz.NS, tag);
    for (const [a, v] of Object.entries(attrs)) n.setAttribute(a, v);
    if (text !== undefined) n.textContent = text;
    parent.appendChild(n);
    return n;
  };
  // fiscal years begin October 1
  const g = add(svg, "g", { class: "fy" });
  for (let d = new Date(today.getFullYear(), 9, 1); d <= end; d.setFullYear(d.getFullYear() + 1)) {
    if (d <= today) continue;
    const xx = x(d);
    add(g, "line", { x1: xx, x2: xx, y1: 22, y2: H - 22, class: "fyline" });
    const label = small ? `FY${String(d.getFullYear() + 1).slice(2)}` : `Fiscal ${d.getFullYear() + 1} begins`;
    const nearEdge = xx > W - (small ? 40 : 150);
    add(g, "text", { x: nearEdge ? xx - 5 : xx + 5, y: 16, "text-anchor": nearEdge ? "end" : "start" }, label);
  }
  add(svg, "line", { x1: m.l, x2: W - m.r, y1: H - 22, y2: H - 22, class: "axis" });
  const every = small ? 6 : 3;
  for (let i = 0; i <= OV.runway_months; i += 1) {
    const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
    if (d < today || d > end) continue;
    const xx = x(d);
    add(svg, "line", { x1: xx, x2: xx, y1: H - 22, y2: H - 18, class: "axis" });
    if (d.getMonth() % every === 0) {
      add(svg, "text", { x: xx, y: H - 4, "text-anchor": "middle" },
          d.getMonth() === 0 ? String(d.getFullYear()) : MONTHS[d.getMonth()]);
    }
  }
  const t = add(svg, "g", { class: "today" });
  add(t, "line", { x1: m.l, x2: m.l, y1: 22, y2: H - 22 });
  add(t, "text", { x: m.l + 5, y: 16 }, "Today");

  const circles = [];
  // draw small on top of big so nothing hides
  for (const p of [...placed].sort((a, b) => b.r - a.r)) {
    const c = add(svg, "circle", { cx: p.cx.toFixed(1), cy: (mid + p.cy).toFixed(1), r: p.r.toFixed(1),
                                   fill: color(p.row.branch) });
    Viz.attachTip(c, nice(p.row.company), `${money(p.row.amount)} · ${p.row.branch}`,
                  `Final end ${monthYear(p.row.final_end)} (${fromNow(p.row.days_left)})`);
    c.addEventListener("click", () => openAward(p.row.id));
    circles.push([c, p.row]);
  }
  box.appendChild(svg);
  if (!CST_REDUCED()) { svg.classList.add("enter"); requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.remove("enter"))); }
  STRIP = { circles, R: radiusScale(maxAmt, k * (small ? 0.75 : 1)) };
  // size key, same scale as the circles
  const key = $("sizekey");
  key.replaceChildren("Size:");
  for (const v of [1e7, 1e8, 1e9]) {
    if (v > maxAmt * 1.5) continue;
    const r = STRIP.R(v);
    key.append(el("i", { style: `width:${2 * r}px;height:${2 * r}px` }), money(v));
  }
}

/* ------------------------------------------------------------------ the table */
function lastTime(r) {
  if (!r.has_detail) return el("span", { class: "muted", text: "Not read yet" });
  const kids = [];
  kids.push(el("span", { class: "tag" + (r.sole_source ? " strong" : ""),
                         text: r.sole_source ? "Not competed" : (r.offers ? `Competed · ${r.offers} bid${r.offers === 1 ? "" : "s"}` : "Competed") }));
  if (r.set_aside_used) kids.push(el("span", { class: "tag", text: "Set-aside" }));
  return el("span", {}, kids);
}

const CST_REDUCED = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function tableRow(r) {
  const tr = el("tr", { class: "click", tabindex: "0" },
    el("td", { class: "when nowrap" }, monthYear(r.final_end), el("small", { text: fromNow(r.days_left) })),
    el("td", {}, el("span", { class: "co", text: nice(r.company) }),
       el("span", { class: "desc", text: [sentence(r.description) || r.award_id, placeShort(r)].filter(Boolean).join(" · ") })),
    el("td", { class: "hide-sm nowrap" }, el("span", { class: "dot", style: `background:${color(r.branch)}` }), " ", r.branch),
    el("td", { class: "r num nowrap", text: money(r.amount) }),
    el("td", { class: "hide-sm" }, lastTime(r)));
  tr.addEventListener("click", () => openAward(r.id));
  tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openAward(r.id); } });
  return tr;
}
function placeShort(r) {
  if (state.place && state.place !== "abroad") return r.city ? nice(r.city) : "";
  if (r.pop_state) return r.city ? `${nice(r.city)}, ${r.pop_state}` : r.pop_state;
  return "Outside the US";
}

function renderTable() {
  const tb = document.querySelector("#runway-table tbody");
  tb.replaceChildren(...ROWS.map(tableRow));
  const sm = RW.summary;
  if (!ROWS.length) tb.appendChild(el("tr", {}, el("td", { colspan: "5", class: "empty", text: "No contracts match these filters." })));
  $("table-note").textContent = `Showing ${num(ROWS.length)} of ${num(sm.n)} contracts (${money(sm.amount)} obligated).`;
  $("more").hidden = ROWS.length >= Number(sm.n);
}

function runwayQuery(extra = {}) {
  const p = new URLSearchParams({ window: state.window, size: state.size, sort: state.sort, ...extra });
  if (state.place) p.set("place", state.place);
  if (state.comp) p.set("comp", state.comp);
  if (state.q) p.set("q", state.q);
  if (state.branches.size < ALL_BRANCHES.length) p.set("branches", [...state.branches].join(","));
  return "/api/runway?" + p;
}

// swarm=true when the place, window or size change (new circles); otherwise only the table and the dimming
let tableSeq = 0;
async function loadTable(swarm = false) {
  const seq = ++tableSeq;
  const data = await getJSON(runwayQuery({ offset: 0, limit: 25, swarm: swarm ? 1 : 0 }));
  if (seq !== tableSeq) return;                 // a newer request is on its way
  if (swarm) RW = data;
  else RW = { ...RW, rows: data.rows, summary: data.summary };
  ROWS = data.rows;
  if (swarm) { renderChips(); renderStrip(); }
  update();
}

function update() {
  if (STRIP) for (const [c, r] of STRIP.circles) c.classList.toggle("dim", !matches(r));
  for (const chip of $("branch-chips").children) {
    const b = chip.childNodes[1].textContent;
    chip.setAttribute("aria-pressed", String(state.branches.has(b)));
  }
  renderTable();
}

function wireFilters() {
  for (const b of $("f-window").querySelectorAll("button")) {
    b.addEventListener("click", () => {
      state.window = Number(b.dataset.v);
      for (const o of $("f-window").querySelectorAll("button")) o.setAttribute("aria-pressed", String(o === b));
      loadTable(true);
    });
  }
  $("f-size").addEventListener("change", (e) => { state.size = Number(e.target.value); loadTable(true); });
  $("f-comp").addEventListener("change", (e) => { state.comp = e.target.value; loadTable(); });
  let t;
  $("f-q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); loadTable(); }, 250); });
  $("more").addEventListener("click", async () => {
    const data = await getJSON(runwayQuery({ offset: ROWS.length, limit: 25 }));
    ROWS = ROWS.concat(data.rows);
    renderTable();
  });
  for (const b of document.querySelectorAll("#runway-table th button")) {
    b.addEventListener("click", () => {
      state.sort = b.dataset.sort;
      for (const o of document.querySelectorAll("#runway-table th button")) o.removeAttribute("aria-sort");
      b.setAttribute("aria-sort", state.sort === "amount" ? "descending" : "ascending");
      loadTable();
    });
  }
  $("f-place").addEventListener("change", (e) => setPlace(e.target.value));
}

/* ------------------------------------------------------------------ drawer */
const drawer = () => $("drawer");
function openDrawer(kids, hash) {
  const inner = $("d-inner");
  inner.replaceChildren(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  if (!drawer().open) drawer().showModal();
  inner.scrollTop = 0;
  drawer().scrollTop = 0;
  if (hash) history.replaceState(null, "", "#" + hash);
}
function closeBtn() {
  return el("button", { type: "button", class: "close", text: "Close", onclick: () => drawer().close() });
}
function fact(label, value, note) {
  return el("div", {}, el("dt", { text: label }), el("dd", {}, value ?? "–", note ? el("small", { text: note }) : null));
}

function lifeline(a) {
  // start -> today -> current end -> final end (options)
  const s = parseDate(a.start_date), e = parseDate(a.end_date), p = parseDate(a.potential_end_date);
  if (!s || !e) return null;
  const last = p && p > e ? p : e, now = new Date();
  const lo = s, hi = new Date(Math.max(last, now));
  const W = 560, H = 54, x = (d) => 6 + (W - 12) * (d - lo) / Math.max(hi - lo, 1);
  const svg = document.createElementNS(Viz.NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Runs from ${fullDate(a.start_date)} to ${fullDate(a.end_date)}` +
                   (p && p > e ? `, with options to ${fullDate(a.potential_end_date)}` : ""));
  const add = (tag, at, txt) => { const n = document.createElementNS(Viz.NS, tag); for (const [k, v] of Object.entries(at)) n.setAttribute(k, v); if (txt) n.textContent = txt; svg.appendChild(n); };
  add("rect", { x: x(s), y: 14, width: Math.max(x(e) - x(s), 2), height: 10, rx: 2, class: "span" });
  if (p && p > e) add("rect", { x: x(e) + 2, y: 14, width: Math.max(x(p) - x(e) - 2, 2), height: 10, rx: 2, class: "opt" });
  add("line", { x1: x(now), x2: x(now), y1: 6, y2: 32, class: "now" });
  add("text", { x: x(s), y: 46 }, String(s.getFullYear()));
  add("text", { x: x(last), y: 46, "text-anchor": "end" }, String(last.getFullYear()));
  const lab = document.createElement("div");
  lab.className = "life";
  lab.append(svg, el("div", { class: "ramp" },
    el("i", { style: "background:var(--s4)" }), "Current period",
    p && p > e ? el("i", { style: "background:var(--s2)" }) : null, p && p > e ? "Options not yet used" : null,
    el("i", { style: "background:var(--today);width:3px" }), "Today"));
  return lab;
}

function miniList(rows, onPick, right = (r) => money(r.amount)) {
  if (!rows || !rows.length) return el("p", { class: "empty", text: "None." });
  return el("ul", { class: "mini" }, rows.map((r) => el("li", {},
    el("button", { type: "button", onclick: () => onPick(r) },
      el("span", {}, sentence(r.description) || r.award_id || nice(r.name),
         el("small", { text: r.final_end ? `${r.branch || ""} · final end ${monthYear(r.final_end)}` : (r.awards ? `${num(r.awards)} contracts` : "") })),
      el("b", { class: "num", text: right(r) })))));
}

async function openAward(id) {
  let a;
  try { a = await getJSON("/api/award/" + encodeURIComponent(id)); }
  catch { return; }
  const comp = !a.has_detail ? "Not read yet"
    : a.sole_source ? "Not competed" : (a.competed ? sentence(a.competed) : "Not stated");
  openDrawer([
    el("div", { class: "d-top" },
      el("span", { class: "kind" }, el("span", { class: "dot", style: `background:${color(a.branch)}` }),
         `${BRANCH_NAME[a.branch] || a.branch} contract`),
      closeBtn()),
    el("h2", { id: "d-title", text: nice(a.company) }),
    el("p", { class: "lede", text: sentence(a.description) }),
    lifeline(a),
    el("dl", { class: "facts" },
      fact("Obligated so far", money(a.amount), Number(a.outlays) > 0 ? `${money(a.outlays)} paid out` : null),
      fact("Value with all options", money(a.base_and_all_options), a.has_detail ? null : "Not read yet"),
      fact("Final end date", fullDate(a.final_end), a.potential_end_date && a.potential_end_date > a.end_date
           ? `Current period ends ${fullDate(a.end_date)}` : fromNow(Math.round((parseDate(a.final_end) - new Date()) / 864e5))),
      fact("Last time", comp, a.offers ? `${a.offers} bid${a.offers === 1 ? "" : "s"} received` : null),
      fact("Set-aside", a.set_aside ? sentence(a.set_aside.replace(/\.$/, "")) : (a.has_detail ? "None stated" : "–")),
      fact("Pricing", a.pricing ? sentence(a.pricing) : "–"),
      fact("Buying office", a.awarding_office ? nice(a.awarding_office) : (a.awarding_subagency || "–")),
      fact("Work performed in", a.locality ? `${a.locality}, Virginia`
           : [nice(a.city || ""), a.state_name].filter(Boolean).join(", ") || (a.pop_country && a.pop_country !== "USA" ? `Outside the US (${a.pop_country})` : "–")),
      fact("Industry", a.naics_desc ? sentence(a.naics_desc) : "–", a.sector),
      fact("What's bought", a.psc_desc ? sentence(a.psc_desc) : "–"),
      fact("Contract number", a.award_id),
      fact("Holder", nice(a.recipient_name), a.small_business === true ? "Small business" : a.small_business === false ? "Not a small business" : null)),
    el("p", {}, el("a", { href: a.link, target: "_blank", rel: "noopener", text: "Open on USAspending.gov" }),
       " · ", el("button", { type: "button", class: "btn", text: `${nice(a.company)} profile`, onclick: () => openCompany(a.company_key) })),
    a.company_others && a.company_others.length ? el("h3", { text: "This company's other contracts ending soon" }) : null,
    a.company_others && a.company_others.length ? miniList(a.company_others, (r) => openAward(r.id)) : null,
  ], "award=" + encodeURIComponent(id));
}

async function openCompany(key) {
  let c;
  try { c = await getJSON("/api/company/" + encodeURIComponent(key)); }
  catch { return; }
  const branchBox = el("div"), stateBox = el("div"), yearBox = el("div", { class: "chart" });
  openDrawer([
    el("div", { class: "d-top" }, el("span", { class: "kind", text: "Company profile · nationwide" }), closeBtn()),
    el("h2", { id: "d-title", text: nice(c.company) }),
    el("p", { class: "lede", text: [c.main_industry ? sentence(c.main_industry) : null,
                                    c.small_business ? "small business" : null].filter(Boolean).join(" · ") }),
    el("div", { class: "big3" },
      el("div", {}, el("div", { class: "figure", text: money(c.amount) }), el("small", { text: "obligated on its tracked contracts (active in the last five years)" })),
      el("div", {}, el("div", { class: "figure", text: num(c.awards) }), el("small", { text: `contracts of ${money(OV.floor)} and up` })),
      el("div", {}, el("div", { class: "figure", text: money(c.ending_amount) }), el("small", { text: `on ${num(c.ending)} contracts ending in the next two years` }))),
    el("p", {}, el("button", { type: "button", class: "btn", text: "See every Defense contract to this company, any size",
                               onclick: () => openLive(c.main_name || c.company) })),
    el("h3", { text: "New contracts by the fiscal year they started" }), yearBox,
    el("h3", { text: "Who buys from them" }), branchBox,
    el("h3", { text: "Where the work is done" }), stateBox,
    c.subsidiaries.length > 1 ? el("h3", { text: "Registered as" }) : null,
    c.subsidiaries.length > 1 ? miniList(c.subsidiaries, () => {}, (r) => money(r.amount)) : null,
    el("h3", { text: "Contracts ending in the next two years" }),
    miniList(c.ending_list, (r) => openAward(r.id)),
    el("h3", { text: "Largest contracts" }),
    miniList(c.largest, (r) => openAward(r.id)),
  ], "company=" + encodeURIComponent(key));
  Viz.hbars(branchBox, c.by_branch.map((b) => ({ label: BRANCH_NAME[b.branch] || b.branch, value: b.amount,
                                                note: `${num(b.awards)} contracts` })), { format: money });
  Viz.hbars(stateBox, c.by_state.map((b) => ({ label: b.name, value: b.amount, note: `${num(b.awards)} contracts` })),
            { format: money, alt: true });
  Viz.columns(yearBox, { values: c.new_by_year.map((r) => Number(r.amount)), labels: c.new_by_year.map((r) => Charts.fyLabel(r.fy)),
                         tooltips: c.new_by_year.map((r) => [money(r.amount), `Fiscal ${r.fy}`, `${num(r.awards)} new contracts`]),
                         axisFormat: money, height: 170, aria: "New contracts by fiscal year" });
}

/* ------------------------------------------------------------------ any company, live */
async function openLive(name) {
  openDrawer([el("div", { class: "d-top" }, el("span", { class: "kind", text: "Every Defense contract · from USAspending.gov" }), closeBtn()),
              el("h2", { id: "d-title", text: nice(name) }),
              el("p", { class: "lede", text: "Looking this company up on USAspending.gov…" })]);
  let d;
  try { d = await getJSON("/api/lookup?name=" + encodeURIComponent(name)); }
  catch { d = { error: "USAspending.gov didn't answer. Try again in a minute." }; }
  if (d.error) { $("d-inner").querySelector(".lede").textContent = d.error; return; }
  const yearBox = el("div", { class: "chart" }), branchBox = el("div");
  const total = d.by_fy.reduce((s, r) => s + Number(r.amount), 0);
  openDrawer([
    el("div", { class: "d-top" }, el("span", { class: "kind", text: "Every Defense contract · from USAspending.gov" }), closeBtn()),
    el("h2", { id: "d-title", text: nice(d.name) }),
    el("p", { class: "lede", text: d.count
      ? `${num(d.count)} Defense contracts and orders of any size since ${fullDate(d.since)} to companies whose name contains "${d.name}", ${money(total)} obligated in all.`
      : `No Defense prime contracts since ${fullDate(d.since)} under this name. The company may work as a subcontractor or be registered under another name.` }),
    d.count ? el("h3", { text: "Obligated by fiscal year" }) : null, yearBox,
    d.count ? el("h3", { text: "Who buys from them" }) : null, branchBox,
    d.count ? el("h3", { text: `Largest ${Math.min(d.awards.length, 60)} contracts` }) : null,
    d.count ? miniList(d.awards.map((a) => ({ ...a, final_end: a.end_date })), (r) => openAward(r.id)) : null,
  ]);
  if (!d.count) return;
  Viz.columns(yearBox, { values: d.by_fy.map((r) => Number(r.amount)), labels: d.by_fy.map((r) => Charts.fyLabel(r.fy)),
                         tooltips: d.by_fy.map((r) => [money(r.amount), `Fiscal ${r.fy}`]), axisFormat: money, height: 170,
                         aria: "Obligations by fiscal year" });
  Viz.hbars(branchBox, d.by_branch.map((b) => ({ label: b.name, value: b.amount })), { format: money });
}

/* ------------------------------------------------------------------ a state */
async function openState(code) {
  let s;
  try { s = await getJSON("/api/state/" + code); }
  catch { return; }
  const years = s.years.filter((y) => TRENDS && y.fiscal_year <= TRENDS.fys[TRENDS.fys.length - 1]);
  const last = years.filter((y) => !TRENDS || y.fiscal_year <= TRENDS.last_full_fy).slice(-1)[0];
  const yearBox = el("div", { class: "chart" }), branchBox = el("div"), cityBox = el("div");
  const waiting = !OV.nationwide_ready && !years.length;
  openDrawer([
    el("div", { class: "d-top" }, el("span", { class: "kind", text: "State profile" }), closeBtn()),
    el("h2", { id: "d-title", text: s.name }),
    el("p", { class: "lede", text: waiting ? WAITING
      : last ? `${money(last.amount)} in Defense contracts in fiscal ${last.fiscal_year}, #${last.rank} among states and territories.` : "" }),
    el("div", { class: "big3" },
      el("div", {}, el("div", { class: "figure", text: money(s.runway.amount) }), el("small", { text: `on ${num(s.runway.n)} contracts ending in the next two years` })),
      el("div", {}, el("div", { class: "figure", text: last ? `#${last.rank}` : "–" }), el("small", { text: "rank by Defense contract dollars" })),
      el("div", {}, el("button", { type: "button", class: "btn primary", text: `Show ${s.name} on this page`,
                                   onclick: () => { drawer().close(); setPlace(code); document.getElementById("runway").scrollIntoView({ behavior: CST_REDUCED() ? "auto" : "smooth" }); } }))),
    el("h3", { text: "Every Defense contract dollar, by fiscal year" }), yearBox,
    el("h3", { text: "Who buys there (contracts still running)" }), branchBox,
    el("h3", { text: "Largest contractors there" }),
    miniList(s.companies.map((c) => ({ ...c, name: c.company })), (r) => openCompany(r.key)),
    el("h3", { text: "Largest contracts ending soon" }),
    miniList(s.ending, (r) => openAward(r.id)),
    el("h3", { text: "Cities with the most work" }), cityBox,
  ], "state=" + code);
  Viz.columns(yearBox, { values: years.map((y) => Number(y.amount)), labels: years.map((y) => Charts.fyLabel(y.fiscal_year)),
                         faded: years.map((y) => TRENDS && y.fiscal_year > TRENDS.last_full_fy),
                         tooltips: years.map((y) => [money(y.amount), `Fiscal ${y.fiscal_year}`, `#${y.rank} among states`]),
                         axisFormat: money, height: 170, aria: `${s.name} by fiscal year` });
  Viz.hbars(branchBox, s.by_branch.map((b) => ({ label: BRANCH_NAME[b.branch] || b.branch, value: b.amount, note: `${num(b.awards)} contracts` })),
            { format: money });
  Viz.hbars(cityBox, s.cities.map((c) => ({ label: nice(c.name), value: c.amount, note: `${num(c.awards)} contracts` })),
            { format: money, alt: true });
}

/* ------------------------------------------------------------------ what changed */
const KIND = { new_award: "New contract", extended: "Extended", value_up: "Grew" };
function renderFeed(events) {
  const ul = $("feed");
  ul.replaceChildren();
  if (!events.length) {
    ul.appendChild(el("li", { style: "display:block" }, el("span", { class: "empty", text: "Changes show up here starting with the second daily update." })));
    return;
  }
  for (const e of events) {
    ul.appendChild(el("li", {},
      el("span", { class: "k" }, KIND[e.kind] || e.kind, el("br"), fullDate(e.created_at)),
      el("button", { type: "button", onclick: () => e.generated_id && openAward(e.generated_id) },
         el("b", { text: e.who ? e.title.split(e.who).join(nice(e.who)) : e.title }),
         el("span", { class: "d", text: sentence(e.detail || "") }))));
  }
}

/* ------------------------------------------------------------------ companies */
function wireSearch() {
  const input = $("co-search"), out = $("co-results");
  let t, seq = 0;
  const close = () => { out.hidden = true; out.replaceChildren(); };
  input.addEventListener("input", () => {
    clearTimeout(t);
    const q = input.value.trim();
    if (q.length < 2) { close(); return; }
    t = setTimeout(async () => {
      const my = ++seq;
      out.hidden = false;
      out.replaceChildren(el("li", { class: "muted", text: "Searching…" }));
      let r;
      try { r = await getJSON("/api/search?q=" + encodeURIComponent(q)); } catch { r = { local: [], remote: [] }; }
      if (my !== seq) return;
      const items = [
        ...r.local.map((c) => el("li", {}, el("button", { type: "button", onclick: () => { close(); openCompany(c.key); } },
          el("span", { text: nice(c.company) }), el("small", { text: `${num(c.awards)} tracked contracts · ${money(c.amount)}` })))),
        ...r.remote.map((n) => el("li", {}, el("button", { type: "button", onclick: () => { close(); openLive(n); } },
          el("span", { text: nice(n) }), el("small", { text: "Look up every Defense contract (any size) on USAspending.gov" })))),
      ];
      out.replaceChildren(...(items.length ? items : [el("li", { class: "muted", text: "No company by that name." })]));
    }, 250);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
    if (e.key === "Enter" && input.value.trim().length >= 2) { close(); openLive(input.value.trim()); }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".co-search")) close(); });
}

function renderCompanies(list) {
  const box = $("co-list");
  box.replaceChildren();
  if (!list.length) { box.appendChild(el("p", { class: "empty", text: "No companies loaded yet." })); return; }
  list.slice(0, 25).forEach((c, i) => {
    const row = el("button", { type: "button", class: "co-row" },
      el("span", { class: "rank", text: String(i + 1) }),
      el("span", { class: "nm" }, nice(c.company),
         el("small", { text: [(c.branches || []).join(", "), c.main_industry ? sentence(c.main_industry) : null,
                              !state.place && c.main_state ? `mostly ${c.main_state}` : null].filter(Boolean).join(" · ") })),
      el("span", {},
         el("span", { class: "bars", "aria-hidden": "true" }, el("i", { style: `width:${Math.min(100, 100 * c.ending_amount / Math.max(c.amount, 1))}%` })),
         el("span", { class: "share", text: `${Math.round(100 * c.ending_amount / Math.max(c.amount, 1))}% ending in two years` })),
      el("span", { class: "fig" }, money(c.amount), el("small", { text: Number(c.ending_amount) ? `${money(c.ending_amount)} ending` : "none ending" })));
    row.addEventListener("click", () => openCompany(c.key));
    box.appendChild(row);
  });
}

/* ------------------------------------------------------------------ follow the money (Sankey) */
function renderFlow(f) {
  const box = $("flow");
  box.replaceChildren();
  if (!f.links.length) { box.appendChild(el("p", { class: "empty", text: "Nothing to show yet." })); return; }
  $("flow-intro").textContent = `${money(f.total)} obligated on ${num(f.companies)} companies' contracts that are still running ` +
    `(${f.place_name}), from the branch that buys, to the kind of work, to the company that does it. Hover a band for its amount.`;
  const W = Math.max(box.clientWidth, 760), H = 560;
  const cols = { b: 0, s: 1, c: 2 };
  const nodes = new Map();
  const node = (id) => nodes.get(id) || nodes.set(id, { id, col: cols[id[0]], name: id.slice(2), in: 0, out: 0 }).get(id);
  for (const l of f.links) { node(l.source).out += l.value; node(l.target).in += l.value; }
  const colNodes = [[], [], []];
  for (const n of nodes.values()) { n.value = Math.max(n.in, n.out); colNodes[n.col].push(n); }
  const order = (a, b) => (a.name.startsWith("All other") ? 1 : b.name.startsWith("All other") ? -1 : b.value - a.value);
  colNodes.forEach((c) => c.sort(order));
  const pad = 8, top = 24;
  const ky = Math.min(...colNodes.map((c) => (H - top - pad * (c.length - 1)) / c.reduce((s, n) => s + n.value, 0)));
  const xs = [140, W * 0.45, W - 270], nw = 10;
  colNodes.forEach((c, ci) => { let y = top; for (const n of c) { n.x = xs[ci]; n.y = y; n.h = Math.max(n.value * ky, 1.5); y += n.h + pad; n.oy = n.y; n.iy = n.y; } });
  const svg = document.createElementNS(Viz.NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Flow of contract dollars from military branch to industry to company");
  const add = (p, tag, at, txt) => { const n = document.createElementNS(Viz.NS, tag); for (const [k, v] of Object.entries(at)) n.setAttribute(k, v); if (txt !== undefined) n.textContent = txt; p.appendChild(n); return n; };
  for (const [i, t] of ["Who buys", "Kind of work", "Who does it"].entries()) {
    add(svg, "text", { x: xs[i] + (i === 0 ? -8 : nw + 8) - (i === 2 ? 0 : 0), y: 12, "text-anchor": i === 0 ? "end" : "start", style: "fill:var(--muted);font-size:12px" }, t);
  }
  const links = [...f.links].sort((a, b) => order(nodes.get(a.target), nodes.get(b.target)));
  for (const l of links) {
    const s = nodes.get(l.source), t = nodes.get(l.target), w = l.value * ky;
    const y0 = s.oy + w / 2, y1 = t.iy + w / 2; s.oy += w; t.iy += w;
    const x0 = s.x + nw, x1 = t.x, mx = (x0 + x1) / 2;
    const p = add(svg, "path", { d: `M${x0},${y0} C${mx},${y0} ${mx},${y1} ${x1},${y1}`, "stroke-width": Math.max(w, 1),
                                 class: s.col === 0 ? "s1" : "s2", style: s.col === 0 ? `stroke:${color(s.name)}` : "" });
    Viz.attachTip(p, money(l.value), `${s.name} → ${t.col === 2 ? nice(t.name) : t.name}`);
  }
  const short = (t, n) => (t.length > n ? t.slice(0, n - 1) + "…" : t);
  colNodes.forEach((c) => {
    let lastY = -Infinity;
    for (const n of c) {
      const g = add(svg, "g", { class: "node" });
      const r = add(g, "rect", { x: n.x, y: n.y, width: nw, height: n.h, style: n.col === 0 ? `fill:${color(n.name)}` : "" });
      const name = n.col === 2 ? nice(n.name) : n.name;
      Viz.attachTip(r, money(n.value), name);
      // labels sit at the node's middle; skip one that would collide with the label above (the tooltip still has it)
      const y = Math.max(n.y + n.h / 2 + 4, lastY + 15);
      if (y > n.y + n.h + 10) continue;
      lastY = y;
      const left = n.col === 0;
      const tx = add(g, "text", { x: left ? n.x - 8 : n.x + nw + 6, y, "text-anchor": left ? "end" : "start" });
      add(tx, "tspan", {}, short(name, n.col === 2 ? 30 : 34));
      add(tx, "tspan", { class: "v", dx: 6 }, money(n.value));
    }
  });
  const wrap = el("div", { style: "overflow-x:auto" });
  wrap.appendChild(svg);
  box.appendChild(wrap);
}

/* ------------------------------------------------------------------ fiscal calendar */
function renderCalendar(m) {
  const cal = $("cal");
  cal.replaceChildren();
  const rows = m.monthly;
  if (!rows.length) { cal.appendChild(el("p", { class: "empty", text: "Nothing to show yet." })); return; }
  const fys = [...new Set(rows.map((r) => r.fiscal_year))].sort();
  const byKey = new Map(rows.map((r) => [r.month.slice(0, 7), r]));
  const complete = rows.filter((r) => r.complete);
  const max = Math.max(...complete.map((r) => Number(r.amount)), 1);
  const order = [9, 10, 11, 0, 1, 2, 3, 4, 5, 6, 7, 8];   // Oct .. Sep
  cal.appendChild(el("span", { class: "h", role: "columnheader", text: "" }));
  for (const mi of order) cal.appendChild(el("span", { class: "h" + (mi === 8 ? " sep" : ""), role: "columnheader", text: MONTHS[mi] }));
  const today = new Date();
  for (const fy of fys) {
    cal.appendChild(el("span", { class: "y", role: "rowheader", text: `FY${String(fy).slice(2)}` }));
    for (const mi of order) {
      const year = mi >= 9 ? fy - 1 : fy;
      const key = `${year}-${String(mi + 1).padStart(2, "0")}`;
      const r = byKey.get(key);
      const d = new Date(year, mi, 1);
      const cell = el("span", { class: "cell", role: "cell", tabindex: r ? "0" : null });
      if (d > today) cell.classList.add("future");
      else if (r && !r.complete) cell.classList.add("pending");
      else if (r) {
        const lvl = Math.max(1, Math.min(7, Math.ceil(7 * Number(r.amount) / max)));
        cell.style.background = `var(--s${lvl})`;
      }
      if (r && d <= today) {
        Viz.attachTip(cell, money(r.amount), `${MONTHS[mi]} ${year} (fiscal ${fy})`, r.complete ? null : "Still filling in");
        cell.setAttribute("aria-label", `${MONTHS[mi]} ${year}: ${money(r.amount)}${r.complete ? "" : ", still filling in"}`);
      }
      cal.appendChild(cell);
    }
  }
  const ramp = $("cal-ramp");
  ramp.replaceChildren("Less", ...[1, 2, 3, 4, 5, 6, 7].map((i) => el("i", { style: `background:var(--s${i})` })), "More",
                       el("i", { class: "pend", style: "margin-left:14px" }), "Still filling in");
  // the September rush, from complete fiscal years
  const sep = complete.filter((r) => r.month.slice(5, 7) === "09").map((r) => Number(r.amount));
  const other = complete.filter((r) => r.month.slice(5, 7) !== "09").map((r) => Number(r.amount));
  if (sep.length && other.length) {
    const ratio = (sep.reduce((a, b) => a + b) / sep.length) / (other.reduce((a, b) => a + b) / other.length);
    $("sep-callout").textContent = ratio >= 1.15
      ? `September brings ${ratio.toFixed(1)}× a typical month's contract dollars.`
      : "Here, September isn't much busier than other months.";
  }
}

/* ------------------------------------------------------------------ small business */
function renderSmall(m) {
  const fy = m.fy_totals.filter((r) => r.total && r.small_business !== null);
  const last = fy.filter((r) => r.fiscal_year <= m.fiscal_year).slice(-1)[0];
  if (last) {
    $("small-intro").textContent = `In fiscal ${last.fiscal_year}, small businesses received ${money(last.small_business)} of the ` +
      `${money(last.total)} the Defense Department obligated on contracts (${Math.round(100 * last.small_business / last.total)}%). ` +
      "The federal government's goal across all agencies is 23%.";
  }
  Viz.columns($("sb-share"), {
    values: fy.map((r) => 100 * r.small_business / r.total),
    labels: fy.map((r) => `FY${String(r.fiscal_year).slice(2)}`),
    faded: fy.map((r) => r.fiscal_year > m.fiscal_year),
    tooltips: fy.map((r) => [`${(100 * r.small_business / r.total).toFixed(1)}%`, `Fiscal ${r.fiscal_year}`,
                             `${money(r.small_business)} of ${money(r.total)}${r.fiscal_year > m.fiscal_year ? " · still filling in" : ""}`]),
    axisFormat: (v) => `${Math.round(v)}%`, height: 220, aria: "Small business share by fiscal year",
    max: Math.max(20, Math.ceil(Math.max(...fy.map((r) => 100 * r.small_business / r.total), 1) / 20) * 20),
  });
  $("sb-fy").textContent = `Fiscal ${m.fiscal_year}, every Defense contract, by dollars obligated.`;
  $("comp-note").textContent = `Contracts ending in the next two years (${m.place_name}) whose award page has been read.`;
  Viz.hbars($("sb-top"), (m.categories.sb_recipient || []).slice(0, 10).map((r) => ({ label: nice(r.name), value: r.amount })),
            { format: money });
  Viz.hbars($("competition"), m.competition.map((r) => ({ label: r.name, value: r.awards, note: money(r.amount) })),
            { format: (v) => `${num(v)} contracts`, empty: "Contract pages are still being read." });
  Viz.hbars($("setasides"), m.set_asides.filter((r) => r.name !== "None")
            .map((r) => ({ label: r.name, value: r.awards, note: money(r.amount) })),
            { format: (v) => `${num(v)} contracts`, alt: true, empty: "None among the contracts read so far." });
}

/* ------------------------------------------------------------------ kits */
function renderKits(k) {
  const sm = k.summary || {};
  const stats = $("kit-stats");
  stats.replaceChildren();
  if (!Number(sm.contracts)) {
    stats.appendChild(el("p", { class: "empty", text: "Kit-program data hasn't loaded yet; it arrives with the next update." }));
  } else {
    stats.append(
      el("div", {}, el("div", { class: "figure", text: money(sm.obligated) }), el("small", { text: "obligated through the program since 2021" })),
      el("div", {}, el("div", { class: "figure", text: num(sm.orders) }), el("small", { text: `orders under ${num(sm.contracts)} master contracts held by ${num(sm.holders)} companies` })),
      el("div", {}, el("div", { class: "figure", text: monthYear(sm.order_end) }), el("small", { text: "the last month orders can be placed under these master contracts" })));
  }
  Viz.hbars($("kit-holders"), k.holders.map((h) => ({ label: nice(h.holder), value: h.obligated,
                                                     sub: `${num(h.orders)} orders · ${num(h.contracts)} master contract${h.contracts > 1 ? "s" : ""}` })),
            { format: money });
  const ul = $("kit-orders");
  ul.replaceChildren();
  for (const o of k.orders) {
    ul.appendChild(el("li", {}, el("div", {},
      el("span", {}, sentence((o.description || "").replace(/^\d+!/, "")) || o.piid,
         el("small", { text: `${nice(o.holder)} · ${monthYear(o.start_date)} · ${o.piid}` })),
      el("b", { class: "num", text: money(o.amount) }))));
  }
  if (!k.orders.length) ul.appendChild(el("li", { class: "empty", text: "No orders loaded yet." }));
  const t = $("kit-suppliers");
  t.replaceChildren(el("thead", {}, el("tr", {}, el("th", { text: "Supplier" }), el("th", { text: "Buys for" }),
                                         el("th", { class: "r", text: "Subcontracts" }), el("th", { class: "r", text: "Amount" }))));
  const tb = el("tbody");
  for (const s of k.suppliers) {
    tb.appendChild(el("tr", {}, el("td", { text: nice(s.sub_name) }), el("td", { class: "muted", text: nice(s.prime_recipient) }),
                      el("td", { class: "r", text: num(s.subawards) }), el("td", { class: "r num", text: money(s.amount) })));
  }
  if (!k.suppliers.length) {
    tb.appendChild(el("tr", {}, el("td", { colspan: "4", class: "empty",
      text: Number(sm.contracts) ? "None reported. Primes only have to report subcontracts of $30,000 or more, and on this program's largest orders they reported none."
                                 : "No supplier data yet." })));
  }
  t.appendChild(tb);
}

/* ------------------------------------------------------------------ watchlist */
function renderWatch(list) {
  const box = $("watchlist");
  box.replaceChildren();
  for (const c of list) {
    const found = Number(c.award_count || 0);
    box.appendChild(el("article", {},
      el("h3", { text: c.display_name }),
      el("p", { class: "meta", text: c.checked_at === null ? "Not checked yet."
        : found ? `${num(found)} Defense contracts in the last five years · largest ${Math.min(found, 50)} total ${money(c.total_amount)}`
                : "No Defense prime contracts found under this name or ID. The company may work as a subcontractor, sell through other companies, or be registered under a different ID." }),
      c.note ? el("p", { class: "small muted", text: c.note }) : null,
      el("ul", {}, c.awards.map((a) => el("li", {},
        el("span", { text: `${sentence(a.description) || a.award_id}` }),
        el("b", { class: "num nowrap", text: money(a.amount) }))))));
  }
}

/* ------------------------------------------------------------------ the recompete wave, new contracts */
const colorVar = (b) => BRANCH_VAR[b] || "--other";
function branchKey(box) {
  box.replaceChildren(...ALL_BRANCHES.map((b) => el("span", {}, el("span", { class: "dot", style: `background:${color(b)}` }), b)));
}
function renderWave(rows) {
  const groups = Charts.wave($("wave"), rows, colorVar);
  if (!groups.length) { $("wave-callout").textContent = ""; return; }
  const top = groups.reduce((a, b) => (b.amount > a.amount ? b : a));
  $("wave-callout").textContent = `The biggest quarter is fiscal ${top.fy} Q${top.q}: ${money(top.amount)} across ${num(top.n)} contracts.`;
}
function renderNew(rows) {
  const groups = Charts.newAwards($("new-awards"), rows, colorVar);
  const done = groups.filter((g) => !g.faded);
  const last12 = done.slice(-12), prev12 = done.slice(-24, -12);
  const sum = (gs) => gs.reduce((s, g) => s + Object.values(g.parts).reduce((a, b) => a + b, 0), 0);
  const cnt = (gs) => gs.reduce((s, g) => s + Object.values(g.counts).reduce((a, b) => a + b, 0), 0);
  $("new-callout").textContent = last12.length >= 6
    ? `${num(cnt(last12))} new contracts worth ${money(sum(last12))} started in the last ${last12.length} complete months` +
      (prev12.length === last12.length ? `, ${sum(last12) >= sum(prev12) ? "up" : "down"} from ${money(sum(prev12))} in the ${prev12.length} months before.` : ".")
    : "";
}

/* ------------------------------------------------------------------ trends, map */
let MAP_FY = null;
const WAITING = "Waiting for the first nationwide download. Totals by state, branch and company arrive when it finishes (about one to two hours).";
function renderTrends(t) {
  TRENDS = t;
  if (!t.fys.length) {
    for (const id of ["branch-sm", "pace", "bump", "industries", "map-top"]) $(id).replaceChildren(el("p", { class: "empty", text: WAITING }));
    Charts.map($("map"), [], [null], 0, 0, openState);       // the empty map, so the section keeps its shape
    $("map-play").hidden = true;
    return;
  }
  $("map-play").hidden = false;
  const full = t.fys.indexOf(t.last_full_fy);
  MAP_FY = full >= 0 ? full : t.fys.length - 1;
  const seg = $("map-fy");
  seg.replaceChildren(...t.fys.map((fy, i) => el("button", { type: "button", "aria-pressed": String(i === MAP_FY),
    text: fy > t.last_full_fy ? `${Charts.fyLabel(fy)} so far` : Charts.fyLabel(fy),
    onclick: () => { stopPlay(); showMapYear(i); } })));
  showMapYear(MAP_FY);
  Charts.branchMultiples($("branch-sm"), t, colorVar, (b) => BRANCH_NAME[b] || b);
  Charts.pace($("pace"), t.monthly);
  Charts.bump($("bump"), t, (c) => openCompany(c.key), nice);
  Charts.industries($("industries"), t.industries, sentence);
  const cur = t.fys[t.fys.length - 1];
  const months = t.monthly.filter((r) => r.fiscal_year === cur);
  const prev = t.monthly.filter((r) => r.fiscal_year === cur - 1).slice(0, months.length);
  const sum = (rs) => rs.reduce((s, r) => s + Number(r.amount), 0);
  if (months.length && prev.length) {
    const a = sum(months), b = sum(prev);
    $("pace-callout").textContent = `Fiscal ${cur} so far: ${money(a)}, ${a >= b ? "ahead of" : "behind"} last year's ${money(b)} at the same point` +
      (months.some((r) => !r.complete) ? " (recent months are still filling in)." : ".");
  }
}
function showMapYear(i) {
  MAP_FY = i;
  for (const [k, b] of [...$("map-fy").children].entries()) b.setAttribute("aria-pressed", String(k === i));
  const ranked = Charts.map($("map"), TRENDS.states, TRENDS.fys, i, TRENDS.last_full_fy, openState);
  const fy = TRENDS.fys[i];
  Viz.hbars($("map-top"), ranked.slice(0, 10).map((s) => ({ label: s.name, value: s.values[i], key: s.code,
    sub: i > 0 && s.values[i - 1] ? `${s.values[i] >= s.values[i - 1] ? "+" : "−"}${Math.abs(Math.round(100 * (s.values[i] - s.values[i - 1]) / s.values[i - 1]))}% from ${Charts.fyLabel(fy - 1)}` : "" })),
    { format: money, onClick: openState });
  $("map-top-h").textContent = `Top 10, fiscal ${fy}${fy > TRENDS.last_full_fy ? " so far" : ""}`;
}
let playing = null;
function stopPlay() { if (playing) { clearInterval(playing); playing = null; $("map-play").textContent = "Play the years"; } }
function wirePlay() {
  $("map-play").addEventListener("click", () => {
    if (playing) { stopPlay(); return; }
    if (!TRENDS || !TRENDS.fys.length) return;
    let i = 0;
    showMapYear(i);
    $("map-play").textContent = "Stop";
    playing = setInterval(() => {
      i += 1;
      if (i >= TRENDS.fys.length) { stopPlay(); return; }
      showMapYear(i);
    }, 1100);
  });
}

/* ------------------------------------------------------------------ the place, start */
function placeJobs() {
  return [
    getJSON(withPlace("/api/companies")).then(renderCompanies),
    getJSON(withPlace("/api/flow")).then(renderFlow),
    getJSON(withPlace("/api/money")).then((m) => { renderCalendar(m); renderSmall(m); }),
    getJSON(withPlace("/api/wave")).then(renderWave),
    getJSON(withPlace("/api/new-awards")).then(renderNew),
  ];
}
async function loadPlace() {
  OV = await getJSON(withPlace("/api/overview"));
  renderHero(OV);
  renderPlacePicker(OV);
  for (const n of document.querySelectorAll("[data-place-name]")) n.textContent = OV.place_name;
  await loadTable(true);
}
async function setPlace(place) {
  state.place = place;
  $("f-place").value = place;
  const url = new URL(location.href);
  if (place) url.searchParams.set("place", place); else url.searchParams.delete("place");
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  document.body.classList.add("loading");
  try {
    await loadPlace();
    for (const r of await Promise.allSettled(placeJobs())) if (r.status === "rejected") console.warn(r.reason);
  } finally { document.body.classList.remove("loading"); }
}


/* ------------------------------------------------------------------ find buyers */
const BUY = { family: "tools", codes: "", state: "", months: 12, data: null, seq: 0, families: [] };
function buyersQS() {
  const q = new URLSearchParams();
  if (BUY.family) q.set("family", BUY.family); else q.set("codes", BUY.codes);
  if (BUY.state) q.set("state", BUY.state);
  q.set("months", BUY.months);
  return q.toString();
}
function buyersUrlSync() {
  const u = new URLSearchParams(location.search);
  for (const k of ["b", "bcodes", "bstate", "bmonths"]) u.delete(k);
  if (BUY.ran) {
    u.set("b", BUY.family || "codes");
    if (!BUY.family) u.set("bcodes", BUY.codes);
    if (BUY.state) u.set("bstate", BUY.state);
    if (BUY.months !== 12) u.set("bmonths", BUY.months);
  }
  const qs = u.toString();
  history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
}
function officeLabel(o) { return o.name ? sentence(o.name) : `Office ${o.code}`; }

async function runBuyers() {
  if (!BUY.family && !BUY.codes.trim()) { $("b-blurb").textContent = "Enter one or more four-digit product codes, such as 5180."; return; }
  const seq = ++BUY.seq;
  BUY.ran = true;
  buyersUrlSync();
  const out = $("b-out"), go = $("b-go");
  out.setAttribute("aria-busy", "true");
  out.classList.add("loading");
  go.disabled = true;
  const slow = setTimeout(() => { if (seq === BUY.seq) $("b-blurb").textContent = "Asking USAspending.gov… The first search for a group takes up to half a minute; after that it's instant for a day."; }, 600);
  let d;
  try {
    const r = await fetch("/api/prospects?" + buyersQS());
    d = await r.json();
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  } catch (e) {
    if (seq === BUY.seq) { $("b-blurb").textContent = e.message || "The search didn't finish. Try again in a minute."; }
    return;
  } finally {
    clearTimeout(slow);
    if (seq === BUY.seq) { out.setAttribute("aria-busy", "false"); out.classList.remove("loading"); go.disabled = false; }
  }
  if (seq !== BUY.seq) return;
  BUY.data = d;
  renderBuyers(d);
}

function renderBuyers(d) {
  const where = d.state ? `in ${d.state_name}` : "anywhere";
  const period = d.months === 12 ? "the last 12 months" : "the last three years";
  $("b-blurb").textContent = `${d.blurb ? d.blurb + " " : ""}Product codes ${d.codes.join(", ")} · work done ${where} · contracts active in ${period}, through ${fullDate(d.until)}. USAspending.gov shows contracts about three months after they're signed.`;
  const stats = $("b-stats");
  stats.replaceChildren();
  if (!d.count) {
    stats.appendChild(el("p", { class: "empty", text: "No Defense contracts for these products in this period. Try a longer period, another state or other product codes." }));
    for (const id of ["b-offices", "b-sellers", "b-branches", "b-products"]) $(id).replaceChildren();
    $("b-ending").replaceChildren();
    $("b-dl").hidden = true;
    return;
  }
  const top = d.offices[0];
  stats.append(
    el("div", {}, el("div", { class: "figure", text: money(d.total) }), el("small", { text: `spent on these products by the Defense Department in ${period}` })),
    el("div", {}, el("div", { class: "figure", text: num(d.count) }), el("small", { text: `contracts and orders, from ${d.offices.length >= 20 ? "dozens of" : num(d.offices.length)} buying offices` })),
    el("div", {}, el("div", { class: "figure", text: num(d.ending.length) }), el("small", { text: "of the largest contracts end in the next 12 months" })));

  renderBuyerOffices(d, false);
  Viz.hbars($("b-sellers"), d.sellers.slice(0, 10).map((s) => ({ key: s.name, label: nice(s.name), value: s.amount })),
            { format: money, alt: true, onClick: (name) => openLive(name) });
  Viz.hbars($("b-branches"), d.branches.map((b) => ({ label: b.branch === "Other DoD" ? sentence(b.name) : (BRANCH_NAME[b.branch] || `The ${b.branch}`), value: b.amount, branch: b.branch })),
            { format: money });
  $("b-branches").querySelectorAll(".hb").forEach((row, i) => {
    const b = row.querySelector(".b");
    if (b && d.branches[i]) b.style.background = color(d.branches[i].branch);
  });
  Viz.hbars($("b-products"), d.products.slice(0, 10).map((p) => ({ label: `${p.code} · ${sentence(p.name)}`, value: p.amount })), { format: money, alt: true });

  const t = $("b-ending");
  t.replaceChildren(el("thead", {}, el("tr", {},
    el("th", { scope: "col", text: "Ends" }), el("th", { scope: "col", text: "What and who sells it" }),
    el("th", { scope: "col", class: "hide-sm", text: "Buying office" }), el("th", { scope: "col", class: "r", text: "Value" }))));
  const tb = el("tbody");
  const today = new Date();
  for (const c of d.ending.slice(0, BUY.allEnding ? 40 : 8)) {
    const days = Math.round((parseDate(c.end_date) - today) / 864e5);
    tb.appendChild(el("tr", { class: "click", tabindex: "0", onclick: () => openAward(c.id),
                              onkeydown: (e) => { if (e.key === "Enter") openAward(c.id); } },
      el("td", { class: "nowrap" }, monthYear(c.end_date), el("small", { class: "muted", text: " " + fromNow(days) })),
      el("td", {}, el("span", { text: sentence(c.description) || c.award_id }),
         el("small", { class: "block muted", text: [nice(c.recipient), c.psc ? `${c.psc} ${sentence(c.psc_desc || "")}` : null].filter(Boolean).join(" · ") })),
      el("td", { class: "hide-sm" }, el("span", { text: c.office_name ? sentence(c.office_name) : c.office }),
         el("small", { class: "block muted", text: c.branch })),
      el("td", { class: "r num", text: money(c.amount) })));
  }
  if (!d.ending.length) tb.appendChild(el("tr", {}, el("td", { colspan: "4", class: "empty", text: "None of the largest contracts end in the next 12 months." })));
  t.appendChild(tb);
  const more = $("b-ending-more");
  more.hidden = d.ending.length <= 8;
  more.textContent = BUY.allEnding ? "Show fewer" : `Show all ${num(d.ending.length)}`;

  const qs = buyersQS();
  $("b-csv-o").href = `/api/prospects.csv?kind=offices&${qs}`;
  $("b-csv-c").href = `/api/prospects.csv?kind=contracts&${qs}`;
  $("b-dl-note").textContent = `The contracts file lists the ${num(d.contracts_read)} largest, with the office, the seller, the end date and a link to each.`;
  $("b-dl").hidden = false;
}

function renderBuyerOffices(d, all) {
  BUY.allOffices = all;
  const list = d.offices.slice(0, all ? 20 : 8);
  Viz.hbars($("b-offices"), list.map((o) => ({
    key: o.code, label: officeLabel(o), value: o.amount,
    sub: `${o.branch} · ${o.code} · ${num(o.count)} contract${o.count > 1 ? "s" : ""} · ${o.sellers > 1 ? `${num(o.sellers)} sellers, largest ` : "all to "}${nice(o.top_seller)}${o.sellers > 1 ? ` (${Math.round(o.top_share * 100)}%)` : ""}`,
  })), { format: money, onClick: (code) => openOffice(code), max: d.offices[0] ? d.offices[0].amount : 1 });
  $("b-offices").querySelectorAll(".hb").forEach((row, i) => {
    const b = row.querySelector(".b");
    if (b && list[i]) b.style.background = color(list[i].branch);
  });
  const more = $("b-offices-more");
  more.hidden = d.offices.length <= 8;
  more.textContent = all ? "Show the top 8" : `Show all ${num(d.offices.length)} offices`;
}

function openOffice(code) {
  const d = BUY.data;
  const o = d && d.offices.find((x) => x.code === code);
  if (!o) return;
  const rows = d.contracts.filter((c) => c.office === code).sort((a, b) => b.amount - a.amount);
  const sellers = {};
  for (const c of rows) sellers[c.recipient] = (sellers[c.recipient] || 0) + (c.amount || 0);
  const today = new Date();
  openDrawer([
    el("div", { class: "d-top" }, el("span", { class: "kind", text: `${o.branch} contracting office · ${o.code}` }), closeBtn()),
    el("h2", { id: "d-title", text: officeLabel(o) }),
    el("p", { class: "lede", text: `Bought ${money(o.amount)} of ${d.label.toLowerCase()} in ${num(o.count)} of the largest contracts. Contract numbers that start with ${o.code} were written by this office.` }),
    el("h3", { text: "Who it buys from" }),
    el("div", { id: "office-sellers" }),
    el("h3", { text: "Its contracts" }),
    el("ul", { class: "mini" }, rows.map((c) => {
      const days = c.end_date ? Math.round((parseDate(c.end_date) - today) / 864e5) : null;
      return el("li", {}, el("button", { type: "button", onclick: () => openAward(c.id) },
        el("span", {}, sentence(c.description) || c.award_id,
           el("small", { text: `${nice(c.recipient)} · ${c.award_id} · ends ${monthYear(c.end_date)}${days !== null && days >= 0 && days <= 365 ? " (" + fromNow(days) + ")" : ""}` })),
        el("b", { class: "num", text: money(c.amount) })));
    })),
    el("p", { class: "small muted" }, "Next step: search ", el("a", { href: `https://sam.gov/search/?index=opp&page=1&sort=-modifiedDate&sfm%5BsimpleSearch%5D%5BkeywordRadio%5D=ALL&sfm%5BsimpleSearch%5D%5BkeywordTags%5D%5B0%5D%5Bkey%5D=${encodeURIComponent(o.code)}&sfm%5Bstatus%5D%5Bis_active%5D=true`, target: "_blank", rel: "noopener", text: `SAM.gov for open bids from office ${o.code}` }), "."),
  ]);
  Viz.hbars($("office-sellers"), Object.entries(sellers).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, v]) => ({ label: nice(n), value: v })), { format: money, alt: true });
}

async function wireBuyers() {
  const sel = $("b-family");
  let meta;
  try { meta = await getJSON("/api/prospect-families"); } catch { return; }
  BUY.families = meta.families;
  const STATE_NAMES = Object.fromEntries(meta.states);
  for (const f of BUY.families) sel.appendChild(el("option", { value: f.key, text: f.label }));
  sel.appendChild(el("option", { value: "", text: "Other product codes…" }));
  const st = $("b-state");
  for (const [code, name] of Object.entries(STATE_NAMES)) st.appendChild(el("option", { value: code, text: name }));
  const u = new URLSearchParams(location.search);
  if (u.get("b")) {
    BUY.family = u.get("b") === "codes" ? "" : u.get("b");
    if (BUY.family && !BUY.families.some((f) => f.key === BUY.family)) BUY.family = "tools";
    BUY.codes = u.get("bcodes") || "";
    BUY.state = STATE_NAMES[u.get("bstate")] ? u.get("bstate") : "";
    BUY.months = u.get("bmonths") === "36" ? 36 : 12;
  }
  sel.value = BUY.family;
  $("b-codes").value = BUY.codes;
  $("b-codes-l").hidden = !!BUY.family;
  st.value = BUY.state;
  for (const b of $("b-months").querySelectorAll("button")) b.setAttribute("aria-pressed", String(Number(b.dataset.v) === BUY.months));
  sel.addEventListener("change", () => {
    BUY.family = sel.value;
    $("b-codes-l").hidden = !!BUY.family;
    if (BUY.family) runBuyers(); else $("b-codes").focus();
  });
  st.addEventListener("change", () => { BUY.state = st.value; runBuyers(); });
  $("b-codes").addEventListener("input", () => { BUY.codes = $("b-codes").value; });
  $("b-codes").addEventListener("keydown", (e) => { if (e.key === "Enter") runBuyers(); });
  $("b-months").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    BUY.months = Number(b.dataset.v);
    for (const x of $("b-months").querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
    runBuyers();
  });
  $("b-go").addEventListener("click", runBuyers);
  $("b-offices-more").addEventListener("click", () => renderBuyerOffices(BUY.data, !BUY.allOffices));
  $("b-ending-more").addEventListener("click", () => { BUY.allEnding = !BUY.allEnding; renderBuyers(BUY.data); });
  // run the first search when the section comes into view (or straight away for a shared link)
  if (u.get("b")) { runBuyers(); $("buyers").scrollIntoView(); return; }
  const io = new IntersectionObserver((ents) => {
    if (ents.some((e) => e.isIntersecting)) { io.disconnect(); if (!BUY.ran) runBuyers(); }
  }, { rootMargin: "200px" });
  io.observe($("buyers"));
}

/* ------------------------------------------------------------------ how it works */
const PIPES = {
  daily: [
    { name: "USAspending.gov", tag: "The source",
      what: "The federal government's official record of contract spending. Every Defense contract action is published here, about 90 days after it's signed.",
      tech: "Public REST API" },
    { name: "Morning download", tag: "Every day",
      what: "A scheduler wakes up each morning and asks for every Defense contract that's new or has changed. The API returns at most 50,000 rows per search, so big searches are split by buying branch and by date until each piece fits.",
      tech: "Python, requests", fact: (o) => o && o.last_run
        ? `Last run finished ${fullDate(o.last_run.finished_at)} and wrote ${num(o.last_run.rows_written)} records.` : "" },
    { name: "Database", tag: "Keeps everything",
      what: "PostgreSQL stores every contract. Triggers note when a contract is extended or grows, which feeds \"What changed.\" Views worked out ahead of time keep the rankings, map and trends fast.",
      tech: "PostgreSQL: triggers, materialized views", fact: (o) => o && o.headline
        ? `Covering ${num(o.headline.scope_awards)} Defense contracts.` + (Number(o.headline.details_pending)
          ? ` Still reading ${num(o.headline.details_pending)} contract pages for their final end dates.` : "") : "" },
    { name: "API", tag: "Answers the page",
      what: "A small web app answers each chart with its own request, so the page fills in piece by piece instead of waiting for everything.",
      tech: "Flask and gunicorn in Docker, on an Azure server, with HTTPS from Caddy" },
    { name: "This page", tag: "What you see",
      what: "Every chart is drawn with hand-written code, with no chart library, so each one shows exactly what it needs to.",
      tech: "JavaScript and SVG" },
  ],
  live: [
    { name: "You search", tag: "Find buyers or a company",
      what: "You look up any company, or pick a product group in Find buyers.",
      tech: "JavaScript" },
    { name: "API", tag: "Checks first",
      what: "The web app checks whether anyone asked the same question in the last 24 hours. If so, the answer comes back right away.",
      tech: "Flask" },
    { name: "USAspending.gov, live", tag: "Asks the source",
      what: "If not, it asks USAspending directly. Find buyers sends several requests at the same time to keep the wait short, then looks up the names of the buying offices.",
      tech: "Python thread pool" },
    { name: "Saved for a day", tag: "Remembers",
      what: "The answer is saved in the database for 24 hours, so the next person who asks gets it instantly.",
      tech: "PostgreSQL (JSON)" },
    { name: "Results", tag: "Back to you",
      what: "Offices, sellers and the contracts ending next come back as tables and charts, and you can download them as spreadsheets.",
      tech: "SVG charts, CSV downloads" },
  ],
};

const HOW = { route: "daily", pick: 0, wired: false };
function renderHow(o) {
  const pipe = $("pipe"), detail = $("pipe-detail");
  if (!pipe) return;
  const show = () => {
    const { route, pick } = HOW;
    const steps = PIPES[route];
    pipe.dataset.route = route;
    pipe.replaceChildren(...steps.map((s, i) => el("li", {},
      el("button", { type: "button", class: "pipe-step", "aria-pressed": String(i === pick),
                     onclick: () => { HOW.pick = i; show(); pipe.querySelectorAll("button")[i].focus(); } },
        el("span", { class: "pipe-n", text: String(i + 1) }),
        el("b", { text: s.name }),
        el("small", { text: s.tag })))));
    const s = steps[pick];
    const fact = s.fact ? s.fact(o) : "";
    detail.replaceChildren(...[
      el("h3", { text: `${pick + 1}. ${s.name}` }),
      el("p", { text: s.what }),
      fact ? el("p", { class: "pipe-fact", text: fact }) : null,
      el("p", { class: "muted small" }, el("b", { text: "Built with: " }), s.tech)].filter(Boolean));
  };
  HOW.show = show;
  if (!HOW.wired) {
    HOW.wired = true;
    $("how-route").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      HOW.route = b.dataset.v; HOW.pick = 0;
      $("how-route").querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      HOW.show();
    }));
  }
  show();
  if (o && o.headline && o.last_run) {
    $("stand-now").textContent = `Live, updating every morning from USAspending.gov: ${num(o.headline.scope_awards)} Defense ` +
      `contracts as of ${fullDate(o.last_run.finished_at)}. Find buyers searches contracts of every size.`;
  }
}

async function main() {
  wireFilters();
  wireSearch();
  wirePlay();
  wireBuyers();
  branchKey($("wave-key"));
  branchKey($("new-key"));
  drawer().addEventListener("close", () => history.replaceState(null, "", location.pathname + location.search));
  drawer().addEventListener("click", (e) => { if (e.target === drawer()) drawer().close(); });
  renderHow(null);
  try {
    await loadPlace();
    renderHow(OV);
  } catch (e) {
    console.error(e);
    $("headline").textContent = "The data service isn't answering.";
    $("subline").textContent = "Check that the database is running, then reload the page.";
    return;
  }
  renderFeed(OV.events);
  const run = OV.last_run;
  if (run) $("run-info").textContent = `Last update: run ${run.id} (${run.mode}), ${run.status}, ${num(run.rows_written)} records.`;
  let w = window.innerWidth;
  window.addEventListener("resize", () => {
    if (Math.abs(window.innerWidth - w) < 40) return;
    w = window.innerWidth;
    if (RW) { renderStrip(); update(); }
    if (TRENDS) { Charts.pace($("pace"), TRENDS.monthly); Charts.bump($("bump"), TRENDS, (c) => openCompany(c.key), nice); }
  });

  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("award")) openAward(h.get("award"));
  else if (h.get("company")) openCompany(h.get("company"));
  else if (h.get("state")) openState(h.get("state"));

  const jobs = [
    ...placeJobs(),
    getJSON("/api/trends").then(renderTrends),
    getJSON("/api/kits").then(renderKits),
    getJSON("/api/watchlist").then(renderWatch),
  ];
  for (const r of await Promise.allSettled(jobs)) if (r.status === "rejected") console.warn(r.reason);
}
main();
