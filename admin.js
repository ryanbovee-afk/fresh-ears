/* Fresh Ears admin: the approval queue. This file is public and holds no secrets.
   It reads the queue from, and writes decisions to, a private store:
     - on localhost: the dev server (pipeline/tools/dev_server.py)
     - anywhere else: the private GitHub repo, using a token kept in this browser only
   It writes two files only: data/decisions.json (approve, reject, remove) and data/fixes.json
   (answers to the maintenance agent's proposals). A build step turns both into the public
   catalog, so nothing reaches the site without an entry in one of those logs. */
"use strict";

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const $app = document.getElementById("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const compact = (n) => n == null ? "hidden" : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "K" : String(n);
const clock = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`; };
const pct = (x) => Math.round(100 * x) + "%";
const ls = { get: (k, d) => { try { return JSON.parse(localStorage.getItem("fe-admin:" + k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem("fe-admin:" + k, JSON.stringify(v)); } catch { /* ignore */ } } };

// ---------------------------------------------------------------- store adapters
const conn = ls.get("conn", { owner: location.hostname.endsWith(".github.io") ? location.hostname.split(".")[0] : "", repo: "fresh-ears-pipeline", token: "" });
const b64 = { dec: (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0))), enc: (s) => { let o = ""; for (const b of new TextEncoder().encode(s)) o += String.fromCharCode(b); return btoa(o); } };

const localStore = {
  async read(path) { const r = await fetch("/api/store/" + path, { cache: "no-store" }); if (r.status === 404) return { json: null, sha: null }; if (!r.ok) throw new Error(`Could not read ${path} (${r.status})`); return r.json(); },
  async write(path, json, sha) { const r = await fetch("/api/store/" + path, { method: "PUT", body: JSON.stringify({ json, sha }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || j.build || "Save failed"); return j.sha; },
  async run() { const r = await fetch("/api/run", { method: "POST" }); const j = await r.json(); if (!r.ok) throw new Error(j.log || "Run failed"); return "Discovery finished. " + j.log.split("\n").filter((l) => l.includes("found=")).join(" "); },
};
const gh = {
  api: (path, init = {}) => fetch(`https://api.github.com/repos/${conn.owner}/${conn.repo}/${path}`, { cache: "no-store", ...init, headers: { Authorization: `Bearer ${conn.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(init.headers || {}) } }),
  async read(path, needSha) {
    const url = `contents/${path}?ref=main`;
    if (needSha) {
      const r = await gh.api(url);
      if (r.status === 404) return { json: null, sha: null };
      if (!r.ok) throw new Error(await ghError(r, path));
      const j = await r.json();
      if (j.encoding === "base64" && j.content) return { json: JSON.parse(b64.dec(j.content)), sha: j.sha };
      const raw = await gh.api(url, { headers: { Accept: "application/vnd.github.raw+json" } });   // files over 1 MB
      return { json: await raw.json(), sha: j.sha };
    }
    const r = await gh.api(url, { headers: { Accept: "application/vnd.github.raw+json" } });
    if (r.status === 404) return { json: null, sha: null };
    if (!r.ok) throw new Error(await ghError(r, path));
    return { json: await r.json(), sha: null };
  },
  async write(path, json, sha, message) {
    const r = await gh.api(`contents/${path}`, { method: "PUT", body: JSON.stringify({ message, branch: "main", content: b64.enc(JSON.stringify(json, null, 1) + "\n"), ...(sha ? { sha } : {}) }) });
    if (r.status === 409 || r.status === 422) throw new Error("The log changed since you loaded it. Reload the page and try again; what you staged is kept.");
    if (!r.ok) throw new Error(await ghError(r, path));
    return (await r.json()).content.sha;
  },
  async run() {
    const r = await gh.api("actions/workflows/pipeline.yml/dispatches", { method: "POST", body: JSON.stringify({ ref: "main" }) });
    if (!r.ok) throw new Error(r.status === 403 ? "This token cannot start workflows. Give it Actions: read and write, or start the run from the repo's Actions tab." : await ghError(r, "workflow"));
    return "Discovery started. It takes about a minute; reload to see new candidates.";
  },
};
async function ghError(r, what) {
  if (r.status === 401) return "GitHub rejected the token. Paste a new one.";
  if (r.status === 404) return `GitHub could not find ${conn.owner}/${conn.repo} (${what}). Check the repo name and that the token can read it.`;
  return `GitHub error ${r.status} on ${what}`;
}
const store = LOCAL ? localStore : gh;

// ---------------------------------------------------------------- state
const S = { cands: {}, unplaced: {}, gapq: "", reactors: {}, decisions: [], sha: null, auto: [], runs: [], settings: {}, catalog: null, songs: {}, summary: {}, pub: [], tab: "queue", maint: [], fixes: [], fixSha: null, fxType: "all", stagedFixes: ls.get("stagedFixes", []),
  staged: ls.get("staged", []), edits: {}, reviewer: ls.get("reviewer", "owner"), qf: { band: "all", sort: "unsure" }, qlimit: 30, flash: null, pubq: "", scoreBy: "all" };
const stagedIds = () => new Set(S.staged.map((d) => d.videoId));
const decidedIds = () => new Set(S.decisions.map((d) => d.videoId));
const pending = () => { const d = decidedIds(); return Object.values(S.cands).filter((c) => !d.has(c.id)); };

async function load() {
  // The big files (the automatic log, the pile of heard reactions) are never downloaded: data/summary.json has their counts.
  const [unplaced, cands, reactors, decisions, summary, runs, settings, hand, grown, catalog, maint, fixes] = await Promise.all([
    store.read("data/unplaced.json"), store.read("data/candidates.json"), store.read("data/reactors.json"), store.read("data/decisions.json", true),
    store.read("data/summary.json"), store.read("data/runs.json"), store.read("config/settings.json"),
    store.read("config/artists.json"), store.read("data/grown.json"),
    fetch("data/catalog.json", { cache: "no-store" }).then((r) => r.json()),
    store.read("data/maintenance.json"), store.read("data/fixes.json", true),
  ]);
  Object.assign(S, { maint: (maint.json || {}).proposals || [], fixes: fixes.json || [], fixSha: fixes.sha });
  S.stagedFixes = S.stagedFixes.filter((f) => openFixes().some((p) => p.id === f.id));
  ls.set("stagedFixes", S.stagedFixes);
  Object.assign(S, { unplaced: unplaced.json || {}, cands: cands.json || {}, reactors: reactors.json || {}, decisions: decisions.json || [], sha: decisions.sha, summary: summary.json || {}, runs: runs.json || [], settings: settings.json || {}, catalog, pub: [] });
  // every song of every artist, hand-written (config/artists.json) and added automatically (data/grown.json)
  const g = grown.json || { artists: [], songs: {} };
  S.songs = {};
  for (const a of [...((hand.json || {}).artists || []), ...g.artists]) S.songs[a.id] ||= [...a.songs, ...(g.songs[a.id] || [])];
  // Keep every staged decision that is not already in the saved log, even if the pipeline moved the
  // video meanwhile (for example auto-approved it): the build step lets a person's call win.
  const done = decidedIds();
  S.staged = S.staged.filter((d) => !(done.has(d.videoId) && d.action !== "remove"));
  ls.set("staged", S.staged);
}

