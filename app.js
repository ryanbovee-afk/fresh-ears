/* Fresh Ears: static, no framework. A small index first, then one file per artist when a page
   needs that artist's videos. Hash routes, YouTube embeds only.
   Sections: data + prefs, fair-shot ranking, components, views, router, search. */
"use strict";

// ---------------------------------------------------------------- data + prefs
let DB = null;                 // catalog.json: artists, songs, reactors, counts, and a home page sample (feed)
                               // DB.videos holds every video loaded so far; counts come from the index, not from it
const IDX = { video: {}, bySong: {}, byReactor: {}, song: {}, artist: {} };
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
function meter(r, withSubs = true) {
  const t = tierOf(r);
  const subs = r.subs == null ? "subscribers hidden" : compact(r.subs) + " subscribers";
  return `<span class="meter t-${t.id}" title="${t.label}: ${t.range}"><i><b></b><b></b><b></b><b></b></i>${t.label}${withSubs ? ` <span class="muted" style="font-weight:500">· ${subs}</span>` : ""}</span>`;
}
const avatar = (r) => `<img class="avatar" src="${esc(r.img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.removeAttribute('src')">`;
const songChip = (v) => v.s.map((id) => { const s = IDX.song[v.a + "/" + id]; return s ? `<a class="chip" href="#/song/${v.a}/${id}">${esc(s.title)}</a>` : ""; }).join("");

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
        <div class="meta">${opts.noSong ? "" : songChip(v)}<span>${compact(v.v)} views · ${ago(v.p)}</span></div>
      </div>
    </div>
  </article>`;
}
function mini(v) {
  const r = DB.reactors[v.c];
  return `<a class="mini" href="#/watch/${v.a}/${v.id}">
    <span class="thumb"><img src="${thumb(v.id)}" alt="" loading="lazy" width="320" height="180"><span class="dur">${clock(v.d)}</span></span>
    <span class="txt"><strong>${esc(r.t)}</strong>${meter(r, false)}<span>${esc(v.t)}</span></span></a>`;
}
function reactorCard(id) {
  const r = DB.reactors[id], n = r.k;
  return `<a class="rcard" href="#/reactor/${id}">${avatar(r)}<h3>${esc(r.t)}</h3>${meter(r, false)}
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
const filters = { discover: { tier: "all", sort: "fair", song: "all", fresh: false }, song: { tier: "all", sort: "fair" }, reactors: { tier: "all", sort: "small", q: "" } };
const byTier = (videos, tier) => tier === "all" ? videos : videos.filter((v) => tierOf(DB.reactors[v.c]).id === tier);

