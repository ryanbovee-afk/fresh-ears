/* Fresh Ears: static, no framework. A small index first, then only the files the page in front of you
   needs: one per artist, one per reactor, a sample for the full feed, and the song list for search.
   Hash routes, YouTube embeds only.
   Sections: data + prefs, fair-shot ranking, components, views, router, search. */
"use strict";

// ---------------------------------------------------------------- data + prefs
let DB = null;                 // catalog.json: artists and reactors (names and counts) and a home page sample (feed)
                               // DB.videos holds every video loaded so far; counts come from the index, not from it
const IDX = { video: {}, bySong: {}, byReactor: {}, byArtist: {}, song: {}, artist: {}, full: {}, about: {}, title: {} };
let DISC = [], SEARCH = null;  // discover.json (the full feed's sample) and songs.json (every song, for search)
const $view = document.getElementById("view");

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem("fe:" + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem("fe:" + key, JSON.stringify(value)); } catch { /* private mode */ } },
};
let following = new Set(store.get("following", []));
let watched = store.get("watched", {});      // channelId -> last watched (ms)

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const compact = (n) => n == null ? "" : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "K" : String(n);
const clock = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`; };
const ago = (iso) => { const d = (Date.now() - new Date(iso)) / 864e5; return d < 1 ? "today" : d < 30 ? `${Math.floor(d)}d ago` : d < 365 ? `${Math.floor(d / 30)}mo ago` : `${Math.floor(d / 365)}y ago`; };
const thumb = (id, big) => `https://i.ytimg.com/vi/${id}/${big ? "hq720" : "mqdefault"}.jpg`;
// YouTube answers a missing hq720 with a 120px grey placeholder (not an error), so check the size on load.
const bigThumb = (id) => `<img src="${thumb(id, true)}" data-fallback="${thumb(id)}" alt="">`;
function swapSmall(e) { const i = e.target; if (i.dataset && i.dataset.fallback && (e.type === "error" || i.naturalWidth <= 120)) { const f = i.dataset.fallback; delete i.dataset.fallback; i.src = f; } }
document.addEventListener("load", swapSmall, true);
document.addEventListener("error", swapSmall, true);
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

// ---------------------------------------------------------------- fair-shot ranking
/* The discovery order. Raw views reward whoever is already big, so they are not in here
   on their own. A video scores on how its audience responded, relative to its size:
     love   like rate, smoothed so ten likes on fifty views is not treated as a miracle
     punch  views relative to the channel's subscribers (a small channel travelling far)
   then a size boost that favours small channels, a daily rotation so the same videos do
   not sit on top forever, and a decay so one reactor cannot fill the page. */
const TIERS = [
  { id: "rising", label: "Rising", max: 1e4, boost: 2.2, range: "under 10K subscribers", color: "var(--volt)" },
  { id: "emerging", label: "Emerging", max: 1e5, boost: 1.6, range: "10K to 100K", color: "var(--lilac)" },
  { id: "established", label: "Established", max: 1e6, boost: 1.0, range: "100K to 1M", color: "var(--muted)" },
  { id: "headliner", label: "Headliner", max: Infinity, boost: 0.6, range: "over 1M", color: "#7d7399" },
];
const tierOf = (r) => r.subs == null ? TIERS[1] : TIERS.find((t) => r.subs < t.max);
/* Lists that introduce reactors only show channels still uploading: the build sets activeSince (a date) and
   each reactor's last upload, u. A reactor's own page and the song pages keep everyone. */
const isActive = (id) => !DB.activeSince || (DB.reactors[id].u || "") >= DB.activeSince;
const activeFirst = (ids) => { const on = ids.filter(isActive); return on.length ? on : ids; };
const dayKey = () => new Date().toISOString().slice(0, 10);
function hash01(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 10000) / 10000; }

function fairShot(v) {
  const r = DB.reactors[v.c];
  const subs = r.subs ?? 50000;                              // hidden counts are treated as mid-size
  const love = Math.min(1, ((v.l + 5) / (v.v + 100)) / 0.08); // 8% likes per view is excellent
  const reach = v.v / Math.max(subs, 500);
  const punch = reach / (reach + 1);                          // views equal to subscribers scores 0.5
  const rotation = 0.8 + 0.4 * hash01(v.id + dayKey());       // plus or minus 20%, changes daily
  return (0.6 * love + 0.4 * punch) * tierOf(r).boost * rotation;
}

function rank(videos, sort = "fair") {
  if (sort === "new") return [...videos].sort((a, b) => b.p.localeCompare(a.p));
  if (sort === "views") return [...videos].sort((a, b) => b.v - a.v);
  const scored = videos.map((v) => ({ v, s: fairShot(v) })).sort((a, b) => b.s - a.s);
  const perReactor = {};
  for (const x of scored) { const k = perReactor[x.v.c] = (perReactor[x.v.c] ?? -1) + 1; x.s *= Math.pow(0.55, k); }
  return scored.sort((a, b) => b.s - a.s).map((x) => x.v);
}

// ---------------------------------------------------------------- components
/* Two separate marks. The tier tag says how big the channel is: a coloured dot and a name, with no scale, because
   size is not a grade. The four bars say how much viewers liked a video: its like rate, the same number that
   leads the ranking. Three bars is the middle of the site; four is the 8% the ranking calls full marks. */