// ---------------------------------------------------------------- queue
function songsFor(c) { return S.edits[c.id] || new Set(c.classifier.songIds.length ? c.classifier.songIds : (c.ai?.isReaction ? c.ai.songIds : [])); }
/* Second opinion from Claude (pipeline/ai.py). Present only on videos reviewed since it was switched on. */
const KIND = { reaction: "a reaction", official_or_artist_upload: "the artist's own upload", compilation_of_reactors: "a compilation", clip_short_or_teaser: "a clip or Short", commentary_without_listening: "commentary, not a listen", cover_or_remix: "a cover or remix", unrelated: "unrelated" };
function aiLine(c) {
  const o = c.ai; if (!o) return "";
  const clash = o.isReaction !== (c.classifier.verdict === "approve");
  return `<div class="verdict" style="margin-top:6px"><span class="pill ${o.isReaction ? "yes" : "no"}">Claude: ${o.isReaction ? "approve" : "reject"} · ${pct(o.confidence)}</span>
    <span class="muted" style="font-size:.86rem">${clash ? `<b style="color:var(--volt)">Disagrees with the rules.</b> ` : ""}Reads as ${KIND[o.kind] || esc(o.kind)}. ${esc(o.reason)}${!c.classifier.songIds.length && o.songIds.length ? " <b>The song below is Claude's suggestion; the rules found none.</b>" : ""}</span></div>`;
}
function queueList() {
  const f = S.qf;
  let list = pending().filter((c) => { const k = c.classifier.confidence; return f.band === "all" || (f.band === "hi" ? k >= 0.9 : f.band === "mid" ? k >= 0.5 && k < 0.9 : k < 0.5); });
  if (f.ai && f.ai !== "all") list = list.filter((c) => (f.ai === "none" ? !c.ai : c.ai && c.ai.isReaction === (f.ai === "yes")));
  if (f.artist && f.artist !== "all") list = list.filter((c) => c.classifier.artistId === f.artist);
  const key = { unsure: (c) => Math.abs(c.classifier.confidence - 0.5), high: (c) => -c.classifier.confidence, low: (c) => c.classifier.confidence, new: (c) => -new Date(c.publishedAt) }[f.sort];
  return list.sort((a, b) => key(a) - key(b));
}
function queueCard(c) {
  const st = S.staged.find((d) => d.videoId === c.id);
  if (st) return `<div class="done" id="q-${c.id}"><span><b class="${st.action === "approve" ? "p" : "n"}" style="color:var(--${st.action === "approve" ? "good" : "bad"})">${st.action === "approve" ? "Approve" : "Reject"}</b> · ${esc(c.title)}</span><span class="muted">${esc(c.channelTitle)}</span><button class="btn sm" data-undo="${c.id}">Undo</button></div>`;
  const k = c.classifier, r = S.reactors[c.channelId] || {}, yes = k.verdict === "approve", sel = songsFor(c);
  const all = S.songs[k.artistId] || [], open = S.edits[c.id + ":open"];
  const chips = (open ? all : all.filter((s) => sel.has(s.id))).map((s) => `<button data-song="${c.id}|${s.id}" class="${sel.has(s.id) ? "on" : ""}" aria-pressed="${sel.has(s.id)}">${esc(s.title)}</button>`).join("");
  return `<article class="panel q" id="q-${c.id}">
    <div class="thumb"><img src="https://i.ytimg.com/vi/${c.id}/mqdefault.jpg" alt="" loading="lazy"><span class="dur">${clock(c.durationSec)}</span><button data-preview="${c.id}" aria-label="Preview this video here"></button></div>
    <div class="body">
      <h3><a href="https://www.youtube.com/watch?v=${c.id}" target="_blank" rel="noopener">${esc(c.title)}</a></h3>
      <div class="line"><a href="https://www.youtube.com/channel/${c.channelId}" target="_blank" rel="noopener" style="color:var(--text);font-weight:700">${esc(c.channelTitle)}</a>
        <span>${compact(r.subs)} subscribers</span><span>${compact(c.views)} views</span><span>${new Date(c.publishedAt).toLocaleDateString()}</span><span>found by ${esc(c.foundBy.split(":").slice(0, 2).join(": "))}</span></div>
      <div class="verdict"><span class="pill ${yes ? "yes" : "no"}">Classifier: ${yes ? "approve" : "reject"} · ${pct(k.confidence)}</span>
        <div class="conf" title="Confidence ${pct(k.confidence)}. The mark is the 50% line."><i style="width:${pct(k.confidence)};background:var(--${yes ? "good" : "bad"})"></i></div></div>
      ${aiLine(c)}
      <ul class="why">${k.reasons.map((x) => `<li><b class="${x.w > 0 ? "p" : x.w < 0 ? "n" : "z"}">${x.w > 0 ? "+" : ""}${x.w === 0 ? "cap" : x.w.toFixed(1)}</b><span>${esc(x.t)}</span></li>`).join("")}</ul>
      <div class="songsel"><span class="muted" style="font-size:.85rem">Song:</span>${chips || `<span class="muted" style="font-size:.85rem">none matched</span>`}<button data-songs-open="${c.id}">${open ? "Done" : "Change"}</button></div>
      <div class="acts"><button class="btn sm yes" data-decide="approve|${c.id}" ${sel.size ? "" : "disabled title='Pick a song first'"}>Approve</button><button class="btn sm no" data-decide="reject|${c.id}">Reject</button></div>
    </div></article>`;
}
function queueView() {
  const list = queueList(), total = pending().length;
  const opt = (name, pairs, cur) => `<div class="seg">${pairs.map(([v, l]) => `<button data-qf="${name}|${v}" class="${cur === v ? "on" : ""}">${l}</button>`).join("")}</div>`;
  return `<div class="filters">${opt("band", [["all", "All"], ["hi", "90% and up"], ["mid", "50 to 90%"], ["lo", "Under 50%"]], S.qf.band)}
      ${opt("ai", [["all", "Any Claude verdict"], ["yes", "Claude says approve"], ["no", "Claude says reject"]], S.qf.ai || "all")}
      <select id="qf-artist" aria-label="Artist" style="height:38px;border-radius:999px;border:1px solid var(--line);background:var(--ink);color:var(--text);padding:0 12px"><option value="all">Every artist</option>${Object.keys(S.songs).map((a) => `<option value="${a}" ${S.qf.artist === a ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
      ${opt("sort", [["unsure", "Least certain first"], ["high", "Most confident"], ["low", "Least confident"], ["new", "Newest"]], S.qf.sort)}</div>
    <p class="note">${list.length} of ${total} waiting. Click a thumbnail to preview. Approving puts the video on the song pages shown; change them first if the classifier picked the wrong song.</p>
    ${list.length ? list.slice(0, S.qlimit).map(queueCard).join("") : `<div class="empty">The queue is empty. The next discovery run will add to it.</div>`}
    ${list.length > S.qlimit ? `<div class="more"><button class="btn" data-qmore>Show more of ${list.length - S.qlimit}</button></div>` : ""}`;
}
function decide(action, id, assigned) {
  const c = S.cands[id] || S.unplaced[id], k = c.classifier, songs = assigned || [...songsFor(c)];
  const corrected = action === "approve" && (!!assigned || songs.length !== k.songIds.length || songs.some((s) => !k.songIds.includes(s)));
  S.staged.push({ videoId: id, action, by: S.reviewer, at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), confidence: k.confidence, verdict: k.verdict,
    songIds: action === "approve" ? songs : k.songIds, corrected, classifierVersion: k.version, title: c.title.slice(0, 90), channelTitle: c.channelTitle,
    ...(c.ai ? { ai: { verdict: c.ai.isReaction ? "approve" : "reject", confidence: c.ai.confidence, model: c.ai.model } } : {}) });
  ls.set("staged", S.staged);
}

// ---------------------------------------------------------------- scorecard
/* Agreement = the human's call matches the classifier's verdict (approve at 50% or more).
   Seed and auto decisions are excluded: they are the classifier agreeing with itself. */
const BANDS = [[0.95, 1.01, "95 to 100%"], [0.9, 0.95, "90 to 95%"], [0.75, 0.9, "75 to 90%"], [0.5, 0.75, "50 to 75%"], [0, 0.5, "Under 50%"]];
function scoreView() {
  const human = S.decisions.filter((d) => d.action !== "remove");
  const reviewers = [...new Set(human.map((d) => d.by))];
  const rows = human.filter((d) => S.scoreBy === "all" || d.by === S.scoreBy);
  const agree = rows.filter((d) => d.verdict === d.action).length, corrected = rows.filter((d) => d.corrected).length;
  const by = S.summary.auto || {}, seed = by.seed || 0, auto = Object.entries(by).reduce((n, [k, v]) => n + (k === "seed" || k === "claude-reject" ? 0 : v), 0);
  const removed = S.decisions.filter((d) => d.action === "remove").length;
  let earned = null;
  for (const t of [0.9, 0.95, 0.97, 0.99]) { const x = rows.filter((d) => d.confidence >= t); if (x.length >= 50 && x.filter((d) => d.action === "approve" && !d.corrected).length / x.length >= 0.98) { earned = t; break; } }
  const top = rows.filter((d) => d.confidence >= 0.95);
  const thr = S.settings.autoApproveThreshold;
  return `<div class="filters"><div class="seg"><button data-score="all" class="${S.scoreBy === "all" ? "on" : ""}">All reviewers</button>${reviewers.map((r) => `<button data-score="${esc(r)}" class="${S.scoreBy === r ? "on" : ""}">${esc(r)}</button>`).join("")}</div></div>
    <div class="tiles">
      <div class="panel"><strong>${rows.length ? pct(agree / rows.length) : "n/a"}</strong><span>agreement on ${rows.length} reviewed decisions</span></div>
      <div class="panel"><strong>${rows.filter((d) => d.action === "approve").length} / ${rows.filter((d) => d.action === "reject").length}</strong><span>approved / rejected by a person</span></div>
      <div class="panel"><strong>${corrected}</strong><span>approved after fixing the song</span></div>
      <div class="panel"><strong>${removed}</strong><span>published videos later removed</span></div>
    </div>
    <div class="panel tablewrap" style="margin-bottom:20px"><table><thead><tr><th>Classifier confidence</th><th>Reviewed</th><th>You approved</th><th>You rejected</th><th>Song fixed</th><th>Classifier agreed</th></tr></thead><tbody>
      ${BANDS.map(([lo, hi, label]) => { const x = rows.filter((d) => d.confidence >= lo && d.confidence < hi); const a = x.filter((d) => d.action === "approve").length; const ag = x.filter((d) => d.verdict === d.action).length;
        return `<tr><td>${label}</td><td>${x.length}</td><td>${a}</td><td>${x.length - a}</td><td>${x.filter((d) => d.corrected).length}</td><td>${x.length ? pct(ag / x.length) : "n/a"}</td></tr>`; }).join("")}</tbody></table></div>
    ${(() => { const x = rows.filter((d) => d.ai); if (!x.length) return `<div class="panel" style="margin-bottom:20px"><h3 style="margin-bottom:8px">Claude's second opinion</h3><p class="muted" style="max-width:75ch">No reviewed decisions carry a Claude opinion yet. It is recorded on each decision from now on, and this panel will show how often it agrees with you next to the rules.</p></div>`;
      const ag = x.filter((d) => d.ai.verdict === d.action).length, ru = x.filter((d) => d.verdict === d.action).length;
      const saidYes = x.filter((d) => d.ai.verdict === "approve"), saidNo = x.filter((d) => d.ai.verdict === "reject");
      return `<div class="panel" style="margin-bottom:20px"><h3 style="margin-bottom:8px">Claude's second opinion</h3>
        <p class="muted" style="max-width:75ch">On the ${x.length} decisions where Claude also gave an opinion: Claude agreed with you on <b>${pct(ag / x.length)}</b>, the rules on <b>${pct(ru / x.length)}</b>.
        When Claude said approve you approved ${saidYes.filter((d) => d.action === "approve").length} of ${saidYes.length}; when it said reject you rejected ${saidNo.filter((d) => d.action === "reject").length} of ${saidNo.length}.
        ${S.settings.ai?.autoApproveAt != null ? `Claude approves on its own when it calls a video a reaction with at least ${pct(S.settings.ai.autoApproveAt)} confidence and files it under a catalog song (<code>ai.autoApproveAt</code> in <code>config/settings.json</code>; set it to <code>null</code> to switch that off).` : "Claude never approves on its own."}
        It also holds back a video the rules would have auto-approved when it disagrees (<code>ai.holdAutoApprove</code>).</p></div>`; })()}
    <div class="panel"><h3 style="margin-bottom:8px">Has it earned auto-approval?</h3>
      <p class="muted" style="max-width:75ch">${earned != null
        ? `Yes, at ${pct(earned)} and above: at least 50 reviewed decisions there and 98% or more approved with no song fix. To switch it on, set <code>autoApproveThreshold</code> to <code>${earned}</code> in <code>config/settings.json</code>.`
        : `Not yet. The bar is 50 reviewed decisions at one confidence level with 98% approved and no song fixes. At 95% and above you have reviewed ${top.length}, and approved ${top.filter((d) => d.action === "approve" && !d.corrected).length} cleanly.`}
        Auto-approval is currently <b>${thr == null ? "off" : "on at " + pct(thr)}</b>.</p>
      <p class="muted" style="margin-top:10px;max-width:75ch">Not counted above: ${seed.toLocaleString()} videos approved in bulk at 95% or more to seed the site, and ${auto.toLocaleString()} approved automatically: ${(by.claude || 0).toLocaleString()} on Claude's reading of the full video details, ${(by.titles || 0).toLocaleString()} where Claude's reading of the title and the rules agreed, ${(by.threshold || 0).toLocaleString()} on the rules alone, and ${(by.catchall || 0).toLocaleString()} reactions to songs outside the catalog, placed on an artist's catch-all pages. Another ${(by["claude-reject"] || 0).toLocaleString()} catalog gaps were dismissed automatically because Claude read them as not a reaction. They show how often the classifier was trusted, not how often it was right.</p></div>`;
}

// ---------------------------------------------------------------- catalog gaps
/* Real reactions to a registered artist whose song is not in the catalog. They never enter the
   queue. Add the song to config/artists.json and they are queued on the next run, or place one by hand. */
function guessSong(title) {
  const m = title.match(/^[^-–—:|]{2,40}?\s*[-–—:|"“‘'(]+\s*([^-–—|()"”“’\[\]!?]{3,40})/i);
  if (!m) return null;
  const g = m[1].replace(/\b(reaction|reacts?|official|music video|lyric|first time|live|ft\.?|feat\.?).*$/i, "").trim().replace(/\s+/g, " ");
  return g.length >= 3 ? g.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null;
}
function gapsView() {
  const done = decidedIds(), staged = stagedIds();
  const all = Object.values(S.unplaced).filter((c) => !done.has(c.id));
  const counts = {};
  const names = {};   // lowercase -> first spelling seen, so "Halfway House" and "HALFWAYHOUSE" spellings each group
  const gapSong = (c) => { const t = c.ai?.isReaction && c.ai.otherSongs?.[0]; if (!t) return c.ai ? null : guessSong(c.title); const k = t.toLowerCase(); return (names[k] ||= t); };
  for (const c of all) { const g = gapSong(c); if (g) counts[g] = (counts[g] || 0) + 1; }
  const top = Object.entries(counts).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 18);
  const q = S.gapq.toLowerCase(), rows = all.filter((c) => !q || c.title.toLowerCase().includes(q) || (gapSong(c) || "").toLowerCase() === q);
  const songs = (c) => (S.songs[c.classifier.artistId] || []).map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join("");
  return `<p class="note">${all.length} videos look like real reactions, but to songs that are not in the catalog, so they have no page to live on. Those Claude is sure about are published by themselves on the artist's "More from" page, or on "Albums and full sets" when they run half an hour or more, and those Claude is sure are not reactions are dismissed. What is left here is what Claude was unsure about, and reactions to performers who are not in the catalog yet.</p>
    ${top.length ? `<h3 style="margin-bottom:10px">Songs people are reacting to that the catalog is missing</h3><div class="songsel" style="margin-bottom:20px">${top.map(([g, n]) => `<button data-gap="${esc(g)}" class="${S.gapq === g ? "on" : ""}">${esc(g)} · ${n}</button>`).join("")}${S.gapq ? `<button data-gap="">Show all</button>` : ""}</div>` : ""}
    <div class="filters"><input type="search" id="gapq" placeholder="Find an unplaced video by title" value="${esc(S.gapq)}" style="flex:1 1 280px"></div>
    <div class="panel tablewrap"><table><tbody>${rows.slice(0, 80).map((c) => staged.has(c.id)
      ? `<tr><td colspan="3" class="muted">Staged · ${esc(c.title)}</td><td><button class="btn sm" data-undo="${c.id}">Undo</button></td></tr>`
      : `<tr><td><a href="https://www.youtube.com/watch?v=${c.id}" target="_blank" rel="noopener">${esc(c.title)}</a></td><td class="muted">${esc(c.channelTitle)}${c.ai ? `<br><span style="font-size:.8rem;color:var(--${c.ai.isReaction ? "good" : "bad"})">Claude: ${c.ai.isReaction ? (c.ai.otherSongs?.[0] ? "reaction to " + esc(c.ai.otherSongs[0]) : "a reaction") : "not a reaction, reads as " + (KIND[c.ai.kind] || esc(c.ai.kind))}</span>` : ""}</td>
        <td><select id="gs-${c.id}" aria-label="Song" style="height:34px;border-radius:8px;border:1px solid var(--line);background:var(--ink);max-width:170px"><option value="">It belongs to…</option><option value="_more">More from this artist (no song page)</option><option value="_albums">Albums and full sets</option>${songs(c)}</select></td>
        <td style="white-space:nowrap"><button class="btn sm yes" data-place="${c.id}">Approve</button> <button class="btn sm no" data-decide="reject|${c.id}">Reject</button></td></tr>`).join("") || `<tr><td class="muted">Nothing unplaced.</td></tr>`}</tbody></table></div>
    ${rows.length > 80 ? `<p class="note" style="margin-top:12px">Showing 80 of ${rows.length}.</p>` : ""}`;
}