function home() {
  const all = DB.feed;           // a fair-shot sample of every artist, shipped with the index
  const artistList = DB.artists.filter((a) => a.n).sort((a, b) => b.n - a.n);
  const topSongs = DB.artists.flatMap((a) => a.songs.map((s) => [a, s, s.n])).filter((x) => x[2]).sort((x, y) => y[2] - x[2]);
  const lead = topSongs[0];
  const fresh = rank(all.filter((v) => tierOf(DB.reactors[v.c]).id === "rising" && !watched[v.c]));
  const pick = fresh[0] || rank(all)[0];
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
      <div class="cta">${lead ? `<a class="btn hot" href="#/song/${lead[0].id}/${lead[1].id}">Start with ${esc(lead[1].title)}</a>` : ""}<a class="btn" href="#/discover">Open the fair shot feed</a></div>
    </div>
    <div class="feature">
      <p class="eyebrow">Today's fair shot</p>
      <a class="thumb" href="#/watch/${pick.a}/${pick.id}" aria-label="Watch ${esc(pr.t)}">
        ${bigThumb(pick.id)}<span class="play"></span><span class="dur">${clock(pick.d)}</span></a>
      <div class="row"><a href="#/reactor/${pick.c}">${avatar(pr)}</a><div><h3><a href="#/reactor/${pick.c}">${esc(pr.t)}</a></h3>${meter(pr)}</div></div>
      <div class="meta" style="display:flex;gap:8px;flex-wrap:wrap">${songChip(pick)}</div>
      <p class="why">Picked because its viewers liked it at a rate of ${(100 * pick.l / Math.max(pick.v, 1)).toFixed(1)}%, from a channel most people have never seen. A new pick takes this spot every day.</p>
    </div>
  </div>
  <div class="stats">
    <div><strong>${DB.total.toLocaleString()}</strong><span>reactions, each screened before it appears</span></div>
    <div><strong>${Object.keys(DB.reactors).length.toLocaleString()}</strong><span>reactors</span></div>
    <div><strong>${Math.round(100 * small / Object.keys(DB.reactors).length)}%</strong><span>of them under 100K subscribers</span></div>
    <div><strong>${topSongs.length}</strong><span>songs by ${plural(artistList.length, "artist")} to start from</span></div>
  </div>
  ${mine.length ? `<section><div class="head"><div><h2>From reactors you follow</h2></div><a class="btn sm" href="#/following">See all</a></div><div class="grid">${mine.map((v) => card(v)).join("")}</div></section>` : ""}
  <section><div class="head"><div><h2>Start from an artist</h2><p>Each artist has a page of songs, and every song has its own page of reactions.</p></div><a class="btn sm" href="#/artists">All artists</a></div>
    <div class="songs">${artistList.slice(0, 12).map(artistTile).join("")}</div></section>
  <section><div class="head"><div><h2>Most reacted songs</h2><p>The songs reactors keep coming back to.</p></div></div>
    <div class="songs">${topSongs.slice(0, 12).map(([a, s]) => songTile(a, s, true)).join("")}</div></section>
  <section><div class="head"><div><h2>Rising reactors</h2><p>Channels under 10K subscribers that you have not watched here yet.</p></div><a class="btn sm" href="#/reactors">All reactors</a></div>
    <div class="rail" tabindex="0" aria-label="Rising reactors">${rising.map(reactorCard).join("")}</div></section>
  <section><div class="head"><div><h2>The fair shot feed</h2><p>Ranked by how viewers responded relative to channel size, not by raw views. <a href="#/about" style="color:var(--lilac);text-decoration:underline">How it works</a></p></div><a class="btn sm" href="#/discover">Open the full feed</a></div>
    <div class="grid">${feed.map((v) => card(v)).join("")}</div></section>`;
}
function artistTile(a) {
  const top = [...a.songs].sort((x, y) => y.n - x.n).find((s) => s.official);
  return `<a class="song" href="#/artist/${a.id}">${top ? `<img src="${thumb(top.official)}" alt="" loading="lazy">` : ""}<div><h3>${esc(a.name)}</h3><span>${plural(a.songs.filter((s) => s.n).length, "song")} · ${plural(a.n, "reaction")}</span></div></a>`;
}
function songTile(a, s, withArtist) {
  const n = s.n;
  return `<a class="song" href="#/song/${a.id}/${s.id}">${s.official ? `<img src="${thumb(s.official)}" alt="" loading="lazy">` : ""}
    <div><h3>${esc(s.title)}</h3><span>${withArtist ? esc(a.name) + " · " : ""}${plural(n, "reaction")}</span></div></a>`;
}

function discover() {
  const f = filters.discover;
  let vids = byTier(DB.videos, f.tier);
  if (f.song !== "all") vids = vids.filter((v) => v.s.some((s) => v.a + "/" + s === f.song));
  if (f.fresh) vids = vids.filter((v) => !watched[v.c]);
  const songOpts = DB.artists.map((a) => { const o = a.songs.filter((s) => s.n).map((s) => `<option value="${a.id}/${s.id}" ${f.song === a.id + "/" + s.id ? "selected" : ""}>${esc(s.title)}</option>`).join(""); return o ? `<optgroup label="${esc(a.name)}">${o}</optgroup>` : ""; }).join("");
  return `<div class="head"><div><p class="eyebrow">Discover</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">The fair shot feed</h2>
      <p>Smaller channels are boosted, no single reactor can fill the page, and the order rotates daily.</p></div></div>
    <div class="filters">
      <select id="f-song" aria-label="Song"><option value="all">Every song</option>${songOpts}</select>
      ${seg("tier", TIER_OPTS, f.tier)} ${seg("sort", SORT_OPTS, f.sort)}
      <label class="toggle"><input type="checkbox" id="f-fresh" ${f.fresh ? "checked" : ""}> Only reactors new to me</label>
    </div>${sortNote(f.sort)}
    <p class="note">${plural(vids.length, "reaction")} from ${plural(new Set(vids.map((v) => v.c)).size, "reactor")}.</p>
    ${grid(rank(vids, f.sort), { empty: "No reactions match these filters. Try another size or song." })}`;
}

function artists() {
  pager = null;
  return `<div class="head"><div><p class="eyebrow">Artists</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">Start from an artist</h2><p>${plural(DB.artists.filter((a) => a.n).length, "artist")}, most reacted first.</p></div></div>
    <div class="songs">${DB.artists.filter((a) => a.n).sort((a, b) => b.n - a.n).map(artistTile).join("")}</div>`;
}

function artist(id) {
  const a = IDX.artist[id];
  if (!a) return notFound();
  const vids = DB.videos.filter((v) => v.a === id);
  const reactors = [...new Set(rank(vids).map((v) => v.c))].slice(0, 14);
  const songs = a.songs.filter((s) => s.n).sort((x, y) => y.n - x.n);
  pager = null;
  return `<nav class="crumbs"><a href="#/artists">Artists</a><span>/</span><span>${esc(a.name)}</span></nav>
    <div class="pagehead"><div class="info"><h1>${esc(a.name)}</h1>
      <div class="row">${a.origin ? `<span class="chip">${esc(a.origin)}</span>` : ""}${a.genres.map((g) => `<span class="chip">${esc(g)}</span>`).join("")}</div>
      <p class="muted" style="max-width:65ch">${esc(a.blurb)}</p>
      <div class="row"><span class="muted">${plural(vids.length, "reaction")} from ${plural(new Set(vids.map((v) => v.c)).size, "reactor")}</span>
        ${a.channelId ? `<a class="btn sm" href="https://www.youtube.com/channel/${a.channelId}" target="_blank" rel="noopener">Official channel on YouTube</a>` : ""}</div></div></div>
    <section><div class="head"><h2>Songs</h2></div><div class="songs">${songs.map((s) => songTile(a, s)).join("")}</div></section>
    <section><div class="head"><div><h2>Reactors to meet</h2><p>In fair shot order, smaller channels first.</p></div></div><div class="rail" tabindex="0">${reactors.map(reactorCard).join("")}</div></section>
    <section><div class="head"><div><h2>Size of the reactors covering ${esc(a.name)}</h2></div></div>${tierBar(vids)}</section>`;
}

function song(aid, sid) {
  const a = IDX.artist[aid], s = IDX.song[aid + "/" + sid];
  if (!a || !s) return notFound();
  const all = IDX.bySong[aid + "/" + sid] || [], f = filters.song;
  const vids = rank(byTier(all, f.tier), f.sort);
  return `<nav class="crumbs"><a href="#/artists">Artists</a><span>/</span><a href="#/artist/${aid}">${esc(a.name)}</a><span>/</span><span>${esc(s.title)}</span></nav>
    <div class="split songtop">
      <div class="pagehead"><div class="info"><p class="eyebrow">${esc(a.name)}${s.with ? " with " + esc(s.with) : ""}${s.year ? " · " + s.year : ""}</p><h1>${esc(s.title)}</h1>
        <p class="muted">${plural(all.length, "reaction")} from ${plural(new Set(all.map((v) => v.c)).size, "reactor")}.</p>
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
  return `<div class="head"><div><p class="eyebrow">Reactors</p><h2 style="font-size:clamp(2rem,6vw,3.4rem)">${plural(Object.keys(DB.reactors).length, "reactor")}</h2><p>Sorted smallest first unless you change it. The size meter is fullest for the smallest channels.</p></div></div>
    <div class="filters"><input type="search" id="f-rq" placeholder="Filter by name" value="${esc(f.q)}" aria-label="Filter reactors by name">
      ${seg("tier", TIER_OPTS, f.tier)} ${seg("sort", [["small", "Smallest first"], ["most", "Most reactions"], ["az", "A to Z"]], f.sort)}</div>
    ${shown.length ? `<div class="rgrid">${shown.map(reactorCard).join("")}</div>` : `<div class="empty">No reactors match.</div>`}
    ${ids.length > shown.length ? `<div class="more"><button class="btn" data-more-reactors>Show more of ${ids.length - shown.length}</button></div>` : ""}`;
}