function meter(r, withSubs = true) {
  const t = tierOf(r);
  const subs = r.subs == null ? "subscribers hidden" : compact(r.subs) + " subscribers";
  return `<span class="tier t-${t.id}" title="${t.label}: ${t.range}">${t.label}${withSubs ? ` <span class="muted" style="font-weight:500">· ${subs}</span>` : ""}</span>`;
}
const BAR_STEPS = [0.03, 0.05, 0.08];                       // like rate needed for the 2nd, 3rd and 4th bar
const likeRate = (v) => (v.l + 5) / (v.v + 100);             // smoothed, as in fairShot
function bars(rate, text, title) {
  const n = 1 + BAR_STEPS.filter((s) => rate >= s).length;
  return `<span class="meter lv-${n}" title="${title} ${n} of 4 bars." role="img" aria-label="${title} ${n} of 4 bars."><i><b></b><b></b><b></b><b></b></i>${text}</span>`;
}
function liked(v) {
  const pct = (100 * v.l / Math.max(v.v, 1)).toFixed(1);
  return bars(likeRate(v), `${pct}% liked`, `${pct}% of viewers liked this video.`);
}
function likedAvg(r) {
  if (r.lr == null) return "";
  const pct = (100 * r.lr).toFixed(1);
  return bars(r.lr, `${pct}% liked on average`, `${pct}% of viewers liked this reactor's videos here, on average.`);
}
const avatar = (r) => `<img class="avatar" src="${esc(r.img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.removeAttribute('src')">`;
const artistChip = (v) => { const a = IDX.artist[v.a]; return a ? `<a class="chip who-by" href="#/artist/${v.a}">${esc(a.name)}</a>` : ""; };
const songChip = (v) => artistChip(v) + v.s.map((id) => { const t = IDX.title[v.a + "/" + id]; return t ? `<a class="chip" href="#/song/${v.a}/${id}">${esc(t)}</a>` : ""; }).join("");

function card(v, opts = {}) {
  const r = DB.reactors[v.c];
  return `<article class="card">
    <a class="thumb" href="#/watch/${v.a}/${v.id}" aria-label="Watch ${esc(r.t)} react: ${esc(v.t)}">
      <img src="${thumb(v.id)}" alt="" loading="lazy" width="320" height="180">
      <span class="dur">${clock(v.d)}</span>${watched[v.c] && !opts.noSeen ? `<span class="seen">Watched reactor</span>` : ""}
    </a>
    <div class="who">
      <a href="#/reactor/${v.c}" tabindex="-1" aria-hidden="true">${avatar(r)}</a>
      <div class="txt">
        <a class="name" href="#/reactor/${v.c}">${esc(r.t)}</a>
        ${meter(r)}
        <a class="title" href="#/watch/${v.a}/${v.id}">${esc(v.t)}</a>
        <div class="meta">${opts.noSong ? "" : songChip(v)}${liked(v)}<span>${compact(v.v)} views · ${ago(v.p)}</span></div>
      </div>
    </div>
  </article>`;
}
function mini(v) {
  const r = DB.reactors[v.c];
  return `<a class="mini" href="#/watch/${v.a}/${v.id}">
    <span class="thumb"><img src="${thumb(v.id)}" alt="" loading="lazy" width="320" height="180"><span class="dur">${clock(v.d)}</span></span>
    <span class="txt"><strong>${esc(r.t)}</strong><span class="mline">${liked(v)}${meter(r, false)}</span><span>${esc(v.t)}</span></span></a>`;
}
function reactorCard(id) {
  const r = DB.reactors[id], n = r.k;
  return `<a class="rcard" href="#/reactor/${id}">${avatar(r)}<h3>${esc(r.t)}</h3>${meter(r, false)}${likedAvg(r)}
    <span>${r.subs == null ? "Subscribers hidden" : compact(r.subs) + " subscribers"} · ${plural(n, "reaction")} here</span></a>`;
}
function followBtn(id) {
  const on = following.has(id);
  return `<button class="btn sm ${on ? "on" : ""}" data-follow="${id}" aria-pressed="${on}">${on ? "Following" : "Follow"}</button>`;
}
/* Paged grid: renders the first page and a Show more button that appends the next. */
let pager = null;
function grid(videos, opts = {}) {
  if (!videos.length) return `<div class="empty">${opts.empty || "Nothing here yet."}</div>`;
  pager = { videos, shown: 0, size: opts.size || 24, opts };
  return `<div class="grid" id="grid"></div><div class="more" id="more"></div>`;
}
function fillGrid() {
  const g = document.getElementById("grid");
  if (!g || !pager) return;
  const next = pager.videos.slice(pager.shown, pager.shown + pager.size);
  g.insertAdjacentHTML("beforeend", next.map((v) => card(v, pager.opts)).join(""));
  pager.shown += next.length;
  const left = pager.videos.length - pager.shown;
  document.getElementById("more").innerHTML = left > 0 ? `<button class="btn" data-more>Show ${Math.min(left, pager.size)} more of ${left.toLocaleString()}</button>` : "";
}
function tierBar(videos) {
  const counts = TIERS.map((t) => videos.filter((v) => tierOf(DB.reactors[v.c]) === t).length);
  const total = videos.length || 1;
  return `<div class="bar" role="img" aria-label="Share of reactions by channel size">${TIERS.map((t, i) => counts[i] ? `<i style="flex:${counts[i]};background:${t.color}"></i>` : "").join("")}</div>
    <div class="legend">${TIERS.map((t, i) => `<span><b style="background:${t.color}"></b>${t.label} ${Math.round(100 * counts[i] / total)}%</span>`).join("")}</div>`;
}
const seg = (name, options, value) => `<div class="seg" role="group" aria-label="${name}">${options.map(([v, l]) => `<button data-set="${name}" data-value="${v}" class="${v === value ? "on" : ""}" aria-pressed="${v === value}">${l}</button>`).join("")}</div>`;
const TIER_OPTS = [["all", "All sizes"], ...TIERS.map((t) => [t.id, t.label])];
const SORT_OPTS = [["fair", "Fair shot"], ["new", "Newest"], ["views", "Most viewed"]];
const sortNote = (s) => s === "views" ? `<p class="note">Most viewed is the order an algorithm tuned for raw views would give you. It is here so you can compare.</p>` : "";

// ---------------------------------------------------------------- views
const filters = { discover: { tier: "all", sort: "fair", fresh: false }, song: { tier: "all", sort: "fair" }, reactors: { tier: "all", sort: "small", q: "" }, artists: { q: "", limit: 60 } };
const byTier = (videos, tier) => tier === "all" ? videos : videos.filter((v) => tierOf(DB.reactors[v.c]).id === tier);

