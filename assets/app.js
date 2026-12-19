// Primer: courses of papers, one a day. Reads data/*.json; writes through /api/* when served by server.py,
// read-only on static hosting (GitHub Pages). Pages are hash routes rendered into <main id="view">.
(function () {
  "use strict";
  const DONE = new Set(["read", "known", "skipped", "skimmed"]); // skimmed: enough to move on, flagged to revisit
  const READISH = new Set(["read", "skimmed"]);
  const STATES = [["read", "Read"], ["skimmed", "Skimmed"], ["known", "Knew it"], ["later", "Later"], ["skipped", "Skip"]];
  const FILES = ["papers", "status", "days", "courses", "requests", "settings", "tutor"];
  const NOTE_SECS = { notation: "§ Notation", tool: "§ Toolbox", score: "§ Score matching", elbo: "§ Discrete-time diffusion and the ELBO", sde: "§ SDEs and probability flow", guide: "§ Guidance", fm: "§ Flow matching", si: "§ Stochastic interpolants", ot: "§ OT and Schrödinger bridges", maps: "§ Flow maps", arch: "§ Architectures", tune: "§ Reward fine-tuning", disc: "§ Discrete state spaces", theory: "§ Theory" };
  const ABOUT_ME = "PhD student at DTU Compute, supervised by Jes Frellsen (probabilistic modelling group) and Kristoffer; also in the Isoform Analysis Group. I work on generative models for single-cell isoform expression: CTMC / generator matching on the lattice simplex (isoform counts with fixed gene totals), hierarchical negative-binomial + multinomial models, and scIso (predicting isoform expression from gene expression).";
  const S = { papers: [], status: {}, days: [], courses: [], requests: [], settings: {}, tutor: {}, writable: false, server: {}, loaded: false, libLimit: 150, nb: new Set() };
  const $ = (id) => document.getElementById(id);
  const view = () => $("view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const iso = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const todayISO = () => iso(new Date());
  const setting = (k, d) => (S.settings && S.settings[k] !== undefined ? S.settings[k] : d);
  const fmtDay = (ds) => new Date(ds + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

  // ---------- data ----------
  async function loadAll() {
    const got = await Promise.all(FILES.map((f) => fetch(`data/${f}.json`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
    const [papers, status, days, courses, requests, settings, tutor] = got;
    if (!papers) { view().innerHTML = '<p class="muted">Could not load data/papers.json. Open Primer through <code>python3 server.py</code>.</p>'; return; }
    S.papers = papers.papers || []; S.status = status || {}; S.days = (days || []).slice().sort((a, b) => b.id.localeCompare(a.id));
    S.courses = courses || []; S.requests = requests || []; S.settings = settings || {};
    S.tutor = Object.assign({ style: [], struggles: [], qa: [] }, tutor || {});
    S.loaded = true; render();
  }
  async function api(path, body) {
    if (!S.writable) throw new Error("read-only");
    const r = await fetch("api/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || r.statusText);
    return j;
  }
  async function detectServer() {
    try { const j = await (await fetch("api/ping", { cache: "no-store" })).json(); S.writable = !!j.ok; S.server = j; S.nb = new Set(j.notebooks || []); } catch (e) { S.writable = false; }
    document.body.classList.toggle("readonly", !S.writable);
    if (!S.writable) { $("mode").hidden = false; $("mode").textContent = "Read-only copy. To mark papers and take notes, run python3 server.py and open http://localhost:8765."; }
  }
  let memo = null;
  function byKey() { if (!memo || memo.n !== S.papers.length) { memo = { n: S.papers.length, m: {} }; for (const p of S.papers) memo.m[p.key] = p; } return memo.m; }
  const st = (k) => (S.status[k] || {}).state || "";
  const readDate = (s) => (s.readOn || s.at || "").slice(0, 10);
  function ident(p) {
    const u = p.url || ""; let m;
    if ((m = u.match(/arxiv\.org\/(?:abs|pdf|html)\/([0-9]{4}\.[0-9]{4,5}|[a-z\-]+\/\d{7})/i))) return "arXiv:" + m[1];
    if ((m = u.match(/doi\.org\/(10\.[^?#\s]+)/))) return decodeURIComponent(m[1]);
    return "";
  }

  // ---------- courses ----------
  function activeCourse() { const id = setting("course", ""); return S.courses.find((c) => c.id === id) || S.courses[0] || null; }
  const courseKeys = (c) => (c ? c.units.flatMap((u) => u.keys) : []);
  function placeOf(key, c) { // {course, unit, ui, pos, n} for the first course holding key, active course first
    for (const x of [c || activeCourse(), ...S.courses]) { if (!x) continue;
      for (let ui = 0; ui < x.units.length; ui++) { const i = x.units[ui].keys.indexOf(key); if (i >= 0) return { course: x, unit: x.units[ui], ui, pos: i + 1, n: x.units[ui].keys.length }; } }
    return null;
  }
  const doneCount = (keys) => keys.filter((k) => DONE.has(st(k))).length;

  // ---------- planner (same rule as rp and the morning task) ----------
  // Planned papers (pickOn <= today) first, then the active course in unit order. A paper is covered only once
  // read, skimmed, known or skipped; tonight's paper is taken; "later" rests for 10 days; dated chapters never.
  function upcoming(n, exclude) {
    const m = byKey(); const ex = new Set(exclude || []); const t = todayISO(); const out = []; const seen = new Set();
    const d = S.days[0]; const taken = d && !DONE.has(st(d.paper)) ? d.paper : "";
    const ok = (k) => DONE.has(st(k)) || out.some((o) => o.key === k);
    const order = S.papers.filter((p) => p.pickOn && p.pickOn <= t).sort((a, b) => a.pickOn.localeCompare(b.pickOn)).concat(courseKeys(activeCourse()).map((k) => m[k]).filter(Boolean));
    for (const p of order) {
      if (out.length >= n) break; if (seen.has(p.key)) continue; seen.add(p.key);
      const s = S.status[p.key] || {};
      if (p.due || DONE.has(s.state) || p.key === taken || ex.has(p.key)) continue;
      if (s.state === "later" && s.at && Date.now() - Date.parse(s.at) < 10 * 864e5) continue;
      if ((p.prereqs || []).every(ok)) out.push(p);
    }
    return out;
  }
  const todayPaper = () => { const d = S.days[0]; return d ? byKey()[d.paper] : null; };
  const dayFor = (key) => S.days.find((d) => d.paper === key && d.summary) || null;

  // ---------- streak, week, pause ----------
  function readsByDay() { const m = {}; for (const s of Object.values(S.status)) if (READISH.has(s.state)) { const d = readDate(s); if (d) m[d] = (m[d] || 0) + 1; } return m; }
  function pausedOn(ds) { return (setting("pauses", []) || []).some((x) => x.from <= ds && ds <= x.to) || (setting("busyUntil", "") >= ds && ds >= todayISO()); }
  function streak() {
    const m = readsByDay(); const d = new Date(); let n = 0; let first = true;
    for (let i = 0; i < 400; i++) { const wd = d.getDay(), k = iso(d);
      if (m[k]) n++; else if (wd !== 0 && wd !== 6 && !pausedOn(k)) { if (!first) break; } // today, weekends and paused days never break it
      first = false; d.setDate(d.getDate() - 1); }
    return n;
  }
  function weekCount() { const m = readsByDay(); const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); let c = 0; for (let i = 0; i < 7; i++) { c += m[iso(d)] || 0; d.setDate(d.getDate() + 1); } return c; }
  const busyNow = () => { const b = setting("busyUntil", ""); return b && b >= todayISO() ? b : ""; };
  async function setBusy(until) {
    const t = todayISO(); let pz = (setting("pauses", []) || []).filter((x) => x.to < t);
    if (until) pz = pz.concat([{ from: t, to: until }]);
    else { const cur = (setting("pauses", []) || []).find((x) => x.from <= t && t <= x.to); if (cur && cur.from < t) { const y = new Date(); y.setDate(y.getDate() - 1); pz.push({ from: cur.from, to: iso(y) }); } }
    try { await api("settings", { busyUntil: until || "", pauses: pz }); S.settings.pauses = pz; if (until) S.settings.busyUntil = until; else delete S.settings.busyUntil; render(); toast(until ? "Paused until " + fmtDay(until) + "." : "Welcome back."); } catch (e) { fail(e); }
  }

  // ---------- writes ----------
  async function saveStatus(key, patch) {
    const prev = S.status[key]; const next = Object.assign({}, prev || {}, patch, { at: new Date().toISOString() });
    S.status[key] = next; render();
    try { const r = await api("status", { key, patch }); if (r.status && Object.keys(r.status).length) S.status[key] = r.status; else delete S.status[key]; render(); return true; }
    catch (e) { if (prev) S.status[key] = prev; else delete S.status[key]; render(); fail(e); return false; }
  }
  async function setState(key, state) {
    const prev = st(key); const nextState = prev === state ? "" : state; const p0 = byKey()[key]; const before = p0 ? lessonDone(p0) : [true];
    const ok = await saveStatus(key, nextState === "read" ? { state: "read" } : nextState === "skimmed" ? { state: "skimmed", readOn: todayISO() } : { state: nextState, readOn: "" });
    const d = S.days[0];
    if (ok && d && d.paper === key && ["known", "skipped", "later"].includes(nextState)) await replaceToday(key);
    else if (ok && !nextState && d && d.id === todayISO() && (d.finished || []).includes(key) && d.paper !== key) await startDay(key); // undo "done" earlier today
    if (ok) checkComplete(key, before);
    if (ok) toast(nextState ? `${(STATES.find((x) => x[0] === nextState) || [, nextState])[1]}: ${(byKey()[key] || {}).title || key}` : "Status cleared", () => setState(key, prev || nextState));
    return ok;
  }
  async function replaceToday(oldKey) {
    const id = todayISO(); const cur = S.days[0]; const same = cur && cur.id === id; const next = upcoming(1, [oldKey])[0]; if (!next) return;
    try { await api("day", { id, paper: next.key, brief: "", news: same ? cur.news || "" : "", replaced: [...(same ? cur.replaced || [] : []), oldKey], finished: same ? cur.finished || [] : [], extras: same ? cur.extras || [] : [] }); await loadAll(); } catch (e) { fail(e); }
  }
  async function startDay(key, finished) {
    const cur = S.days[0]; const same = cur && cur.id === todayISO();
    const doc = { id: todayISO(), paper: key, brief: "", news: same ? cur.news || "" : "", replaced: same ? cur.replaced || [] : [], finished: [...(same ? cur.finished || [] : []), ...(finished || [])].filter((k) => k !== key), extras: same ? cur.extras || [] : [] };
    const earlier = S.days.find((d) => d.paper === key && d.summary);
    if (earlier) ["summary", "takeaways", "keyFigure", "figUrl", "relevance", "brief"].forEach((f) => { if (earlier[f]) doc[f] = earlier[f]; });
    try { await api("day", doc); await loadAll(); location.hash = "#today"; } catch (e) { fail(e); }
  }
  async function openNotebook(key) { try { location.href = "vscode://file" + (await api("notebook", { key })).path; } catch (e) { fail(e); } }
  function fail(e) { toast("Could not save: " + (e.message || e) + ". Is server.py running?"); }
  let toastT;
  function toast(msg, undo) {
    const t = $("toast"); t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ""}`; t.hidden = false;
    if (undo) t.querySelector("button").onclick = () => { t.hidden = true; undo(); };
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 5000);
  }

  // ---------- small pieces ----------
  const COLORS = ["#0a66d8", "#0f8a6a", "#c2410c", "#0e7490", "#b4232c", "#475569", "#a16207", "#4d7c0f"]; // one plain colour per course, by position
  const colorOf = (c) => COLORS[Math.max(0, S.courses.indexOf(c)) % COLORS.length];
  function markClass(key) { const d = S.days[0]; if (d && d.paper === key && !DONE.has(st(key))) return "tonight"; return st(key); }
  function paperRow(p) {
    const m = markClass(p.key); const s = S.status[p.key] || {}; const sd = p.study || {};
    const chips = [(sd.derive || []).length ? `<span class="chip ${s.derived ? "on" : ""}" title="Derivations">∂ ${sd.derive.length}</span>` : "", S.nb.has(p.key) ? `<span class="chip ${s.coded ? "on" : ""}" title="Notebook">&lt;/&gt; notebook</span>` : ""].join("");
    return `<li class="${DONE.has(st(p.key)) ? "is-done" : ""} ${m === "skipped" ? "is-skipped" : ""} ${m === "tonight" ? "is-tonight" : ""}"><span class="mark ${esc(m)}" title="${esc(m === "tonight" ? "tonight" : m || "not read")}"></span>
      <span class="t"><a href="#paper/${encodeURIComponent(p.key)}">${esc(p.title)}</a><span class="m">${esc(shortAuthors(p.authors))} · ${esc(p.year)}${isBlog(p) ? " · blog post" : ""}</span></span>${chips ? `<span class="chips">${chips}</span>` : ""}</li>`;
  }
  function shortAuthors(a) { a = String(a || ""); const first = a.split(/,| and | & /)[0].trim(); return a.length > first.length + 2 ? first.replace(/ et al\.?$/, "") + " et al." : first; }
  function bar(d, n) { return `<div class="bar-p" role="progressbar" aria-valuenow="${d}" aria-valuemax="${n}"><span style="width:${n ? Math.round((100 * d) / n) : 0}%"></span></div>`; }
  function ring(d, n, size, label, w) {
    w = w || Math.max(5, size / 12); const r = (size - w) / 2, C = 2 * Math.PI * r, f = n ? d / n : 0;
    return `<span class="ringwrap" role="img" aria-label="${d} of ${n} done"><svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="--rw:${w}"><circle class="bg" cx="${size / 2}" cy="${size / 2}" r="${r}"/><circle class="fg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - f)}" transform="rotate(-90 ${size / 2} ${size / 2})" ${f ? "" : 'stroke-opacity="0"'}/></svg><span class="lbl" style="font-size:${Math.round(size / 4.2)}px">${label ?? Math.round(100 * f) + "%"}</span></span>`;
  }
  const isBlog = (p) => p.kind === "blog";
  const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 10V8A5 5 0 0 0 7 8v2H5v11h14V10zm-8 0V8a3 3 0 0 1 6 0v2z"/></svg>';
  function nodeState(p) { const m = markClass(p.key); if (m === "tonight") return "tonight"; if (DONE.has(m)) return m === "skipped" ? "skipped" : "done"; if (m === "later") return "later"; return (p.prereqs || []).every((k) => DONE.has(st(k))) ? "open" : "locked"; }
  function pathMap(ps, start) {
    return `<ol class="path">${ps.map((p, i) => { const n = nodeState(p); const s = S.status[p.key] || {}; const sd = p.study || {}; const x = Math.round(Math.sin((start + i) * 0.85) * 52);
      const glyph = n === "done" ? "✓" : n === "locked" ? LOCK : n === "skipped" ? "–" : isBlog(p) ? "¶" : start + i + 1;
      const chips = [(sd.derive || []).length ? `<span class="chip ${s.derived ? "on" : ""}">∂ ${sd.derive.length}</span>` : "", S.nb.has(p.key) ? `<span class="chip ${s.coded ? "on" : ""}">&lt;/&gt;</span>` : ""].join("");
      return `<li class="is-${n}"><a class="node ${n} ${isBlog(p) ? "blog" : ""}" style="--x:${x}px" href="#paper/${encodeURIComponent(p.key)}" aria-label="${esc(p.title)} (${n})">${glyph}</a>
        <div class="lab">${n === "tonight" ? '<span class="here">Tonight</span><br>' : ""}<a href="#paper/${encodeURIComponent(p.key)}">${esc(p.title)}</a>${chips ? `<span class="chips">${chips}</span>` : ""}<span class="m">${esc(shortAuthors(p.authors))} · ${esc(p.year)}${isBlog(p) ? " · blog post" : ""}</span></div></li>`; }).join("")}</ol>`;
  }
  function heatmap(weeks) {
    const m = readsByDay(); const t = new Date(); const end = new Date(t); end.setDate(t.getDate() + (6 - ((t.getDay() + 6) % 7))); // to Sunday
    const d = new Date(end); d.setDate(end.getDate() - weeks * 7 + 1); let cells = "", total = 0;
    for (let i = 0; i < weeks * 7; i++) { const k = iso(d); const c = m[k] || 0; total += c; cells += `<i class="${d > t ? "fut" : c >= 2 ? "l2" : c ? "l1" : ""}" title="${k}: ${c} read"></i>`; d.setDate(d.getDate() + 1); }
    return `<div class="heat" aria-label="Papers read per day, last ${weeks} weeks">${cells}</div><p class="heatcap">${total} paper${total === 1 ? "" : "s"} in the last ${weeks} weeks</p>`;
  }
  function celebrate(title, sub, nextKey) {
    const old = document.querySelector(".cele"); if (old) old.remove();
    const n = nextKey && byKey()[nextKey]; const el = document.createElement("div"); el.className = "cele"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", title);
    el.innerHTML = `<div class="box"><svg viewBox="0 0 92 92" aria-hidden="true"><circle cx="46" cy="46" r="46"/><path d="M28 47l12 12 24-26"/></svg><h2>${esc(title)}</h2><p>${esc(sub)}</p>
      <div class="actions">${n ? `<a class="btn primary" href="#paper/${encodeURIComponent(n.key)}">Next: ${esc(n.title.length > 28 ? n.title.slice(0, 26).trim() + "…" : n.title)}</a>` : ""}<button class="btn" type="button">Close</button></div></div>`;
    const close = () => el.remove(); el.onclick = (e) => { if (e.target === el || e.target.tagName === "BUTTON" || e.target.closest("a")) close(); };
    document.addEventListener("keydown", function k(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", k); } });
    document.body.appendChild(el); math(el); el.querySelector(".btn:not(.primary)").focus();
  }
  // after any lesson change: celebrate when a lesson, or a whole unit, has just been completed
  function checkComplete(key, before) {
    const p = byKey()[key]; if (!p || before.every(Boolean) || !lessonDone(p).every(Boolean)) return;
    const pl = placeOf(key); const nx = upcoming(1)[0];
    if (pl && pl.unit.keys.every((k) => DONE.has(st(k)))) return celebrate(`Unit ${pl.ui + 1} complete`, `You finished ${pl.unit.name}: ${pl.unit.keys.length} papers. ${streak()}-day streak.`, nx && nx.key);
    const did = ["read"].concat(((p.study || {}).derive || []).length ? ["derived"] : [], ((p.study || {}).code || []).length ? ["implemented"] : []);
    celebrate("Lesson complete", `You ${did.length > 1 ? did.slice(0, -1).join(", ") + " and " + did[did.length - 1] : did[0]} “${p.title.length > 60 ? p.title.slice(0, 58) + "…" : p.title}”. ${streak()}-day streak.`, nx && nx.key);
  }
  function summaryOf(p) { const d = dayFor(p.key); const t = (d && d.summary) || p.why || ""; const m = t.match(/^.*?[.!?](\s|$)/); return m ? m[0].trim() : t; }
  // The lesson for one paper: Read -> Derive (Overleaf) -> Implement (notebook). Ticks live in status.json (derived, coded).
  function lesson(p, onPaperPage) {
    const s = S.status[p.key] || {}; const sd = p.study || {}; const nd = (sd.derive || []).length, nc = (sd.code || []).length; const notesUrl = setting("notesUrl", "");
    const tick = (field, on, label) => `<button type="button" class="tick needs-write ${on ? "on" : ""}" data-tick="${field}" data-key="${esc(p.key)}" aria-pressed="${!!on}" aria-label="${label}" title="${label}">✓</button>`;
    const read = `<div class="tile ${DONE.has(s.state) ? "is-done" : ""}"><span class="step">Step 1</span><h3>Read</h3>${tick("read", READISH.has(s.state) || s.state === "known", "Mark as read")}
      <p>${p.book ? `${esc(p.book)}, pages ${esc(p.pages)}.` : isBlog(p) ? "A blog post: read it in one go, pen in hand for the equations." : "Skim the abstract and figures first, then read for the main idea."}</p>
      <div class="go"><a class="btn small primary" href="${esc(p.url)}" target="_blank" rel="noopener">${isBlog(p) ? "Read post" : "Open paper"}</a></div></div>`;
    const derive = nd ? `<div class="tile ${s.derived ? "is-done" : ""}"><span class="step">Step 2</span><h3>Derive</h3>${tick("derived", s.derived, "Mark derivations done")}
      <p>${nd} derivation${nd > 1 ? "s" : ""} to work out yourself, with hints. Write them in ${esc(NOTE_SECS[sd.sec] || "your notes")}.</p>
      <div class="go">${onPaperPage ? `<a class="btn small" href="#paper/${encodeURIComponent(p.key)}" data-jump="derive">See them</a>` : `<a class="btn small" href="#paper/${encodeURIComponent(p.key)}">See them</a>`}${notesUrl ? `<a class="btn small quiet" href="${esc(notesUrl)}" target="_blank" rel="noopener">Overleaf ↗</a>` : ""}</div></div>`
      : `<div class="tile off"><span class="step">Step 2</span><h3>Derive</h3><p>Nothing to derive: this one is for the big picture.</p></div>`;
    const code = nc ? `<div class="tile ${s.coded ? "is-done" : ""}"><span class="step">Step 3</span><h3>Implement</h3>${tick("coded", s.coded, "Mark notebook done")}
      <p>${esc(sd.code[0])}</p>
      <div class="go">${S.nb.has(p.key) ? `<button class="btn small needs-write" data-nb="${esc(p.key)}">Open notebook</button>` : '<span class="muted small">Notebook coming soon</span>'}</div></div>`
      : `<div class="tile off"><span class="step">Step 3</span><h3>Implement</h3><p>No notebook for this one.</p></div>`;
    return `<div class="lesson">${read}${derive}${code}</div>`;
  }
  const lessonDone = (p) => { const s = S.status[p.key] || {}, sd = p.study || {}; return [DONE.has(s.state), !(sd.derive || []).length || !!s.derived, !(sd.code || []).length || !!s.coded]; };

  // ---------- pages ----------
  function pageToday() {
    const c = activeCourse(); const tp = todayPaper(); const goal = setting("weeklyGoal", 5); const busy = busyNow(); const next = upcoming(1)[0];
    const tonightOpen = tp && !DONE.has(st(tp.key)); const unitOf = (p) => p && placeOf(p.key, c);
    let h = "";
    if (tonightOpen) {
      const pl = unitOf(tp); let withIt = 0; for (const x of S.days) { if (x.paper === tp.key) withIt++; else break; }
      h += `<section class="hero"><div class="inner"><div class="eyebrow grad">Tonight${pl ? ` · Unit ${pl.ui + 1} · ${esc(pl.unit.name)}` : ""}${withIt > 1 ? ` · day ${withIt}` : ""}</div>
        <h1><a href="#paper/${encodeURIComponent(tp.key)}">${esc(tp.title)}</a></h1><p class="meta">${esc(tp.authors)} · ${esc(tp.year)}</p>
        ${summaryOf(tp) ? `<p class="lead">${esc(summaryOf(tp))}</p>` : ""}
        <div class="actions"><a class="btn primary" href="${esc(tp.url)}" target="_blank" rel="noopener">${isBlog(tp) ? "Read post" : "Open paper"}</a><button class="btn needs-write" data-state="read" data-key="${esc(tp.key)}">Mark as read</button>
          <details class="menu needs-write"><summary>More</summary><div class="pop">${STATES.filter(([k]) => k !== "read").map(([k, l]) => `<button type="button" data-state="${k}" data-key="${esc(tp.key)}">${l}</button>`).join("")}</div></details></div></div></section>`;
    } else if (next && !busy) {
      h += `<section class="hero"><div class="inner">${tp ? `<div class="done-badge">✓ Done for today</div>` : ""}<div class="eyebrow grad">${tp ? "Keep going?" : "Up next"}</div>
        <h1><a href="#paper/${encodeURIComponent(next.key)}">${esc(next.title)}</a></h1><p class="meta">${esc(next.authors)} · ${esc(next.year)}</p>
        ${summaryOf(next) ? `<p class="lead">${esc(summaryOf(next))}</p>` : ""}<div class="actions"><button class="btn primary needs-write" data-start="${esc(next.key)}">Read it ${tp ? "now" : "tonight"}</button></div></div></section>`;
    } else if (!next) {
      h += `<section class="hero"><div class="inner"><div class="eyebrow grad">Course complete</div><h1>${esc(c ? c.name : "Pick a course")}</h1><p class="lead">Everything here is done or waiting on something.</p><div class="actions"><a class="btn primary" href="#courses">Choose another course</a></div></div></section>`;
    } else h += `<section class="hero"><div class="inner"><div class="eyebrow grad">On a break</div><h1>See you ${esc(fmtDay(busy))}.</h1><p class="lead">No new papers until then, and your streak is safe.</p><div class="actions needs-write"><button class="btn" data-act="resume">Resume now</button></div></div></section>`;
    if (tp) {
      const ld = lessonDone(tp); const left = ld.filter((x) => !x).length;
      h += `<section class="band alt"><div class="inner"><div class="sechead"><div><h2>${tonightOpen ? "Tonight's lesson" : left ? "Finish the lesson" : "Lesson complete"}</h2><p class="meta" style="margin-top:8px">${esc(tp.title)}</p></div><a href="#paper/${encodeURIComponent(tp.key)}">Paper page ›</a></div>${lesson(tp)}</div></section>`;
    }
    const keys = courseKeys(c);
    h += `<section class="band"><div class="inner"><div class="stats"><div class="stat"><b class="grad">${streak()}</b><span>day streak</span></div><div class="stat"><b>${weekCount()}<small class="muted" style="font-size:.45em"> / ${goal}</small></b><span>papers this week</span></div><div class="stat"><b>${keys.length ? Math.round((100 * doneCount(keys)) / keys.length) : 0}<small class="muted" style="font-size:.45em">%</small></b><span>of the course</span></div></div>${heatmap(20)}</div></section>`;
    const focus = [tonightOpen ? tp : null, next].filter(Boolean).map(unitOf).find((x) => x && x.course === c);
    if (focus) {
      const ps = focus.unit.keys.map((k) => byKey()[k]).filter(Boolean); const d = doneCount(focus.unit.keys);
      h += `<section class="band alt"><div class="inner"><div class="sechead"><div class="unithead">${ring(d, ps.length, 64, `${d}/${ps.length}`)}<div><div class="eyebrow muted">Unit ${focus.ui + 1} of ${c.units.length}</div><h2 style="margin-top:4px">${esc(focus.unit.name)}</h2></div></div><a href="#course">Whole course ›</a></div>
        ${pathMap(ps, c.units.slice(0, focus.ui).reduce((n, u) => n + u.keys.filter((k) => byKey()[k]).length, 0))}</div></section>`;
    }
    return h;
  }

  function pageCourse(id) {
    const c = (id && S.courses.find((x) => x.id === id)) || activeCourse(); if (!c) return pageCourses();
    const keys = courseKeys(c); const m = byKey(); const isActive = c === activeCourse(); const d = doneCount(keys);
    const nk = (upcoming(1)[0] || {}).key; const tk = (todayPaper() || {}).key;
    const cur = isActive ? c.units.findIndex((u) => u.keys.includes(tk) && !DONE.has(st(tk))) : -1; const curU = cur >= 0 ? cur : c.units.findIndex((u) => u.keys.includes(nk));
    return `<section class="hero"><div class="inner"><div class="eyebrow muted">${isActive ? "Your course" : "Course"}</div><h1>${esc(c.name)}</h1>
        ${c.blurb ? `<p class="lead">${esc(c.blurb)}</p>` : ""}<div style="margin-top:34px">${ring(d, keys.length, 132)}</div><p class="meta" style="margin-top:12px">${d} of ${keys.length} papers · ${c.units.length} unit${c.units.length > 1 ? "s" : ""}</p>
        ${isActive ? "" : `<div class="actions"><button class="btn primary needs-write" data-course="${esc(c.id)}">Make this my course</button></div>`}</div></section>
      <section class="band alt"><div class="narrow">${(() => { let start = 0; return c.units.map((u, i) => { const ps = u.keys.map((k) => m[k]).filter(Boolean); const ud = doneCount(u.keys); const at = start; start += ps.length;
        return `<div class="unit2 ${isActive && i === curU ? "current" : ""}" id="unit-${i + 1}"><div class="uh">${ring(ud, ps.length, 64, `${ud}/${ps.length}`)}<div><div class="n">Unit ${i + 1}${isActive && i === curU ? " · you are here" : ""}</div><h2 style="font-size:1.6rem">${esc(u.name)}</h2></div></div>${pathMap(ps, at)}</div>`; }).join(""); })()}</div></section>`;
  }

  function pageCourses() {
    const a = activeCourse(); const queued = S.requests.filter((r) => r.type === "course" && r.status === "queued");
    return `<section class="hero"><div class="inner"><h1>Courses</h1><p class="lead">One topic at a time. Your streak and progress come with you when you switch.</p></div></section>
      <section class="band alt" style="padding-top:56px"><div class="inner"><div class="cgrid">${S.courses.map((c) => { const k = courseKeys(c); const d = doneCount(k); const g1 = colorOf(c);
        return `<div class="ctile"><div class="cover" style="background:${g1}"><span>${c.units.length} unit${c.units.length > 1 ? "s" : ""} · ${k.length} papers</span>${c === a ? '<span class="badge">Current</span>' : `<button class="btn small needs-write" style="background:rgba(255,255,255,.9);color:#1d1d1f" data-course="${esc(c.id)}">Switch</button>`}</div>
          <div class="body"><h3><a href="#course/${esc(c.id)}">${esc(c.name)}</a></h3>${c.blurb ? `<p>${esc(c.blurb)}</p>` : ""}<div class="foot" style="--g1:${g1}">${bar(d, k.length)}<span class="meta small">${d}/${k.length}</span></div></div></div>`; }).join("")}
        ${queued.map((r) => `<div class="ctile pending"><div class="cover"><span>Being built</span></div><div class="body"><h3>${esc(r.topic)}</h3><p>Ready after the next morning update.</p></div></div>`).join("")}</div></div></section>
      <section class="band needs-write"><div class="narrow"><h2>Start a new course</h2><p class="lead" style="margin-top:10px">Name a topic. The morning update picks the papers, groups them into units, and writes the derivations, hints and notebooks plan for each.</p>
        <form id="newCourse" class="formcard" style="margin-top:28px"><label for="ncTopic">Topic</label><input type="text" id="ncTopic" required placeholder="e.g. Optimal transport for single-cell data">
          <label for="ncGoals">What should it give you? (optional)</label><input type="text" id="ncGoals" placeholder="e.g. enough theory to use Schrödinger bridges in my models">
          <div class="actions"><button class="btn primary" type="submit">Request course</button><span class="status" id="ncStatus"></span></div></form></div></section>`;
  }

  function pagePaper(key) {
    const m = byKey(); const p = m[key]; if (!p) return `<section class="hero"><div class="inner"><h1>Not found</h1><p class="lead">No paper “${esc(key)}”. <a href="#library">Search the library</a></p></div></section>`;
    const s = S.status[key] || {}; const pl = placeOf(key); const day = dayFor(key); const study = p.study || {};
    const tk = (todayPaper() || {}).key; const notesUrl = setting("notesUrl", "");
    const pre = (p.prereqs || []).concat(p.background || []).map((k) => m[k]).filter(Boolean);
    const next = S.papers.filter((q) => (q.prereqs || []).includes(key));
    const li = (q) => `<li><a href="#paper/${encodeURIComponent(q.key)}">${esc(q.title)}</a>${DONE.has(st(q.key)) ? " ✓" : ""}</li>`;
    const myNote = s.note || (s.notes || {}).text;
    return `<section class="hero"><div class="inner">${pl ? `<p class="crumbs"><a href="#course/${esc(pl.course.id)}">${esc(pl.course.name)}</a> › Unit ${pl.ui + 1} · ${esc(pl.unit.name)}</p>` : ""}
        <h1>${esc(p.title)}</h1><p class="meta">${esc(p.authors)} · ${esc(p.year)}${isBlog(p) ? " · blog post" : ""}${ident(p) ? " · " + esc(ident(p)) : ""}</p>
        <div class="links"><a class="btn primary" href="${esc(p.url)}" target="_blank" rel="noopener">${isBlog(p) ? "Read post" : "Open paper"}</a>${p.site ? `<a class="btn" href="${esc(p.site)}" target="_blank" rel="noopener">Website ↗</a>` : ""}${notesUrl ? `<a class="btn" href="${esc(notesUrl)}" target="_blank" rel="noopener">Overleaf ↗</a>` : ""}<a class="btn" href="#ask/${encodeURIComponent(key)}">Ask Claude</a>${tk !== key && !p.due && !DONE.has(st(key)) ? `<button type="button" class="btn needs-write" data-start="${esc(key)}">Read it tonight</button>` : ""}</div>
        <div class="statusrow needs-write"><span class="seg" role="group" aria-label="Status">${STATES.map(([k, l]) => `<button type="button" data-state="${k}" data-key="${esc(key)}" class="${s.state === k ? "on" : ""}" aria-pressed="${s.state === k}">${l}</button>`).join("")}</span>
          <span class="stars" aria-label="Rating">${[1, 2, 3, 4, 5].map((i) => `<button type="button" data-rate="${i}" class="${(s.rating || 0) >= i ? "on" : ""}" aria-label="${i} of 5">★</button>`).join("")}</span></div></div></section>
      <section class="band alt"><div class="inner"><h2 style="margin-bottom:26px">The lesson</h2>${lesson(p, true)}</div></section>
      <section class="band"><div class="narrow"><h2>${day ? "In short" : "Why read it"}</h2><p class="prose" style="margin-top:16px">${esc((day && day.summary) || p.why || "")}</p>
        ${day && (day.takeaways || []).length ? `<ul class="takeaways">${day.takeaways.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
        ${day && day.brief ? `<details style="margin-top:18px"><summary>How to read it</summary><p style="margin-top:10px">${esc(day.brief)}</p></details>` : ""}</div></section>
      ${(study.derive || []).length || (study.code || []).length ? `<section class="band alt" id="derive"><div class="narrow">
        ${(study.derive || []).length ? `<h2>Derive</h2><p class="meta" style="margin:8px 0 14px">In your notes: ${esc(NOTE_SECS[study.sec] || "")}. Try first, then open the hint.</p><ol class="derive">${study.derive.map((t, i) => `<li>${esc(t)}${(study.hints || [])[i] ? `<details class="hint"><summary>Hint</summary><div>${esc(study.hints[i])}</div></details>` : ""}</li>`).join("")}</ol>` : ""}
        ${(study.code || []).length ? `<h2 style="margin-top:${(study.derive || []).length ? 48 : 0}px">Implement</h2><p class="meta" style="margin:8px 0 14px">The notebook has the data, model and plots ready. You write the key lines; checks tell you if they're right.</p><ol class="derive code">${study.code.map((t) => `<li>${esc(t)}</li>`).join("")}</ol>
          <div class="actions">${S.nb.has(key) ? `<button class="btn primary needs-write" data-nb="${esc(key)}">Open notebook</button>` : '<span class="muted">Notebook coming soon.</span>'}</div>` : ""}</div></section>` : ""}
      <section class="band needs-write"><div class="narrow"><h2>Your notes</h2><label for="pNote">One line to remember it by</label><input type="text" id="pNote" value="${esc(s.note || "")}">
        <label for="pText">Notes</label><textarea id="pText">${esc((s.notes || {}).text || "")}</textarea>
        <div class="actions"><button class="btn primary" id="pSave">Save notes</button><span class="status" id="pStatus"></span></div></div></section>
      ${!S.writable && myNote ? `<section class="band"><div class="narrow"><h2>Notes</h2><p class="prose" style="margin-top:14px">${esc(s.note || "")}</p><p style="white-space:pre-wrap;margin-top:8px">${esc((s.notes || {}).text || "")}</p></div></section>` : ""}
      ${pre.length || next.length ? `<section class="band alt"><div class="narrow cols">${pre.length ? `<div><h3>Builds on</h3><ul>${pre.map(li).join("")}</ul></div>` : "<div></div>"}${next.length ? `<div><h3>Leads to</h3><ul>${next.slice(0, 8).map(li).join("")}</ul></div>` : ""}</div></section>` : ""}`;
  }

  function libRows() {
    const q = (($("lQ") || {}).value || "").trim().toLowerCase(), cid = ($("lCourse") || {}).value || "", sf = ($("lState") || {}).value || "engaged";
    const inCourse = cid ? new Set(courseKeys(S.courses.find((c) => c.id === cid))) : null;
    return S.papers.filter((p) => { const s = S.status[p.key] || {};
      const okS = sf === "all" || (sf === "engaged" && ((DONE.has(s.state) && s.state !== "skipped") || s.note || s.rating)) || (sf === "unread" && !s.state) || (sf === "noted" && (s.note || (s.notes || {}).text)) || (sf === "independent" && p.source === "independent") || s.state === sf;
      return okS && (!inCourse || inCourse.has(p.key)) && (!q || (p.title + " " + p.authors + " " + (s.note || "")).toLowerCase().includes(q)); })
      .sort((a, b) => ((S.status[b.key] || {}).at || "").localeCompare((S.status[a.key] || {}).at || ""));
  }
  function pageLibrary() {
    return `<section class="band"><div class="inner"><h1>Library</h1>
      <div class="filters"><input type="search" id="lQ" placeholder="Search titles, authors, notes" aria-label="Search">
        <select id="lCourse" aria-label="Course"><option value="">All courses</option>${S.courses.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select>
        <select id="lState" aria-label="Status"><option value="engaged">Read or noted</option><option value="all">All papers</option><option value="unread">Not read</option><option value="read">Read</option><option value="skimmed">Skimmed</option><option value="known">Knew it</option><option value="later">Later</option><option value="noted">With notes</option><option value="independent">Read outside a course</option></select></div>
      <div class="row" style="justify-content:space-between"><span class="status" id="lCount"></span>
        <details class="menu" style="flex:none"><summary>Export</summary><div class="pop" style="left:auto;right:0"><button type="button" data-exp="bib">BibTeX</button><button type="button" data-exp="md">Notes (Markdown)</button></div></details></div>
      <table><thead><tr><th>Paper</th><th>Course</th><th>Status</th><th>When</th></tr></thead><tbody id="lBody"></tbody></table>
      <div class="actions"><button class="btn quiet" id="lMore" hidden>Show more</button></div>
      <section class="needs-write"><details id="logBox"><summary>Log a paper you read outside a course</summary>
        <form id="logForm" autocomplete="off"><label for="gQ">arXiv link or ID, DOI, or title</label><div class="row"><input type="text" id="gQ" required><button class="btn" type="button" id="gLook">Look up</button></div>
          <label for="gTitle">Title</label><input type="text" id="gTitle"><div class="row"><div><label for="gAuthors">Authors</label><input type="text" id="gAuthors"></div><div style="flex:0 0 7em"><label for="gYear">Year</label><input type="text" id="gYear" inputmode="numeric"></div></div>
          <label for="gNote">One line to remember it by (optional)</label><input type="text" id="gNote">
          <div class="actions"><button class="btn primary" type="submit">Log as read</button><span class="status" id="gStatus"></span></div></form></details></section></div></section>`;
  }
  function fillLibrary() {
    const rows = libRows(); const shown = rows.slice(0, S.libLimit);
    $("lBody").innerHTML = shown.length ? shown.map((p) => { const s = S.status[p.key] || {}; const pl = placeOf(p.key);
      return `<tr><td><a href="#paper/${encodeURIComponent(p.key)}">${esc(p.title)}</a><div class="meta">${esc(shortAuthors(p.authors))} ${esc(p.year)}${s.note ? " · " + esc(s.note) : ""}</div></td><td class="meta">${esc(pl ? pl.course.name : "")}</td><td>${esc((STATES.find((x) => x[0] === s.state) || [, ""])[1])}</td><td class="meta">${esc(readDate(s))}</td></tr>`; }).join("")
      : '<tr><td colspan="4" class="muted">Nothing matches.</td></tr>';
    $("lCount").textContent = rows.length + " paper" + (rows.length === 1 ? "" : "s"); $("lMore").hidden = rows.length <= S.libLimit; math($("lBody"));
  }
  function exportRows(kind) {
    const rows = libRows(); const note = (s) => [s.note, (s.notes || {}).text].filter(Boolean).join("\n");
    const bibKey = (p) => ((p.authors || "anon").split(/[ ,&]/)[0].normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase() || "anon") + (p.year || "") + ((p.title || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").split(" ").find((x) => x.length > 3) || "paper");
    const text = kind === "bib" ? rows.map((p) => { const id = ident(p); return `@misc{${bibKey(p)},\n  title = {{${p.title}}},\n  author = {${p.authors}},\n  year = {${p.year}},\n  url = {${p.url}},` + (id.startsWith("arXiv:") ? `\n  eprint = {${id.slice(6)}},\n  archivePrefix = {arXiv},` : id ? `\n  doi = {${id}},` : "") + "\n}"; }).join("\n\n")
      : "# Reading notes\n\n" + rows.map((p) => { const s = S.status[p.key] || {}; return `## ${p.title}\n${p.authors} (${p.year}) · ${s.state || "not read"}\n${p.url}\n\n${note(s) || "_No notes._"}\n`; }).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" })); a.download = kind === "bib" ? "primer.bib" : "primer-notes.md"; document.body.appendChild(a); a.click(); a.remove();
  }

  function pageAsk(key) {
    const m = byKey(); const tp = todayPaper(); const seen = new Set(); const opt = (p) => { if (!p || seen.has(p.key)) return ""; seen.add(p.key); return `<option value="${esc(p.key)}">${esc(p.title.slice(0, 90))}</option>`; };
    const recent = Object.entries(S.status).filter(([, s]) => READISH.has(s.state) || s.state === "known").sort((a, b) => (b[1].at || "").localeCompare(a[1].at || "")).slice(0, 20).map(([k]) => m[k]);
    const sel = key && m[key] ? opt(m[key]) : "";
    return `<section class="band"><div class="narrow"><h1>Ask</h1><p class="lead" style="margin-top:14px">Talk a paper through with Claude. Primer writes a briefing with your notes and history; paste it into a new chat.</p>
      <label for="aPaper">Paper</label><select id="aPaper">${sel ? `<optgroup label="Selected">${sel}</optgroup>` : ""}${tp ? `<optgroup label="Tonight">${opt(tp)}</optgroup>` : ""}<optgroup label="Recently read">${recent.map(opt).join("")}</optgroup><optgroup label="Coming up">${upcoming(10).map(opt).join("")}</optgroup></select>
      <label for="aQ">Your question (optional)</label><textarea id="aQ" style="min-height:80px" placeholder="e.g. Why does the CFM loss have the same gradient as the FM loss?"></textarea>
      <div class="actions"><button class="btn primary" id="aGo">Copy briefing and open Claude</button><button class="btn quiet" id="aShow">Show briefing</button><span class="status" id="aStatus"></span></div>
      <pre class="brief" id="aPre" hidden></pre>
      <section class="needs-write"><details id="aBack"><summary>Save what you learned</summary><p class="muted small" style="margin-top:8px">In the chat, write “wrap up” and paste Claude's reply here.</p>
        <textarea id="aPaste" style="margin-top:8px"></textarea><div class="actions"><button class="btn" id="aSave">Save</button><span class="status" id="aSaveStatus"></span></div></details></section>
      <section id="aPast" style="margin-top:40px"></section></div></section>`;
  }
  function fillAskPast() {
    const key = $("aPaper").value; const qa = (S.tutor.qa || []).filter((q) => q.paper === key).slice().reverse();
    $("aPast").innerHTML = qa.length ? `<h2>Earlier questions on this paper</h2>${qa.map((q) => `<div class="qa"><div class="q">${esc(q.q)}</div>${q.gist ? `<div class="g">${esc(q.gist)}</div>` : ""}</div>`).join("")}` : ""; math($("aPast"));
  }
  function briefing(key, question) {
    const m = byKey(); const p = m[key]; if (!p) return ""; const s = S.status[key] || {}; const day = dayFor(key);
    const rel = Object.entries(S.status).filter(([k, x]) => (x.state === "read" || x.state === "known") && k !== key && m[k] && (p.prereqs || []).concat(p.background || []).includes(k)).map(([k, x]) => ({ q: m[k], x }));
    const struggles = (S.tutor.struggles || []).slice(-8); const pastQ = (S.tutor.qa || []).filter((q) => q.paper === key).slice(-8); const style = (S.tutor.style || []).filter(Boolean);
    const L = ["Please be my tutor for a research paper I'm reading. Keep this context in mind for the whole conversation.", ""];
    if (p.book) L.push(`READING: ${p.title}`, `Part of the book "${p.book}" by ${p.authors} (${p.year}), pages ${p.pages}. I'll upload those pages.`, "");
    else L.push(`PAPER: ${p.title} — ${p.authors} (${p.year})`, `Link: ${p.url}`, "If you can't open the link, tell me and I'll upload the PDF.", "");
    L.push("ABOUT ME: " + (S.tutor.about || ABOUT_ME), "");
    if (style.length) L.push("HOW I LIKE ANSWERS:", ...style.map((x) => "- " + x), "");
    if (day && day.summary) L.push("SUMMARY FROM MY READING TOOL (may be imperfect):", day.summary, "");
    if ((p.study || {}).derive) L.push("WHAT I'M TRYING TO DERIVE MYSELF (give hints, not full solutions, unless I ask):", ...p.study.derive.map((x) => "- " + x), "");
    const myNotes = [s.note, (s.notes || {}).text].filter(Boolean).join("\n"); if (myNotes) L.push("MY OWN NOTES ON IT:", myNotes, "");
    if (rel.length) L.push("PAPERS I'VE READ THAT IT BUILDS ON:", ...rel.map(({ q, x }) => `- ${q.title} (${q.authors}, ${q.year})${x.note ? " — my takeaway: " + x.note : ""}`), "");
    if (struggles.length) L.push("THINGS I'VE STRUGGLED WITH BEFORE:", ...struggles.map((x) => `- ${x.concept}`), "");
    if (pastQ.length) L.push("QUESTIONS I ASKED BEFORE ON THIS PAPER:", ...pastQ.map((q) => `- ${q.q}${q.gist ? " → " + q.gist : ""}`), "");
    L.push("MY QUESTION: " + (question || "(I'll ask in my next message.)"), "");
    L.push('When I write "wrap up", reply only with a fenced code block labelled reading-path containing JSON like:',
      '{"paper": "' + key + '", "questions": [{"q": "my question", "gist": "one-sentence answer"}], "struggled": ["concept I found hard"], "style": {"liked": "what worked", "disliked": "what didn\'t"}}');
    return L.join("\n");
  }
  function parseWrap(text) { const f = text.match(/```(?:reading-path|json)?\s*([\s\S]*?)```/); const raw = f ? f[1] : (text.match(/\{[\s\S]*\}/) || [""])[0]; try { return JSON.parse(raw); } catch (e) { return null; } }

  function pageSettings() {
    const busy = busyNow();
    return `<section class="band"><div class="narrow"><h1>Settings</h1>
      <form id="setForm" class="needs-write"><label for="sGoal">Weekly goal (papers)</label><input type="number" id="sGoal" min="1" max="20" value="${esc(setting("weeklyGoal", 5))}" style="max-width:8em">
        <label for="sNotes">Overleaf project link (your derivation notes)</label><input type="url" id="sNotes" value="${esc(setting("notesUrl", ""))}" placeholder="https://www.overleaf.com/project/…">
        <div class="actions"><button class="btn primary" type="submit">Save</button><span class="status" id="sStatus"></span></div></form>
      <section class="needs-write"><h2>Taking a break</h2><p class="muted small">No new papers while paused, and your streak is kept.</p>
        ${busy ? `<p style="margin-top:12px">Paused until ${esc(fmtDay(busy))}.</p><div class="actions"><button class="btn" data-act="resume">Resume now</button></div>`
          : `<div class="row" style="margin-top:12px;max-width:360px"><input type="date" id="sBusy" min="${todayISO()}" aria-label="Busy until"><button class="btn" id="sPause">Pause</button></div>`}</section>
      <section><h2>About</h2><p class="muted small">Primer keeps everything in this folder's <code>data/</code> files${S.server.git ? " and commits changes to git" : ""}. Notebooks live in <code>notebooks/</code>.${S.server.root ? ` <a href="vscode://file${esc(S.server.root)}/notebooks">Open the notebooks folder</a>.` : ""}</p></section></div></section>`;
  }

  // ---------- router ----------
  function route() { const h = decodeURIComponent((location.hash || "#today").slice(1)); const [page, ...rest] = h.split("/"); return { page: page || "today", arg: rest.join("/") }; }
  function render() {
    if (!S.loaded) return;
    const { page, arg } = route(); const c = activeCourse();
    $("courseName").textContent = c ? c.name : "Choose a course";
    document.documentElement.style.setProperty("--g1", colorOf(c));
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === page || ((page === "paper" || page === "courses") && a.dataset.nav === "course")));
    const active = document.activeElement; if (view().contains(active) && /INPUT|TEXTAREA|SELECT/.test(active.tagName)) { if (page === "library") fillLibrary(); return; } // don't wipe what you're typing
    const pages = { today: pageToday, course: () => pageCourse(arg), courses: pageCourses, paper: () => pagePaper(arg), library: pageLibrary, ask: () => pageAsk(arg), settings: pageSettings };
    view().innerHTML = (pages[page] || pageToday)();
    bind(page, arg); math(view());
    document.title = page === "paper" && byKey()[arg] ? byKey()[arg].title + " · Primer" : "Primer";
  }
  function bind(page, arg) {
    const v = view();
    v.querySelectorAll("[data-state]").forEach((b) => (b.onclick = () => { const d = b.closest("details"); if (d) d.open = false; setState(b.dataset.key, b.dataset.state); }));
    v.querySelectorAll("[data-start]").forEach((b) => (b.onclick = () => { const tp = todayPaper(); startDay(b.dataset.start, tp && DONE.has(st(tp.key)) ? [tp.key] : []); }));
    v.querySelectorAll("[data-course]").forEach((b) => (b.onclick = async () => {
      try { await api("settings", { course: b.dataset.course }); S.settings.course = b.dataset.course;
        const tp = todayPaper(); // tonight's unread paper from the old course goes back in its queue; start the new course tonight
        if (tp && !DONE.has(st(tp.key)) && !courseKeys(activeCourse()).includes(tp.key) && upcoming(1, [tp.key])[0]) await replaceToday(tp.key);
        location.hash = "#today"; render(); toast("Switched to " + activeCourse().name + "."); } catch (e) { fail(e); } }));
    v.querySelectorAll("[data-tick]").forEach((b) => (b.onclick = () => { const k = b.dataset.key, f = b.dataset.tick;
      if (f === "read") return setState(k, "read");
      const before = lessonDone(byKey()[k]);
      saveStatus(k, { [f]: (S.status[k] || {})[f] ? "" : todayISO() }).then((ok) => { if (!ok) return; if (lessonDone(byKey()[k]).every(Boolean)) checkComplete(k, before); else toast((S.status[k] || {})[f] ? (f === "derived" ? "Derivations done." : "Notebook done.") : "Unticked."); }); }));
    v.querySelectorAll("[data-jump]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); const t = $(b.dataset.jump); if (t) t.scrollIntoView({ behavior: "smooth" }); }));
    v.querySelectorAll("[data-nb]").forEach((b) => (b.onclick = () => openNotebook(b.dataset.nb)));
    v.querySelectorAll("[data-rate]").forEach((b) => (b.onclick = () => { const r = +b.dataset.rate; saveStatus(arg, { rating: ((S.status[arg] || {}).rating || 0) === r ? "" : r }); }));
    v.querySelectorAll('[data-act="resume"]').forEach((b) => (b.onclick = (e) => { e.preventDefault(); setBusy(""); }));
    if (page === "paper" && $("pSave")) $("pSave").onclick = async () => { const s = S.status[arg] || {}; $("pStatus").textContent = "Saving…";
      const ok = await saveStatus(arg, { note: $("pNote").value.trim(), notes: Object.assign({}, s.notes || {}, { text: $("pText").value.trim() }) }); toast(ok ? "Notes saved." : "Could not save the notes."); };
    if (page === "courses" && $("newCourse")) $("newCourse").onsubmit = async (e) => { e.preventDefault(); $("ncStatus").textContent = "Sending…";
      try { await api("course-request", { topic: $("ncTopic").value, goals: $("ncGoals").value }); document.activeElement.blur(); await loadAll(); toast("Course requested. It'll be ready after the next morning update."); } catch (err) { $("ncStatus").textContent = "Could not send: " + err.message; } };
    if (page === "library") {
      fillLibrary(); ["lQ", "lCourse", "lState"].forEach((id) => $(id).addEventListener(id === "lQ" ? "input" : "change", () => { S.libLimit = 150; fillLibrary(); }));
      $("lMore").onclick = () => { S.libLimit += 300; fillLibrary(); };
      v.querySelectorAll("[data-exp]").forEach((b) => (b.onclick = () => { b.closest("details").open = false; exportRows(b.dataset.exp); }));
      if ($("logForm")) {
        $("gLook").onclick = async () => { const q = $("gQ").value.trim(); if (!q) return; $("gStatus").textContent = "Looking up…";
          try { const j = await (await fetch("api/lookup?q=" + encodeURIComponent(q))).json(); if (j && j.title) { $("gTitle").value = j.title; $("gAuthors").value = j.authors || ""; $("gYear").value = j.year || ""; if (j.url) $("gQ").value = j.url; $("gStatus").textContent = ""; } else $("gStatus").textContent = "Not found. Fill in the title."; } catch (e) { $("gStatus").textContent = "Lookup failed. Fill in the title."; } };
        $("logForm").onsubmit = async (e) => { e.preventDefault(); $("gStatus").textContent = "Saving…";
          try { const j = await api("log", { query: $("gQ").value.trim(), title: $("gTitle").value.trim(), authors: $("gAuthors").value.trim(), year: $("gYear").value.trim(), date: todayISO(), note: $("gNote").value.trim() });
            document.activeElement.blur(); await loadAll(); toast(j.matched ? "Marked as read." : "Logged as a read outside your courses."); } catch (err) { $("gStatus").textContent = "Could not save: " + err.message; } };
      }
    }
    if (page === "ask") {
      if (arg && byKey()[arg]) $("aPaper").value = arg;
      fillAskPast(); $("aPaper").onchange = fillAskPast;
      $("aShow").onclick = () => { $("aPre").textContent = briefing($("aPaper").value, $("aQ").value.trim()); $("aPre").hidden = !$("aPre").hidden; };
      $("aGo").onclick = async () => { const text = briefing($("aPaper").value, $("aQ").value.trim()); $("aPre").textContent = text; let ok = false;
        try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { /* show it instead */ }
        $("aPre").hidden = ok; $("aStatus").textContent = ok ? "Copied. Paste it into the new chat." : "Copy the briefing below, then paste it into the chat.";
        window.open("https://claude.ai/new", "_blank", "noopener"); if ($("aBack")) $("aBack").open = true; };
      if ($("aSave")) $("aSave").onclick = async () => { const text = $("aPaste").value.trim(); if (!text) return; const key = $("aPaper").value;
        const j = parseWrap(text) || { paper: key, questions: [{ q: $("aQ").value.trim() || "Notes", gist: text.slice(0, 500) }], struggled: [] }; if (!j.paper || !byKey()[j.paper]) j.paper = key;
        try { await api("tutor", { op: "merge", ...j }); document.activeElement.blur(); await loadAll(); toast("Saved."); } catch (e) { $("aSaveStatus").textContent = "Could not save: " + e.message; } };
    }
    if (page === "settings" && $("setForm")) {
      $("setForm").onsubmit = async (e) => { e.preventDefault(); const u = $("sNotes").value.trim();
        if (u && !/^https:\/\//.test(u)) { $("sStatus").textContent = "Paste the full https:// link."; return; }
        const body = { weeklyGoal: Math.max(1, Math.min(20, +$("sGoal").value || 5)), notesUrl: u };
        try { await api("settings", body); Object.assign(S.settings, body); $("sStatus").textContent = "Saved"; } catch (err) { $("sStatus").textContent = "Could not save: " + err.message; } };
      if ($("sPause")) $("sPause").onclick = () => { const d = $("sBusy").value; if (d) setBusy(d); };
    }
  }

  // LaTeX in any text: $...$ inline, $$...$$ display (KaTeX, vendored in assets/katex). Skips inputs and code.
  const MATH = { delimiters: [{ left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }, { left: "\\(", right: "\\)", display: false }],
    ignoredTags: ["script", "noscript", "style", "textarea", "pre", "code", "option", "svg"], throwOnError: false };
  function math(el) { if (window.renderMathInElement && el) renderMathInElement(el, MATH); }

  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelectorAll("details.menu[open]").forEach((d) => (d.open = false)); });
  document.addEventListener("click", (e) => { document.querySelectorAll("details.menu[open]").forEach((d) => { if (!d.contains(e.target)) d.open = false; }); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && S.loaded) loadAll(); }); // pick up the morning update
  detectServer().then(loadAll);
})();