function reactor(id) {
  const r = DB.reactors[id];
  if (!r) return notFound();
  const vids = rank(IDX.byReactor[id] || [], "new"), t = tierOf(r);
  const peers = [...new Set(rank(DB.videos.filter((v) => v.c !== id && tierOf(DB.reactors[v.c]) === t)).map((v) => v.c))].slice(0, 12);
  const out = `<nav class="crumbs"><a href="#/reactors">Reactors</a><span>/</span><span>${esc(r.t)}</span></nav>
    <div class="pagehead">${avatar(r)}<div class="info"><h1>${esc(r.t)}</h1>
      <div class="row">${meter(r)}${r.cc ? `<span class="chip">${esc(r.cc)}</span>` : ""}<span class="muted">${plural(vids.length, "reaction")} here · ${compact(r.n)} videos on YouTube</span></div>
      ${r.about ? `<p class="muted" style="max-width:70ch">${esc(r.about)}</p>` : ""}
      <div class="row">${followBtn(id)}<a class="btn sm" href="https://www.youtube.com/channel/${id}" target="_blank" rel="noopener">Subscribe on YouTube</a></div></div></div>
    <section><div class="head"><h2>Reactions</h2></div>${grid(vids, { noSeen: true })}</section>
    <section><div class="head"><div><h2>More ${t.label.toLowerCase()} reactors</h2><p>Channels of a similar size, ${t.range}.</p></div></div><div class="rail" tabindex="0">${peers.map(reactorCard).join("")}</div></section>`;
  return out;
}