function home() {
  const all = DB.feed;           // a fair-shot sample of every artist, shipped with the index
  const artistList = DB.artists;  // most reacted first
  const lead = DB.topSongs[0];
  const fresh = rank(all.filter((v) => tierOf(DB.reactors[v.c]).id === "rising" && !watched[v.c]));
  const week = all.filter((v) => DB.pickSince && v.p.slice(0, 10) >= DB.pickSince);   // the featured spot is for this week's reactions
  const pool = week.length ? week : all;
  const pick = rank(pool.filter((v) => tierOf(DB.reactors[v.c]).id === "rising" && !watched[v.c]))[0] || rank(pool)[0];
  const pr = DB.reactors[pick.c];
  const small = Object.values(DB.reactors).filter((r) => r.subs != null && r.subs < 1e5).length;
  const rising = [...new Set(fresh.map((v) => v.c))].slice(0, 14);
  const mine = rank(DB.videos.filter((v) => following.has(v.c)), "new").slice(0, 4);
  const feed = rank(all.filter((v) => v.id !== pick.id)).slice(0, 8);
  pager = null;
  return `<div class="hero">
    <div>
      <p class="eyebrow">Music reactions, re-ranked</p>
      <h1>Hear it again for the <em>first time.</em></h1>
      <p class="lede">Pick a song you love and watch someone hear it for the first time. The order here gives small channels a fair shot, so you meet reactors the algorithm never showed you.</p>
      <div class="cta">${lead ? `<a class="btn hot" href="#/song/${lead.a}/${lead.id}">Start with ${esc(lead.title)}</a>` : ""}<a class="btn" href="#/discover">Open the fair shot feed</a></div>
    </div>
    <div class="feature">
      <p class="eyebrow">Today's fair shot</p>
      <a class="thumb" href="#/watch/${pick.a}/${pick.id}" aria-label="Watch ${esc(pr.t)}">
        ${bigThumb(pick.id)}<span class="play"></span><span class="dur">${clock(pick.d)}</span></a>
      <div class="row"><a href="#/reactor/${pick.c}">${avatar(pr)}</a><div><h3><a href="#/reactor/${pick.c}">${esc(pr.t)}</a></h3>${meter(pr)}</div></div>
      <div class="meta" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${songChip(pick)}${liked(pick)}</div>
      <p class="why">Picked from this week's reactions because its viewers liked it at a rate of ${(100 * pick.l / Math.max(pick.v, 1)).toFixed(1)}%, from a channel most people have never seen. A new pick takes this spot every day.</p>
    </div>
  </div>
  <div class="stats">
    <div><strong>${DB.total.toLocaleString()}</strong><span>reactions, each screened before it appears</span></div>
    <div><strong>${Object.keys(DB.reactors).length.toLocaleString()}</strong><span>reactors</span></div>
    <div><strong>${Math.round(100 * small / Object.keys(DB.reactors).length)}%</strong><span>of them under 100K subscribers</span></div>
    <div><strong>${DB.songTotal.toLocaleString()}</strong><span>songs by ${plural(artistList.length, "artist")} to start from</span></div>
  </div>
  ${mine.length ? `<section><div class="head"><div><h2>From reactors you follow</h2></div><a class="btn sm" href="#/following">See all</a></div><div class="grid">${mine.map((v) => card(v)).join("")}</div></section>` : ""}
  <section><div class="head"><div><h2>Start from an artist</h2><p>Each artist has a page of songs, and every song has its own page of reactions.</p></div><a class="btn sm" href="#/artists">All artists</a></div>
    <div class="songs">${artistList.slice(0, 12).map(artistTile).join("")}</div></section>
  <section><div class="head"><div><h2>Most reacted songs</h2><p>The songs reactors keep coming back to.</p></div></div>
    <div class="songs">${DB.topSongs.slice(0, 12).map((s) => songTile(IDX.artist[s.a], s, true)).join("")}</div></section>
  <section><div class="head"><div><h2>Rising reactors</h2><p>Channels under 10K subscribers, still uploading, that you have not watched here yet.</p></div><a class="btn sm" href="#/reactors">All reactors</a></div>
    <div class="rail" tabindex="0" aria-label="Rising reactors">${rising.map(reactorCard).join("")}</div></section>
  <section><div class="head"><div><h2>The fair shot feed</h2><p>Ranked by how viewers responded relative to channel size, not by raw views. <a href="#/about" style="color:var(--lilac);text-decoration:underline">How it works</a></p></div><a class="btn sm" href="#/discover">Open the full feed</a></div>
    <div class="grid">${feed.map((v) => card(v)).join("")}</div></section>`;
}
function artistTile(a) {
  return `<a class="song" href="#/artist/${a.id}"><img src="${thumb(a.img)}" alt="" loading="lazy"><div><h3>${esc(a.name)}</h3><span>${plural(a.s, "song")} · ${plural(a.n, "reaction")}</span></div></a>`;
}
function songTile(a, s, withArtist) {
  return `<a class="song" href="#/song/${a.id}/${s.id}"><img src="${thumb(s.official || s.img)}" alt="" loading="lazy">
    <div><h3>${esc(s.title)}</h3><span>${withArtist ? esc(a.name) + " · " : ""}${plural(s.n, "reaction")}</span></div></a>`;
}

function discover() {
  const f = filters.discover;
  let vids = byTier(DISC, f.tier);
  if (f.fresh) vids = vids.filter((v) => !watched[v.c]);
  return `<div class="head"><div><p class="eyebrow">Discover</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">The fair shot feed</h2>
      <p>Smaller channels are boosted, no single reactor or artist can fill the page, and the order rotates daily. Every reaction here was published in the last month.</p></div></div>
    <div class="filters">
      ${seg("tier", TIER_OPTS, f.tier)} ${seg("sort", SORT_OPTS, f.sort)}
      <label class="toggle"><input type="checkbox" id="f-fresh" ${f.fresh ? "checked" : ""}> Only reactors new to me</label>
    </div>${sortNote(f.sort)}
    <p class="note">${plural(vids.length, "reaction")} from ${plural(new Set(vids.map((v) => v.c)).size, "reactor")}, drawn from all ${DB.total.toLocaleString()} on the site. For everything on one song or artist, start from <a href="#/artists" style="text-decoration:underline">an artist</a>.</p>
    ${grid(rank(vids, f.sort), { empty: "No reactions match these filters. Try another size." })}`;
}

