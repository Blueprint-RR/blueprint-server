// Blueprint admin panel.
// PREVIEW: there is no server yet, so everything in `api` below reads and writes sample data kept in this
// browser (localStorage). When the server exists, only `api` changes: each function becomes a fetch().

const STORE_KEY = "blueprint-admin-preview-v3";
const STEAM_BASE = 76561197960265728n;   // SteamID64 of account number 0
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;

function seed() {
  const now = Date.now();
  return {
    signedInAs: null,      // the panel login in use (the preview keeps the username only, never a password)
    whitelistOn: true,
    // Panel logins are their own thing: a username and password for this panel, nothing to do with Steam
    // or with Rec Room accounts.
    logins: [
      { username: "lunar", role: "Owner", createdAt: now - 9 * DAY, lastSignIn: now - 20 * MIN },
      { username: "faith", role: "Admin", createdAt: now - 8 * DAY, lastSignIn: now - 3 * DAY },
    ],
    // These Steam IDs are made up (they sit below the first real account number) so the sample rows
    // can't point at anyone's actual profile.
    whitelist: [
      { id: "76561190000000002", name: "lunar", addedBy: "lunar", addedAt: now - 9 * DAY, lastLogin: now - 14 * MIN, allowed: true },
      { id: "76561190000000003", name: "faith", addedBy: "lunar", addedAt: now - 9 * DAY, lastLogin: now - 31 * MIN, allowed: true },
      { id: "76561190000000004", name: "fedora", addedBy: "lunar", addedAt: now - 8 * DAY, lastLogin: now - 2 * DAY, allowed: true },
      { id: "76561190000000007", name: "old test account", addedBy: "lunar", addedAt: now - 6 * DAY, lastLogin: null, allowed: false },
    ],
    players: [
      { account: 1, name: "Coach", steamId: null, role: "Built in", level: 50, lastSeen: null, online: false },
      { account: 2, name: "lunar", steamId: "76561190000000002", role: "Developer", level: 23, lastSeen: now - 14 * MIN, online: true, room: "DormRoom" },
      { account: 3, name: "faith", steamId: "76561190000000003", role: "Moderator", level: 17, lastSeen: now - 31 * MIN, online: true, room: "RecCenter" },
      { account: 4, name: "fedora", steamId: "76561190000000004", role: "Player", level: 4, lastSeen: now - 2 * DAY, online: false },
    ],
    activity: [
      { at: now - 14 * MIN, kind: "login", who: "lunar", text: "logged in" },
      { at: now - 31 * MIN, kind: "login", who: "faith", text: "logged in" },
      { at: now - 3 * HOUR, kind: "denied", steamId: "76561190000000011", text: "was turned away: not on the whitelist" },
      { at: now - 26 * HOUR, kind: "admin", who: "lunar", text: "paused old test account" },
      { at: now - 2 * DAY, kind: "login", who: "fedora", text: "logged in" },
      { at: now - 2 * DAY - 2 * HOUR, kind: "denied", steamId: "76561190000000015", text: "was turned away: not on the whitelist" },
      { at: now - 8 * DAY, kind: "admin", who: "lunar", text: "added fedora to the whitelist" },
    ],
  };
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* private window or blocked storage: fall through to sample data */ }
  return seed();
}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* preview still works unsaved */ }
}

// ---------------------------------------------------------------- api (the part that becomes fetch calls)