function watch(aid, id) {
  const v = IDX.video[id];
  if (!v) return notFound();
  const r = DB.reactors[v.c];
  const same = rank(DB.videos.filter((x) => x.c !== v.c && x.a === v.a && x.s.some((s) => v.s.includes(s))));
  const next = [...same.filter((x) => !watched[x.c]), ...same.filter((x) => watched[x.c])].slice(0, 8);
  const more = rank(IDX.byReactor[v.c].filter((x) => x.id !== id), "new").slice(0, 6);
  const s0 = IDX.song[v.a + "/" + v.s[0]];
  watched[v.c] = Date.now(); store.set("watched", watched);
  pager = null;
  return `<div class="split">
    <div>
      <div class="player"><iframe src="https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&rel=0&playsinline=1" title="${esc(v.t)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
      <div class="under">
        <h1>${esc(v.t)}</h1>
        <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${songChip(v)}<span class="muted" style="font-size:.88rem">${compact(v.v)} views · ${compact(v.l)} likes · ${ago(v.p)}</span>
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
      ${TIERS.map((t) => `<tr><td><span class="meter t-${t.id}"><i><b></b><b></b><b></b><b></b></i>${t.label}</span></td><td>${t.range}</td><td>× ${t.boost}</td><td>${Object.values(DB.reactors).filter((r) => tierOf(r) === t).length}</td></tr>`).join("")}</tbody></table></div>
    <p>Two more rules keep the page from collapsing back into a popularity list. A reactor's second video counts for about half of their first, so one channel cannot fill a page. And on a watch page, the next suggestions put reactors you have not watched ahead of ones you have.</p>
    <p>Raw view order is still one tap away under Most viewed, so you can see the difference for yourself.</p>
    <h2>How videos get here</h2>
    <p>A scheduled job searches YouTube for reactions to songs in the catalog. A rules classifier scores each result and explains its reasoning, and an AI model gives a second opinion. Matches that either is confident about are published automatically, and everything uncertain waits for a person to approve it. Anything published can be removed by a person afterwards.</p>
    <h2>Where the views go</h2>
    <p>Fresh Ears hosts no video. Everything plays in YouTube's own player, on the reactor's own upload, and every reactor page links to their channel so you can subscribe there.</p>
    <p class="muted">Catalog last built ${new Date(DB.generatedAt).toLocaleString()}.</p></div>`;
}
const notFound = () => { pager = null; return `<div class="empty">That page does not exist, or the video was removed.<br><br><a class="btn" href="#/">Back to the start</a></div>`; };