function artists() {
  const f = filters.artists, q = f.q.trim().toLowerCase();
  const list = DB.artists.filter((a) => !q || a.name.toLowerCase().includes(q));
  const shown = list.slice(0, f.limit);
  pager = null;
  return `<div class="head"><div><p class="eyebrow">Artists</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">Start from an artist</h2><p>${plural(DB.artists.length, "artist")}, most reacted first. An artist gets a page once enough different reactors have covered them.</p></div></div>
    <div class="filters"><input type="search" id="f-aq" placeholder="Filter by name" value="${esc(f.q)}" aria-label="Filter artists by name"></div>
    ${shown.length ? `<div class="songs">${shown.map(artistTile).join("")}</div>` : `<div class="empty">No artists match.</div>`}
    ${list.length > shown.length ? `<div class="more"><button class="btn" data-more-artists>Show more of ${(list.length - shown.length).toLocaleString()}</button></div>` : ""}`;
}

function artist(id) {
  const a = IDX.full[id];
  if (!a) return notFound();
  const vids = IDX.byArtist[id] || [];
  const reactors = activeFirst([...new Set(rank(vids).map((v) => v.c))]).slice(0, 14);
  const songs = a.songs.filter((s) => !s.bucket);          // most reacted first
  const more = a.songs.filter((s) => s.bucket);            // the catch-all pages: other songs, and albums and full sets
  pager = null;
  return `<nav class="crumbs"><a href="#/artists">Artists</a><span>/</span><span>${esc(a.name)}</span></nav>
    <div class="pagehead"><div class="info"><h1>${esc(a.name)}</h1>
      <div class="row">${a.origin ? `<span class="chip">${esc(a.origin)}</span>` : ""}${a.genres.map((g) => `<span class="chip">${esc(g)}</span>`).join("")}</div>
      ${a.blurb ? `<p class="muted" style="max-width:65ch">${esc(a.blurb)}</p>` : ""}
      <div class="row"><span class="muted">${plural(vids.length, "reaction")} from ${plural(new Set(vids.map((v) => v.c)).size, "reactor")}</span>
        ${a.channelId ? `<a class="btn sm" href="https://www.youtube.com/channel/${a.channelId}" target="_blank" rel="noopener">Official channel on YouTube</a>` : ""}</div></div></div>
    ${songs.length ? `<section><div class="head"><h2>Songs</h2></div><div class="songs">${songs.map((s) => songTile(a, s)).join("")}</div></section>` : ""}
    ${more.length ? `<section><div class="head"><div><h2>Beyond the song pages</h2><p>Reactions to songs that do not have a page of their own yet, and to whole albums and concerts.</p></div></div><div class="songs">${more.map((s) => songTile(a, s)).join("")}</div></section>` : ""}
    <section><div class="head"><div><h2>Reactors to meet</h2><p>In fair shot order, smaller channels first. Channels that are still uploading.</p></div></div><div class="rail" tabindex="0">${reactors.map(reactorCard).join("")}</div></section>
    <section><div class="head"><div><h2>Size of the reactors covering ${esc(a.name)}</h2></div></div>${tierBar(vids)}</section>`;
}

function song(aid, sid) {
  const a = IDX.full[aid], s = IDX.song[aid + "/" + sid];
  if (a && !s && a.moved?.[sid]) { location.replace(`#/song/${aid}/${a.moved[sid]}`); return ""; }   // this page was merged into another
  if (!a || !s) return notFound();
  const all = IDX.bySong[aid + "/" + sid] || [], f = filters.song;
  const vids = rank(byTier(all, f.tier), f.sort);
  return `<nav class="crumbs"><a href="#/artists">Artists</a><span>/</span><a href="#/artist/${aid}">${esc(a.name)}</a><span>/</span><span>${esc(s.title)}</span></nav>
    <div class="split songtop">
      <div class="pagehead"><div class="info"><p class="eyebrow">${esc(a.name)}${s.with ? " with " + esc(s.with) : ""}${s.year ? " · " + s.year : ""}</p><h1>${esc(s.title)}</h1>
        <p class="muted">${plural(all.length, "reaction")} from ${plural(new Set(all.map((v) => v.c)).size, "reactor")}.</p>
        ${s.bucket ? `<p class="muted" style="max-width:60ch">${sid === "_albums" ? "Album listens, concerts, live sessions and other long sits of half an hour or more." : "Reactions to songs that do not have a page of their own yet. A song gets one once three reactors here have covered it."}</p>` : ""}
        <div>${tierBar(all)}</div></div></div>
      ${s.official ? `<div><p class="eyebrow" style="margin-bottom:8px">The original</p><div class="player"><button data-play="${s.official}" aria-label="Play the original ${esc(s.title)}"><img src="https://i.ytimg.com/vi/${s.official}/hqdefault.jpg" alt=""></button></div></div>` : ""}
    </div>
    <section><div class="head"><h2>Reactions</h2></div>
      <div class="filters">${seg("tier", TIER_OPTS, f.tier)} ${seg("sort", SORT_OPTS, f.sort)}</div>${sortNote(f.sort)}
      ${grid(vids, { noSong: true, empty: "No reactions in this size yet. Try all sizes." })}</section>`;
}