const api = {
  me() {
    const login = state.logins.find((l) => l.username === state.signedInAs);
    return { name: state.signedInAs || "", role: login ? login.role : "Admin" };   // preview: an unknown name gets Admin
  },

  // What the signed-in login may do. The preview only hides things; the server is what really enforces this.
  can(what) { return ROLES[api.me().role].can.includes(what); },

  signIn(username) {
    state.signedInAs = username;
    const login = state.logins.find((l) => l.username === username);
    if (login) login.lastSignIn = Date.now();
    save();
  },

  signOut() { state.signedInAs = null; save(); },

  createLogin(username, role) {
    const login = { username, role, createdAt: Date.now(), lastSignIn: null };
    state.logins.push(login);
    log("admin", `created a panel login for ${username}`);
    save();
    return login;
  },

  removeLogin(username) {
    const index = state.logins.findIndex((l) => l.username === username);
    if (index < 0) return null;
    const [login] = state.logins.splice(index, 1);
    log("admin", `removed ${username}'s panel login`);
    save();
    return { login, index };
  },

  restoreLogin({ login, index }) { state.logins.splice(index, 0, login); save(); },

  addToWhitelist(id, name) {
    const entry = { id, name: name || "No name yet", addedBy: api.me().name, addedAt: Date.now(), lastLogin: null, allowed: true };
    state.whitelist.unshift(entry);
    ui.flash = id;
    log("admin", `added ${entry.name} to the whitelist`);
    save();
    return entry;
  },

  setAllowed(id, allowed) {
    const entry = state.whitelist.find((w) => w.id === id);
    if (!entry) return;
    entry.allowed = allowed;
    log("admin", `${allowed ? "allowed" : "paused"} ${entry.name}`);
    save();
  },

  rename(id, name) {
    const entry = state.whitelist.find((w) => w.id === id);
    if (!entry || !name || name === entry.name) return;
    log("admin", `renamed ${entry.name} to ${name}`);
    entry.name = name;
    save();
  },

  removeFromWhitelist(id) {
    const index = state.whitelist.findIndex((w) => w.id === id);
    if (index < 0) return null;
    const [entry] = state.whitelist.splice(index, 1);
    log("admin", `removed ${entry.name} from the whitelist`);
    save();
    return { entry, index };
  },

  restoreToWhitelist({ entry, index }) {
    state.whitelist.splice(index, 0, entry);
    log("admin", `put ${entry.name} back on the whitelist`);
    save();
  },

  setWhitelistOn(on) {
    state.whitelistOn = on;
    log("admin", `turned the whitelist ${on ? "on" : "off"}`);
    save();
  },

  setRole(account, role) {
    const player = state.players.find((p) => p.account === account);
    if (!player) return;
    player.role = role;
    log("admin", `made ${player.name} a ${role.toLowerCase()}`);
    save();
  },
};

function log(kind, text) {
  state.activity.unshift({ at: Date.now(), kind, who: api.me().name, text });
}

// Panel roles. There is one Owner (the person who runs Blueprint) and it can do everything; it is the only
// role that can create or remove panel logins, and nobody else can be given it from the panel.
const ROLES = {
  Owner: { does: "Everything, including creating and removing panel logins", can: ["whitelist", "players", "audit", "logins"] },
  Admin: { does: "The whitelist, player roles and the audit log", can: ["whitelist", "players", "audit"] },
  Moderator: { does: "The whitelist and the audit log", can: ["whitelist", "audit"] },
};
const GRANTABLE = ["Admin", "Moderator"];

// ---------------------------------------------------------------- helpers

const $app = document.getElementById("app");

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Accepts a SteamID64, a /profiles/ link, STEAM_0:X:Y or [U:1:N].
function parseSteamId(input) {
  const text = input.trim();
  let m = text.match(/^(7656119\d{10})$/) || text.match(/steamcommunity\.com\/profiles\/(7656119\d{10})/i);
  if (m) return { id: m[1] };
  m = text.match(/^STEAM_[0-5]:([01]):(\d{1,10})$/i);
  if (m) return { id: (STEAM_BASE + BigInt(m[2]) * 2n + BigInt(m[1])).toString() };
  m = text.match(/^\[?U:1:(\d{1,10})\]?$/i);
  if (m) return { id: (STEAM_BASE + BigInt(m[1])).toString() };
  if (/steamcommunity\.com\/id\//i.test(text)) {
    return { error: "Custom profile links (steamcommunity.com/id/...) can't be looked up yet. Paste the 17-digit Steam ID instead." };
  }
  return { error: "That isn't a Steam ID. Paste the 17-digit number that starts with 7656, or a steamcommunity.com/profiles/ link." };
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function ago(at) {
  if (!at) return "Never";
  const diff = at - Date.now(), abs = Math.abs(diff);
  if (abs < MIN) return "Just now";
  if (abs < HOUR) return relative.format(Math.round(diff / MIN), "minute");
  if (abs < DAY) return relative.format(Math.round(diff / HOUR), "hour");
  if (abs < 30 * DAY) return relative.format(Math.round(diff / DAY), "day");
  return new Date(at).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
}
const dayLabel = (at) => {
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(at).toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric" });
};
const clock = (at) => new Date(at).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" });

const initials = (name) => esc(name.trim().slice(0, 2).toLowerCase());
function avatar(name, online) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return `<span class="avatar a${hash % 4}${online ? " is-on" : ""}">${initials(name)}</span>`;
}
const rolePill = (role) => `<span class="pill ${role === "Owner" ? "owner" : role === "Admin" ? "admin" : ""}">${esc(role)}</span>`;