// ---------------------------------------------------------------- router
/* Each route says which artists' videos it needs: a list of artist ids, or ALL. Pages that span every
   artist (the full feed) load everything; an artist, song or watch page loads one file. */
const ALL = "all";
const routes = [
  [/^$/, home, "home", () => []], [/^discover$/, discover, "discover", () => ALL], [/^artists$/, artists, "artists", () => []],
  [/^artist\/([\w-]+)$/, artist, "artists", (a) => [a]], [/^song\/([\w-]+)\/([\w-]+)$/, song, "artists", (a) => [a]],
  [/^reactors$/, reactorsView, "reactors", () => []], [/^reactor\/([\w-]+)$/, reactor, "reactors", (id) => DB.reactors[id]?.a || []],
  [/^watch\/(?:([\w-]+)\/)?([\w-]+)$/, watch, "", (a, id) => a ? [a] : IDX.video[id] ? [IDX.video[id].a] : ALL],   // old links had no artist
  [/^following$/, followingView, "following", () => [...new Set([...following].flatMap((id) => DB.reactors[id]?.a || []))]],
  [/^about$/, about, "", () => []],
];
const loading = {};            // artist id -> promise of that artist's videos being in DB.videos
function addVideo(v) {
  if (IDX.video[v.id] || !DB.reactors[v.c]) return;
  IDX.video[v.id] = v;
  DB.videos.push(v);
  (IDX.byReactor[v.c] ||= []).push(v);
  for (const s of v.s) (IDX.bySong[v.a + "/" + s] ||= []).push(v);
}
function loadArtist(id) {
  return loading[id] ||= fetch(`data/artists/${id}.json`, { cache: "no-cache" })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((d) => { d.videos.forEach(addVideo); loading[id].done = true; })
    .catch((e) => { delete loading[id]; throw e; });
}
let lastPath = null;
function render(keepScroll) {
  const path = decodeURIComponent(location.hash.replace(/^#\/?/, "")).replace(/\/$/, "");
  const hit = routes.find(([re]) => re.test(path));
  const [, fn, navKey] = hit || [null, notFound, ""];
  const here = location.hash;
  const args = hit ? path.match(hit[0]).slice(1) : [];
  const need = hit ? hit[3](...args) : [];
  const missing = (need === ALL ? DB.artists.map((a) => a.id) : need).filter((id) => IDX.artist[id] && !loading[id]?.done);
  if (missing.length) {
    if (path !== lastPath) $view.innerHTML = `<p class="muted">Loading reactions…</p>`;
    Promise.all(missing.map(loadArtist)).then(() => { if (location.hash === here) render(keepScroll); },
      () => { if (location.hash === here) $view.innerHTML = `<div class="empty">Those reactions did not load. Check your connection and reload the page.</div>`; });
    return;
  }
  if (path !== lastPath && /^song\//.test(path)) filters.song = { tier: "all", sort: "fair" };
  $view.innerHTML = fn(...args);
  fillGrid();
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === navKey));
  const h = $view.querySelector("h1, h2");
  document.title = path && h ? `${h.textContent.trim()} · Fresh Ears` : "Fresh Ears";
  if (!keepScroll) window.scrollTo(0, 0);
  lastPath = path;
}
const scope = () => /^song\//.test(lastPath) ? "song" : /^reactors$/.test(lastPath) ? "reactors" : "discover";

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-set],[data-more],[data-more-reactors],[data-follow],[data-play]");
  if (!t) return;
  if (t.dataset.set) { filters[scope()][t.dataset.set] = t.dataset.value; filters.reactors.limit = 60; render(true); }
  else if ("more" in t.dataset) fillGrid();
  else if ("moreReactors" in t.dataset) { filters.reactors.limit = (filters.reactors.limit || 60) + 60; render(true); }
  else if (t.dataset.follow) {
    const id = t.dataset.follow;
    following.has(id) ? following.delete(id) : following.add(id);
    store.set("following", [...following]);
    document.querySelectorAll(`[data-follow="${id}"]`).forEach((b) => { b.outerHTML = followBtn(id); });
  } else if (t.dataset.play) {
    t.parentElement.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${t.dataset.play}?autoplay=1&rel=0&playsinline=1" title="Original video" allow="autoplay; encrypted-media; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "f-song") { filters.discover.song = e.target.value; render(true); }
  if (e.target.id === "f-fresh") { filters.discover.fresh = e.target.checked; render(true); }
});
document.addEventListener("input", (e) => {
  if (e.target.id !== "f-rq") return;
  filters.reactors.q = e.target.value; filters.reactors.limit = 60;
  render(true);
  const box = document.getElementById("f-rq"); box.focus(); box.setSelectionRange(box.value.length, box.value.length);
});