function reactorsView() {
  const f = filters.reactors, q = f.q.trim().toLowerCase();
  let ids = Object.keys(DB.reactors).filter((id) => (f.tier === "all" || tierOf(DB.reactors[id]).id === f.tier) && (!q || DB.reactors[id].t.toLowerCase().includes(q)));
  const subs = (id) => DB.reactors[id].subs ?? 5e4;
  ids.sort(f.sort === "small" ? (a, b) => subs(a) - subs(b) : f.sort === "most" ? (a, b) => DB.reactors[b].k - DB.reactors[a].k : (a, b) => DB.reactors[a].t.localeCompare(DB.reactors[b].t));
  pager = null;
  const shown = ids.slice(0, f.limit || 60);
  return `<div class="head"><div><p class="eyebrow">Reactors</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">${plural(Object.keys(DB.reactors).length, "reactor")}</h2><p>Sorted smallest first unless you change it. The bars show how much viewers liked each reactor's videos here.</p></div></div>
    <div class="filters"><input type="search" id="f-rq" placeholder="Filter by name" value="${esc(f.q)}" aria-label="Filter reactors by name">
      ${seg("tier", TIER_OPTS, f.tier)} ${seg("sort", [["small", "Smallest first"], ["most", "Most reactions"], ["az", "A to Z"]], f.sort)}</div>
    ${shown.length ? `<div class="rgrid">${shown.map(reactorCard).join("")}</div>` : `<div class="empty">No reactors match.</div>`}
    ${ids.length > shown.length ? `<div class="more"><button class="btn" data-more-reactors>Show more of ${ids.length - shown.length}</button></div>` : ""}`;
}

function reactor(id) {
  const r = DB.reactors[id];
  if (!r) return notFound();
  const vids = rank(IDX.byReactor[id] || [], "new"), t = tierOf(r);
  const peers = activeFirst(Object.keys(DB.reactors).filter((x) => x !== id && tierOf(DB.reactors[x]) === t))
    .sort((a, b) => hash01(a + dayKey()) - hash01(b + dayKey())).slice(0, 12);   // a different dozen every day
  const out = `<nav class="crumbs"><a href="#/reactors">Reactors</a><span>/</span><span>${esc(r.t)}</span></nav>
    <div class="pagehead">${avatar(r)}<div class="info"><h1>${esc(r.t)}</h1>
      <div class="row">${meter(r)}${likedAvg(r)}${r.cc ? `<span class="chip">${esc(r.cc)}</span>` : ""}<span class="muted">${plural(vids.length, "reaction")} here · ${compact(r.n)} videos on YouTube</span></div>
      ${IDX.about[id] ? `<p class="muted" style="max-width:70ch">${esc(IDX.about[id])}</p>` : ""}
      <div class="row">${followBtn(id)}<a class="btn sm" href="https://www.youtube.com/channel/${id}" target="_blank" rel="noopener">Subscribe on YouTube</a></div></div></div>
    <section><div class="head"><h2>Reactions</h2></div>${grid(vids, { noSeen: true })}</section>
    <section><div class="head"><div><h2>More ${t.label.toLowerCase()} reactors</h2><p>Channels of a similar size, ${t.range}.</p></div></div><div class="rail" tabindex="0">${peers.map(reactorCard).join("")}</div></section>`;
  return out;
}

function watch(aid, id) {
  const v = IDX.video[id];
  if (!v && !aid && /^[\w-]{11}$/.test(id)) {     // a link from before videos were filed by artist: still play it
    pager = null;
    Dock.close();                       // this page has a player of its own
    return `<div class="player"><iframe src="https://www.youtube-nocookie.com/embed/${id}?rel=0&playsinline=1" title="Reaction video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
      <p class="note" style="margin-top:14px">This is an older link. <a href="#/artists" style="text-decoration:underline">Browse by artist</a> to find more reactions like it.</p>`;
  }
  if (!v) return notFound();
  const r = DB.reactors[v.c];
  const same = rank([...new Set(v.s.flatMap((s) => IDX.bySong[v.a + "/" + s] || []))].filter((x) => x.c !== v.c));
  const next = [...same.filter((x) => !watched[x.c]), ...same.filter((x) => watched[x.c])].slice(0, 8);
  const more = rank(IDX.byReactor[v.c].filter((x) => x.id !== id), "new").slice(0, 6);
  const s0 = { title: IDX.title[v.a + "/" + v.s[0]] };
  watched[v.c] = Date.now(); store.set("watched", watched);
  pager = null;
  return `<div class="split">
    <div>
      <div class="player" id="slot"></div>
      <div class="under">
        <h1>${esc(v.t)}</h1>
        <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${songChip(v)}${liked(v)}<span class="muted" style="font-size:.88rem">${compact(v.v)} views · ${compact(v.l)} likes · ${ago(v.p)}</span>
          <a class="muted" style="font-size:.88rem;text-decoration:underline" href="https://www.youtube.com/watch?v=${v.id}" target="_blank" rel="noopener">Watch on YouTube</a></div>
        <div class="reactorbar"><a href="#/reactor/${v.c}">${avatar(r)}</a><div class="grow"><h3><a href="#/reactor/${v.c}">${esc(r.t)}</a></h3>${meter(r)}</div>
          ${followBtn(v.c)}<a class="btn sm" href="#/reactor/${v.c}">${plural(r.k, "reaction")}</a></div>
      </div>
    </div>
    <aside class="side">
      <h2>Next: ${esc(s0.title)}, through other ears</h2><p>Same song, reactors you have not watched first, smaller channels boosted.</p>
      ${next.map(mini).join("") || `<p>No other reactions to this song yet.</p>`}
      ${more.length ? `<h2 style="margin-top:22px">More from ${esc(r.t)}</h2><p></p>${more.map(mini).join("")}` : ""}
    </aside></div>`;
}

function followingView() {
  const ids = [...following].filter((id) => DB.reactors[id]);
  if (!ids.length) { pager = null; return `<div class="head"><div><p class="eyebrow">Following</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">Your reactors</h2></div></div>
    <div class="empty">You are not following anyone yet. Press Follow on a reactor and their reactions collect here.<br><br><a class="btn hot" href="#/discover">Find a reactor</a></div>
    <p class="note" style="margin-top:14px">Follows are saved in this browser only. No account needed.</p>`; }
  const vids = rank(DB.videos.filter((v) => following.has(v.c)), "new");
  return `<div class="head"><div><p class="eyebrow">Following</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">Your reactors</h2><p>Saved in this browser only.</p></div></div>
    <div class="rail" tabindex="0">${ids.map(reactorCard).join("")}</div>
    <section><div class="head"><h2>Their reactions, newest first</h2></div>${grid(vids)}</section>`;
}