// ---------------------------------------------------------------- maintenance
/* Proposals from the maintenance agent (pipeline/maintain.py). It never changes the site: each answer
   here is appended to data/fixes.json, and the build step carries out the ones marked apply. */
const FIX = { merge_songs: "Merge song pages", rename_song: "Rename a song", unfile: "Take videos off a page", merge_artists: "Merge artists", set_genres: "Add genres" };
/* Open = not answered since it was proposed. A proposal sent back with a note can return under the same id, newer. */
const openFixes = () => { const last = {}; for (const f of S.fixes) last[f.id] = f.at; return S.maint.filter((p) => !(last[p.id] >= p.at)); };
const NOTED = ["merge_songs", "rename_song", "unfile"];
const songLink = (p, s) => `<a href="./#/song/${p.artistId}/${s.id}" target="_blank" style="text-decoration:underline">${esc(s.title)}</a>`;
function fixBody(p) {
  const n = (x) => `${x} video${x === 1 ? "" : "s"}`;
  if (p.type === "merge_songs") return `<p>These ${p.songs.length} pages of <b>${esc(p.artist)}</b> look like one song:</p>
    <ul class="why">${p.songs.map((s) => `<li><b class="${s.id === p.into ? "p" : "z"}">${s.id === p.into ? "keep" : "fold"}</b><span>${songLink(p, s)} · ${n(s.n)}${s.id !== p.into && s.n ? `, ${s.shared === s.n ? "all" : s.shared || 0} already on the page that stays` : ""}</span></li>`).join("")}</ul>
    <label class="muted" style="font-size:.86rem;display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">Title of the merged page <input id="fx-title-${p.id}" value="${esc(p.title)}" style="height:34px;flex:1 1 220px;max-width:360px;border-radius:8px;border:1px solid var(--line);background:var(--ink);color:var(--text);padding:0 10px"></label>`;
  if (p.type === "rename_song") return `<p><b>${esc(p.artist)}</b>: rename ${songLink(p, p.songs[0])} (${n(p.songs[0].n)}).</p>
    <label class="muted" style="font-size:.86rem;display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">New title <input id="fx-title-${p.id}" value="${esc(p.title)}" style="height:34px;flex:1 1 220px;max-width:360px;border-radius:8px;border:1px solid var(--line);background:var(--ink);color:var(--text);padding:0 10px"></label>`;
  if (p.type === "unfile") return `<p><b>${esc(p.artist)}</b>: ${n(p.videoIds.length)} on ${songLink(p, p.songs[0])} are named for ${songLink(p, p.songs[1])}, a different song whose title contains the shorter one. They belong on ${esc(p.songs[1].title)} and come off ${esc(p.songs[0].title)}; the rest of ${esc(p.songs[0].title)} stays.</p>
    <ul class="why">${(p.examples || []).map((t) => `<li><b class="z">e.g.</b><span>${esc(t)}</span></li>`).join("")}</ul>`;
  if (p.type === "merge_artists") return `<p>Fold the artist <a href="./#/artist/${p.from}" target="_blank" style="text-decoration:underline">${esc(p.fromName)}</a> (${n(p.counts.from)}) into <a href="./#/artist/${p.into}" target="_blank" style="text-decoration:underline">${esc(p.artist)}</a> (${n(p.counts.into)}). Songs with the same title become one page and the old name is remembered, so it is not created again.</p>`;
  return `<p><b><a href="./#/artist/${p.artistId}" target="_blank" style="text-decoration:underline">${esc(p.artist)}</a></b> has no genre. Suggested: <b>${esc((p.genres || []).join(", "))}</b>. Known for ${(p.songs || []).map((s) => esc(s.title)).join(", ")}.</p>`;
}
function fixCard(p) {
  const st = S.stagedFixes.find((f) => f.id === p.id);
  if (st) return `<div class="done"><span><b style="color:var(--${st.action === "dismiss" ? "bad" : "good"})">${st.action === "revise" ? "Send back: " + esc(st.note) : st.fix.type === "separate" ? "Keep as separate songs" : st.action === "apply" ? "Apply" : "Dismiss"}</b> · ${esc(FIX[p.type])} · ${esc(p.artist)}${st.fix.title ? " · " + esc(st.fix.title) : ""}</span><button class="btn sm" data-fixundo="${p.id}">Undo</button></div>`;
  return `<article class="panel" style="margin-bottom:14px">
    <div class="verdict" style="margin-bottom:10px"><span class="pill yes">${esc(FIX[p.type])}</span><span class="muted" style="font-size:.86rem">Claude is ${pct(p.confidence)} sure · proposed ${new Date(p.at).toLocaleDateString()}</span></div>
    ${fixBody(p)}
    <p class="muted" style="font-size:.88rem;margin-top:10px">${esc(p.why)}</p>
    ${p.musicbrainz?.length ? `<p class="muted" style="font-size:.82rem;margin-top:6px">MusicBrainz lists: ${p.musicbrainz.map(esc).join(" · ")}</p>` : ""}
    <div class="acts" style="margin-top:12px"><button class="btn sm yes" data-fix="apply|${p.id}">Apply</button>${p.type === "merge_songs" ? `<button class="btn sm" data-fix="separate|${p.id}" title="Keeps every page. Videos named only for the longer title move off the shorter-titled page.">They are different songs</button>` : ""}<button class="btn sm no" data-fix="dismiss|${p.id}">Dismiss</button></div>
    ${NOTED.includes(p.type) ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><input id="fx-note-${p.id}" placeholder="Not quite right? Tell the agent what is true, e.g. “Fire is a separate song”" style="height:34px;flex:1 1 300px;border-radius:8px;border:1px solid var(--line);background:var(--ink);color:var(--text);padding:0 10px"><button class="btn sm" data-fix="revise|${p.id}">Send back with note</button></div>` : ""}
  </article>`;
}
function maintView() {
  const all = openFixes(), shown = all.filter((p) => S.fxType === "all" || p.type === S.fxType);
  const types = Object.keys(FIX).filter((t) => all.some((p) => p.type === t));
  const unstaged = shown.filter((p) => !S.stagedFixes.some((f) => f.id === p.id));
  const last = [...S.runs].reverse().find((r) => r.mode === "maintain");
  return `<p class="note">The maintenance agent looks through the catalog for one song under several names, misnamed songs, one artist under two names, and videos that landed on the wrong page. It checks each suspicion against the videos' own titles and the MusicBrainz music database, then proposes a fix here. Nothing changes until you apply a proposal and save; dismissed proposals do not come back. If a merge is wrong because the pages are different songs, press <b>They are different songs</b>: every page stays and the videos are sorted between them by title. For anything else, write a note and send the proposal back; the agent judges it again on the next daily run with your note as fact. ${last ? `Last check: ${new Date(last.id).toLocaleString()}, ${last.maintain?.new ?? 0} new.` : "It has not run yet."}</p>
    ${all.length ? `<div class="filters"><div class="seg"><button data-fxtype="all" class="${S.fxType === "all" ? "on" : ""}">All · ${all.length}</button>${types.map((t) => `<button data-fxtype="${t}" class="${S.fxType === t ? "on" : ""}">${FIX[t]} · ${all.filter((p) => p.type === t).length}</button>`).join("")}</div>
      ${unstaged.length > 1 ? `<button class="btn sm" data-fixall>Stage all ${unstaged.length} shown as apply</button>` : ""}</div>` : ""}
    ${shown.slice(0, 60).map(fixCard).join("") || `<div class="empty">No open proposals. The agent checks again on every daily run.</div>`}
    ${shown.length > 60 ? `<p class="note" style="margin-top:12px">Showing 60 of ${shown.length}. Answer some and save to see the rest.</p>` : ""}`;
}
function stageFix(action, id) {
  const p = S.maint.find((x) => x.id === id); if (!p) return;
  const { musicbrainz, examples, ...fix } = p;
  const box = document.getElementById("fx-title-" + id), note = (document.getElementById("fx-note-" + id)?.value || "").trim();
  if (action === "revise" && !note) { S.flash = { ok: false, text: "Write a note for the agent first, then send the proposal back." }; return; }
  S.flash = null;
  if (box && box.value.trim()) fix.title = box.value.trim();
  if (action === "separate") { fix.type = "separate"; action = "apply"; }
  S.stagedFixes = S.stagedFixes.filter((f) => f.id !== id).concat({ id, action, by: S.reviewer, at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), fix, ...(action === "revise" ? { note } : {}) });
  ls.set("stagedFixes", S.stagedFixes);
}

// ---------------------------------------------------------------- runs, published, log
function runsView() {
  const day = Date.now() - 864e5, used = S.runs.filter((r) => new Date(r.id) > day).reduce((n, r) => n + (r.units || 0), 0);
  const total = S.runs.reduce((n, r) => n + (r.units || 0), 0);
  const d = S.settings.daily || {};
  return `<div class="tiles">
      <div class="panel"><strong>${used.toLocaleString()}</strong><span>quota units used in the last 24 hours, of 10,000 free per day</span></div>
      <div class="panel"><strong>${total.toLocaleString()}</strong><span>units across the ${S.runs.length} runs on record</span></div>
      <div class="panel"><strong>$${S.runs.reduce((n, r) => n + (r.ai?.usd || 0), 0).toFixed(2)}</strong><span>spent on Claude second opinions across these runs. YouTube quota, the rules and the scheduler are free</span></div>
    </div>
    <div class="filters"><button class="btn" data-run>Run discovery now</button><span class="muted" style="font-size:.88rem">A daily run costs about ${(100 * (d.searchesPerRun || 4) + (d.sweepChannelsPerRun || 60) + 30).toLocaleString()} units and is capped at ${(d.maxUnits || 600).toLocaleString()}.</span></div>
    <div class="panel tablewrap"><table><thead><tr><th>Run</th><th>Mode</th><th>Units</th><th>Searches</th><th>New videos</th><th>Queued</th><th>Filtered out</th><th>No catalog song</th><th>Auto-approved</th><th>Claude</th><th>Note</th></tr></thead><tbody>
      ${[...S.runs].reverse().map((r) => `<tr><td>${new Date(r.id).toLocaleString()}</td><td>${esc(r.mode)}</td><td>${r.units}</td><td>${r.queries.length}${r.sweep ? ` + ${r.sweep.channels} channels` : ""}</td><td>${r.found ?? ""}</td><td>${r.queued ?? ""}</td><td>${r.filtered ?? ""}</td><td>${r.unplaced ?? ""}</td><td>${r.autoApproved ?? ""}</td><td>${r.ai ? `${r.ai.calls} reviewed, $${(r.ai.usd || 0).toFixed(3)}${r.aiHeld ? `, held ${r.aiHeld}` : ""}${r.ai.error ? ` <span style="color:var(--bad)">${esc(r.ai.error)}</span>` : ""}` : ""}</td><td>${r.error ? `<span style="color:var(--bad)">${esc(r.error)}</span>` : r.refreshed ? `refreshed ${r.refreshed.videos} videos` : ""}</td></tr>`).join("") || `<tr><td colspan="11" class="muted">No runs yet.</td></tr>`}</tbody></table></div>
    ${S.runs.length && S.runs[S.runs.length - 1].filteredExamples?.length ? `<h3 style="margin:24px 0 10px">Filtered out in the last run, never queued</h3><div class="panel tablewrap"><table><tbody>${S.runs[S.runs.length - 1].filteredExamples.map((x) => `<tr><td>${pct(x.confidence)}</td><td><a href="https://www.youtube.com/watch?v=${x.id}" target="_blank" rel="noopener">${esc(x.title)}</a></td><td class="muted">${esc(x.why)}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
}
/* The site is too big to list whole. Type an artist's or reactor's name and their videos are fetched. */
async function findPublished() {
  const q = S.pubq.trim().toLowerCase();
  if (q.length < 2) { S.pub = []; return; }
  const files = [...S.catalog.artists.filter((a) => a.name.toLowerCase().includes(q)).slice(0, 3).map((a) => `data/artists/${a.id}.json`),
    ...Object.entries(S.catalog.reactors).filter(([, r]) => r.t.toLowerCase().includes(q)).slice(0, 3).map(([id]) => `data/reactors/${id}.json`)];
  const got = await Promise.all(files.map((f) => fetch(f, { cache: "no-store" }).then((r) => r.ok ? r.json() : { videos: [] }, () => ({ videos: [] }))));
  if (S.pubq.trim().toLowerCase() !== q) return;      // the box changed while this was loading
  const seen = new Set();
  S.pub = got.flatMap((d) => d.videos).filter((v) => !seen.has(v.id) && seen.add(v.id)).sort((a, b) => b.v - a.v);
}
function publishedView() {
  const staged = stagedIds(), vids = S.pub;
  return `<div class="filters"><input type="search" id="pubq" placeholder="Type an artist's or a reactor's name" value="${esc(S.pubq)}" style="flex:1 1 280px"></div>
    <p class="note">${S.catalog.total.toLocaleString()} videos are published. ${S.pubq.trim().length < 2 ? "Type a name to list that artist's or reactor's videos." : `${vids.length.toLocaleString()} found, most viewed first.`} Removing takes a video off the site and stops it being queued again.</p>
    <div class="panel tablewrap"><table><tbody>${vids.slice(0, 200).map((v) => `<tr><td><a href="./#/watch/${v.a}/${v.id}" target="_blank">${esc(v.t)}</a></td><td class="muted">${esc(S.catalog.reactors[v.c]?.t)}</td><td class="muted">${esc(v.s.join(", "))}</td>
      <td>${staged.has(v.id) ? `<button class="btn sm" data-undo="${v.id}">Undo remove</button>` : `<button class="btn sm no" data-remove="${v.id}">Remove</button>`}</td></tr>`).join("")}</tbody></table></div>
    ${vids.length > 200 ? `<p class="note" style="margin-top:12px">Showing the first 200. Type more of the name to narrow it down.</p>` : ""}`;
}
function logView() {
  const rows = [...S.decisions].reverse().slice(0, 300);
  return `<p class="note">Every decision a person made, newest first. The file is <code>data/decisions.json</code> in the private repo, and each save is a commit.</p>
    <div class="panel tablewrap"><table><thead><tr><th>When</th><th>By</th><th>Decision</th><th>Classifier</th><th>Agreed</th><th>Video</th></tr></thead><tbody>
    ${rows.map((d) => `<tr><td>${new Date(d.at).toLocaleString()}</td><td>${esc(d.by)}</td><td style="color:var(--${d.action === "approve" ? "good" : "bad"})">${d.action}${d.corrected ? " (song fixed)" : ""}</td><td>${d.action === "remove" ? "" : `${d.verdict} · ${pct(d.confidence)}`}</td><td>${d.action === "remove" ? "" : d.verdict === d.action ? "yes" : "<b style='color:var(--volt)'>no</b>"}</td>
      <td><a href="https://www.youtube.com/watch?v=${d.videoId}" target="_blank" rel="noopener">${esc(d.title || d.videoId)}</a></td></tr>`).join("") || `<tr><td colspan="6" class="muted">No decisions yet.</td></tr>`}</tbody></table></div>`;
}