// ---------------------------------------------------------------- search
const $q = document.getElementById("q"), $results = document.getElementById("results");
function search() {
  const q = $q.value.trim().toLowerCase();
  if (!q || !DB) return $results.classList.remove("open");
  const songs = DB.artists.flatMap((a) => a.songs.filter((s) => s.title.toLowerCase().includes(q)).map((s) => `<a href="#/song/${a.id}/${s.id}"><span>${esc(s.title)}</span><small>Song · ${esc(a.name)}</small></a>`));
  const arts = DB.artists.filter((a) => a.name.toLowerCase().includes(q)).map((a) => `<a href="#/artist/${a.id}"><span>${esc(a.name)}</span><small>Artist</small></a>`);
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
  for (const a of DB.artists) { IDX.artist[a.id] = a; for (const s of a.songs) IDX.song[a.id + "/" + s.id] = s; }
  const first = DB.videos || DB.feed;
  DB.videos = [];
  first.forEach(addVideo);
  if (!DB.feed) {                // the older single-file catalog: everything is already here, so derive the counts
    DB.feed = DB.videos; DB.total = DB.videos.length;
    for (const a of DB.artists) { a.n = DB.videos.filter((v) => v.a === a.id).length; loading[a.id] = Object.assign(Promise.resolve(), { done: true }); for (const s of a.songs) s.n = IDX.bySong[a.id + "/" + s.id]?.length || 0; }
    for (const [id, r] of Object.entries(DB.reactors)) { if (!IDX.byReactor[id]) { delete DB.reactors[id]; continue; } r.k = IDX.byReactor[id].length; r.a = [...new Set(IDX.byReactor[id].map((v) => v.a))]; }
  }
  window.addEventListener("hashchange", () => { $results.classList.remove("open"); render(); });
  render();
}).catch(() => { $view.innerHTML = `<div class="empty">The catalog did not load. Check your connection and reload the page.</div>`; });