// The logo's waves: the same four blues, as thick parallel strokes.
const bandArt = `
  <svg class="band-art" viewBox="0 0 600 240" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
    <rect width="600" height="240" fill="#00ccff"/>
    <g fill="none" stroke-linecap="butt">
      <path d="M300 -230 C 460 -110, 590 20, 870 130" stroke="#00ffff" stroke-width="170"/>
      <path d="M40 30 C 200 150, 330 280, 610 390" stroke="#0099ff" stroke-width="330"/>
      <path d="M40 30 C 200 150, 330 280, 610 390" stroke="#0066ff" stroke-width="170"/>
    </g>
  </svg>`;

// The sign-in backdrop: the logo's bands in its order of blues, as two soft layers that cross each other.
// Both are blurred until the bands melt into one another, and they breathe: as one swells and brightens the
// other settles back. Only each layer's size and opacity animate, which keeps it cheap to draw.
// a deep navy sits between the blues so the waves keep a dark trough to rise out of
const WAVE_BLUES = ["#020733", "#0047d6", "#0099ff", "#00e0ff", "#0099ff", "#0047d6"];
const signinWaves = (() => {
  const line = [[-300, 40], [200, 400], [480, 60], [780, 380], [1080, 700], [1340, 600], [1800, 1000]];
  const at = (k) => line.map(([x, y]) => `${x + 80 * k} ${y - 190 * k}`);
  const bands = (shift) => {
    let out = "";
    for (let i = 0; i < 12; i++) {
      const p = at(i - 6), q = at(i - 5);
      out += `<path d="M${p[0]} C${p[1]} ${p[2]} ${p[3]} C${p[4]} ${p[5]} ${p[6]} L${q[6]} C${q[5]} ${q[4]} ${q[3]} C${q[2]} ${q[1]} ${q[0]} Z" fill="${WAVE_BLUES[(i + shift) % 6]}"/>`;
    }
    return out;
  };
  const layer = (cls, inner) => `<svg class="wave-layer ${cls}" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">${inner}</svg>`;
  return `
  <div class="signin-waves" aria-hidden="true">
    ${layer("wave-in", `<g>${bands(0)}</g>`)}
    ${layer("wave-out", `<g transform="translate(1440 0) scale(-1 1)">${bands(3)}</g>`)}
  </div>`;
})();

// The mark tiled faintly (the tile itself is defined once in index.html).
const markPattern = `<svg class="mark-pattern" aria-hidden="true"><rect width="100%" height="100%" fill="url(#mark-tile)"/></svg>`;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const afterMotion = (fn) => (reducedMotion.matches ? fn() : setTimeout(fn, 170));

let toastTimer = null;
function toast(message, undo) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  const el = document.createElement("div");
  el.className = "toast";
  el.setAttribute("role", "status");
  el.innerHTML = `<span>${esc(message)}</span>${undo ? '<button class="link" type="button">Undo</button>' : ""}`;
  if (undo) el.querySelector("button").addEventListener("click", () => { undo(); el.remove(); render(); });
  document.body.append(el);
  toastTimer = setTimeout(() => el.remove(), undo ? 7000 : 3500);
}

// ---------------------------------------------------------------- pages

const ui = { search: "", filter: "all", formError: "", draftId: "", draftName: "", renaming: null, signInError: "", loginError: "", flash: null };

const pages = {
  overview: { title: "Overview", render: overviewPage },
  whitelist: { title: "Whitelist", render: whitelistPage, count: () => state.whitelist.length },
  players: { title: "Players", render: playersPage, count: () => state.players.length },
  audit: { title: "Audit log", render: auditPage },
  logins: { title: "Panel logins", render: loginsPage, count: () => state.logins.length },
};