function about() {
  pager = null;
  return `<div class="prose"><p class="eyebrow">How ranking works</p><h1 style="font-size:clamp(2.2rem,6vw,4rem)">A fair shot, on purpose</h1>
    <p>Sort reaction videos by views and you get the same twenty channels every time. Views mostly measure how big a channel already was. Fresh Ears ranks on how a video's own audience responded, then tilts the table toward small channels.</p>
    <h2>The score</h2>
    <div class="formula">score = (0.6 × love + 0.4 × punch) × size boost × daily rotation

love   = like rate, smoothed: (likes + 5) / (views + 100), where 8% counts as full marks
punch  = reach / (reach + 1), where reach = views / subscribers
rotation = between 0.8 and 1.2, reshuffled every day</div>
    <div class="tablewrap"><table><thead><tr><th>Size</th><th>Subscribers</th><th>Boost</th><th>Reactors here</th></tr></thead><tbody>
      ${TIERS.map((t) => `<tr><td><span class="tier t-${t.id}">${t.label}</span></td><td>${t.range}</td><td>× ${t.boost}</td><td>${Object.values(DB.reactors).filter((r) => tierOf(r) === t).length}</td></tr>`).join("")}</tbody></table></div>
    <h2>The bars</h2>
    <p>The four bars beside a video show how much its viewers liked it: likes as a share of views, which is the love part of the score. They say nothing about the size of the channel. A headliner and a channel with 300 subscribers earn their bars the same way.</p>
    <div class="tablewrap"><table><thead><tr><th>Bars</th><th>Viewers who liked it</th></tr></thead><tbody>
      ${[["under 3%", 0], ["3% to 5%", 0.03], ["5% to 8%", 0.05], ["8% or more", 0.08]].map(([range, rate]) => `<tr><td>${bars(rate, "", range + ".")}</td><td>${range}</td></tr>`).join("")}</tbody></table></div>
    <p>On a reactor's card the bars are the average across their reactions on this site.</p>
    <p>The feed is for what reactors are making now, so it only shows reactions published in the last month. Older ones are all still there on each song's page, and reactors who have gone quiet keep their own pages.</p>
    <p>Two more rules keep the page from collapsing back into a popularity list. A reactor's second video counts for about half of their first, so one channel cannot fill a page. And on a watch page, the next suggestions put reactors you have not watched ahead of ones you have.</p>
    <p>Raw view order is still one tap away under Most viewed, so you can see the difference for yourself.</p>
    <h2>How videos get here</h2>
    <p>A scheduled job searches YouTube for reactions to songs in the catalog, and reads the upload lists of the reactors already here. A rules classifier scores each video and explains its reasoning, and an AI model gives a second opinion. Matches that both are confident about are published automatically, and everything uncertain waits for a person to approve it. Anything published can be removed by a person afterwards.</p>
    <p>The artist list grows by itself. An artist gets a page once five different reactors on the site have covered them, and a song once three have, so the catalog follows what reactors actually listen to.</p>
    <h2>Where the views go</h2>
    <p>Fresh Ears hosts no video. Everything plays in YouTube's own player, on the reactor's own upload, and every reactor page links to their channel so you can subscribe there.</p>
    <p class="muted">Catalog last built ${new Date(DB.generatedAt).toLocaleString()}. Video details come from YouTube. <a href="#/terms">Terms and privacy</a>.</p></div>`;
}
function terms() {
  pager = null;
  const out = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
  return `<div class="prose"><p class="eyebrow">Terms and privacy</p><h1 style="font-size:clamp(2.2rem,6vw,4rem)">The small print, in plain words</h1>
    <p class="muted">Last updated January 1, 2027.</p>
    <h2>Fresh Ears and YouTube</h2>
    <p>Fresh Ears is a directory of music reaction videos that are on YouTube. It hosts no video. Every video plays in YouTube's own player, and the titles, pictures, view, like and subscriber counts shown here come from YouTube through the YouTube API Services.</p>
    <p>By using Fresh Ears you agree to be bound by the ${out("https://www.youtube.com/t/terms", "YouTube Terms of Service")}. Fresh Ears is an independent project. It is not run, sponsored or endorsed by YouTube or Google.</p>
    <h2>Terms of use</h2>
    <ul>
      <li>The videos belong to the people who made them. Fresh Ears only points to them, and the order it shows them in is its own opinion, explained under <a href="#/about">How ranking works</a>.</li>
      <li>Videos are sorted onto artist and song pages by software, and some will be in the wrong place. Counts are refreshed from YouTube at least every 30 days, so they can lag behind what YouTube shows.</li>
      <li>The site is a proof of concept, offered as it is, with no promise that it stays online or free of mistakes.</li>
    </ul>
    <h2>What Fresh Ears knows about you</h2>
    <p>Nothing that identifies you. There are no accounts, no advertising and no analytics, and Fresh Ears sets no cookies.</p>
    <ul>
      <li><b>Kept in your browser only:</b> the reactors you follow, and which reactors you have watched here and when, so the site can suggest ones you have not seen. This never leaves your device. Clearing this site's data in your browser removes it.</li>
      <li><b>Kept by Fresh Ears about YouTube videos:</b> public details of each listed video and channel, such as title, picture, length, publish date and counts. They are refreshed at least every 30 days, and a video that is deleted or made private on YouTube is taken off the site at its next check.</li>
    </ul>
    <h2>Other services your browser talks to</h2>
    <ul>
      <li><b>YouTube and Google.</b> Video pictures and channel pictures load from Google's servers, and playing a video loads YouTube's player, which may set cookies and collect data about what you watch. Google's handling of that is described in the ${out("https://www.google.com/policies/privacy", "Google Privacy Policy")}. If you are signed in to Google, you can review and remove what apps can reach on your ${out("https://security.google.com/settings/security/permissions", "Google security settings")} page. Fresh Ears never asks for access to your Google or YouTube account.</li>
      <li><b>Google Fonts.</b> The typefaces load from Google.</li>
      <li><b>GitHub Pages.</b> The site's files are served by GitHub, which records visitors' IP addresses in its logs, as described in the ${out("https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement", "GitHub Privacy Statement")}.</li>
    </ul>
    <h2>How videos are sorted</h2>
    <p>To decide whether a video is a reaction and which song it is about, its public title, description and tags are checked by a rules program and by an AI model (Claude, made by Anthropic). Nothing about visitors is sent anywhere.</p>
    <h2>For reactors and artists</h2>
    <p>If your video is listed and you want it removed or moved, or something here is wrong, ${out("https://github.com/ryanbovee-afk/fresh-ears/issues", "open an issue on the project's GitHub page")} and it will be dealt with. Deleting a video or making it private on YouTube also removes it here.</p>
  </div>`;
}
const notFound = () => { pager = null; return `<div class="empty">That page does not exist, or the video was removed.<br><br><a class="btn" href="#/">Back to the start</a></div>`; };