// ---------------------------------------------------------------- shell
const TABS = [["queue", "Queue"], ["gaps", "Catalog gaps"], ["maint", "Maintenance"], ["score", "Scorecard"], ["runs", "Pipeline runs"], ["published", "Published"], ["log", "Decision log"]];
function render() {
  const views = { queue: queueView, gaps: gapsView, maint: maintView, score: scoreView, runs: runsView, published: publishedView, log: logView };
  const last = S.runs[S.runs.length - 1];
  $app.innerHTML = `<div class="head" style="margin-bottom:0"><div><h2>Approval queue</h2><p>Nothing reaches the site until it is approved here. Last discovery run: ${last ? new Date(last.id).toLocaleString() : "never"}.</p></div>
      <label class="muted" style="font-size:.85rem;display:flex;gap:8px;align-items:center">Reviewing as <input id="reviewer" value="${esc(S.reviewer)}" style="height:34px;width:150px;border-radius:8px;border:1px solid var(--line);background:var(--panel);padding:0 10px"></label></div>
    <div class="tabs" role="tablist">${TABS.map(([id, l]) => `<button role="tab" data-tab="${id}" class="${S.tab === id ? "on" : ""}" aria-selected="${S.tab === id}">${l}${id === "gaps" ? `<b style="color:var(--muted)">${Object.keys(S.unplaced).length}</b>` : ""}${id === "maint" && openFixes().length ? `<b>${openFixes().length}</b>` : ""}${id === "queue" ? `<b id="qcount">${pending().length - S.staged.filter((d) => d.action !== "remove").length}</b>` : ""}</button>`).join("")}</div>
    ${S.flash ? `<div class="msg ${S.flash.ok ? "ok" : "err"}" role="status">${esc(S.flash.text)}</div>` : ""}
    <div id="tab">${views[S.tab]()}</div>`;
  stageBar();
}
function stageBar() {
  const a = S.staged.filter((d) => d.action === "approve").length, r = S.staged.filter((d) => d.action === "reject").length, x = S.staged.filter((d) => d.action === "remove").length;
  const fx = S.stagedFixes.length;
  document.getElementById("stage").hidden = !S.staged.length && !fx;
  const qc = document.getElementById("qcount"); if (qc) qc.textContent = pending().length - S.staged.filter((d) => d.action !== "remove").length;
  document.getElementById("stage-text").innerHTML = `<b>${S.staged.length + fx} staged</b> <span class="muted">· ${a} approve · ${r} reject${x ? ` · ${x} remove` : ""}${fx ? ` · ${fx} maintenance` : ""}. Nothing is live until you save.</span>`;
}
async function save() {
  const btn = document.getElementById("stage-save");
  btn.disabled = true; btn.textContent = "Saving…";
  try {
    const n = S.staged.length + S.stagedFixes.length;
    if (S.staged.length) {
      const next = [...S.decisions, ...S.staged];
      S.sha = await store.write("data/decisions.json", next, S.sha, `Review: ${S.staged.length} decision${S.staged.length === 1 ? "" : "s"} by ${S.reviewer}`);
      S.decisions = next; S.staged = []; ls.set("staged", []);
    }
    if (S.stagedFixes.length) {
      const next = [...S.fixes, ...S.stagedFixes];
      S.fixSha = await store.write("data/fixes.json", next, S.fixSha, `Maintenance: ${S.stagedFixes.length} answer${S.stagedFixes.length === 1 ? "" : "s"} by ${S.reviewer}`);
      S.fixes = next; S.stagedFixes = []; ls.set("stagedFixes", []);
    }
    S.flash = { ok: true, text: LOCAL ? `Saved ${n} decision${n === 1 ? "" : "s"} and rebuilt the catalog. The site shows ${n === 1 ? "it" : "them"} now.` : `Saved ${n} decision${n === 1 ? "" : "s"}. The site rebuilds itself and shows ${n === 1 ? "it" : "them"} in about two minutes.` };
    if (LOCAL) await load();
  } catch (e) { S.flash = { ok: false, text: e.message }; }
  btn.disabled = false; btn.textContent = "Save and publish";
  render();
}

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-tab],[data-qf],[data-decide],[data-undo],[data-song],[data-songs-open],[data-preview],[data-qmore],[data-score],[data-run],[data-remove],[data-gap],[data-place],[data-fix],[data-fixundo],[data-fixall],[data-fxtype],#stage-save,#stage-clear");
  if (!t) return;
  const d = t.dataset;
  const redraw = (id) => { const el = document.getElementById("q-" + id); if (el && S.cands[id]) el.outerHTML = queueCard(S.cands[id]); stageBar(); };
  if (d.tab) { S.tab = d.tab; S.flash = null; render(); }
  else if (d.qf) { const [k, v] = d.qf.split("|"); S.qf[k] = v; S.qlimit = 30; render(); }
  else if (d.fix) { const [action, id] = d.fix.split("|"); stageFix(action, id); render(); }
  else if (d.fixundo) { S.stagedFixes = S.stagedFixes.filter((f) => f.id !== d.fixundo); ls.set("stagedFixes", S.stagedFixes); render(); }
  else if ("fixall" in d) { for (const p of openFixes()) if ((S.fxType === "all" || p.type === S.fxType) && !S.stagedFixes.some((f) => f.id === p.id)) stageFix("apply", p.id); render(); }
  else if (d.fxtype) { S.fxType = d.fxtype; render(); }
  else if (d.decide) { const [action, id] = d.decide.split("|"); decide(action, id); S.cands[id] ? redraw(id) : render(); }
  else if (d.undo) { S.staged = S.staged.filter((x) => x.videoId !== d.undo); ls.set("staged", S.staged); S.cands[d.undo] ? redraw(d.undo) : render(); }
  else if ("gap" in d) { S.gapq = d.gap; render(); }
  else if (d.place) { const song = document.getElementById("gs-" + d.place).value; if (!song) { S.flash = { ok: false, text: "Pick the song this reaction belongs to, then approve." }; } else { S.flash = null; decide("approve", d.place, [song]); } render(); }
  else if (d.song) { const [id, song] = d.song.split("|"); const set = new Set(songsFor(S.cands[id])); set.has(song) ? set.delete(song) : set.add(song); S.edits[id] = set; redraw(id); }
  else if (d.songsOpen) { S.edits[d.songsOpen + ":open"] = !S.edits[d.songsOpen + ":open"]; redraw(d.songsOpen); }
  else if (d.preview) { t.parentElement.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${d.preview}?autoplay=1&rel=0" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" title="Preview"></iframe>`; }
  else if ("qmore" in d) { S.qlimit += 30; render(); }
  else if (d.score) { S.scoreBy = d.score; render(); }
  else if (d.remove) { const v = S.pub.find((x) => x.id === d.remove); S.staged.push({ videoId: v.id, action: "remove", by: S.reviewer, at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), title: v.t.slice(0, 90) }); ls.set("staged", S.staged); render(); }
  else if ("run" in d) { t.disabled = true; t.textContent = "Running…"; try { S.flash = { ok: true, text: await store.run() }; if (LOCAL) await load(); } catch (err) { S.flash = { ok: false, text: err.message }; } render(); }
  else if (t.id === "stage-save") save();
  else if (t.id === "stage-clear") { S.staged = []; S.stagedFixes = []; ls.set("staged", []); ls.set("stagedFixes", []); render(); }
});
document.addEventListener("change", (e) => { if (e.target.id === "reviewer") { S.reviewer = e.target.value.trim() || "owner"; ls.set("reviewer", S.reviewer); } });
document.addEventListener("change", (e) => { if (e.target.id === "qf-artist") { S.qf.artist = e.target.value; S.qlimit = 30; render(); } });
document.addEventListener("input", (e) => { if (e.target.id === "gapq") { S.gapq = e.target.value; document.getElementById("tab").innerHTML = gapsView(); const b = document.getElementById("gapq"); b.focus(); b.setSelectionRange(b.value.length, b.value.length); }
  if (e.target.id === "pubq") {
    S.pubq = e.target.value;
    clearTimeout(S.pubTimer);
    S.pubTimer = setTimeout(async () => {
      await findPublished();
      if (S.tab !== "published") return;
      document.getElementById("tab").innerHTML = publishedView();
      const b = document.getElementById("pubq"); b.focus(); b.setSelectionRange(b.value.length, b.value.length);
    }, 300);
  } });

// ---------------------------------------------------------------- connect + boot
function connectView(error) {
  const repo = conn.owner ? `${conn.owner}/${conn.repo}` : "your private pipeline repo";
  $app.innerHTML = `<div class="head"><div><h2>Connect the admin</h2><p>The queue lives in a private GitHub repo. This page reads it with an access token that stays in this browser and is sent only to api.github.com.</p></div></div>
    ${error ? `<div class="msg err">${esc(error)}</div>` : ""}
    <form id="connect" class="panel" style="max-width:640px">
      <div class="field"><label for="c-owner">GitHub account</label><input id="c-owner" value="${esc(conn.owner)}" autocomplete="off" required></div>
      <div class="field"><label for="c-repo">Private repo</label><input id="c-repo" value="${esc(conn.repo)}" autocomplete="off" required></div>
      <div class="field"><label for="c-token">Fine-grained access token</label><input id="c-token" type="password" autocomplete="off" required placeholder="github_pat_…"></div>
      <button class="btn hot">Connect</button>
      <p class="muted" style="margin-top:14px;font-size:.88rem">Create the token at <a style="text-decoration:underline" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a>. Limit it to ${esc(repo)} and grant <b>Contents: read and write</b>. Add <b>Actions: read and write</b> if you want the Run discovery now button.</p>
    </form>`;
  document.getElementById("connect").addEventListener("submit", (e) => {
    e.preventDefault();
    Object.assign(conn, { owner: document.getElementById("c-owner").value.trim(), repo: document.getElementById("c-repo").value.trim(), token: document.getElementById("c-token").value.trim() });
    ls.set("conn", conn); boot();
  });
}
async function boot() {
  document.getElementById("mode").textContent = LOCAL ? "Local mode" : conn.token ? `${conn.owner}/${conn.repo}` : "";
  if (!LOCAL && !conn.token) return connectView();
  $app.innerHTML = `<p class="muted">Loading the queue…</p>`;
  try { await load(); render(); }
  catch (e) { LOCAL ? ($app.innerHTML = `<div class="msg err">${esc(e.message)}</div>`) : connectView(e.message); }
}
boot();