function currentPage() {
  const key = location.hash.replace(/^#\/?/, "");
  return pages[key] ? key : "whitelist";
}

function shell(pageKey, body, entering) {
  const me = api.me();
  const nav = Object.entries(pages).map(([key, page]) => `
    <a href="#/${key}" ${key === pageKey ? 'aria-current="page"' : ""}>
      <span>${page.title}</span>${page.count ? `<span class="count">${page.count()}</span>` : ""}
    </a>`).join("");
  return `
    <div class="shell ${entering ? "is-entering" : ""}">
      <aside class="sidebar">
        <a class="brand" href="#/overview">
          <svg viewBox="0 0 889 599" aria-hidden="true"><use href="#blueprint-mark"/></svg>
          <span><span class="brand-name">Blueprint</span><span class="brand-sub">Admin panel</span></span>
        </a>
        <nav class="nav" aria-label="Sections">${nav}</nav>
        <div class="sidebar-foot">
          <p class="preview-note">Preview. The people and numbers are samples, and changes are only saved in this browser.</p>
          <div class="me">
            ${avatar(me.name)}
            <span><span class="me-name">${esc(me.name)}</span><br><span class="me-role">${esc(me.role)}</span></span>
            <button class="link" type="button" data-action="sign-out">Sign out</button>
          </div>
        </div>
      </aside>
      <main class="main">${body}</main>
    </div>`;
}

function signInPage() {
  return `
    <div class="signin ${shownPage !== "sign-in" ? "is-entering" : ""}">
      ${signinWaves}
      <div class="signin-card">
        <div class="pattern-wrap">${markPattern}</div>
        <div class="signin-mark">
          <svg viewBox="0 0 889 599" role="img" aria-label="Blueprint"><use href="#blueprint-mark"/></svg>
        </div>
        <h1>Blueprint admin</h1>
        <p>Sign in with your panel login. It's separate from your Rec Room account.</p>
        <form class="signin-form" data-form="sign-in" novalidate>
          <div class="field">
            <label for="username">Username</label>
            <input class="input" id="username" name="username" autocomplete="username" spellcheck="false" autocapitalize="none" ${ui.signInError ? 'aria-invalid="true" aria-describedby="signin-msg"' : ""}>
          </div>
          <div class="field">
            <label for="password">Password</label>
            <input class="input" id="password" name="password" type="password" autocomplete="current-password">
          </div>
          <p class="form-msg" id="signin-msg" role="alert">${esc(ui.signInError)}</p>
          <button class="btn btn-primary" type="submit">Sign in</button>
        </form>
        <p class="fine">Preview: any password works until the server is built. Sign in as lunar to see the owner's view.</p>
      </div>
    </div>`;
}

function overviewPage() {
  const online = state.players.filter((p) => p.online);
  const allowed = state.whitelist.filter((w) => w.allowed).length;
  const rooms = [...new Set(online.map((p) => p.room))];
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Blueprint is running</h1>
      <p class="lede">Rec Room build 20230616, the June 16 2023 client.</p>
      <dl class="facts">
        <div><dt>Online now</dt><dd>${online.length} of ${state.players.length - 1} players</dd></div>
        <div><dt>Rooms open</dt><dd>${rooms.length}</dd></div>
        <div><dt>Whitelist</dt><dd>${state.whitelistOn ? `${allowed} allowed` : "Off"}</dd></div>
      </dl>
    </header>

    <div class="two-col section">
      <section>
        <div class="section-head"><h2>Online now</h2><a class="link" href="#/players">All players</a></div>
        ${online.length ? `<ul class="log panel">${online.map((p) => `
          <li>
            <span class="person">${avatar(p.name, true)}<span class="person-name">${esc(p.name)}</span></span>
            <span class="secondary" style="color:var(--muted)">${esc(p.room)}</span><span></span>
          </li>`).join("")}</ul>`
        : `<div class="empty"><strong>Nobody's on right now</strong>People show up here the moment they log in.</div>`}
      </section>
      <section>
        <div class="section-head"><h2>Latest in the audit log</h2><a class="link" href="#/audit">Open audit log</a></div>
        <ul class="log panel">${state.activity.slice(0, 5).map(activityRow).join("")}</ul>
      </section>
    </div>`;
}

function whitelistPage() {
  const query = ui.search.trim().toLowerCase();
  const rows = state.whitelist.filter((w) => !query || w.name.toLowerCase().includes(query) || w.id.includes(query));
  const denied = state.activity.filter((a) => a.kind === "denied" && !state.whitelist.some((w) => w.id === a.steamId));
  const uniqueDenied = denied.filter((a, i) => denied.findIndex((b) => b.steamId === a.steamId) === i);

  const table = rows.length ? `
    <div class="panel"><table class="table">
      <thead><tr><th>Person</th><th>Steam ID</th><th>Added</th><th>Last login</th><th>Access</th><th><span class="visually-hidden">Remove</span></th></tr></thead>
      <tbody>${rows.map((w) => `
        <tr class="${w.allowed ? "" : "is-paused"} ${ui.flash === w.id ? "is-new" : ""}">
          <td>${ui.renaming === w.id ? `
            <form class="rename" data-form="rename" data-id="${w.id}">
              <input class="input" name="name" maxlength="32" autocomplete="off" aria-label="Name for ${w.id}" value="${esc(w.name)}">
              <button class="btn btn-quiet" type="submit">Save</button>
            </form>` : `
            <span class="person">${avatar(w.name)}<span class="person-name">${esc(w.name)}</span>
              <button class="link rename-link" type="button" data-action="rename" data-id="${w.id}">Rename</button></span>`}</td>
          <td data-label="Steam ID"><span class="steamid">${w.id}</span><button class="link copy" type="button" data-action="copy" data-id="${w.id}">Copy</button></td>
          <td data-label="Added">${ago(w.addedAt)}<span class="secondary">by ${esc(w.addedBy)}</span></td>
          <td data-label="Last login">${ago(w.lastLogin)}</td>
          <td data-label="Access"><span class="state">
            <button class="switch" type="button" role="switch" aria-checked="${w.allowed}" aria-label="Let ${esc(w.name)} log in" data-action="toggle" data-id="${w.id}"></button>
            <span class="pill ${w.allowed ? "ok" : ""}">${w.allowed ? "Allowed" : "Paused"}</span></span></td>
          <td><button class="btn btn-danger" type="button" data-action="remove" data-id="${w.id}">Remove</button></td>
        </tr>`).join("")}</tbody>
    </table></div>`
    : state.whitelist.length
      ? `<div class="empty"><strong>No match for "${esc(ui.search)}"</strong>Search looks at names and Steam IDs.</div>`
      : `<div class="empty"><strong>Nobody's on the whitelist yet</strong>Add your own Steam ID first so you don't lock yourself out.</div>`;

  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Whitelist</h1>
      <p class="lede">${state.whitelistOn
        ? "Only the Steam accounts on this list can log in to Blueprint."
        : "The whitelist is off, so anyone with the Blueprint patch can log in."}</p>
      <form class="add-form" data-form="add" novalidate>
        <div class="field">
          <label for="steam">Steam ID or profile link</label>
          <input class="input" id="steam" name="steam" autocomplete="off" spellcheck="false" placeholder="7656119..." value="${esc(ui.draftId)}" ${ui.formError ? 'aria-invalid="true" aria-describedby="add-msg"' : ""}>
        </div>
        <div class="field">
          <label for="nick">Name, so you know who it is</label>
          <input class="input" id="nick" name="nick" autocomplete="off" maxlength="32" placeholder="Optional" value="${esc(ui.draftName)}">
        </div>
        <button class="btn btn-primary" type="submit">Add to whitelist</button>
        <p class="form-msg" id="add-msg" role="alert">${esc(ui.formError)}</p>
      </form>
      <div class="switch-row">
        <button class="switch" type="button" role="switch" aria-checked="${state.whitelistOn}" aria-labelledby="wl-label" data-action="whitelist-on"></button>
        <span id="wl-label">${state.whitelistOn ? "Whitelist is on" : "Whitelist is off"}</span>
      </div>
    </header>

    <section class="section">
      <div class="section-head">
        <div><h2>${state.whitelist.length} ${state.whitelist.length === 1 ? "person" : "people"}</h2>
          <p>Pause someone to keep them on the list without letting them in.</p></div>
        <input class="input" type="search" placeholder="Search names or IDs" aria-label="Search the whitelist" value="${esc(ui.search)}" data-input="search">
      </div>
      ${table}
    </section>

    ${uniqueDenied.length ? `
    <section class="section">
      <div class="section-head"><div><h2>Turned away</h2><p>Steam accounts that tried to log in and aren't on the list.</p></div></div>
      <ul class="log panel">${uniqueDenied.map((a) => `
        <li>
          <span><span class="dot denied"></span><span class="steamid">${a.steamId}</span></span>
          <time>${ago(a.at)}</time>
          <button class="btn btn-quiet" type="button" data-action="allow-denied" data-id="${a.steamId}">Add to whitelist</button>
        </li>`).join("")}</ul>
    </section>` : ""}`;
}

function playersPage() {
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Players</h1>
      <p class="lede">Everyone with a Blueprint account, and the role they have in game.${api.can("players") ? "" : " Your login can look but not change roles."}</p>
    </header>
    <section class="section">
      <div class="panel"><table class="table">
        <thead><tr><th>Player</th><th>Steam ID</th><th>Level</th><th>Last seen</th><th>Role</th></tr></thead>
        <tbody>${state.players.map((p) => `
          <tr>
            <td><span class="person">${avatar(p.name, p.online)}
              <span><span class="person-name">${esc(p.name)}</span><span class="secondary">Account ${p.account}</span></span></span></td>
            <td data-label="Steam ID">${p.steamId ? `<span class="steamid">${p.steamId}</span>` : `<span class="secondary">None</span>`}</td>
            <td data-label="Level">${p.level}</td>
            <td data-label="Last seen">${p.online ? `<span class="dot on"></span>In ${esc(p.room)}` : ago(p.lastSeen)}</td>
            <td data-label="Role">${p.steamId ? `
              <select class="select" aria-label="Role for ${esc(p.name)}" data-input="role" data-account="${p.account}" ${api.can("players") ? "" : "disabled"}>
                ${["Developer", "Moderator", "Player"].map((r) => `<option ${r === p.role ? "selected" : ""}>${r}</option>`).join("")}
              </select>` : `<span class="secondary">${esc(p.role)}</span>`}</td>
          </tr>`).join("")}</tbody>
      </table></div>
    </section>`;
}

function loginsPage() {
  const me = api.me(), owner = api.can("logins");
  const form = owner ? `
      <form class="add-form" data-form="login" novalidate>
        <div class="field">
          <label for="new-user">Username</label>
          <input class="input" id="new-user" name="username" autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="24" ${ui.loginError ? 'aria-invalid="true" aria-describedby="login-msg"' : ""}>
        </div>
        <div class="field">
          <label for="new-role">Role</label>
          <select class="select select-tall" id="new-role" name="role">${GRANTABLE.map((r) => `<option>${r}</option>`).join("")}</select>
        </div>
        <button class="btn btn-primary" type="submit">Create login</button>
        <p class="form-msg" id="login-msg" role="alert">${esc(ui.loginError)}</p>
      </form>` : `
      <p class="band-note">Only the owner can create or remove panel logins. You're signed in as ${esc(me.role === "Admin" ? "an admin" : "a moderator")}.</p>`;
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Panel logins</h1>
      <p class="lede">Who can sign in to this panel, and what each of them is allowed to do.</p>
      ${form}
    </header>
    <section class="section">
      <div class="panel"><table class="table">
        <thead><tr><th>Login</th><th>Role</th><th>Created</th><th>Last signed in</th><th><span class="visually-hidden">Remove</span></th></tr></thead>
        <tbody>${state.logins.map((l) => `
          <tr>
            <td><span class="person">${avatar(l.username)}<span class="person-name">${esc(l.username)}</span>
              ${l.username === me.name ? '<span class="secondary">This is you</span>' : ""}</span></td>
            <td data-label="Role">${rolePill(l.role)}</td>
            <td data-label="Created">${ago(l.createdAt)}</td>
            <td data-label="Last signed in">${ago(l.lastSignIn)}</td>
            <td>${owner && l.role !== "Owner" ? `<button class="btn btn-danger" type="button" data-action="remove-login" data-id="${esc(l.username)}">Remove</button>` : ""}</td>
          </tr>`).join("")}</tbody>
      </table></div>
    </section>
    <section class="section">
      <div class="section-head"><div><h2>What each role can do</h2></div></div>
      <dl class="roles">${Object.entries(ROLES).map(([name, role]) => `
        <div><dt>${name}</dt><dd>${role.does}${name === "Owner" ? ". There is one owner, and the role can't be handed out from here." : "."}</dd></div>`).join("")}
      </dl>
    </section>`;
}

function activityRow(a) {
  const who = a.who ? `<strong>${esc(a.who)}</strong>` : `<span class="steamid">${a.steamId}</span>`;
  const dot = a.kind === "login" ? "on" : a.kind === "denied" ? "denied" : "admin";
  return `<li><span><span class="dot ${dot}"></span>${who} ${esc(a.text)}</span><time>${ago(a.at)}</time><span></span></li>`;
}

function auditPage() {
  const filters = [["all", "Everything"], ["login", "Logins"], ["denied", "Turned away"], ["admin", "Admin changes"]];
  const rows = state.activity.filter((a) => ui.filter === "all" || a.kind === ui.filter);
  let lastDay = "", list = "";
  for (const a of rows) {
    const day = dayLabel(a.at);
    if (day !== lastDay) { list += `${lastDay ? "</ul>" : ""}<h3 class="log-day">${day}</h3><ul class="log panel">`; lastDay = day; }
    const who = a.who ? `<strong>${esc(a.who)}</strong>` : `<span class="steamid">${a.steamId}</span>`;
    const dot = a.kind === "login" ? "on" : a.kind === "denied" ? "denied" : "admin";
    const canAllow = a.kind === "denied" && !state.whitelist.some((w) => w.id === a.steamId);
    list += `<li><span><span class="dot ${dot}"></span>${who} ${esc(a.text)}</span><time>${clock(a.at)}</time>
      ${canAllow ? `<button class="btn btn-quiet" type="button" data-action="allow-denied" data-id="${a.steamId}">Add to whitelist</button>` : "<span></span>"}</li>`;
  }
  if (lastDay) list += "</ul>";
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Audit log</h1>
      <p class="lede">Every login, everyone who was turned away, and every change made from this panel.</p>
    </header>
    <section class="section">
      <div class="chips" role="group" aria-label="Show">
        ${filters.map(([key, label]) => `<button class="chip" type="button" aria-pressed="${ui.filter === key}" data-action="filter" data-id="${key}">${label}</button>`).join("")}
      </div>
      ${rows.length ? list : `<div class="empty" style="margin-top:18px"><strong>Nothing here yet</strong>Try a different filter.</div>`}
    </section>`;
}

// ---------------------------------------------------------------- render and events

let shownPage = null;   // what the last render showed, so entrances play on a real page change only

function render(focusSelector) {
  // Slow ambient motion (the waves, the sign-in tiles) restarts whenever the page is redrawn; a negative delay
  // equal to the time so far drops each one back where it was.
  document.documentElement.style.setProperty("--phase", `-${(performance.now() / 1000).toFixed(2)}s`);
  if (!state.signedInAs) {
    $app.innerHTML = signInPage();
    shownPage = "sign-in";
    document.title = "Sign in | Blueprint admin";
    document.querySelector(focusSelector || "#username")?.focus();
    return;
  }
  const key = currentPage();
  $app.innerHTML = shell(key, pages[key].render(), key !== shownPage);
  shownPage = key;
  ui.flash = null;
  document.title = `${pages[key].title} | Blueprint admin`;
  if (focusSelector) {
    const el = document.querySelector(focusSelector);
    if (el) { el.focus(); if (el.setSelectionRange && el.type !== "search") el.setSelectionRange(el.value.length, el.value.length); else if (el.type === "search") { const v = el.value; el.value = ""; el.value = v; } }
  }
}

function submitAdd(form) {
  ui.draftId = form.steam.value; ui.draftName = form.nick.value.trim();
  if (!ui.draftId.trim()) { ui.formError = "Paste a Steam ID first."; return render("#steam"); }
  const parsed = parseSteamId(ui.draftId);
  if (parsed.error) { ui.formError = parsed.error; return render("#steam"); }
  const existing = state.whitelist.find((w) => w.id === parsed.id);
  if (existing) { ui.formError = `That Steam ID is already on the whitelist as ${existing.name}.`; return render("#steam"); }
  const entry = api.addToWhitelist(parsed.id, ui.draftName);
  ui.formError = ""; ui.draftId = ""; ui.draftName = ""; ui.search = "";
  render("#steam");
  toast(`Added ${entry.name} to the whitelist`);
}

document.addEventListener("submit", (event) => {
  if (event.target.dataset.form === "add") { event.preventDefault(); submitAdd(event.target); }
  if (event.target.dataset.form === "sign-in") {
    event.preventDefault();
    const username = event.target.username.value.trim();
    // The password is never read or kept by the preview; the real check happens on the server.
    if (!username) { ui.signInError = "Type your username."; return render("#username"); }
    if (!event.target.password.value) { ui.signInError = "Type your password."; render(); document.querySelector("#username").value = username; return document.querySelector("#password").focus(); }
    ui.signInError = "";
    api.signIn(username);
    return render();
  }
  if (event.target.dataset.form === "login") {
    event.preventDefault();
    const username = event.target.username.value.trim();
    if (!api.can("logins")) { ui.loginError = "Only the owner can create panel logins."; return render(); }
    const role = GRANTABLE.includes(event.target.role.value) ? event.target.role.value : "Admin";
    if (!/^[a-z0-9_.-]{3,24}$/i.test(username)) { ui.loginError = "Usernames are 3 to 24 letters, numbers, dots, dashes or underscores."; return render("#new-user"); }
    if (state.logins.some((l) => l.username.toLowerCase() === username.toLowerCase())) { ui.loginError = `There's already a login called ${username}.`; return render("#new-user"); }
    ui.loginError = "";
    api.createLogin(username, role);
    render("#new-user");
    return toast(`Created a login for ${username}. The server will show their one-time password here.`);
  }
  if (event.target.dataset.form === "rename") {
    event.preventDefault();
    const id = event.target.dataset.id;
    api.rename(id, event.target.name.value.trim());
    ui.renaming = null;
    render(`[data-action="rename"][data-id="${id}"]`);
  }
});

document.addEventListener("click", (event) => {
  const el = event.target.closest("[data-action]");
  if (!el) return;
  const { action, id } = el.dataset;

  if (action === "sign-out") { api.signOut(); return render(); }
  if (action === "remove-login") {
    if (!api.can("logins")) return toast("Only the owner can remove panel logins.");
    const removed = api.removeLogin(id);
    render();
    return toast(`Removed ${id}'s login`, () => api.restoreLogin(removed));
  }

  if (action === "rename") { ui.renaming = id; return render(".rename .input"); }

  if (action === "toggle") {
    const entry = state.whitelist.find((w) => w.id === id);
    api.setAllowed(id, !entry.allowed);
    el.setAttribute("aria-checked", String(entry.allowed));   // let the switch slide, then redraw
    return afterMotion(() => {
      render(`[data-action="toggle"][data-id="${id}"]`);
      toast(entry.allowed ? `${entry.name} can log in again` : `Paused ${entry.name}`);
    });
  }
  if (action === "remove") {
    const removed = api.removeFromWhitelist(id);
    render();
    return toast(`Removed ${removed.entry.name} from the whitelist`, () => api.restoreToWhitelist(removed));
  }
  if (action === "whitelist-on") {
    api.setWhitelistOn(!state.whitelistOn);
    el.setAttribute("aria-checked", String(state.whitelistOn));
    return afterMotion(() => {
      render('[data-action="whitelist-on"]');
      toast(state.whitelistOn ? "Whitelist is on" : "Whitelist is off: anyone with the patch can log in");
    });
  }
  if (action === "allow-denied") {
    const entry = api.addToWhitelist(id, "");
    location.hash = "#/whitelist";
    ui.renaming = entry.id;
    render(".rename .input");
    return toast("Added to the whitelist. Give them a name so you know who it is.");
  }
  if (action === "copy") {
    const done = () => toast("Steam ID copied");
    if (navigator.clipboard) navigator.clipboard.writeText(id).then(done, () => toast("Couldn't copy. Select the ID and copy it by hand."));
    else toast("Couldn't copy. Select the ID and copy it by hand.");
    return;
  }
  if (action === "filter") { ui.filter = id; return render(`[data-action="filter"][data-id="${id}"]`); }
});

document.addEventListener("input", (event) => {
  const el = event.target;
  if (el.dataset.input === "search") { ui.search = el.value; render('[data-input="search"]'); }
  if (el.id === "steam") { ui.draftId = el.value; }
  if (el.id === "nick") { ui.draftName = el.value; }
});

document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.input === "role") {
    api.setRole(Number(el.dataset.account), el.value);
    render();
    toast("Role changed");
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && ui.renaming) { const id = ui.renaming; ui.renaming = null; render(`[data-action="rename"][data-id="${id}"]`); }
});

window.addEventListener("hashchange", () => { ui.formError = ""; ui.loginError = ""; render(ui.renaming ? ".rename .input" : undefined); });

render();