// ---------------------------------------------------------------- the player
/* One player for the whole visit. It lives in #dock, outside the routed view, so changing page does not
   remove it. On a watch page it is laid over the empty #slot there; on any other page it sits in the
   bottom-right corner and keeps playing. It is never moved in the document, only repositioned: moving an
   iframe reloads it, which would restart the video. Phones have no room for a corner player at YouTube's
   minimum size (200px tall), so there the video stops when you leave its page, as before. */
const Dock = {
  el: document.getElementById("dock"), frame: document.getElementById("dock-frame"), title: document.getElementById("dock-title"),
  playing: null, slot: null, small: window.matchMedia("(max-width: 720px)"),
  watcher: new ResizeObserver(() => Dock.place()),
  sync(slot, v) {                       // called after every render
    this.watcher.disconnect();
    this.slot = slot;
    if (slot && v) {
      if (this.playing?.id !== v.id) {
        this.frame.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&rel=0&playsinline=1" title="${esc(v.t)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
        this.playing = v;
        this.title.textContent = v.t;
        this.title.href = `#/watch/${v.a}/${v.id}`;
      }
      this.el.hidden = false;
      this.el.classList.remove("corner");
      this.watcher.observe(slot);
      this.place();
    } else if (this.playing && !this.small.matches) {
      this.el.classList.add("corner");
      this.el.removeAttribute("style");
    } else this.close();
  },
  place() {                             // lay the player over the slot, in page coordinates so it scrolls with it
    if (!this.slot || !this.slot.isConnected || this.el.classList.contains("corner")) return;
    const b = this.slot.getBoundingClientRect();
    Object.assign(this.el.style, { top: b.top + window.scrollY + "px", left: b.left + window.scrollX + "px", width: b.width + "px", height: b.height + "px" });
  },
  close() {
    this.frame.innerHTML = "";
    this.playing = null;
    this.el.hidden = true;
    this.el.classList.remove("corner");
    this.el.removeAttribute("style");
  },
};
window.addEventListener("resize", () => Dock.place());
window.addEventListener("load", () => Dock.place());
Dock.small.addEventListener("change", () => { if (Dock.small.matches && Dock.el.classList.contains("corner")) Dock.close(); });
document.getElementById("dock-close").addEventListener("click", () => Dock.close());

// ---------------------------------------------------------------- router
/* Each route says which files it needs, as keys: "a:<artist id>", "r:<channel id>", "discover", "songs".
   The list is worked out again after every load, so a watch page can ask for the artist first and,
   once it knows who made the video, for that reactor. */
const mine = () => [...following].filter((id) => DB.reactors[id]).map((id) => "r:" + id);
const routes = [
  [/^$/, home, "home", () => mine().slice(0, 20)], [/^discover$/, discover, "discover", () => ["discover"]], [/^artists$/, artists, "artists", () => []],
  [/^artist\/([\w-]+)$/, artist, "artists", (a) => ["a:" + a]], [/^song\/([\w-]+)\/([\w-]+)$/, song, "artists", (a) => ["a:" + a]],
  [/^reactors$/, reactorsView, "reactors", () => []], [/^reactor\/([\w-]+)$/, reactor, "reactors", (id) => ["r:" + id]],
  [/^watch\/(?:([\w-]+)\/)?([\w-]+)$/, watch, "", (a, id) => IDX.video[id] ? ["a:" + IDX.video[id].a, "r:" + IDX.video[id].c] : a ? ["a:" + a] : []],
  [/^following$/, followingView, "following", mine],
  [/^about$/, about, "", () => []],
  [/^terms$/, terms, "", () => []],
];
const loading = {};            // key -> promise of that file being loaded
const exists = (key) => key[1] !== ":" || (key[0] === "a" ? IDX.artist : DB.reactors)[key.slice(2)];
const fileOf = (key) => key.startsWith("a:") ? `data/artists/${key.slice(2)}.json` : key.startsWith("r:") ? `data/reactors/${key.slice(2)}.json` : `data/${key}.json`;
function addVideo(v) {
  if (IDX.video[v.id] || !DB.reactors[v.c]) return;
  IDX.video[v.id] = v;
  DB.videos.push(v);
  (IDX.byReactor[v.c] ||= []).push(v);
  (IDX.byArtist[v.a] ||= []).push(v);
  for (const s of v.s) (IDX.bySong[v.a + "/" + s] ||= []).push(v);
}
function take(key, d) {
  if (key === "songs") { SEARCH = d.songs; return; }
  Object.assign(IDX.title, d.songs || {});
  if (key.startsWith("a:")) {
    IDX.full[d.artist.id] = d.artist;
    for (const s of d.artist.songs) { IDX.song[d.artist.id + "/" + s.id] = s; IDX.title[d.artist.id + "/" + s.id] = s.title; }
  }
  if (key.startsWith("r:")) IDX.about[key.slice(2)] = d.about;
  d.videos.forEach(addVideo);
  if (key === "discover") DISC = d.videos.map((v) => IDX.video[v.id]).filter(Boolean);
}
function load(key) {
  return loading[key] ||= fetch(fileOf(key), { cache: "no-cache" })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((d) => { take(key, d); loading[key].done = true; })
    .catch((e) => { delete loading[key]; throw e; });
}
let lastPath = null;
function render(keepScroll) {
  const path = decodeURIComponent(location.hash.replace(/^#\/?/, "")).replace(/\/$/, "");
  const hit = routes.find(([re]) => re.test(path));
  const [, fn, navKey] = hit || [null, notFound, ""];
  const here = location.hash;
  const args = hit ? path.match(hit[0]).slice(1) : [];
  const need = hit ? hit[3](...args) : [];
  const missing = need.filter((key) => exists(key) && !loading[key]?.done);
  if (missing.length) {
    if (path !== lastPath) $view.innerHTML = `<p class="muted">Loading reactions…</p>`;
    Promise.all(missing.map(load)).then(() => { if (location.hash === here) render(keepScroll); },
      () => { if (location.hash === here) $view.innerHTML = `<div class="empty">Those reactions did not load. Check your connection and reload the page.</div>`; });
    return;
  }
  if (path !== lastPath && /^song\//.test(path)) filters.song = { tier: "all", sort: "fair" };
  $view.innerHTML = fn(...args);
  const slot = document.getElementById("slot");
  Dock.sync(slot, slot ? IDX.video[args[1]] : null);
  fillGrid();
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === navKey));
  const h = $view.querySelector("h1, h2");
  document.title = path && h ? `${h.textContent.trim()} · Fresh Ears` : "Fresh Ears";
  if (!keepScroll) window.scrollTo(0, 0);
  lastPath = path;
}
const scope = () => /^song\//.test(lastPath) ? "song" : /^reactors$/.test(lastPath) ? "reactors" : "discover";
function refocus(id) { const box = document.getElementById(id); box.focus(); box.setSelectionRange(box.value.length, box.value.length); }

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-set],[data-more],[data-more-reactors],[data-more-artists],[data-follow],[data-play]");
  if (!t) return;
  if (t.dataset.set) { filters[scope()][t.dataset.set] = t.dataset.value; filters.reactors.limit = 60; render(true); }
  else if ("more" in t.dataset) fillGrid();
  else if ("moreReactors" in t.dataset) { filters.reactors.limit = (filters.reactors.limit || 60) + 60; render(true); }
  else if ("moreArtists" in t.dataset) { filters.artists.limit += 120; render(true); }
  else if (t.dataset.follow) {
    const id = t.dataset.follow;
    following.has(id) ? following.delete(id) : following.add(id);
    store.set("following", [...following]);
    document.querySelectorAll(`[data-follow="${id}"]`).forEach((b) => { b.outerHTML = followBtn(id); });
  } else if (t.dataset.play) {
    Dock.close();                       // the original video takes over from a reaction playing in the corner
    t.parentElement.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${t.dataset.play}?autoplay=1&rel=0&playsinline=1" title="Original video" allow="autoplay; encrypted-media; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "f-fresh") { filters.discover.fresh = e.target.checked; render(true); }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "f-aq") { filters.artists = { q: e.target.value, limit: 60 }; render(true); refocus("f-aq"); }
  if (e.target.id !== "f-rq") return;
  filters.reactors.q = e.target.value; filters.reactors.limit = 60;
  render(true);
  refocus("f-rq");
});

