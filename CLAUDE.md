# Primer (formerly Reading Path)

Mikkel's daily paper-reading system, built like a language-learning app: one topic at a time as a
**course** (units of papers in order), one paper a day from the active course, derivations + notebooks
per paper, notes, and a Q&A hand-off to Claude. New courses are requested on the site and built by the
morning task. Mikkel is a PhD student at
DTU Compute (supervisors Jes Frellsen and Kristoffer; also the Isoform Analysis Group) working on
generative models for single-cell isoform expression.

Everything is local and dependency-free: a static site (vanilla JS, no build step), a Python 3 stdlib
server, and JSON files in `data/`. The folder is a git repo; the server auto-commits data changes.

## Run it

    python3 server.py            # http://localhost:8765  (--port N, --no-git)
    ./rp today | next | ls | show KEY | read KEY | skim KEY | busy until YYYY-MM-DD | ...   # terminal client (./rp -h)

- Site-only changes (index.html, assets/*): reload the page (Cmd+Shift+R).
- Changes to server.py / rpcore.py / zotero_sync.py: restart the server
  (`lsof -ti tcp:8765 | xargs kill; python3 server.py`). Starting a second copy prints "already running".
- Without the server (e.g. GitHub Pages) the site is read-only.

## Files

    index.html            header + <main id="view">; pages are hash routes: #today #course[/ID] #courses
                          #paper/KEY #library #ask[/KEY] #settings
    assets/app.js         the whole front end (one IIFE; state in S; render() draws the current page, bind() wires it)
    assets/style.css      big type, frosted header, rounded tiles; --g1 = active course colour (COLORS in app.js, no gradients);
                          dark via prefers-color-scheme. Each paper is a lesson: Read -> Derive -> Implement tiles
                          (lesson() in app.js); notebooks shown only if notebooks/<key>.ipynb exists (from /api/ping).
                          Course page and Today draw units as a winding path of nodes (pathMap); Today has a
                          20-week heatmap; finishing a lesson or unit shows a "complete" overlay (celebrate)
    assets/katex/         vendored KaTeX 0.16.22 (MIT). Any text on the site may hold LaTeX: $...$ inline, $$...$$
                          display (math() in app.js, run after every redraw). Avoid plain dollar signs in other text
    server.py             static files + JSON write API (/api/*, incl. /api/course-request), git sync loop
    rpcore.py             shared core for server.py and rp: load/save (atomic), set_status, recall, agenda,
                          settings_update (whitelisted keys!), tutor_update, log_read, git commit/sync, lookup
    rp                    terminal client (same rules as the site)
    zotero_sync.py        optional Zotero web-API push + local sqlite annotation reader (config.json)
    books/                PDFs for book/course sessions (gitignored: copyrighted)
    drafts/               generated related-work drafts (.md + .bib)
    derivations/main.tex  starting template for Mikkel's derivation notes; the live copy is in Overleaf
                          (settings.notesUrl, set under Settings; the paper page links to it)
    notebooks/            one fill-in-the-blanks notebook per paper with study.code (boilerplate done, the paper's
                          key lines left as stubs with checks); common.py = toy data, GMM oracle, MLP, solvers.
                          POST /api/notebook {key} opens it (rpcore.make_notebook creates a bare one if missing)
    config.json           API keys (Zotero, Anthropic) — gitignored, never commit; see config.example.json

## Data model (data/*.json)

- `courses.json` `[{id, name, blurb, created, units: [{name, keys: [paper keys in reading order]}]}]`. Papers
  are a shared pool; a course only lists keys. `settings.course` = the active course id (default: first).
  `rpcore.course_keys()` returns the active course's keys. A paper's `prereqs` should stay inside its course
  (outside ones go in `background`), or it never unlocks.
- `requests.json` also holds course requests `{id: "c…", type: "course", topic, goals, created, status: queued|done}`
  (`rpcore.course_request`); the morning task builds the course and sets status done.

- `papers.json` `{tracks: {CODE: name}, papers: [...]}`. A paper: `key, seq, track, pass (1 core, 2
  recommended, 3 deep dive), title, authors, year, url, prereqs[], background[] (non-blocking), why,
  source, triaged, byJes, zotero, inZotero, addedAt?`.
  - `seq` = old global path position; no longer orders anything (course order does). null = off-plan.
  - Blog posts and web explainers are items too: `kind: "blog"` (site says "Read post"), source `blog`, usually
    no prereqs. `site` = optional extra link (e.g. a book's website), shown as "Website ↗".
  - Book/course sessions also have `book, file (books/…pdf), pages ("55–65")`; their `url` is
    `books/<file>.pdf#page=N`, served by the local server.
  - Papers added with a PDF (add form) have `file: uploads/<key>.pdf` (gitignored); `url` points there if
    no link was given. The add form can also create a new track (`newTrack {code, name}` in `/api/paper`).
  - `study: {sec, derive[], hints[], code[]}` = what to derive in the notes (section `sec`), one hint per
    derive item, and what to implement in the notebook (empty for overview papers); shown on the paper page.
  - `due: YYYY-MM-DD` = course-prep chapter (track DLC) read alongside the daily paper, never the daily pick.
  - `pickOn: YYYY-MM-DD` = a planned daily paper for that date.
  - Tracks: GRP (Jes's group, newest first), PML, DLC, ISO, COMP, DIF, FLOW, OT, GEO, DISC, CTRL, TRF,
    GRL, PROT, SC. Tracks are labels only; courses decide order.
  - Sources: catalog sources, `you` (add form, keys `u…`), `discover` (keys `d-<id>`), `zotero` (morning
    intake, keys `z-…`), `independent`, `gap`, `followup`, `new`, `jes-new`.
- `status.json` `{key: {state, at, readOn?, rating?, note?, notes? {problem, method, limitation, use, text},
  discuss?, derived?, coded?, ...}}` — Mikkel's own data. `derived` / `coded` (dates) = the Derive / Implement
  steps of a paper's lesson ticked off. States: `read | skimmed | known | later | skipped`. Empty values in
  a patch delete fields (`rpcore.set_status`).
- `days.json` newest first: `{id: date, paper, summary, takeaways[3], keyFigure, figUrl, relevance, brief,
  news, replaced[], finished[], extras[], carried?}`. `extras` = course-prep briefs
  `{paper, summary, takeaways, pitfalls, links}`. The server's `/api/day` whitelists these fields.
- `settings.json` `{weeklyGoal, course, busyUntil?, pauses[{from,to}], notesUrl?}` (+ old keys recall,
  structuredNotes, milestonesSeen, unused by the site).
- Also: `tutor.json` (answer-style prefs, struggles, past Q&A from Claude chats), `interests.json`, `zsync.json`.
  Left over from the old site and no longer shown: `discover.json`, `reactions.json`, `recall.json`,
  `agenda.json`, `drafts.json`, `digests.json` (rp still reads some of them).

## Planning rules (keep app.js `upcoming()`, rp `upcoming()` and the morning task in sync)

- DONE = read, skimmed, known, skipped. A prerequisite counts as covered only when DONE —
  being assigned on an earlier day does NOT count, so nothing that builds on an unread paper unlocks.
- Next paper = papers with a `pickOn <= today` first, then the first paper of the ACTIVE COURSE (unit
  order, then order within the unit) whose prereqs are covered. No fallback to other courses: when the
  course is used up, Today says "Course complete".
  Excluded: DONE, `later` < 10 days old, anything with `due`, and tonight's (latest day's) paper.
  Unread picks from earlier days are simply back in the queue.
- The plan waits: if the latest day's paper is unread, the morning task carries it over
  (`carried: true`) instead of picking a new one. Tonight shows "Day N with this paper".
- Skimmed = enough to move on (unlocks dependants, counts for the streak), flagged for a proper read
  (Library filter "Skimmed"). Briefs of later papers point to what to revisit.
- Pauses (Settings → Taking a break / `rp busy`): `busyUntil` + `pauses`. No new picks; paused weekdays (and
  weekends) never break the streak. Course chapters keep their dates.
- Undoing "done" on a paper finished earlier today makes it tonight's paper again; "Read it tonight"
  on a paper page swaps tonight's paper.
- Switching course (Courses page, `rp course ID`): if tonight's paper is unread and not in the new course,
  the site swaps tonight to the new course's next paper (the old one waits in its own course).

## Scheduled tasks also edit data/ (keep them in mind)

Two Claude scheduled tasks (claude.ai, run in the cloud, reaching this folder via the Claude desktop app):
- "Morning reading update" (weekdays 7:45/10:45/13:45 Europe/Stockholm): Zotero intake, triage of new
  papers (placed into a course unit), the daily pick (rules above), day summaries, building requested courses.
- "Weekly reading digest" (Fridays): writes `digests.json`, which the site no longer shows.
They only write `data/` and `drafts/`, never run git, and re-read files before writing.
If you change the data model or planning rules, the task prompts must be updated too (from a
claude.ai / Cowork chat) — say so to Mikkel.

## Conventions

- No build step, no npm dependencies in the site; Python stdlib only.
- Never overwrite Mikkel's own fields in status.json / settings.json / tutor.json from code paths that
  aren't his explicit action. Write JSON with `ensure_ascii=False, indent=1`.
- Settings keys must be added to the whitelist in `rpcore.settings_update`.
- `bind()` in app.js wires handlers by `data-*` attributes across the whole view: keep their names unique.
- Test UI changes in a browser at desktop and phone width, light and dark.
- Writing style for anything Mikkel reads: plain, short, no jargon without explanation.