// ---------------------------------------------------------------- search
const $q = document.getElementById("q"), $results = document.getElementById("results");
function search() {
  const q = $q.value.trim().toLowerCase();
  if (!q || !DB) return $results.classList.remove("open");
  if (!SEARCH) load("songs").then(() => { if ($q.value.trim()) search(); }, () => {});   // every song title, fetched on first use
  const starts = (name) => name.toLowerCase().startsWith(q) ? 0 : 1;               // names that begin with the query first
  const songs = (SEARCH || []).filter((s) => s[2].toLowerCase().includes(q)).sort((a, b) => starts(a[2]) - starts(b[2]))
    .map((s) => `<a href="#/song/${s[0]}/${s[1]}"><span>${esc(s[2])}</span><small>Song · ${esc(IDX.artist[s[0]]?.name)}</small></a>`);
  const arts = DB.artists.filter((a) => a.name.toLowerCase().includes(q)).sort((a, b) => starts(a.name) - starts(b.name)).slice(0, 6)
    .map((a) => `<a href="#/artist/${a.id}"><span>${esc(a.name)}</span><small>Artist · ${plural(a.n, "reaction")}</small></a>`);
  const reactors = Object.entries(DB.reactors).filter(([, r]) => r.t.toLowerCase().includes(q)).sort((a, b) => (a[1].subs ?? 5e4) - (b[1].subs ?? 5e4)).slice(0, 7)
    .map(([id, r]) => `<a href="#/reactor/${id}">${avatar(r)}<span>${esc(r.t)}</span><small>${tierOf(r).label}</small></a>`);
  const html = [...arts, ...songs.slice(0, 6), ...reactors].join("");
  $results.innerHTML = html || `<a><span class="muted">No songs or reactors match.</span></a>`;
  $results.classList.add("open");
}
$q.addEventListener("input", search);
$q.addEventListener("focus", search);
$q.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { const first = $results.querySelector("a[href]"); if (first) { location.hash = first.getAttribute("href"); } }
  if (e.key === "Escape") { $q.blur(); $results.classList.remove("open"); }
});
document.addEventListener("click", (e) => { if (!e.target.closest(".search") || e.target.closest(".results a")) { $results.classList.remove("open"); if (e.target.closest(".results a")) $q.value = ""; } });

// ---------------------------------------------------------------- boot
fetch("data/catalog.json", { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((data) => {
  DB = data;
  for (const a of DB.artists) IDX.artist[a.id] = a;
  Object.assign(IDX.title, DB.songs);
  DB.videos = [];
  DB.feed.forEach(addVideo);
  window.addEventListener("hashchange", () => { $results.classList.remove("open"); render(); });
  render();
}).catch(() => { $view.innerHTML = `<div class="empty">The catalog did not load. Check your connection and reload the page.</div>`; });
