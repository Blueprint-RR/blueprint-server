// Blueprint admin panel.
// A static page: everything it shows comes from the server's /admin/api, and every change goes
// through it. The server decides what each login may do; this page only hides what it would refuse.

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// What the server last told us (see GET /admin/api/state). Null until signed in.
let state = null;
// "setup" (no owner login exists yet), "sign-in", "password" (a one-time password must be replaced) or "app".
let screen = "loading";

const t = (iso) => (iso ? Date.parse(iso) : null);

// ---------------------------------------------------------------- talking to the server

async function call(method, path, body) {
  let res;
  try {
    res = await fetch("api" + path, {
      method,
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-blueprint-panel": "1" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw new Error("Can't reach the Blueprint server. Is it still running?");
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== "/session" && screen === "app") {
    // the session ended (expired, or the login was removed)
    state = null;
    screen = "sign-in";
    render();
    throw new Error("You've been signed out. Sign in again.");
  }
  if (!res.ok) throw new Error(data?.error || `The server answered ${res.status}.`);
  return data;
}

async function refresh() {
  state = await call("GET", "/state");
  screen = state.me.mustChange ? "password" : "app";
}

const can = (what) => !!state && state.me.can.includes(what);

// Panel roles, for the explanation on the logins page. The server's list is the one that counts.
const ROLES = {
  Owner: "Everything, including creating, resetting and removing panel logins. There is one owner, and the role can't be handed out from here.",
  Admin: "The whitelist, players (roles and bans), the audit log and the server page.",
  Moderator: "The whitelist and the audit log.",
};
const ROLE_NAMES = { Owner: "Owner", CoOwner: "Co-owner", Admin: "Admin", CommunityTeam: "Community Team", Moderator: "Moderator" };
// The roles the signed-in login may hand out: only an owner makes owners.
const grantableRoles = () => (state.me.role === "Owner" ? ["Owner", "CoOwner", "Admin", "CommunityTeam", "Moderator"] : state.me.role === "CoOwner" ? ["CoOwner", "Admin", "CommunityTeam", "Moderator"] : ["Admin", "CommunityTeam", "Moderator"]);
// The gift box a panel gift comes in: the game draws the box from its context. A plain context-0 box
// can show "cannot display", so the store's gift box is the default.
const GIFT_BOXES = [
  [500, "Store gift box (A)"], [501, "Store gift box (B)"], [502, "Store gift box (C)"], [503, "Store gift box (D)"],
  [1300, "Friendotron gift"], [50, "Game reward"],
  [8000, "Dodgeball reward"], [5000, "Charades reward"], [6000, "Soccer reward"], [7000, "Paddleball reward"], [9000, "Laser Tag reward"],
  [3000, "Disc Golf (Propulsion) reward"], [3001, "Disc Golf (Lake) reward"],
  [2000, "Paintball (Clearcut) reward"], [2001, "Paintball (Homestead) reward"], [2002, "Paintball (Quarry) reward"], [2003, "Paintball (River) reward"], [2004, "Paintball (Dam) reward"],
  [4003, "Goblin quest: S rank"], [4000, "Goblin quest: A rank"], [4001, "Goblin quest: B rank"], [4002, "Goblin quest: C rank"],
  [4013, "Crimson Cauldron: S rank"], [4010, "Crimson Cauldron: A rank"], [4011, "Crimson Cauldron: B rank"], [4012, "Crimson Cauldron: C rank"],
  [4104, "Lost Skulls: X rank"], [4103, "Lost Skulls: S rank"], [4100, "Lost Skulls: A rank"], [4101, "Lost Skulls: B rank"], [4102, "Lost Skulls: C rank"],
  [4503, "Jumbotron: S rank"], [4500, "Jumbotron: A rank"], [4501, "Jumbotron: B rank"], [4502, "Jumbotron: C rank"],
  [0, "Plain (may show \"cannot display\")"],
];   // only an owner sees this list
const GAME_ROLES = ["Developer", "Moderator", "Player"];

// ---------------------------------------------------------------- helpers

const $app = document.getElementById("app");

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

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
/**
 * The player form's unsaved edits (fields and switches), put back after the page is drawn again: a picture is saved
 * on its own at once, and redrawing the page for it threw away what hadn't been saved yet (a Devlocker switch, say).
 * Returns the function that puts them back.
 */
function keepUnsaved(inside) {
  const form = inside.closest("form") ?? document.querySelector("main form");
  if (!form) return () => {};
  const fields = [...form.querySelectorAll("input[name], textarea[name], select[name]")].filter((f) => f.type !== "file")
    .map((f) => [f.name, f.type === "checkbox" || f.type === "radio" ? f.checked : f.value, f.type]);
  const switches = [...form.querySelectorAll('[role="switch"][data-action]')].map((b) => [b.dataset.action, b.getAttribute("aria-checked")]);
  const formKind = form.dataset.form;
  return () => {
    const again = (formKind && document.querySelector(`form[data-form="${formKind}"]`)) || document.querySelector("main form");
    if (!again) return;
    for (const [name, value, type] of fields) {
      const f = again.querySelector(`[name="${CSS.escape(name)}"]`);
      if (!f) continue;
      if (type === "checkbox" || type === "radio") f.checked = value; else f.value = value;
    }
    for (const [action, checked] of switches) again.querySelector(`[role="switch"][data-action="${CSS.escape(action)}"]`)?.setAttribute("aria-checked", checked);
  };
}

/** A player's square: their profile picture (or a room's picture), over their initials should it not load. */
function avatar(name, online, image) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const picture = image ? `<img src="../svc/img/${encodeURIComponent(image)}" alt="" loading="lazy" decoding="async">` : "";
  return `<span class="avatar a${hash % 4}${online ? " is-on" : ""}${image ? " has-picture" : ""}">${initials(name)}${picture}</span>`;
}
/** A panel login's picture: the game account with the same username, if there is one. */
const pictureOf = (username) => state?.players?.find((pl) => pl.username.toLowerCase() === String(username).toLowerCase())?.profileImage;
// the room page's photo picker stays open across redraws once it's opened
document.addEventListener("toggle", (event) => { if (event.target.matches?.('[data-action-toggle="room-photos"]')) ui.roomPhotosOpen = event.target.open; if (event.target.matches?.('[data-action-toggle="room-import-open"]')) ui.roomImportOpen = event.target.open; if (event.target.matches?.('[data-action-toggle="scene-extras"]')) ui.skinExtrasOpen = event.target.open; if (event.target.matches?.('[data-action-toggle="skin-normal-open"]')) { ui.skinNormalOpen = event.target.open; if (event.target.open) normalPreview(); } if (event.target.matches?.('[data-action-toggle="skin-advanced-open"]')) ui.skinAdvancedOpen = event.target.open; }, true);
// a picture that won't load leaves the initials showing
document.addEventListener("error", (event) => { if (event.target.matches?.(".avatar img")) { event.target.parentElement?.classList.remove("has-picture"); event.target.remove(); } }, true);
const rolePill = (role) => `<span class="pill ${role === "Owner" || role === "CoOwner" ? "owner" : role === "Admin" ? "admin" : ""}">${esc(ROLE_NAMES[role] ?? role)}</span>`;

// The logo's waves: the same four blues, as thick parallel strokes.
const bandArt = `
  <svg class="band-art" viewBox="0 0 600 240" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
    <rect width="600" height="240" style="fill: color-mix(in srgb, var(--azure) 85%, #000)"/>
    <g fill="none" stroke-linecap="butt">
      <path d="M300 -230 C 460 -110, 590 20, 870 130" style="stroke: var(--sky)" stroke-width="170"/>
      <path d="M40 30 C 200 150, 330 280, 610 390" style="stroke: color-mix(in srgb, var(--cobalt) 80%, #000)" stroke-width="330"/>
      <path d="M40 30 C 200 150, 330 280, 610 390" style="stroke: color-mix(in srgb, var(--cobalt) 62%, #000)" stroke-width="170"/>
    </g>
  </svg>`;

// The sign-in backdrop: the logo's bands in its order of blues, as two soft layers that cross each other.
// Both are blurred until the bands melt into one another, and they breathe: as one swells and brightens the
// other settles back. Only each layer's size and opacity animate, which keeps it cheap to draw.
// the lowest band is a deep blue, not a near-black: a black trough read as a stripe cutting across the page
const WAVE_BLUES = ["color-mix(in srgb, var(--cobalt) 55%, #000)", "var(--cobalt)", "var(--azure)", "var(--sky)", "var(--azure)", "var(--cobalt)"]; // the theme's
const signinWaves = (() => {
  const line = [[-300, 40], [200, 400], [480, 60], [780, 380], [1080, 700], [1340, 600], [1800, 1000]];
  const at = (k) => line.map(([x, y]) => `${x + 80 * k} ${y - 190 * k}`);
  const bands = (shift) => {
    let out = "";
    for (let i = 0; i < 12; i++) {
      const p = at(i - 6), q = at(i - 5);
      out += `<path d="M${p[0]} C${p[1]} ${p[2]} ${p[3]} C${p[4]} ${p[5]} ${p[6]} L${q[6]} C${q[5]} ${q[4]} ${q[3]} C${q[2]} ${q[1]} ${q[0]} Z" style="fill: ${WAVE_BLUES[(i + shift) % 6]}"/>`;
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

// Clicking the Blueprint logo in the corner: it pops, a shockwave rolls out from it, and logos rain down.
// The logos are simulated rather than played back: each one accelerates under gravity, bounces off the bottom
// of the window a couple of times (squashing as it lands), comes to rest and fades. Every click adds its own
// burst to the same layer, so clicking again piles a second rain on top of the first. The layer lives on
// <body>, so redrawing the page doesn't cut anything short.
const rain = { layer: null, drops: [], frame: 0, last: 0 };
const GRAVITY = 1900;        // px per second, per second
const MAX_DROPS = 288;       // six bursts' worth; older logos make way after that

function logoRain(from) {
  if (reducedMotion.matches) return;
  if (!rain.layer) {
    rain.layer = document.createElement("div");
    rain.layer.className = "logo-rain";
    rain.layer.setAttribute("aria-hidden", "true");
    document.body.append(rain.layer);
  }
  const box = from.getBoundingClientRect();
  const rand = (min, max) => min + Math.random() * (max - min);

  // the flash and rings for this click
  const burst = document.createElement("div");
  burst.className = "logo-burst";
  burst.style.setProperty("--cx", `${box.left + box.width / 2}px`);
  burst.style.setProperty("--cy", `${box.top + box.height / 2}px`);
  burst.innerHTML = `<div class="logo-flash"></div><div class="logo-ring"></div><div class="logo-ring late"></div>`;
  rain.layer.append(burst);
  setTimeout(() => burst.remove(), 1700);

  const now = performance.now();
  for (let i = 0; i < 48; i++) {
    const size = rand(22, 70);
    rain.layer.insertAdjacentHTML("beforeend", `<svg class="logo-drop" viewBox="0 0 889 599" width="${size.toFixed(0)}" height="${(size * 0.674).toFixed(0)}"><use href="#blueprint-mark"/></svg>`);
    rain.drops.push({
      el: rain.layer.lastElementChild,
      size, half: size * 0.337,
      x: rand(0, innerWidth), y: -size - rand(0, 260),
      vx: rand(-70, 70), vy: rand(0, 260),
      rot: rand(0, 360), spin: rand(-260, 260),
      bounce: rand(0.34, 0.52), bounces: 0, squash: 0,
      alpha: size > 48 ? rand(0.75, 1) : rand(0.4, 0.75),
      born: now + rand(0, 1400), restedAt: 0,
    });
  }
  while (rain.drops.length > MAX_DROPS) rain.drops.shift().el.remove();
  if (!rain.frame) { rain.last = now; rain.frame = requestAnimationFrame(rainStep); }

  // the logo itself: restart its pop even if it was clicked a moment ago
  const mark = from.querySelector("svg");
  mark.classList.remove("is-popping");
  void mark.getBoundingClientRect();
  mark.classList.add("is-popping");
}

function rainStep(now) {
  const dt = Math.min(0.034, (now - rain.last) / 1000);   // a long pause (hidden tab) mustn't fling them
  rain.last = now;
  for (let i = rain.drops.length - 1; i >= 0; i--) {
    const d = rain.drops[i];
    if (now < d.born) continue;
    if (!d.restedAt) {
      d.vy += GRAVITY * dt;
      d.x += d.vx * dt; d.y += d.vy * dt; d.rot += d.spin * dt;
      const ground = innerHeight - d.half - 3;
      if (d.y > ground && d.vy > 0) {
        d.squash = Math.min(1, d.vy / 1400);          // harder landings squash more
        d.y = ground;
        d.vy = -d.vy * d.bounce;
        d.vx *= 0.72;
        d.spin = d.spin * 0.45 + d.vx * 1.2;          // it rolls the way it's sliding
        if (++d.bounces >= 3 || -d.vy < 190) { d.vy = 0; d.restedAt = now; }
      }
    } else {
      d.x += d.vx * dt; d.vx *= 1 - Math.min(1, 4 * dt);
      d.rot += d.spin * dt; d.spin *= 1 - Math.min(1, 5 * dt);
    }
    d.squash *= 1 - Math.min(1, 9 * dt);
    let alpha = d.alpha * Math.min(1, (now - d.born) / 150);
    if (d.restedAt) {
      const gone = (now - d.restedAt - 250) / 650;    // sits for a moment, then fades
      if (gone >= 1) { d.el.remove(); rain.drops.splice(i, 1); continue; }
      if (gone > 0) alpha *= 1 - gone;
    }
    d.el.style.opacity = alpha.toFixed(3);
    d.el.style.transform = `translate3d(${(d.x - d.size / 2).toFixed(1)}px, ${(d.y - d.half + d.squash * d.half * 0.5).toFixed(1)}px, 0) rotate(${d.rot.toFixed(1)}deg) scale(${(1 + d.squash * 0.28).toFixed(3)}, ${(1 - d.squash * 0.34).toFixed(3)})`;
  }
  if (rain.drops.length) { rain.frame = requestAnimationFrame(rainStep); return; }
  rain.frame = 0;
  setTimeout(() => { if (!rain.drops.length && rain.layer) { rain.layer.remove(); rain.layer = null; } }, 1800);
}

let toastTimer = null;
function toast(message, undo) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  const el = document.createElement("div");
  el.className = "toast";
  el.setAttribute("role", "status");
  el.innerHTML = `<span>${esc(message)}</span>${undo ? '<button class="link" type="button">Undo</button>' : ""}`;
  if (undo) el.querySelector("button").addEventListener("click", () => { el.remove(); undo(); });
  document.body.append(el);
  toastTimer = setTimeout(() => el.remove(), undo ? 7000 : 3500);
}

// ---------------------------------------------------------------- pages

const ui = {
  search: "", playerSearch: "", filter: "all", renaming: null, flash: null,
  formError: "", draftId: "", draftName: "",       // whitelist add form
  signInError: "", loginError: "", passwordError: "", settingsError: "",
  newLogin: null,                                   // { username, password }: a one-time password to hand over
  player: null, playerError: "",                    // the player open for editing (GET /players/:id)
  createError: "",
  rooms: null, room: null, roomSearch: "", roomFilter: "all",   // the rooms list and the room open for editing
  busy: false,
  skinView: null,   // which skin's scene is open
  skinNormal: { strength: 4, smooth: 1, detail: 1, invert: false }, skinNormalOpen: false, skinAdvancedOpen: false,   // the normal map generator
  skinClipboard: null,   // the attachment Ctrl+C copied: { guid, id, name }
  skinScene: {}, skinUndo: {}, skinRenaming: null, skinExtrasOpen: false, skinPicked: null, skinTool3d: "move", skinSnap: { move: 0.01, rotate: 15, scale: 0.1 },   // unsaved scenes by skin, the picked attachment, the tool, Ctrl-snap steps
  giftBoxes: null, giftBoxStart: {},   // the gift box types, and which of the game's wraps each card is looking at
  lookMode: "model",   // the clothing preview: the item's model, or its texture laid flat
  roomImport: null, roomImported: null, roomImportOpen: false,   // importing rooms
  items: null, itemsKind: "avatar", itemsSearch: "", itemsOffset: 0,   // the items database page
  lookView: null, lookNew: false,   // the look that is open, and whether the "new look" steps are showing
  badges: null,
  looks: null, lookKind: "recolor", lookSearch: "", lookBases: null, lookSwatches: null, lookPick: "", lookDraft: {},   // the clothing builders
};

const pages = {
  overview: { title: "Overview", render: overviewPage },
  whitelist: { title: "Whitelist", render: whitelistPage, needs: "whitelist", count: () => state.whitelist.length },
  players: { title: "Players", render: playersPage, count: () => state.players.length },
  gifts: { title: "Mass gift", render: massGiftPage, needs: "gifts" },
  bluenet: { title: "BlueNet", render: blueNetPage, needs: "bluenet", icon: true },
  rooms: { title: "Rooms", render: roomsPage, needs: "rooms" },
  audit: { title: "Audit log", render: auditPage, needs: "audit" },
  cases: { title: "Cases", render: casesPage, needs: "cases", count: () => state.openCases || null },
  board: { title: "Board", render: boardPage, needs: "content" },
  store: { title: "Store", render: storePage, needs: "store" },
  skins: { title: "Custom Skins", render: skinsPage, needs: "skins" },
  clothing: { title: "Custom Clothing", render: clothingPage, needs: "skins" },
  badges: { title: "Custom Badges", render: badgesPage, needs: "skins" },
  giftboxes: { title: "Custom Gift Boxes", render: giftBoxesPage, needs: "skins" },
  items: { title: "Items", render: itemsPage, needs: "skins" },
  launcher: { title: "Launcher", render: launcherPage, needs: "launcher" },
  testcases: { title: "Test cases", render: testCasesPage, needs: "testcases" },
  challenge: { title: "Weekly challenge", render: challengePage, needs: "content" },
  tips: { title: "Loading screen", render: tipsPage, needs: "content" },
  server: { title: "Server", render: serverPage, needs: "server", count: () => state.server.unanswered.length || null },
  testing: { title: "Testing", render: testingPage, needs: "playerAdmin" },
  stress: { title: "Stress test", render: stressPage, needs: "stress" },
  logins: { title: "Panel logins", render: loginsPage, count: () => state.logins.length },
};
// Panel themes (admin.css), kept in this browser only.
const THEMES = [["blueprint", "Blueprint"], ["midnight", "Midnight"], ["terminal", "Terminal"], ["violet", "Violet"], ["emerald", "Emerald"], ["recroom", "Rec Room orange"], ["crimson", "Crimson"], ["bubblegum", "Bubblegum"], ["gold", "Gold"], ["light", "Light"]];
function currentTheme() {
  try { const t = localStorage.getItem("bp-theme") || "blueprint"; return t === "sunset" ? "recroom" : t; } catch { return "blueprint"; }
}
function setTheme(theme) {
  if (theme === "blueprint") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("bp-theme", theme); } catch { /* private window: just for now */ }
}
document.addEventListener("change", (event) => {
  if (event.target.matches?.("[data-action-theme]")) setTheme(event.target.value);
});

const allowed = (key) => !pages[key].needs || can(pages[key].needs);

const route = () => location.hash.replace(/^#\/?/, "").split("/");

function currentPage() {
  const key = route()[0];
  if (pages[key] && allowed(key)) return key;
  return allowed("whitelist") ? "whitelist" : "overview";
}

// The player being looked at (#/players/3), or null on the list.
function currentPlayerId() {
  const [key, id] = route();
  return key === "players" && /^\d+$/.test(id ?? "") && can("players") ? Number(id) : null;
}

// Loads whatever the current address needs beyond the shared state.
async function loadRoute() {
  const [key, sub] = route();
  if (key === "rooms" && can("rooms") && !ui.roomImport) { try { ui.roomImport = await call("GET", "/room-import"); } catch { /* the page works without it */ } }
  if (key === "rooms" && can("rooms")) {
    try {
      ui.rooms = (await call("GET", "/rooms")).rooms;
      ui.room = /^\d+$/.test(sub ?? "") ? await call("GET", "/rooms/" + sub) : null;
      ui.roomPhotos = ui.room ? await call("GET", "/rooms/" + sub + "/photos").catch(() => ({ photos: [] })) : null;
    } catch (err) { ui.room = null; toast(err.message); }
  } else ui.room = null;
  if (key === "testing" && can("playerAdmin")) {
    try { ui.testing = await call("GET", "/testing"); } catch (err) { toast(err.message); }
  }
  if (key === "cases" && can("cases")) {
    ui.caseStatus = sub === "closed" ? "closed" : "open";
    try { const got = await call("GET", "/cases?status=" + ui.caseStatus); ui.cases = got.cases; ui.caseCounts = got.counts; } catch (err) { toast(err.message); }
  }
  if (key === "stress" && can("stress")) {
    try { ui.stress = await call("GET", "/stress"); } catch (err) { toast(err.message); }
    watchStress();
  }
  if (key === "testcases" && can("testcases")) {
    try { ui.testcases = await call("GET", "/testcases"); } catch (err) { toast(err.message); }
  }
  if (key === "skins" && can("skins")) {
    try { ui.skins = await call("GET", "/skins"); } catch (err) { toast(err.message); }
  }
  if (key === "items" && can("skins")) await loadItems();
  if (key === "giftboxes" && can("skins")) {
    try { ui.giftBoxes = await call("GET", "/giftboxes"); } catch (err) { toast(err.message); }
  }
  if (key === "badges" && can("skins")) {
    try { ui.badges = await call("GET", "/badges"); } catch (err) { toast(err.message); }
  }
  if (key === "clothing" && can("skins")) {
    try { ui.looks = await call("GET", "/looks"); } catch (err) { toast(err.message); }
  }
  if (key === "launcher" && can("launcher")) {
    try { ui.launcher = await call("GET", "/launcher"); } catch (err) { toast(err.message); }
  }
  if (key === "store" && can("store")) {
    try {
      ui.store = await call("GET", "/store");
      const type = /^\d+$/.test(sub ?? "") ? Number(sub) : 3;
      ui.storefront = await call("GET", "/store/" + type);
    } catch (err) { toast(err.message); }
  }
  if (key === "board" && can("content")) {
    try { ui.board = await call("GET", "/board"); } catch (err) { toast(err.message); }
  }
  if (key === "bluenet" && can("bluenet")) {
    try { ui.bluenet = await call("GET", "/bluenet?all=" + (ui.bluenetAll ? 1 : 0)); } catch (err) { toast(err.message); }
  }
  if (key === "tips" && can("content") && !ui.tipsDirty) {
    try { ui.tips = await call("GET", "/tips"); } catch (err) { toast(err.message); }
  }
  if (key === "challenge" && can("content")) {
    try { ui.challenge = await call("GET", "/challenge"); } catch (err) { toast(err.message); }
  }
  const id = currentPlayerId();
  if (id === null) { ui.player = null; ui.stats = null; return; }
  if (ui.player?.account === id) return;
  try {
    ui.player = await call("GET", "/players/" + id);
    ui.stats = await call("GET", "/players/" + id + "/stats").catch(() => null);
  } catch (err) {
    ui.player = null;
    location.hash = "#/players";
    toast(err.message);
  }
}

function shell(pageKey, body, entering) {
  const me = state.me;
  const nav = Object.entries(pages).filter(([key]) => allowed(key)).map(([key, page]) => {
    const count = page.count ? page.count() : null;
    return `
    <a href="#/${key}" ${key === pageKey ? 'aria-current="page"' : ""}>
      <span class="nav-label">${page.title}${page.icon ? '<svg class="nav-icon" viewBox="0 0 1080 760" aria-hidden="true"><use href="#bluenet-mark"/></svg>' : ""}</span>${count !== null ? `<span class="count">${count}</span>` : ""}
    </a>`;
  }).join("");
  return `
    <div class="shell ${entering ? "is-entering" : ""}">
      <aside class="sidebar">
        <button class="brand" type="button" aria-label="Blueprint">
          <svg viewBox="0 0 889 599" aria-hidden="true"><use href="#blueprint-mark"/></svg>
          <span><span class="brand-name">Blueprint</span><span class="brand-sub">Admin panel</span></span>
        </button>
        <nav class="nav" aria-label="Sections">${nav}</nav>
        <div class="sidebar-foot">
          <label class="theme-pick">Theme
            <select data-action-theme aria-label="Panel theme">${THEMES.map(([v, l]) => `<option value="${v}"${v === currentTheme() ? " selected" : ""}>${l}</option>`).join("")}</select>
          </label>
          <div class="me">
            ${avatar(me.username, false, pictureOf(me.username))}
            <span><span class="me-name">${esc(me.username)}</span><br><span class="me-role">${esc(ROLE_NAMES[me.role] ?? me.role)}</span></span>
            <button class="link" type="button" data-action="sign-out">Sign out</button>
          </div>
        </div>
      </aside>
      <main class="main">${body}</main>
    </div>`;
}

// The box used before you are in: sign in, first-time setup, and replacing a one-time password.
function gate(title, lede, form, fine) {
  return `
    <div class="signin ${shownPage !== screen ? "is-entering" : ""}">
      ${signinWaves}
      <div class="signin-card">
        <div class="pattern-wrap">${markPattern}</div>
        <div class="signin-mark">
          <svg viewBox="0 0 889 599" role="img" aria-label="Blueprint"><use href="#blueprint-mark"/></svg>
        </div>
        <h1>${title}</h1>
        <p>${lede}</p>
        ${form}
        ${fine ? `<p class="fine">${fine}</p>` : ""}
      </div>
    </div>`;
}

const signInPage = () => gate("Blueprint admin", "Sign in with your panel login. It's separate from your Rec Room account.", `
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
  </form>`);

const setupPage = () => gate("Set up Blueprint", "Nobody can sign in yet. Create the owner login: the one login that can do everything, including making logins for other people.", `
  <form class="signin-form" data-form="setup" novalidate>
    <div class="field">
      <label for="username">Owner username</label>
      <input class="input" id="username" name="username" autocomplete="username" spellcheck="false" autocapitalize="none">
    </div>
    <div class="field">
      <label for="password">Password, at least 8 characters</label>
      <input class="input" id="password" name="password" type="password" autocomplete="new-password">
    </div>
    <div class="field">
      <label for="again">The same password again</label>
      <input class="input" id="again" name="again" type="password" autocomplete="new-password">
    </div>
    <p class="form-msg" id="signin-msg" role="alert">${esc(ui.signInError)}</p>
    <button class="btn btn-primary" type="submit">Create owner login</button>
  </form>`, "This only works from the computer the server is running on.");

const passwordPage = () => gate("Choose your password", `You signed in as ${esc(state.me.username)} with a one-time password. Pick your own before going any further.`, `
  <form class="signin-form" data-form="first-password" novalidate>
    <div class="field">
      <label for="current">The one-time password you were given</label>
      <input class="input" id="current" name="current" type="password" autocomplete="current-password">
    </div>
    <div class="field">
      <label for="next">Your new password, at least 8 characters</label>
      <input class="input" id="next" name="next" type="password" autocomplete="new-password">
    </div>
    <p class="form-msg" id="signin-msg" role="alert">${esc(ui.signInError)}</p>
    <button class="btn btn-primary" type="submit">Save password</button>
  </form>`);

function uptime(seconds) {
  if (seconds < 90) return "a minute";
  if (seconds < 90 * 60) return Math.round(seconds / 60) + " minutes";
  if (seconds < 36 * 3600) return Math.round(seconds / 3600) + " hours";
  return Math.round(seconds / 86400) + " days";
}

function overviewPage() {
  const online = state.players.filter((p) => p.online);
  const people = state.players.filter((p) => p.steamIds.length).length;
  const rooms = [...new Set(online.map((p) => p.room).filter(Boolean))];
  const allowedCount = state.whitelist.filter((w) => w.allowed).length;
  const latest = state.audit.slice(0, 6);
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Blueprint is running</h1>
      <p class="lede">Rec Room build ${esc(state.build)}, the June 16 2023 client.${state.server ? ` Up for ${uptime(state.server.uptimeSeconds)}.` : ""}</p>
      <dl class="facts">
        <div><dt>Online now</dt><dd>${online.length} of ${people} ${people === 1 ? "player" : "players"}</dd></div>
        <div><dt>Rooms open</dt><dd>${rooms.length}</dd></div>
        ${can("whitelist") ? `<div><dt>Whitelist</dt><dd>${state.settings.whitelistOn ? `${allowedCount} allowed` : "Off"}</dd></div>` : ""}
      </dl>
    </header>

    <div class="two-col section">
      <section>
        <div class="section-head"><h2>Online now</h2><a class="link" href="#/players">All players</a></div>
        ${online.length ? `<ul class="log panel">${online.map((p) => `
          <li>
            <span class="person">${avatar(p.name, true, p.profileImage)}<span class="person-name">${esc(p.name)}</span></span>
            <span class="secondary" style="color:var(--muted)">${esc(p.room ?? "")}</span><span></span>
          </li>`).join("")}</ul>`
        : `<div class="empty"><strong>Nobody's on right now</strong>People show up here the moment they log in.</div>`}
      </section>
      ${can("audit") ? `
      <section>
        <div class="section-head"><h2>Latest in the audit log</h2><a class="link" href="#/audit">Open audit log</a></div>
        ${latest.length ? `<ul class="log panel">${latest.map((a) => auditRow(a, ago(t(a.at)), false)).join("")}</ul>`
        : `<div class="empty"><strong>Nothing has happened yet</strong>Logins and changes will be listed here.</div>`}
      </section>` : ""}
    </div>`;
}

function whitelistPage() {
  const query = ui.search.trim().toLowerCase();
  const rows = state.whitelist.filter((w) => !query || w.name.toLowerCase().includes(query) || w.id.includes(query));
  const on = state.settings.whitelistOn;

  const table = rows.length ? `
    <div class="panel"><table class="table">
      <thead><tr><th>Person</th><th>Steam ID</th><th>Added</th><th>Last login</th><th>Access</th><th><span class="visually-hidden">Remove</span></th></tr></thead>
      <tbody>${rows.map((w) => `
        <tr class="${w.allowed ? "" : "is-paused"} ${ui.flash === w.id ? "is-new" : ""}">
          <td>${ui.renaming === w.id ? `
            <form class="rename" data-form="rename" data-id="${w.id}">
              <input class="input" name="name" maxlength="32" autocomplete="off" aria-label="Name for ${w.id}" value="${esc(w.name === "No name yet" ? "" : w.name)}">
              <button class="btn btn-quiet" type="submit">Save</button>
            </form>` : `
            <span class="person">${avatar(w.name, false, w.accounts[0]?.profileImage)}<span class="person-name">${esc(w.name)}</span>
              <button class="link rename-link" type="button" data-action="rename" data-id="${w.id}">Rename</button></span>`}</td>
          <td data-label="Steam ID"><span class="steamid">${w.id}</span><button class="link copy" type="button" data-action="copy" data-id="${w.id}">Copy</button>${w.accounts.length > 1 ? `<span class="secondary">${w.accounts.length} accounts: ${w.accounts.map((a) => "@" + esc(a.username)).join(", ")}</span>` : ""}</td>
          <td data-label="Added">${ago(t(w.addedAt))}<span class="secondary">by ${esc(w.addedBy)}</span></td>
          <td data-label="Last login">${ago(t(w.lastLogin))}</td>
          <td data-label="Access"><span class="state">
            <button class="switch" type="button" role="switch" aria-checked="${w.allowed}" aria-label="Let ${esc(w.name)} log in" data-action="toggle" data-id="${w.id}"></button>
            <span class="pill ${w.allowed ? "ok" : ""}">${w.allowed ? "Allowed" : "Paused"}</span></span></td>
          <td><button class="btn btn-danger" type="button" data-action="remove" data-id="${w.id}">Remove</button></td>
        </tr>`).join("")}</tbody>
    </table></div>`
    : state.whitelist.length
      ? `<div class="empty"><strong>No match for "${esc(ui.search)}"</strong>Search looks at names and Steam IDs.</div>`
      : `<div class="empty"><strong>Nobody's on the whitelist yet</strong>${on ? "Add your own Steam ID first, or you won't be able to log in to the game yourself." : "It isn't being used right now. Add people here before you switch it on, starting with yourself."}</div>`;

  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Whitelist</h1>
      <p class="lede">${on
        ? "Only the Steam accounts on this list can log in to Blueprint."
        : "The whitelist is off: anyone who has the Blueprint patch and your server's address can log in, and gets an account made automatically. Turn it on to let in only the Steam accounts listed here."}</p>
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
        <button class="switch" type="button" role="switch" aria-checked="${on}" aria-labelledby="wl-label" data-action="whitelist-on"></button>
        <span id="wl-label">${on ? "Whitelist is on" : "Whitelist is off"}</span>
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

    ${state.turnedAway.length ? `
    <section class="section">
      <div class="section-head"><div><h2>Turned away</h2><p>Steam accounts that tried to log in and aren't on the list.</p></div></div>
      <ul class="log panel">${state.turnedAway.map((a) => `
        <li>
          <span><span class="dot denied"></span><span class="steamid">${a.steamId}</span>${a.tries > 1 ? `<span class="secondary" style="display:inline; margin-left:10px">${a.tries} tries</span>` : ""}</span>
          <time>${ago(t(a.at))}</time>
          <button class="btn btn-quiet" type="button" data-action="allow-denied" data-id="${a.steamId}">Add to whitelist</button>
        </li>`).join("")}</ul>
    </section>` : ""}`;
}

// The gift form's fields, shared by a player's page and the Players page's gift to everyone.
function giftFields(x) {
  return `
          <div class="pair">
            <div class="field"><label for="${x}-kind">What</label>
              <select class="select" id="${x}-kind" data-gift="kind">
                <option value="avatar">Clothing and accessories</option>
                <option value="equipment">Equipment skins</option>
                <option value="consumable">Consumables</option>
                <option value="tokens">Tokens</option>
                <option value="xp">XP</option>
              </select></div>
            <div class="field combo" data-gift="pick-field"><label for="${x}-search">Item</label>
              <input class="input" id="${x}-search" data-gift="search" placeholder="Start typing a name" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="${x}-list">
              <input type="hidden" data-gift="item">
              <ul class="combo-list" id="${x}-list" data-gift="list" role="listbox" hidden></ul></div>
          </div>
          <div class="pair">
            <div class="field"><label for="${x}-box">Gift box</label>
              <select class="select" id="${x}-box" data-gift="box">${(state.giftBoxes ?? []).map((b) => `<option value="${b.context}">${esc(b.name)} (yours)</option>`).join("")}${GIFT_BOXES.map(([v, l]) => `<option value="${v}"${v === 500 ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
            <div class="field"><label for="${x}-amount">How many (tokens, XP or consumables)</label>
              <input class="input" id="${x}-amount" data-gift="amount" type="text" inputmode="numeric" data-number min="1" step="1" value="1"></div>
          </div>
          <div class="pair">
            <div class="field"><label for="${x}-from">From</label>
              <input class="input" id="${x}-from" data-gift="from" list="${x}-from-list" autocomplete="off" spellcheck="false" placeholder="Coach">
              <datalist id="${x}-from-list">${(state.players ?? []).map((pl) => `<option value="${esc(pl.name)} (@${esc(pl.username)}) #${pl.account}"></option>`).join("")}</datalist>
              <span class="hint">Who the box says it's from. Type a username or account id, or start typing a name and pick them. Empty is Coach.</span></div>
            <div class="field"><label for="${x}-message">Message on the box</label>
              <input class="input" id="${x}-message" data-gift="message" maxlength="150" placeholder="A gift for you <3"></div>
          </div>
`;
}

function massGiftPage() {
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Mass gift</h1>
      <p class="lede">One gift box to every player, or to everyone in the game now.</p>
    </header>
    <section class="section">

      <fieldset class="panel edit">
        <legend>Mass gift</legend>
        ${giftFields("m")}
        <div class="field"><label for="m-to">To</label><select class="select" id="m-to" data-gift="to"><option value="all">Every player</option><option value="online">Everyone online now</option></select></div>
        <button class="btn" type="button" data-action="mass-gift">Send to everyone</button>
      </fieldset>
    </section>`;
}

function playersPage() {
  const editable = can("playerAdmin");
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Players</h1>
      <p class="lede">Everyone with a Blueprint account. The game makes one by itself the first time a Steam account logs in${state.settings.whitelistOn ? " and is on the whitelist" : ""}. ${editable ? "Open a player to change anything about them." : "Your login can look but not change anything here."}</p>
      ${editable ? `
      <form class="add-form add-form-4" data-form="create-player" novalidate>
        <div class="field">
          <label for="np-username">Username</label>
          <input class="input" id="np-username" name="username" maxlength="25" autocomplete="off" spellcheck="false" ${ui.createError ? 'aria-invalid="true" aria-describedby="np-msg"' : ""}>
        </div>
        <div class="field">
          <label for="np-steam">Steam ID, if someone will log in as it</label>
          <input class="input" id="np-steam" name="steamId" autocomplete="off" spellcheck="false" placeholder="Optional">
        </div>
        <div class="field">
          <label for="np-role">Role</label>
          <select class="select select-tall" id="np-role" name="role">${GAME_ROLES.slice().reverse().map((r) => `<option>${r}</option>`).join("")}</select>
        </div>
        <button class="btn btn-primary" type="submit">Create account</button>
        <p class="form-msg" id="np-msg" role="alert">${esc(ui.createError)}</p>
      </form>` : ""}
    </header>
    <section class="section">
      <div class="section-head">
        <div><h2>${state.players.length} ${state.players.length === 1 ? "player" : "players"}</h2></div>
        <input class="input" type="search" placeholder="Search names, usernames, account or Steam IDs" aria-label="Search players" value="${esc(ui.playerSearch)}" data-input="player-search">
      </div>
      <div class="panel"><table class="table">
        <thead><tr><th>Player</th><th>Steam ID</th><th>Level</th><th>Last seen</th><th>Role in game</th><th><span class="visually-hidden">Ban</span></th></tr></thead>
        <tbody>${shownPlayers().map((p) => `
          <tr class="${p.banned ? "is-paused" : ""}">
            <td><span class="person">${avatar(p.name, p.online, p.profileImage)}
              <span>${can("players") ? `<a class="person-name person-link" href="#/players/${p.account}">${esc(p.name)}</a>` : `<span class="person-name">${esc(p.name)}</span>`}${p.banned ? ' <span class="pill">Banned</span>' : ""}${p.influencer ? ' <span class="pill ok">Influencer</span>' : ""}<span class="secondary">@${esc(p.username)}, account ${p.account}</span></span></span></td>
            <td data-label="Steam ID">${p.steamIds.length ? `<span class="steamid">${p.steamIds[0]}</span>${p.steamIds.length > 1 ? `<span class="secondary">and ${p.steamIds.length - 1} more</span>` : ""}` : `<span class="secondary">None</span>`}</td>
            <td data-label="Level">${p.level}</td>
            <td data-label="Last seen">${p.online ? `<span class="dot on"></span>${p.room ? "In " + esc(p.room) : "Online"}` : ago(t(p.lastSeen))}</td>
            <td data-label="Role in game">${p.role !== "Built in" ? `
              <select class="select" aria-label="Role for ${esc(p.name)}" data-input="role" data-account="${p.account}" ${editable ? "" : "disabled"}>
                ${GAME_ROLES.map((r) => `<option ${r === p.role ? "selected" : ""}>${r}</option>`).join("")}
              </select>` : `<span class="secondary">${esc(p.role)}</span>`}</td>
            <td>${can("players") ? `<a class="btn btn-quiet" href="#/players/${p.account}">${editable ? "Edit" : "Open"}</a>` : ""}${p.role !== "Built in" && editable ? `<button class="btn ${p.banned ? "btn-quiet" : "btn-danger"}" type="button" data-action="ban" data-id="${p.account}">${p.banned ? "Unban" : "Ban"}</button>` : ""}</td>
          </tr>`).join("") || `<tr><td colspan="6"><span class="secondary">No player matches "${esc(ui.playerSearch)}".</span></td></tr>`}</tbody>
      </table></div>
    </section>
    ${editable ? ipBansSection() : ""}`;
}

// The players list, narrowed by the search box: name, username, account number or Steam ID.
function shownPlayers() {
  const q = ui.playerSearch.trim().toLowerCase();
  if (!q) return state.players;
  return state.players.filter((p) => p.name.toLowerCase().includes(q) || p.username.toLowerCase().includes(q)
    || String(p.account) === q.replace(/^#/, "") || p.steamIds.some((id) => id.includes(q)));
}

function ipBansSection() {
  const bans = state.ipBans ?? [];
  return `
    <section class="section">
      <div class="section-head"><div><h2>IP bans</h2><p>Nobody can log in to any account from a banned address. Banning one signs out everyone who has played from it. Players' addresses are on their pages.</p></div></div>
      <div class="panel">${bans.length ? `<ul class="steam-links">${bans.map((b) => `
        <li><span><span class="steamid">${esc(b.ip)}</span>${b.reason ? ` <span class="secondary inline">${esc(b.reason)}</span>` : ""}
          <span class="secondary">Banned ${ago(t(b.createdAt))} by ${esc(b.by || "?")}${b.accounts.length ? " · used by account " + b.accounts.map((id) => `<a class="person-link" href="#/players/${id}">${id}</a>`).join(", ") : ""}</span></span>
          <button class="btn btn-quiet" type="button" data-action="ip-unban" data-id="${esc(b.ip)}">Lift</button></li>`).join("")}</ul>`
        : `<div class="empty"><strong>No banned addresses</strong>Ban one from a player's page, or type it here.</div>`}</div>
      <form class="add-form" data-form="ip-ban" novalidate>
        <div class="field"><label for="ipb-ip">IP address</label><input class="input" id="ipb-ip" name="ip" autocomplete="off" spellcheck="false" placeholder="203.0.113.7"></div>
        <div class="field"><label for="ipb-reason">Reason</label><input class="input" id="ipb-reason" name="reason" maxlength="300" autocomplete="off" placeholder="Optional"></div>
        <button class="btn btn-danger" type="submit">Ban address</button>
      </form>
    </section>`;
}

// One player, with everything about them editable. `p` is GET /admin/api/players/:id.
function playerPage(p) {
  const editable = can("playerAdmin");
  const off = editable ? "" : "disabled";
  const fixed = p.builtIn ? "disabled" : off;   // the built-in account keeps its username, role and (lack of) Steam account
  const linksEditable = editable && (!p.builtIn || state.me.role === "Owner" || state.me.role === "CoOwner");   // who logs in as Coach: owners and co-owners
  const json = (value) => esc(JSON.stringify(value ?? {}, null, 2));
  const status = p.online ? `<span class="dot on"></span>${p.room ? "In " + esc(p.room) : "Online"}` : "Offline";
  const access = p.builtIn ? "Built in"
    : p.banned ? (p.bannedUntil ? "Banned until " + when(p.bannedUntil) : "Banned for good")
    : !state.settings.whitelistOn ? "Allowed (whitelist is off)"
    : !p.whitelist ? "Not on the whitelist"
    : p.whitelist.allowed ? "On the whitelist" : "Paused on the whitelist";
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <a class="link back" href="#/players">All players</a>
      <h1>${esc(p.displayName)}</h1>
      <p class="lede">@${esc(p.username)}, account ${p.account}.${editable ? " Changes are saved when you press Save." : " Your login can look but not change anything here."}</p>
      <dl class="facts">
        <div><dt>Right now</dt><dd>${status}</dd></div>
        <div><dt>Can log in</dt><dd>${access}</dd></div>
        <div><dt>Last login</dt><dd>${ago(t(p.lastLogin))}</dd></div>
        <div><dt>Created</dt><dd>${ago(t(p.createdAt))}</dd></div>
      </dl>
    </header>

    <form class="section" data-form="player" data-id="${p.account}" novalidate>
      <p class="form-msg form-msg-top" role="alert">${esc(ui.playerError)}</p>
      <div class="edit-grid">
        <fieldset class="panel edit">
          <legend>Profile</legend>
          <div class="field"><label for="p-display">Display name</label>
            <input class="input" id="p-display" name="displayName" maxlength="50" autocomplete="off" value="${esc(p.displayName)}" ${off}></div>
          <div class="field"><label for="p-username">Username</label>
            <input class="input" id="p-username" name="username" maxlength="25" autocomplete="off" spellcheck="false" value="${esc(p.username)}" ${fixed}></div>
          <div class="field"><label for="p-bio">Bio</label>
            <textarea class="input area" id="p-bio" name="bio" maxlength="1000" rows="4" ${off}>${esc(p.bio)}</textarea></div>
          <div class="field"><label for="p-image">Profile picture</label>
            <span class="pfp-row">
              <img class="pfp pfp-big" src="../svc/img/${encodeURIComponent(p.profileImage)}" alt="" width="96" height="96">
              <span class="pfp-actions">
                ${editable ? `<label class="btn btn-quiet file-btn">Upload a picture<input type="file" accept="image/*" data-action-file="player-picture" data-id="${p.account}" hidden></label>
                ${p.profileImage !== "DefaultProfileImage.jpg" ? `<button class="link" type="button" data-action="player-picture-reset" data-id="${p.account}">Back to the Blueprint logo</button>` : ""}` : ""}
                <span class="hint">JPEG, PNG, WebP or any image your browser opens. It's cropped to a square from the middle and shows in the game straight away.</span>
              </span>
            </span>
            <input type="hidden" name="profileImage" value="${esc(p.profileImage)}"></div>
        </fieldset>

        <fieldset class="panel edit">
          <legend>In the game</legend>
          <div class="field"><label for="p-role">Role</label>
            ${p.builtIn ? `<input class="input" id="p-role" value="Built in" disabled>` : `
            <select class="select select-tall" id="p-role" name="role" ${off}>${GAME_ROLES.map((r) => `<option ${r === p.role ? "selected" : ""}>${r}</option>`).join("")}</select>`}
            <span class="hint">Developer unlocks the dev-only settings in game. It applies at their next login.</span></div>
          <div class="pair">
            <div class="field"><label for="p-level">Level</label>
              <input class="input" id="p-level" name="level" type="text" data-number max="9999" step="1" value="${p.level}" ${off}></div>
            <div class="field"><label for="p-xp">XP</label>
              <input class="input" id="p-xp" name="xp" type="text" inputmode="numeric" data-number min="0" step="1" value="${p.xp}" ${off}></div>
          </div>
          <div class="field"><label for="p-tokens">Tokens</label>
            <input class="input" id="p-tokens" name="tokens" type="text" inputmode="numeric" data-number min="0" step="1" value="${p.tokens}" ${off}>
            <span class="hint">What they have to spend in the store. A change shows in their game straight away.</span></div>
          ${p.builtIn ? "" : `
          <div class="field"><label for="p-password">Game password: ${p.hasPassword ? "one is set" : "none set"}</label>
            <input class="input" id="p-password" name="password" type="password" autocomplete="new-password" placeholder="${p.hasPassword ? "Type a new one to replace it" : "Type one to set it"}" ${off}>
            <span class="hint">Stored as a hash, so nobody can read it back, including you. Type one above and save to change it. ${p.hasPassword && editable ? `<button class="link" type="button" data-action="player-clear-password" data-id="${p.account}">Remove their password</button>` : "They can also set it themselves in the game."}</span>
            ${editable ? `<span class="hint"><button class="link" type="button" data-action="player-reset-password" data-id="${p.account}">Reset it to a new temporary password</button> to hand over to them. It signs them out everywhere.</span>` : ""}
            ${ui.resetPassword?.account === p.account ? `<p class="handover">New password for @${esc(p.username)}: <code>${esc(ui.resetPassword.password)}</code>
              <button class="btn btn-quiet" type="button" data-action="copy" data-id="${esc(ui.resetPassword.password)}" data-what="Password">Copy</button>
              <span class="hint">Shown only now. It works for 24 hours; they log in with their username and this, then set their own in game. Everyone who was in the account has been signed out.</span></p>` : ""}</div>
`}
          <div class="switch-row">
            <button class="switch" type="button" role="switch" aria-checked="${p.devLocker}" aria-labelledby="p-devlocker-label" data-action="player-devlocker-toggle" ${off}></button>
            <span id="p-devlocker-label">Devlocker</span>
            <span class="hint">Every item in the game, without it being added to their inventory: switch it off and it's all gone again. Their game shows it after they change rooms.</span>
          </div>
          ${PLAYER_FLAGS.filter(([key]) => !(p.builtIn && key === "isJunior")).map(([key, label, hint]) => `
          <div class="switch-row">
            <button class="switch" type="button" role="switch" aria-checked="${p[key]}" aria-labelledby="p-${key}-label" data-action="player-flag" data-flag="${key}" ${off}></button>
            <span id="p-${key}-label">${label}</span>
            <span class="hint">${hint}</span>
          </div>`).join("")}
          <div class="field"><label>Cheers received</label>
            <span class="cheer-grid">${CHEER_KINDS.map(([key, label]) => `<label class="cheer-cell"><span class="hint">${label}</span><input class="input" type="text" inputmode="numeric" data-number min="0" step="1" data-cheer="${key}" value="${p.cheers[key]}" ${off}></label>`).join("")}</span>
            <span class="hint">Pinned on their profile: ${esc(p.cheers.selected === 9000 ? "Developer" : CHEER_KINDS.find(([, , n]) => n === p.cheers.selected)?.[1] ?? "none")}. The game shows a pinned cheer with how many of it they've had.</span></div>
          <div class="field"><label>Cheer badges they can pin</label>
            <span class="ban-chips">${CHEER_KINDS.map(([key, label]) => `<button class="chip badge-chip ${p.cheers[key] > 0 ? "is-on" : ""}" type="button" data-action="badge-toggle" data-cheer-key="${key}" aria-pressed="${p.cheers[key] > 0}" ${off}>${label}</button>`).join("")}
              <span class="chip badge-chip ${p.role === "Developer" ? "is-on" : ""}" title="Every Developer has it; it can't be granted">Developer${p.role === "Developer" ? "" : " (Developers only)"}</span></span>
            <span class="hint">A badge is theirs once someone cheers them that way. Click one to grant it (or take it away), then save. The Developer badge comes with the Developer role.</span></div>
          <div class="field"><label for="p-subs">Extra subscribers</label>
            <input class="input" id="p-subs" name="fakeSubscribers" type="text" inputmode="numeric" data-number min="0" step="1" value="${p.subscribers.fake ?? ""}" placeholder="0" ${off}>
            <span class="hint">Added to their ${p.subscribers.real} real subscriber${p.subscribers.real === 1 ? "" : "s"}; players see ${p.subscribers.shown}. Real subscribers still count on top.</span></div>
        </fieldset>

        ${can("gifts") ? `<fieldset class="panel edit edit-wide">
          <legend>Send a gift</legend>
          ${giftFields("g")}
          <button class="btn" type="button" data-action="player-gift" data-id="${p.account}">Send the gift box</button>
          <span class="hint">It arrives as a gift box in their game straight away, or waits for them if they're offline.</span>
        </fieldset>` : ""}

        <fieldset class="panel edit edit-wide">
          <legend>Advanced</legend>
          <div class="pair">
            <div class="field"><label for="p-data">Extra account data (JSON)</label>
              <textarea class="input area code" id="p-data" name="data" rows="10" spellcheck="false" ${off}>${json(p.data)}</textarea>
              <span class="hint">Everything else the game stores on the account: pronouns, identity flags, email and so on.</span></div>
            <div class="field"><label for="p-avatar">Avatar (JSON)</label>
              <textarea class="input area code" id="p-avatar" name="avatar" rows="10" spellcheck="false" placeholder="Empty: the default avatar" ${off}>${p.avatar ? json(p.avatar) : ""}</textarea>
              <span class="hint">What they're wearing, exactly as the game saved it. Clear the box to put them back in the default avatar.</span></div>
          </div>
        </fieldset>
      </div>
      ${editable ? `
      <div class="edit-actions">
        <button class="btn btn-primary" type="submit">Save changes</button>
        <button class="btn btn-quiet" type="button" data-action="player-discard" data-id="${p.account}">Discard changes</button>
      </div>` : ""}
    </form>

    ${statsSection(ui.stats, p)}

    <section class="section">
      <div class="section-head"><div><h2>Linked Steam accounts</h2>
        <p>${p.builtIn ? "Everyone listed here can log in as Coach: it shows up in their account picker when the game starts. Only an owner or co-owner can change this list." : "Each one can log in as this player: it shows up in their account picker when the game starts. A Steam account can have several players, and a player can be shared."}</p></div></div>
      <div class="panel">
        ${p.steam.length ? `<ul class="steam-links">${p.steam.map((s) => `
          <li>
            <span><span class="steamid">${s.id}</span>${s.name ? ` <span class="secondary inline">${esc(s.name)}</span>` : ""}
              <span class="secondary">${s.whitelisted === null ? (state.settings.whitelistOn ? "Not on the whitelist, so it can't log in" : "Not on the whitelist") : s.whitelisted ? "On the whitelist" : "Paused on the whitelist"}${s.accounts > 1 ? ", " + s.accounts + " accounts in all" : ""}</span></span>
            ${linksEditable ? `<button class="btn btn-quiet" type="button" data-action="player-steam-unlink" data-id="${p.account}" data-steam="${s.id}">Unlink</button>` : ""}
          </li>`).join("")}</ul>` : `<div class="empty"><strong>No Steam accounts</strong>${p.builtIn ? "Nobody can log in as Coach until you link someone." : "Only a password gets into this player."}</div>`}
      </div>
      ${linksEditable ? `
      <form class="add-form" data-form="player-steam" data-id="${p.account}" novalidate>
        <div class="field"><label for="ps-steam">Steam ID or profile link</label><input class="input" id="ps-steam" name="steam" autocomplete="off" spellcheck="false" placeholder="7656119..."></div>
        <button class="btn btn-primary" type="submit">Link</button>
      </form>` : ""}
    </section>

    ${editable ? `
    <section class="section">
      <div class="section-head"><div><h2>IP addresses</h2><p>Where they've logged in from. Banning an address stops every account from logging in from it, and signs out everyone who has.</p></div></div>
      <div class="panel">${p.ips.length ? `<ul class="steam-links">${p.ips.map((ip) => `
        <li><span><span class="steamid">${esc(ip.ip)}</span>${ip.banned ? ' <span class="pill">Banned</span>' : ""}
          <span class="secondary">${ip.logins} ${ip.logins === 1 ? "login" : "logins"}, last ${ago(t(ip.lastSeen))}, first ${ago(t(ip.firstSeen))}${ip.sharedWith.length ? " · also used by account " + ip.sharedWith.map((id) => `<a class="person-link" href="#/players/${id}">${id}</a>`).join(", ") : ""}</span></span>
          ${ip.banned ? `<button class="btn btn-quiet" type="button" data-action="ip-unban" data-id="${esc(ip.ip)}">Lift ban</button>`
            : `<button class="btn btn-danger" type="button" data-action="ip-ban" data-id="${esc(ip.ip)}" data-account="${p.account}">Ban address</button>`}</li>`).join("")}</ul>`
        : `<div class="empty"><strong>None recorded yet</strong>Addresses are recorded each time they log in.</div>`}</div>
    </section>` : ""}

    ${can("players") && !p.builtIn ? `
    <section class="section">
      <div class="section-head"><div><h2>Send a message</h2><p>It arrives in their in-game messages from Coach, and pops up right away if they're playing.</p></div></div>
      <form class="add-form" data-form="player-message" data-id="${p.account}" novalidate>
        <div class="field"><label for="pm-text">Message</label><input class="input" id="pm-text" name="message" maxlength="500" autocomplete="off"></div>
        <button class="btn btn-primary" type="submit">Send</button>
      </form>
    </section>
    <section class="section">
      <div class="section-head"><div><h2>Remove access</h2></div></div>
      <div class="panel settings">
        ${p.banned ? `
        <div class="setting">
          <div><strong>Banned ${p.bannedUntil ? "until " + esc(when(p.bannedUntil)) : "for good"}</strong>
            <p>${p.banReason ? "Reason: " + esc(p.banReason) + ". " : ""}They're told this when the game refuses them. ${p.bannedUntil ? "The ban lifts by itself when it runs out." : ""}</p></div>
          <button class="btn btn-quiet" type="button" data-action="player-unban" data-id="${p.account}">Unban</button>
        </div>` : `
        <div class="setting">
          <div><strong>Ban</strong>
            <p>Refused at login for as long as you pick, and signed out of the game at once. The reason is what they see.</p></div>
          <button class="btn btn-danger" type="button" data-action="ban-open" data-id="${p.account}" data-name="${esc(p.displayName)}">Ban</button>
        </div>`}
        <div class="setting">
          <div><strong>Sign out of the game</strong>
            <p>Ends their session right away. They can log straight back in if they're still allowed to.</p></div>
          <button class="btn btn-quiet" type="button" data-action="player-signout" data-id="${p.account}">Sign out</button>
        </div>
        <form class="setting" data-form="player-delete" data-id="${p.account}" novalidate>
          <div><strong>Delete this account</strong>
            <p>Removes the account and everything saved under it. This can't be undone. Their whitelist entry stays, so logging in again would give them a brand new account. Type <code>${esc(p.username)}</code> to confirm.</p></div>
          <span class="setting-field">
            <input class="input" name="confirm" autocomplete="off" spellcheck="false" aria-label="Type the username to confirm" placeholder="${esc(p.username)}">
            <button class="btn btn-danger" type="submit">Delete account</button>
          </span>
        </form>
      </div>
    </section>` : ""}`;
}

const VISIBILITY = { 0: "Private", 1: "Public", 2: "Unlisted" };
// Per-player switches on the player page: [field, label, what it does].
const CHEER_KINDS = [["general", "General", 0], ["helpful", "Helpful", 10], ["sportsman", "Good sport", 20], ["greatHost", "Great host", 30], ["creative", "Creative", 40]];
const PLAYER_FLAGS = [
  ["hasPlus", "Rec Room Plus", "Their game reports a Rec Room Plus subscription. Shows once their game next checks (a room change or restart). Store discounts for Plus aren't in yet."],
  ["isInfluencer", "Influencer / video partner", "The influencer role in game, and listed among the store's influencers. Applies at their next login."],
  ["isJunior", "Junior account", "Plays as a junior: voice and room chat are off. Applies at their next login."],
  ["hideAvatar", "Hide avatar on profile", "Everyone else sees the default avatar on their profile instead of theirs."],
  ["blackAvatar", "Black avatar", "Everyone else sees them all in black (skin and hair; the colours are set on the Server page). Separate from hiding: this wins if both are on."],
  ["makerPenEverywhere", "Maker Pen everywhere", "The Maker Pen in every room, theirs or not (saving still needs the room's creator or a co-owner). Applies when they next enter a room."],
];
const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

// What a player has made and done (GET /players/:id/stats), under their profile.
function statsSection(st, p) {
  if (!st) return "";
  const n = (v) => Number(v).toLocaleString();
  const list = (items, row, empty) => items.length ? `<ul class="stat-list">${items.map(row).join("")}</ul>` : `<p class="hint">${empty}</p>`;
  const c = st.social.cheers;
  return `
    <section class="section">
      <div class="section-head"><div><h2>What they've made and done</h2></div></div>
      <dl class="facts stat-facts">
        <div><dt>Rooms made</dt><dd>${n(st.made.rooms.filter((r) => !r.isDorm).length)}</dd></div>
        <div><dt>Inventions</dt><dd>${n(st.made.inventions.length)}</dd></div>
        <div><dt>Photos</dt><dd>${n(st.made.photoCount)}</dd></div>
        <div><dt>Events</dt><dd>${n(st.made.events.length)}</dd></div>
        <div><dt>Avatar items</dt><dd>${n(st.made.avatarItems.length)}</dd></div>
        <div><dt>Friends</dt><dd>${n(st.social.friends)}</dd></div>
        <div><dt>Rooms visited</dt><dd>${n(st.played.roomsVisited)}</dd></div>
        <div><dt>Reports against</dt><dd>${n(st.record.reportsAgainst)}</dd></div>
      </dl>
      <div class="edit-grid">
        <div class="panel edit"><h3>Rooms</h3>${list(st.made.rooms, (r) => `<li><a class="person-link" href="#/rooms/${r.id}">${esc(r.name)}</a> <span class="secondary inline">${r.isDorm ? "Dorm" : VISIBILITY[r.accessibility] ?? ""} · ${n(r.visits)} visits · ${n(r.cheers)} cheers</span></li>`, "None yet.")}</div>
        <div class="panel edit"><h3>Inventions</h3>${list(st.made.inventions, (i) => `<li>${esc(i.name)} <span class="secondary inline">${i.published ? "Published" : "Not published"} · ${n(i.downloads)} downloads · ${n(i.cheers)} cheers</span></li>`, "None yet.")}</div>
        <div class="panel edit"><h3>Events</h3>${list(st.made.events, (e) => `<li>${esc(e.name)} <span class="secondary inline">${esc(when(e.startsAt))} · ${n(e.attendees)} going</span></li>`, "None yet.")}</div>
        <div class="panel edit"><h3>Avatar items and clubs</h3>${list([...st.made.avatarItems.map((i) => ({ ...i, kind: "Item" })), ...st.made.clubs.map((cl) => ({ ...cl, kind: "Club" }))], (i) => `<li>${esc(i.name)} <span class="secondary inline">${i.kind}</span></li>`, "None yet.")}</div>
      </div>
      <div class="panel edit photo-wall">
        <h3>Photos</h3>
        ${can("playerAdmin") ? `<div class="photo-post">
          <input class="input" name="photo-description" maxlength="500" placeholder="Description (optional)">
          <label class="check"><input type="checkbox" name="photo-private"> Only they can see it</label>
          <label class="btn btn-quiet file-btn">Post photos to their wall<input type="file" accept="image/*" multiple data-action-file="player-photos" data-id="${p.account}" hidden></label>
        </div>
        <p class="hint">JPEG, PNG, WebP or any image your browser opens; several at once is fine. They show on their profile in the game as if they'd taken them.</p>` : ""}
        ${st.made.photos.length ? `<div class="photo-strip">${st.made.photos.map((ph) => `<figure class="photo-tile">
          <img src="../svc/img/${encodeURIComponent(ph.name)}" alt="" loading="lazy" title="${esc(when(ph.createdAt))}${ph.accessibility === 0 ? " · private" : ""}">
          ${can("playerAdmin") ? `<button class="photo-del" type="button" data-action="player-photo-delete" data-id="${p.account}" data-photo="${ph.id}" aria-label="Delete this photo" title="Delete">×</button>` : ""}
          ${can("playerAdmin") ? `<button class="photo-privacy" type="button" data-action="player-photo-privacy" data-id="${p.account}" data-photo="${ph.id}" data-private="${ph.accessibility === 0}" title="${ph.accessibility === 0 ? "Private: click to make public" : "Public: click to make private"}">${ph.accessibility === 0 ? "Private" : "Public"}</button>` : ""}
        </figure>`).join("")}</div>` : '<p class="hint">No photos yet.</p>'}
      </div>
      <div class="panel edit stat-lines">
        <p><strong>Social:</strong> ${n(st.social.friends)} friends, ${n(st.social.pendingRequests)} requests waiting, blocked ${n(st.social.blocked)}, blocked by ${n(st.social.blockedBy)}, ${n(st.social.chatMessagesSent)} chat messages sent.</p>
        <p><strong>Influencer program:</strong> ${st.social.supports ? `supports <a class="person-link" href="#/players/${st.social.supports.id}">${esc(st.social.supports.displayName)}</a>` : "supports nobody"}${st.social.supporters.length ? `; ${st.social.supporters.length} ${st.social.supporters.length === 1 ? "supporter" : "supporters"}: ${st.social.supporters.slice(0, 20).map((s) => `<a class="person-link" href="#/players/${s.id}">${esc(s.displayName)}</a>`).join(", ")}${st.social.supporters.length > 20 ? " and more" : ""}` : ""}.</p>
        <p><strong>Cheers received:</strong> ${n(c.general)} general, ${n(c.helpful)} helpful, ${n(c.creative)} creative, ${n(c.greatHost)} great host, ${n(c.sportsman)} good sport.</p>
        <p><strong>Played:</strong> ${n(st.played.roomsVisited)} rooms visited, ${n(st.played.roomsCheered)} cheered, ${n(st.played.roomsFavorited)} favorited, ${n(st.played.eventsJoined)} events joined.</p>
        <p><strong>Owns:</strong> ${n(st.owns.avatarItems)} clothing items, ${n(st.owns.equipment)} equipment skins, ${n(st.owns.consumables)} consumables, ${n(st.owns.inventions)} inventions, ${n(st.owns.unopenedGifts)} unopened gifts.</p>
        <p><strong>Record:</strong> ${n(st.record.reportsAgainst)} reports against (${n(st.record.openReportsAgainst)} open), ${n(st.record.reportsFiled)} filed${can("cases") && st.record.reportsAgainst ? ` · <a class="person-link" href="#/cases">Cases</a>` : ""}.
          ${st.record.warnings.length ? `Warned ${st.record.warnings.length} ${st.record.warnings.length === 1 ? "time" : "times"}: ${st.record.warnings.map((w) => esc(w.reason || "no reason") + " (" + esc(when(w.at)) + ")").join("; ")}.` : "Never warned."}</p>
      </div>
    </section>`;
}

const CASE_ACTIONS = [["warn", "Warn"], ["kick", "Kick from room"], ["ban", "Ban"], ["dismiss", "Dismiss"]];

function casesPage() {
  const cases = ui.cases ?? [];
  const open = ui.caseStatus !== "closed";
  const who = (pl) => pl ? `<a class="person-link" href="#/players/${pl.id}">${esc(pl.displayName)}</a> <span class="secondary inline">@${esc(pl.username)}${pl.banned ? " · banned" : ""}</span>` : "Nobody";
  const rows = cases.map((k) => `
    <article class="panel case">
      <div class="section-head"><div>
        <h3>Case ${k.id}: ${esc(k.categoryName)} <span class="hint">${ago(t(k.createdAt))}</span></h3>
        <p><strong>Reported:</strong> ${who(k.reported)}${k.reportsAgainst > 1 ? ` <span class="pill">${k.reportsAgainst} reports</span>` : ""}</p>
        <p><strong>By:</strong> ${who(k.reporter)}${k.room ? ` · in ${esc(k.room.name)}${k.room.instanceType ? " (" + esc(k.room.instanceType) + ")" : ""}` : ""}${k.subject.kind !== "player" ? ` · about their ${esc(k.subject.kind)} ${esc(k.subject.id)}` : ""}</p>
        ${k.subject.text ? `<blockquote class="quote">${esc(k.subject.text)}</blockquote>` : ""}
        ${k.details ? `<p class="case-details">"${esc(k.details)}"</p>` : `<p class="hint">No details given.</p>`}
        ${open ? "" : `<p><strong>Outcome:</strong> ${esc(k.outcome)} by ${esc(k.handledBy ?? "")} ${ago(t(k.handledAt))}</p>`}
      </div></div>
      <form class="case-form" data-form="case" data-id="${k.id}" novalidate>
        <div class="field"><label>Notes (only the panel sees these)</label><input class="input" name="notes" maxlength="2000" value="${esc(k.notes)}"></div>
        ${open ? `
        <div class="pair">
          <div class="field"><label>Do</label><select class="select" name="todo">${CASE_ACTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
          <div class="field"><label>Ban length (for a ban)</label><input class="input" name="length" autocomplete="off" spellcheck="false" placeholder="30s, 10m, 2h, 7d or permanent"></div>
        </div>
        <div class="field"><label>Reason the player sees (warn, kick or ban)</label><input class="input" name="reason" maxlength="300" placeholder="${esc(k.categoryName)}"></div>
        <label class="check"><input type="checkbox" name="closeOthers"> Close their other open cases the same way</label>
        <button class="btn btn-primary" type="submit">Close the case</button>
        <button class="btn btn-quiet" type="button" data-action="case-note" data-id="${k.id}">Save notes only</button>` : `
        <button class="btn btn-quiet" type="button" data-action="case-note" data-id="${k.id}">Save notes</button>
        <button class="btn" type="button" data-action="case-reopen" data-id="${k.id}">Reopen</button>`}
      </form>
    </article>`).join("");
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Cases</h1>
      <p class="lede">Every report players file in the game: of a player, a chat message, a photo, an invention, an event or an avatar item. Close each one by warning, kicking, banning or dismissing.</p>
      ${ui.caseCounts ? `<dl class="facts">
        <div><dt>Open</dt><dd>${ui.caseCounts.open.toLocaleString()}</dd></div>
        <div><dt>Players reported</dt><dd>${ui.caseCounts.playersReported.toLocaleString()}</dd></div>
        <div><dt>Closed</dt><dd>${ui.caseCounts.closed.toLocaleString()}</dd></div>
        <div><dt>All time</dt><dd>${ui.caseCounts.total.toLocaleString()}</dd></div>
      </dl>` : ""}
    </header>
    <section class="section">
      <div class="chips" role="group" aria-label="Show">
        <a class="chip" href="#/cases" aria-pressed="${open}">Open</a>
        <a class="chip" href="#/cases/closed" aria-pressed="${!open}">Closed</a>
      </div>
      ${rows || `<div class="panel"><div class="empty"><strong>${open ? "No open cases" : "No closed cases yet"}</strong>${open ? "Reports from the game show up here." : ""}</div></div>`}
    </section>`;
}

// ---- test cases: the build's QA to-do list, worked through in the game's Test Case Management ----

const TC_STATUS = ["Not tested", "Claimed", "Failed", "Passed", "Blocked"];
const TC_CLASS = ["", "", "bad", "good", "warn"];
function testCasesPage() {
  const plans = ui.testcases;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Test cases</h1>
      <p class="lede">Bug reports and planning for the build. Bugs sent from the game's Send Bug Report land in "Bug reports" with their screenshots and logs. Make your own plans for what to build or check next. Everything open shows in the game's Test Case Management, where testers claim things, mark them passed, failed or blocked, and comment.</p>
    </header>`;
  if (!plans) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const newPlan = `
    <form class="section" data-form="tc-plan" novalidate>
      <div class="section-head"><div><h2>New test plan</h2><p>A list of things to check, like "Rec Center" or "Store and gifts".</p></div></div>
      <div class="panel edit">
        <div class="pair">
          <div class="field"><label for="tp-name">Name</label><input class="input" id="tp-name" name="name" maxlength="120"></div>
          <div class="field"><label for="tp-desc">Description</label><input class="input" id="tp-desc" name="description" maxlength="4000"></div>
        </div>
        <button class="btn btn-primary" type="submit">Make the plan</button>
      </div>
    </form>`;
  const planBlock = (p) => {
    const pass = p.passes.find((x) => !x.WasManuallyClosed) ?? p.passes[0];
    const results = new Map((pass?.TestCases ?? []).map((c) => [Number(c.Id), c]));
    const rows = p.cases.map((c) => {
      const r = results.get(c.id);
      return `<tr>
        <td><strong>${esc(c.key)} ${esc(c.title)}</strong>
          <span class="secondary">${c.roomName ? esc(c.roomName) + " · " : ""}${c.tags.map(esc).join(", ")}${c.link ? ` · <a href="${esc(c.link)}" target="_blank" rel="noopener">link</a>` : ""}</span>
          ${c.reporter ? `<span class="secondary">Reported by <a class="person-link" href="#/players/${c.reporter.id}">${esc(c.reporter.name)}</a> ${esc(ago(Date.parse(c.createdAt)))}</span>` : ""}
          ${c.description ? `<span class="secondary tc-desc">${esc(c.description)}</span>` : ""}
          ${c.attachments.length ? `<span class="tc-files">${c.attachments.map((a) => /\.(png|jpe?g|webp)$/i.test(a.name)
            ? `<a href="api/testcases/cases/${c.id}/files/${encodeURIComponent(a.name)}" target="_blank" rel="noopener"><img src="api/testcases/cases/${c.id}/files/${encodeURIComponent(a.name)}" alt="Screenshot" loading="lazy"></a>`
            : `<a class="btn btn-quiet" href="api/testcases/cases/${c.id}/files/${encodeURIComponent(a.name)}" target="_blank" rel="noopener">${esc(a.original || "Log")}</a>`).join("")}</span>` : ""}
          ${r?.Comments?.length ? `<ul class="tc-comments">${r.Comments.map((m) => `<li>${esc(m.Comment)} <span class="hint">${esc(ago(Date.parse(m.CreatedAt)))}</span></li>`).join("")}</ul>` : ""}</td>
        <td>${r ? `<span class="pill ${TC_CLASS[r.Status]}">${TC_STATUS[r.Status] ?? r.Status}</span>${r.AssignedPlayerNames.length ? `<span class="secondary">${r.AssignedPlayerNames.map(esc).join(", ")}</span>` : ""}` : '<span class="hint">Not in a pass</span>'}</td>
        <td><button class="btn btn-quiet" type="button" data-action="tc-case-delete" data-id="${c.id}">Remove</button></td>
      </tr>`;
    }).join("");
    const k = pass?.counts;
    return `
    <section class="section">
      <div class="section-head"><div><h2>${esc(p.Name)}</h2><p>${esc(p.Description || "")}</p>
        ${pass ? `<p><strong>${esc(pass.Name)}</strong> ${pass.WasManuallyClosed ? "(closed)" : "(open)"}: ${k.NumPassedTestCases} passed, ${k.NumFailedTestCases} failed, ${k.NumBlockedTestCases} blocked, ${k.NumUntestedTestCases} to go of ${k.NumTestCases}</p>` : '<p class="hint">No test pass yet: start one so testers see these in the game.</p>'}</div>
        <div class="edit-actions">
          <button class="btn btn-primary" type="button" data-action="tc-pass-start" data-id="${p.Id}">Start a test pass</button>
          ${pass && !pass.WasManuallyClosed ? `<button class="btn" type="button" data-action="tc-pass-close" data-id="${pass.Id}">Close the pass</button>` : ""}
          <button class="btn btn-danger" type="button" data-action="tc-plan-delete" data-id="${p.Id}">Delete plan</button>
        </div></div>
      <div class="panel"><table class="table">
        <thead><tr><th>Test case</th><th>Status</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="3"><span class="secondary">No test cases yet.</span></td></tr>'}</tbody>
      </table></div>
      <form class="panel edit" data-form="tc-case" data-id="${p.Id}" novalidate>
        <div class="pair">
          <div class="field"><label>New test case</label><input class="input" name="title" maxlength="200" placeholder="What to check, e.g. Private Rec Center loads"></div>
          <div class="field"><label>Room</label><input class="input" name="roomName" maxlength="120" placeholder="Optional"></div>
        </div>
        <div class="field"><label>Steps and what should happen</label><textarea class="input" name="description" rows="2" maxlength="4000"></textarea></div>
        <div class="pair">
          <div class="field"><label>Tags</label><input class="input" name="tags" placeholder="bug, store, rooms"></div>
          <div class="field"><label>Link</label><input class="input" name="link" maxlength="500" placeholder="Optional"></div>
        </div>
        <button class="btn" type="submit">Add test case</button>
      </form>
    </section>`;
  };
  return head + newPlan + (plans.length ? plans.map(planBlock).join("") : '<section class="section"><div class="panel"><div class="empty"><strong>No test plans yet</strong>Make one above.</div></div></section>');
}

async function tcCall(method, path, body, done) {
  try { await call(method, path, body); ui.testcases = await call("GET", "/testcases"); render(); if (done) toast(done); } catch (err) { toast(err.message); }
}

// ---- the store: each storefront's items, prices and what's featured ----

const STORE_KINDS = { avatar: "Clothing", equipment: "Equipment skin", consumable: "Consumable", random: "Random box", other: "Other" };
const STORE_SHOWN = 150;
// ---- Skins: custom equipment skins (GET /skins). The game side is in kb/systems/equipment-skins.md ----
const SKIN_SLOT_INFO = {
  base: ["Colour", "What the tool looks like: its paint."],
  normal: ["Normal map", "Fake surface detail (scratches, seams, weave) that catches the light. Can be made from the colour map."],
  spec: ["Shine", "Where it is shiny and how sharp the shine is (colour = how reflective, transparency = how glossy)."],
  emission: ["Glow", "Parts that light up on their own. Leave empty for none."],
  tint: ["Team colour area", "White where the tool takes on the holder's team colour when it is picked up (the default Maker Pen's orange parts), black where it keeps your colours. All black: no team colour anywhere. Empty keeps the area of what it starts from."],
};
const toolLabel = (prefab) => prefab.replace(/^\[|\]$/g, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
const skinTextureUrl = (s, slot) => `api/skins/${s.guid}/textures/${slot}?v=${s.textures[slot]}`;
// What a skin starts from: one of its tool's entries (the first, guid "", is the default item: the tool with no skin).
const skinToolOf = (s) => ui.skins.tools.find((t) => t.prefabName === s.prefabName);
const skinBaseOf = (s) => skinToolOf(s)?.skins.find((b) => b.guid === s.baseGuid);
const skinTemplateUrl = (base, slot) => (base?.templates.includes(slot) ? `api/skins/templates/${encodeURIComponent(base.key)}/${slot}` : null);

function skinsPage() {
  const v = ui.skins;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Custom Skins</h1>
      <p class="lede">The skin builder. Pick an item, give it textures, and add your own models to it. Players with the Blueprint patch see the skin; gift it like any other.</p>
    </header>`;
  if (!v) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const s = v.skins.find((x) => x.guid === ui.skinView) ?? v.skins[0] ?? null;
  if (!s) return head + `
    <section class="section skin-builder">
      <div class="sb-bar"><button class="btn btn-primary" type="button" data-action="skin-new">New skin</button><span class="hint">No custom skins yet.</span></div>
    </section>`;
  const tool = skinToolOf(s), dirty = !!ui.skinScene[s.guid]?.dirty;
  return head + `
    <section class="section skin-builder skin-card" data-skin="${s.guid}">
      <form class="sb-bar" data-form="skin-edit" data-guid="${s.guid}" novalidate>
        <label class="sb-field">Skin
          <select class="select" data-action-select="skin-pick" aria-label="Which skin to work on">${v.skins.map((x) => `<option value="${x.guid}"${x === s ? " selected" : ""}>${esc(x.name)} (${esc(toolLabel(x.prefabName))})</option>`).join("")}</select></label>
        <button class="btn btn-quiet" type="button" data-action="skin-new">New skin</button>
        <label class="sb-field sb-grow">Name <input class="input" name="name" data-skin-name="${s.guid}" value="${esc(skinNameDrafts[s.guid] ?? s.name)}" maxlength="60"></label>
        <label class="sb-field">Item
          <select class="select" name="tool" data-action-select="skin-item" aria-label="The item this skin is for">${v.tools.map((t) => `<option value="${esc(t.prefabName)}"${t === tool ? " selected" : ""}>${esc(toolLabel(t.prefabName))}</option>`).join("")}</select></label>
        <label class="sb-field">Base skin
          <select class="select" name="baseGuid" data-action-select="skin-base" aria-label="The game skin whose textures it starts from">${(tool?.skins ?? []).map((b) => `<option value="${esc(b.guid)}"${b.guid === s.baseGuid ? " selected" : ""}>${esc(b.guid === "" ? "None (the plain item)" : b.name)}</option>`).join("")}</select></label>
        <label class="check"><input type="checkbox" name="enabled"${s.enabled ? " checked" : ""}> In the game</label>
        <button class="btn${dirty ? " btn-primary" : ""}" type="submit" data-skin-save>${dirty ? "Save changes" : "Save"}</button>
        <button class="btn btn-quiet" type="button" data-action="skin-delete" data-guid="${s.guid}">Delete</button>
      </form>
      ${skinSceneHtml(s)}
    </section>`;
}

// ---- the skin builder's scene: a tree of what is on the tool, a 3D view to turn around, and Move / Rotate / Scale
// tools for the skin's own attachments (hold Ctrl to snap). Plain WebGL, no library: the panel works with no internet.
// One scene is live at a time (ui.skinView). The space is the tool's own model space, the one its OBJ files are in.

// A Wavefront OBJ as flat triangles: positions, texture coordinates and normals per corner, and where each group starts.
function parseObj(text) {
  const v = [], vt = [], vn = [], pos = [], uv = [], nor = [], from = [], groups = [];
  const byMaterial = /^usemtl /m.test(text);
  let group = null;
  const at = (s, n) => { const i = parseInt(s, 10); return Number.isNaN(i) ? -1 : i < 0 ? n + i : i - 1; };
  for (const raw of text.split("\n")) {
    const p = raw.trim().split(/\s+/);
    if (p[0] === "v") v.push(+p[1], +p[2], +p[3]);
    else if (p[0] === "vt") vt.push(+p[1], +p[2]);
    else if (p[0] === "vn") vn.push(+p[1], +p[2], +p[3]);
    else if ((p[0] === "usemtl") === byMaterial && (p[0] === "usemtl" || p[0] === "g")) {
      group = groups.find((g) => g.name === (p[1] ?? "")) ?? null;
      if (!group) groups.push(group = { name: p[1] ?? "", corners: [] });
    } else if (p[0] === "f" && p.length >= 4) {
      if (!group) groups.push(group = { name: "", corners: [] });
      const face = p.slice(1).map((c) => { const [a, b, n] = c.split("/"); return [at(a, v.length / 3), b ? at(b, vt.length / 2) : -1, n ? at(n, vn.length / 3) : -1]; });
      if (face.some((c) => c[0] < 0 || c[0] >= v.length / 3)) continue;
      for (let i = 1; i + 1 < face.length; i++) group.corners.push(face[0], face[i], face[i + 1]);
    }
  }
  const out = [];
  for (const g of groups) {
    if (!g.corners.length) continue;
    out.push({ name: g.name, start: pos.length / 3, count: g.corners.length });
    for (let i = 0; i < g.corners.length; i += 3) {
      const tri = [g.corners[i], g.corners[i + 1], g.corners[i + 2]];
      const P = tri.map((c) => [v[c[0] * 3], v[c[0] * 3 + 1], v[c[0] * 3 + 2]]);
      // a corner without a normal gets its triangle's
      const e1 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]], e2 = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
      const flat = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      tri.forEach((c, k) => {
        pos.push(...P[k]);
        from.push(c[0]);
        uv.push(c[1] >= 0 ? vt[c[1] * 2] : 0, c[1] >= 0 ? vt[c[1] * 2 + 1] : 0);
        nor.push(...(c[2] >= 0 ? [vn[c[2] * 3], vn[c[2] * 3 + 1], vn[c[2] * 3 + 2]] : flat));
      });
    }
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), normals: new Float32Array(nor), from, groups: out, points: v.length / 3 };   // from: each corner's point in the file
}

const skinView = { guid: null, gl: null, program: null, lines: null, meshes: [], texture: null, hasTexture: false, yaw: 0.7, pitch: 0.25, zoom: 1, centre: [0, 0, 0], radius: 1, token: 0, mvp: null, rot: null, dist: 1 };
const VIEW_VS = `attribute vec3 p; attribute vec2 t; attribute vec3 n; uniform mat4 mvp; uniform mat4 model; uniform mat4 rot; varying vec2 vt; varying vec3 vn;
  void main() { vt = t; vn = mat3(rot) * mat3(model) * n; gl_Position = mvp * model * vec4(p, 1.0); }`;
// look: 0 the texture, 1 plain (an extra material of the tool), 2 one colour, 3 that colour exactly (no light: for picking). lift: the picked attachment, a little brighter.
const VIEW_FS = `precision mediump float; varying vec2 vt; varying vec3 vn; uniform sampler2D tex; uniform float look; uniform vec3 tint; uniform float lift;
  void main() { vec3 n = normalize(vn); float light = 0.42 + 0.58 * max(dot(n, normalize(vec3(0.35, 0.6, 0.72))), 0.0) + 0.12 * max(dot(n, vec3(-0.6, -0.2, 0.3)), 0.0);
    vec3 c = look < 0.5 ? texture2D(tex, vt).rgb : look < 1.5 ? vec3(0.55, 0.62, 0.72) : tint; gl_FragColor = look > 2.5 ? vec4(tint, 1.0) : vec4(c * light + lift, 1.0); }`;
const LINE_VS = `attribute vec3 p; uniform mat4 mvp; void main() { gl_Position = mvp * vec4(p, 1.0); }`;
const LINE_FS = `precision mediump float; uniform vec3 col; void main() { gl_FragColor = vec4(col, 1.0); }`;
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function mat4mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
// Where an attachment sits: moved, then turned (z, then x, then y: the order the game uses for its three angles), then sized.
function attachmentMatrix(a) {
  const [rx, ry, rz] = a.rotation.map((d) => (d * Math.PI) / 180);
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  const X = [1, 0, 0, 0, 0, cx, sx, 0, 0, -sx, cx, 0, 0, 0, 0, 1], Y = [cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1], Z = [cz, sz, 0, 0, -sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const m = mat4mul(Y, mat4mul(X, Z));
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] *= a.scale[c];
  m[12] = a.position[0]; m[13] = a.position[1]; m[14] = a.position[2];
  return m;
}

// ---- the scene being edited: the saved skin's, with whatever has been moved and not saved yet ----
const sceneOf = (s) => (ui.skinScene[s.guid] ??= {
  attachments: s.attachments.map((a) => ({ ...a, position: [...a.position], rotation: [...a.rotation], scale: [...a.scale] })), objects: { ...s.objects }, dirty: false,
});
const viewedSkin = () => ui.skins?.skins.find((x) => x.guid === skinView.guid) ?? null;
const pickedAttachment = () => { const s = viewedSkin(); return s ? sceneOf(s).attachments.find((a) => a.id === ui.skinPicked) ?? null : null; };
const sceneNumber = (x) => String(Math.round(x * 10000) / 10000);
function sceneChanged() {
  const s = viewedSkin();
  if (!s) return;
  sceneOf(s).dirty = true;
  const save = document.querySelector(`[data-skin="${s.guid}"] [data-skin-save]`);
  if (save) { save.classList.add("btn-primary"); save.textContent = "Save changes"; }
  const h = sceneHistory(s.guid), undo = document.querySelector('[data-action="scene-undo"]'), redo = document.querySelector('[data-action="scene-redo"]');
  if (undo) undo.disabled = !h.undo.length;
  if (redo) redo.disabled = !h.redo.length;
  drawSkinView();
}
// Undo (Ctrl+Z) and redo (Ctrl+Y, Ctrl+Shift+Z): the scene as it was before each change. A model that was added or
// deleted since stays as it is now: those are files on the server, not part of what is undone.
const sceneHistory = (guid) => (ui.skinUndo[guid] ??= { undo: [], redo: [] });
const scenePicture = (scene) => JSON.stringify({ attachments: scene.attachments, objects: scene.objects });
function sceneRemember() {
  const s = viewedSkin();
  if (!s) return;
  const h = sceneHistory(s.guid);
  h.undo.push(scenePicture(sceneOf(s)));
  if (h.undo.length > 200) h.undo.shift();
  h.redo.length = 0;
}
// several changes that are one thing to undo (typing a number, dragging a colour): remembered once, until the box is left
let sceneEditing = null;
function sceneRememberOnce(el) { if (sceneEditing !== el) { sceneEditing = el; sceneRemember(); } }
document.addEventListener("focusout", () => { sceneEditing = null; });
function sceneUndo(redo = false) {
  const s = viewedSkin();
  if (!s) return;
  const h = sceneHistory(s.guid), from = redo ? h.redo : h.undo, scene = sceneOf(s);
  if (!from.length) return toast(redo ? "Nothing to redo" : "Nothing to undo");
  (redo ? h.undo : h.redo).push(scenePicture(scene));
  const was = JSON.parse(from.pop());
  scene.attachments = scene.attachments.map((now) => { const then = was.attachments.find((x) => x.id === now.id); return then ? { ...then, model: now.model, texture: now.texture } : now; });
  scene.objects = was.objects;
  scene.dirty = true;
  sceneEditing = null;
  render();
}
document.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || currentPage() !== "skins" || !viewedSkin() || document.querySelector("dialog[open]")) return;
  const key = event.key.toLowerCase(), redo = key === "y" || (key === "z" && event.shiftKey);
  if (key !== "z" && key !== "y") return;
  // (in a box where text is typed, Ctrl+Z belongs to the typing)
  const t = event.target;
  if (t.matches?.("textarea, select") || (t.matches?.("input") && !t.dataset.sceneField && !["checkbox", "color", "file"].includes(t.type))) return;
  event.preventDefault();
  if (t.dataset?.sceneField) t.blur();
  sceneUndo(redo);
});

// the inspector's boxes follow what the tools did
function sceneFields() {
  const a = pickedAttachment();
  if (!a) return;
  for (const el of document.querySelectorAll("[data-scene-field]")) if (el !== document.activeElement) el.value = sceneNumber(a[el.dataset.sceneField][Number(el.dataset.i)]);
}
function saveSkinScene(guid) {
  const draft = ui.skinScene[guid];
  if (!draft?.dirty) return Promise.resolve();
  return call("PATCH", `/skins/${guid}/scene`, {
    attachments: draft.attachments.map(({ id, name, position, rotation, scale, look, color, visible }) => ({ id, name, position, rotation, scale, look, color, visible })), objects: draft.objects,
  }).then((v) => { ui.skins = v; delete ui.skinScene[guid]; });
}

const SCENE_TOOLS = [["look", "View", "Q", "Only look around: drag turns the view"], ["move", "Move", "W", "Drag an arrow to move along it, a square to slide in that plane, the middle to move freely"], ["rotate", "Rotate", "E", "Drag a ring to turn around its direction"], ["scale", "Scale", "R", "Drag a box to stretch that direction, the middle one to size it all"]];

// The builder under the bar, laid out like an editor: what is in the scene (left), the scene (middle), and what is
// picked (right): the item itself -> its textures; one of your models -> where it sits and what it looks like.
function skinSceneHtml(s) {
  const scene = sceneOf(s), picked = scene.attachments.find((a) => a.id === ui.skinPicked) ?? null;
  const base = skinBaseOf(s), plain = skinToolOf(s)?.skins[0];
  const hierarchy = `
    <div class="scene-tree" role="tree" aria-label="What is on ${esc(s.name)}">
      <div class="scene-head"><strong>Hierarchy</strong>
        <label class="btn btn-primary scene-add">Import model<input type="file" accept=".obj" hidden data-action-file="scene-add" data-guid="${s.guid}"></label></div>
      <div class="scene-node scene-root${picked ? "" : " is-picked"}" role="treeitem" aria-selected="${!picked}">
        <button class="scene-pick" type="button" data-action="scene-pick" data-id="" title="The item itself: its textures">${esc(toolLabel(s.prefabName))}</button></div>
      ${scene.attachments.map((a) => `
        <div class="scene-node scene-leaf${a === picked ? " is-picked" : ""}" role="treeitem" aria-selected="${a === picked}">
          ${ui.skinRenaming === a.id
            ? `<input class="input scene-rename" value="${esc(a.name)}" maxlength="40" data-scene-rename="${a.id}" aria-label="New name for ${esc(a.name)}">`
            : `<button class="scene-pick" type="button" data-action="scene-pick" data-id="${a.id}" title="Click to pick, double-click (or F2) to rename">${esc(a.name)}</button>`}
          <label class="check" title="Shown on the skin"><input type="checkbox" data-scene-visible="${a.id}"${a.visible ? " checked" : ""} aria-label="${esc(a.name)} is shown"></label>
        </div>`).join("")}
      ${scene.attachments.length ? "" : '<p class="hint scene-empty">Import a model (.obj) to put it on the item. Then move it, copy it and give it its own texture.</p>'}
    </div>`;

  // ---- the inspector: the item's textures ----
  const slot = (key) => {
    const [label] = SKIN_SLOT_INFO[key], has = s.textures[key] !== null, start = skinTemplateUrl(base, key);
    return `
      <div class="insp-slot">
        <div class="insp-thumb${has || start ? "" : " is-empty"}">${has ? `<img src="${skinTextureUrl(s, key)}" alt="${label} texture" loading="lazy">` : start ? `<img class="is-base" src="${start}" alt="${label} texture of ${esc(base.name)}" loading="lazy">` : "<span>none</span>"}</div>
        <div class="insp-slot-main">
          <strong>${label}</strong><span class="hint">${has ? "yours" : start ? (s.baseGuid ? "the base skin's" : "the item's own") : "none"}</span>
          <div class="skin-slot-actions">
            <label class="btn btn-quiet">${has ? "Replace" : "Upload"}<input type="file" accept="image/png,image/jpeg" hidden data-action-file="skin-texture" data-guid="${s.guid}" data-slot="${key}"></label>
            ${key === "base" || key === "emission" || key === "tint" ? `<button class="btn btn-quiet" type="button" data-action="skin-texture-edit" data-guid="${s.guid}" data-slot="${key}">Edit</button>` : ""}
            ${start && !has ? `<a class="btn btn-quiet" href="${start}" download="${esc((base?.name ?? "base").replace(/[^\w -]/g, ""))} ${key}.png">Download</a>` : ""}
            ${has ? `<button class="btn btn-quiet" type="button" data-action="skin-texture-remove" data-guid="${s.guid}" data-slot="${key}">Remove</button>` : ""}
          </div>
        </div>
      </div>`;
  };
  const n = ui.skinNormal;
  const colourSource = s.textures.base !== null ? skinTextureUrl(s, "base") : skinTemplateUrl(base, "base");
  const itemInspector = `
    <div class="insp">
      <h3>Textures</h3>
      ${["base", "normal", "spec", "emission"].map(slot).join("")}
      <details class="insp-box" data-action-toggle="skin-normal-open"${ui.skinNormalOpen ? " open" : ""}>
        <summary>Normal map generator</summary>
        ${colourSource ? `
        <p class="hint">Makes the normal map from the colour texture: bright parts stand out, dark parts sink in.</p>
        <label class="insp-range">Strength <input type="range" min="0.5" max="20" step="0.5" value="${n.strength}" data-normal="strength"><output>${n.strength}</output></label>
        <label class="insp-range">Smoothness <input type="range" min="0" max="8" step="0.5" value="${n.smooth}" data-normal="smooth"><output>${n.smooth}</output></label>
        <label class="insp-range">Detail <input type="range" min="0" max="4" step="0.25" value="${n.detail}" data-normal="detail"><output>${n.detail}</output></label>
        <label class="check"><input type="checkbox" data-normal="invert"${n.invert ? " checked" : ""}> Dark parts stand out instead</label>
        <canvas class="insp-normal" width="256" height="256" data-normal-preview data-source="${esc(colourSource)}" role="img" aria-label="Preview of the normal map"></canvas>
        <button class="btn" type="button" data-action="skin-normal-use" data-guid="${s.guid}">Use this normal map</button>` : `<p class="hint">Give the skin a colour texture first: the normal map is made from it.</p>`}
      </details>
      <details class="insp-box" data-action-toggle="skin-advanced-open"${ui.skinAdvancedOpen ? " open" : ""}>
        <summary>More</summary>
        ${slot("tint")}
        <p class="hint">Team colour area: white where the item takes the holder's team colour, black where it keeps yours.</p>
        ${plain?.templates.length && s.baseGuid ? `<p class="hint">Base skin: ${esc(base?.name ?? "")}. Its textures show wherever you haven't put your own.</p>` : ""}
        ${s.objectNames.length ? `<p><strong>The item's built-in extras</strong></p>${s.objectNames.map((name) => `
          <label class="insp-range">${esc(name.replace(/_/g, " "))}
            <select class="select scene-mini" data-scene-object="${esc(name)}" aria-label="${esc(name)}">${[["", "as it starts"], ["on", "on"], ["off", "off"]].map(([value, label]) => `<option value="${value}"${(scene.objects[name] ?? "") === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>`).join("")}` : ""}
        <p><strong>Snapping (hold Ctrl)</strong></p>
        <label class="insp-range">Grid <input class="input" type="number" min="0.001" step="0.005" value="${ui.skinSnap.move}" data-scene-snap="move"></label>
        <label class="insp-range">Angle <input class="input" type="number" min="1" step="5" value="${ui.skinSnap.rotate}" data-scene-snap="rotate"></label>
        <label class="insp-range">Size <input class="input" type="number" min="0.01" step="0.05" value="${ui.skinSnap.scale}" data-scene-snap="scale"></label>
      </details>
    </div>`;

  // ---- the inspector: one of your models ----
  const vec = (label, field, a, step) => `
    <div class="scene-row"><span>${label}</span>${["X", "Y", "Z"].map((axis, i) => `<label class="scene-axis scene-axis-${axis}">${axis}<input class="input" type="number" step="${step}" value="${sceneNumber(a[field][i])}" data-scene-field="${field}" data-i="${i}" aria-label="${label} ${axis}"></label>`).join("")}</div>`;
  const modelInspector = (a) => `
    <div class="insp">
      <h3>${esc(a.name)}</h3>
      ${vec("Position", "position", a, 0.005)}
      ${vec("Rotation", "rotation", a, 5)}
      ${vec("Size", "scale", a, 0.1)}
      <h3>Texture</h3>
      <div class="insp-slot">
        <div class="insp-thumb${a.look === "own" && a.texture !== null ? "" : " is-empty"}"${a.look === "color" ? ` style="background:${esc(a.color)}"` : ""}>${a.look === "own" && a.texture !== null ? `<img src="api/skins/${s.guid}/attachments/${a.id}/texture?v=${a.texture}" alt="Texture of ${esc(a.name)}" loading="lazy">` : a.look === "skin" ? "<span>the item's</span>" : ""}</div>
        <div class="insp-slot-main">
          <select class="select" data-scene-look aria-label="What the model looks like">
            ${[["color", "One colour"], ["own", "Its own texture"], ["skin", "The item's colour texture"]].map(([value, label]) => `<option value="${value}"${a.look === value ? " selected" : ""}>${label}</option>`).join("")}
          </select>
          <div class="skin-slot-actions">
            ${a.look === "color" ? `<input type="color" value="${esc(a.color)}" data-scene-colour aria-label="Model colour">` : ""}
            ${a.look === "own" ? `<label class="btn btn-quiet">${a.texture !== null ? "Replace" : "Upload"}<input type="file" accept="image/png,image/jpeg" hidden data-action-file="scene-texture" data-guid="${s.guid}" data-id="${a.id}"></label>` : ""}
            ${a.look === "own" && a.texture !== null ? `<button class="btn btn-quiet" type="button" data-action="scene-texture-edit" data-guid="${s.guid}" data-id="${a.id}">Edit</button>` : ""}
          </div>
        </div>
      </div>
      <div class="skin-slot-actions">
        <button class="btn" type="button" data-action="scene-duplicate" data-guid="${s.guid}" data-id="${a.id}" title="Ctrl+D">Duplicate</button>
        <button class="btn btn-quiet" type="button" data-action="scene-rename" data-id="${a.id}">Rename</button>
        <button class="btn btn-quiet" type="button" data-action="scene-reset" data-id="${a.id}">Reset place</button>
        <a class="btn btn-quiet" href="api/skins/${s.guid}/attachments/${a.id}/model" download="${esc(a.name)}.obj">Download</a>
        <button class="btn btn-quiet" type="button" data-action="scene-delete" data-guid="${s.guid}" data-id="${a.id}" title="Delete">Delete</button>
      </div>
    </div>`;

  const tool = ui.skinTool3d, h = sceneHistory(s.guid);
  return `
    <div class="sb-grid">
      ${hierarchy}
      <div class="scene-main">
        <div class="scene-toolbar" role="toolbar" aria-label="Scene tools">
          ${SCENE_TOOLS.map(([key, label, letter, what]) => `<button class="btn${tool === key ? " btn-primary" : " btn-quiet"}" type="button" data-action="scene-tool" data-tool="${key}" aria-pressed="${tool === key}" title="${what}">${label} <kbd>${letter}</kbd></button>`).join("")}
          <span class="scene-snap" title="Ctrl+S save. Ctrl+Z undo, Ctrl+Y redo. Ctrl+C and Ctrl+V copy and paste the picked model, Ctrl+D duplicates it, Delete removes it. Q W E R pick the tool, F looks at the picked model.">Hold Ctrl to snap · hover for keys</span>
          <button class="btn btn-quiet" type="button" data-action="scene-undo" title="Undo (Ctrl+Z)"${h.undo.length ? "" : " disabled"}>Undo</button>
          <button class="btn btn-quiet" type="button" data-action="scene-redo" title="Redo (Ctrl+Y)"${h.redo.length ? "" : " disabled"}>Redo</button>
        </div>
        <figure class="skin-view"><canvas width="900" height="600" data-skin-view="${s.guid}" tabindex="0" role="img" aria-label="3D view of ${esc(s.name)}. Arrow keys turn it; Q, W, E and R pick a tool; F looks at the picked model."></canvas>
          <figcaption class="hint" data-skin-view-note>Loading the models...</figcaption></figure>
      </div>
      ${picked ? modelInspector(picked) : itemInspector}
    </div>`;
}

// ---- the normal map generator: a height map read off the colour texture, with sliders ----
// strength: how deep; smooth: blur before reading (kills speckle); detail: a second, finer pass added on top.
function normalMapCanvas(img, { strength, smooth, detail, invert }, max) {
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const heights = (blur) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.filter = blur > 0 ? `blur(${(blur * w / 1024).toFixed(2)}px)` : "none";
    x.drawImage(img, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data, out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255 * (invert ? -1 : 1);
    return out;
  };
  const broad = heights(smooth * 2), fine = detail > 0 ? heights(0) : null;
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d"), out = ctx.createImageData(w, h);
  const slope = (m, x, y) => [m[y * w + (x + 1) % w] - m[y * w + (x + w - 1) % w], m[((y + 1) % h) * w + x] - m[((y + h - 1) % h) * w + x]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let [dx, dy] = slope(broad, x, y);
    if (fine) { const f = slope(fine, x, y); dx += f[0] * detail * 0.5; dy += f[1] * detail * 0.5; }
    const nx = -dx * strength, ny = dy * strength, len = Math.hypot(nx, ny, 1), i = (y * w + x) * 4;   // rows run downwards, the map's green runs up
    out.data[i] = Math.round((nx / len * 0.5 + 0.5) * 255); out.data[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255); out.data[i + 2] = Math.round((1 / len * 0.5 + 0.5) * 255); out.data[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return canvas;
}
let normalPreviewTimer = 0;
function normalPreview() {
  clearTimeout(normalPreviewTimer);
  normalPreviewTimer = setTimeout(async () => {
    const target = document.querySelector("[data-normal-preview]");
    if (!target) return;
    const img = await lookImage(target.dataset.source);
    if (!img || !target.isConnected) return;
    target.getContext("2d").drawImage(normalMapCanvas(img, ui.skinNormal, 256), 0, 0, 256, 256);
  }, 60);
}

function drawSkinView() {
  const { gl } = skinView;
  if (!gl || !gl.canvas.isConnected) return;
  const w = gl.canvas.width, h = gl.canvas.height;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const cy = Math.cos(skinView.yaw), sy = Math.sin(skinView.yaw), cp = Math.cos(skinView.pitch), sp = Math.sin(skinView.pitch);
  const rotY = new Float32Array([cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1]);
  const rotX = new Float32Array([1, 0, 0, 0, 0, cp, sp, 0, 0, -sp, cp, 0, 0, 0, 0, 1]);
  const rot = mat4mul(rotX, rotY);
  const [cx, cyy, cz] = skinView.centre, dist = (skinView.radius * 2.9) / skinView.zoom;
  const toCentre = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cx, -cyy, -cz, 1]);
  const back = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -dist, 1]);
  const f = 1 / Math.tan(0.35), near = dist / 50, far = dist * 4 + skinView.radius * 8;
  const proj = new Float32Array([f / (w / h), 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
  const mvp = mat4mul(proj, mat4mul(back, mat4mul(rot, toCentre)));
  Object.assign(skinView, { mvp, rot, dist });
  const scene = viewedSkin() ? sceneOf(viewedSkin()) : null;
  gl.useProgram(skinView.program);
  const u = (name) => gl.getUniformLocation(skinView.program, name);
  gl.uniformMatrix4fv(u("mvp"), false, mvp);
  gl.uniformMatrix4fv(u("rot"), false, rot);
  gl.enable(gl.DEPTH_TEST);
  gl.activeTexture(gl.TEXTURE0);
  for (const m of skinView.meshes) {
    const a = m.attachment ? scene?.attachments.find((x) => x.id === m.attachment) : null;
    if (m.attachment && (!a || !a.visible)) continue;
    for (const [name, buffer, size] of [["p", m.pos, 3], ["t", m.uv, 2], ["n", m.nor, 3]]) {
      const loc = gl.getAttribLocation(skinView.program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    }
    gl.uniformMatrix4fv(u("model"), false, a ? attachmentMatrix(a) : m.matrix ?? IDENTITY);
    gl.uniform1f(u("lift"), a && a.id === ui.skinPicked ? 0.1 : 0);
    if (a) {
      // an attachment: the skin's texture, its own picture, or one colour
      const own = a.look === "own" && m.texture, skin = a.look === "skin" && skinView.hasTexture;
      gl.bindTexture(gl.TEXTURE_2D, own ? m.texture : skinView.texture);
      gl.uniform1f(u("look"), own || skin ? 0 : 2);
      gl.uniform3fv(u("tint"), [1, 3, 5].map((i) => parseInt(a.color.slice(i, i + 2), 16) / 255));
      gl.drawArrays(gl.TRIANGLES, 0, m.count);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, skinView.texture);
      // the first group wears the skin's texture; any others are extra materials (glass, glow): shown plain
      // (one of the tool's own attachment sets has materials of its own, which aren't the skin's: shown plain too)
      m.groups.forEach((g, i) => { gl.uniform1f(u("look"), i === 0 && skinView.hasTexture && !m.extra ? 0 : 1); gl.drawArrays(gl.TRIANGLES, g.start, g.count); });
    }
  }
  drawGizmo();
}

// ---- the handles on the picked attachment, like Unity's: arrows and squares to move, rings to rotate, boxes to scale.
// They keep their size on screen. Red is x, green y, blue z; the one under the pointer turns yellow.
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const AXIS_COLOURS = [[0.93, 0.27, 0.3], [0.45, 0.83, 0.25], [0.25, 0.52, 1]];
const gizmoSize = () => skinView.dist * 0.17;
// the handle space -> the scene: at the attachment, sized for the screen; turned with it for Scale (which stretches its own directions)
function gizmoMatrix(a) {
  const L = gizmoSize(), turned = ui.skinTool3d === "scale";
  return attachmentMatrix({ position: a.position, rotation: turned ? a.rotation : [0, 0, 0], scale: [L, L, L] });
}
const transformPoint = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
// simple solid shapes, as triangles
function boxTriangles(min, max) {
  const [a, b, c] = min, [d, e, f] = max, P = [[a, b, c], [d, b, c], [d, e, c], [a, e, c], [a, b, f], [d, b, f], [d, e, f], [a, e, f]];
  return [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]].flatMap(([i, j, k, l]) => [P[i], P[j], P[k], P[i], P[k], P[l]]).flat();
}
const alongAxis = (i, along, u, v) => { const p = [0, 0, 0]; p[i] = along; p[(i + 1) % 3] = u; p[(i + 2) % 3] = v; return p; };
function coneTriangles(i, from, to, radius) {
  const out = [];
  for (let k = 0; k < 14; k++) {
    const t0 = (k / 14) * 2 * Math.PI, t1 = ((k + 1) / 14) * 2 * Math.PI;
    const A = alongAxis(i, from, Math.cos(t0) * radius, Math.sin(t0) * radius), B = alongAxis(i, from, Math.cos(t1) * radius, Math.sin(t1) * radius);
    out.push(...A, ...B, ...alongAxis(i, to, 0, 0), ...A, ...alongAxis(i, from, 0, 0), ...B);
  }
  return out;
}
const RING_STEPS = 64;
const ringPoint = (i, k, radius = 1) => { const t = (k / RING_STEPS) * 2 * Math.PI; return alongAxis(i, 0, Math.cos(t) * radius, Math.sin(t) * radius); };
function ringTriangles(i) {
  const out = [], w = 0.014;
  for (let k = 0; k < RING_STEPS; k++) {
    // a flat band and an upright band, so the ring has some width from every side
    const a0 = ringPoint(i, k, 1 - w), a1 = ringPoint(i, k, 1 + w), b0 = ringPoint(i, k + 1, 1 - w), b1 = ringPoint(i, k + 1, 1 + w);
    out.push(...a0, ...a1, ...b1, ...a0, ...b1, ...b0);
    const c0 = ringPoint(i, k), c1 = ringPoint(i, k + 1), up = alongAxis(i, w, 0, 0), lift = (p, s) => [p[0] + up[0] * s, p[1] + up[1] * s, p[2] + up[2] * s];
    out.push(...lift(c0, -1), ...lift(c0, 1), ...lift(c1, 1), ...lift(c0, -1), ...lift(c1, 1), ...lift(c1, -1));
  }
  return out;
}
// each tool's handles: what to draw, and the shape used to tell whether the pointer is on it
const GIZMOS = {
  move: [
    ...[0, 1, 2].map((i) => ({ id: "axis" + i, axis: i, colour: AXIS_COLOURS[i], line: [[0, 0, 0], AXES[i]], triangles: [...boxTriangles(alongAxis(i, 0.12, -0.011, -0.011), alongAxis(i, 0.8, 0.011, 0.011)), ...coneTriangles(i, 0.78, 1, 0.06)] })),
    // a square between two arrows slides in their plane (and wears the colour of the direction it leaves alone)
    ...[0, 1, 2].map((i) => { const q = [alongAxis(i, 0, 0.2, 0.2), alongAxis(i, 0, 0.42, 0.2), alongAxis(i, 0, 0.42, 0.42), alongAxis(i, 0, 0.2, 0.42)]; return { id: "plane" + i, plane: i, colour: AXIS_COLOURS[i], quad: q, triangles: [...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]] }; }),
    { id: "free", colour: [0.85, 0.85, 0.85], point: [0, 0, 0], triangles: boxTriangles([-0.05, -0.05, -0.05], [0.05, 0.05, 0.05]) },
  ],
  rotate: [0, 1, 2].map((i) => ({ id: "ring" + i, axis: i, colour: AXIS_COLOURS[i], ring: i, triangles: ringTriangles(i) })),
  scale: [
    ...[0, 1, 2].map((i) => ({ id: "axis" + i, axis: i, colour: AXIS_COLOURS[i], line: [[0, 0, 0], AXES[i]], triangles: [...boxTriangles(alongAxis(i, 0.1, -0.011, -0.011), alongAxis(i, 0.9, 0.011, 0.011)), ...boxTriangles(alongAxis(i, 0.88, -0.06, -0.06), alongAxis(i, 1, 0.06, 0.06))] })),
    { id: "free", colour: [0.85, 0.85, 0.85], point: [0, 0, 0], triangles: boxTriangles([-0.07, -0.07, -0.07], [0.07, 0.07, 0.07]) },
  ],
};
for (const tool of Object.values(GIZMOS)) for (const h of tool) h.data = new Float32Array(h.triangles);

function drawGizmo() {
  const { gl } = skinView, a = pickedAttachment(), handles = GIZMOS[ui.skinTool3d];
  if (!a || !a.visible || !handles) return;
  gl.disable(gl.DEPTH_TEST);
  gl.useProgram(skinView.lines);
  gl.uniformMatrix4fv(gl.getUniformLocation(skinView.lines, "mvp"), false, mat4mul(skinView.mvp, gizmoMatrix(a)));
  const loc = gl.getAttribLocation(skinView.lines, "p");
  gl.bindBuffer(gl.ARRAY_BUFFER, skinView.lineBuffer);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  for (const h of handles) {
    const hot = skinView.hot === h.id;
    gl.bufferData(gl.ARRAY_BUFFER, h.data, gl.DYNAMIC_DRAW);
    gl.uniform3fv(gl.getUniformLocation(skinView.lines, "col"), hot ? [1, 0.92, 0.2] : h.colour);
    gl.drawArrays(gl.TRIANGLES, 0, h.data.length / 3);
  }
  gl.enable(gl.DEPTH_TEST);
}
// a point of the scene -> where it is on the canvas, in the canvas's on-screen pixels
function sceneToScreen(p, rect) {
  const m = skinView.mvp, x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  return [((x / w + 1) / 2) * rect.width, ((1 - y / w) / 2) * rect.height];
}
const segmentDistance = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)); return [Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t), t]; };
// Which handle is under the pointer (at: on-screen pixels inside the canvas), or null. Also where it was grabbed, for rings.
function gizmoAt(at, rect) {
  const a = pickedAttachment(), handles = GIZMOS[ui.skinTool3d];
  if (!a || !a.visible || !handles || !skinView.mvp) return null;
  const m = gizmoMatrix(a), screen = (p) => sceneToScreen(transformPoint(m, p), rect);
  let best = null, bestDistance = Infinity;
  const offer = (h, distance, extra) => { if (distance < bestDistance) { bestDistance = distance; best = { handle: h, ...extra }; } };
  for (const h of handles) {
    if (h.point) { const s = screen(h.point), d = Math.hypot(at[0] - s[0], at[1] - s[1]); if (d < 11) offer(h, d - 20); }   // the middle wins where handles meet
    else if (h.quad) {
      const q = h.quad.map(screen);
      let inside = true, sign = 0;
      for (let k = 0; k < 4; k++) { const p0 = q[k], p1 = q[(k + 1) % 4], cross = (p1[0] - p0[0]) * (at[1] - p0[1]) - (p1[1] - p0[1]) * (at[0] - p0[0]); if (cross !== 0) { if (sign === 0) sign = Math.sign(cross); else if (Math.sign(cross) !== sign) inside = false; } }
      if (inside) offer(h, -10);
    } else if (h.line) {
      const [d, t] = segmentDistance(at, screen(h.line[0]), screen(h.line[1]));
      if (d < 9 && t > 0.1) offer(h, d);
    } else if (h.ring !== undefined) {
      for (let k = 0; k < RING_STEPS; k++) {
        const p0 = screen(ringPoint(h.ring, k)), p1 = screen(ringPoint(h.ring, k + 1)), [d] = segmentDistance(at, p0, p1);
        if (d < 8) offer(h, d, { tangent: [p1[0] - p0[0], p1[1] - p0[1]] });   // which way along the ring is "more angle" on screen, here
      }
    }
  }
  return best;
}
// the line of sight through a point of the canvas: where the camera is, and which way it looks through that pixel
function sceneRay(at, rect) {
  const r = skinView.rot, right = [r[0], r[4], r[8]], up = [r[1], r[5], r[9]], back = [r[2], r[6], r[10]];
  const nx = (at[0] / rect.width) * 2 - 1, ny = 1 - (at[1] / rect.height) * 2, k = Math.tan(0.35), aspect = rect.width / rect.height;
  return {
    from: skinView.centre.map((c, i) => c + back[i] * skinView.dist),
    dir: [0, 1, 2].map((i) => right[i] * nx * k * aspect + up[i] * ny * k - back[i]), back,
  };
}
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function rayOnPlane(ray, point, normal) {
  const d = dot3(ray.dir, normal);
  if (Math.abs(d) < 1e-6) return null;
  const t = dot3([point[0] - ray.from[0], point[1] - ray.from[1], point[2] - ray.from[2]], normal) / d;
  return ray.from.map((f, i) => f + ray.dir[i] * t);
}
// turning: three angles <-> one turn, in the game's order (z, then x, then y), as rows of a 3 x 3
function anglesToRows(deg) {
  const m = attachmentMatrix({ position: [0, 0, 0], rotation: deg, scale: [1, 1, 1] });
  return [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]];
}
function rowsToAngles(R) {
  const sx = Math.max(-1, Math.min(1, -R[1][2])), deg = 180 / Math.PI;
  if (Math.abs(sx) > 0.99999) return [Math.asin(sx) * deg, Math.atan2(-R[2][0], R[0][0]) * deg, 0];
  return [Math.asin(sx) * deg, Math.atan2(R[0][2], R[2][2]) * deg, Math.atan2(R[1][0], R[1][1]) * deg];
}
function turnAround(axis, deg, R) {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), [x, y, z] = AXES[axis];
  const A = [[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s], [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s], [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]];
  return A.map((row) => [0, 1, 2].map((j) => row[0] * R[0][j] + row[1] * R[1][j] + row[2] * R[2][j]));
}
// Which attachment is drawn at a point of the canvas: each is drawn once in a colour of its own, and that pixel read.
function attachmentAt(at, rect) {
  const { gl } = skinView, s = viewedSkin();
  if (!gl || !s) return null;
  const scene = sceneOf(s), u = (name) => gl.getUniformLocation(skinView.program, name);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(skinView.program);
  gl.enable(gl.DEPTH_TEST);
  gl.uniform1f(u("look"), 3);
  gl.uniform1f(u("lift"), 0);
  const ids = [];
  for (const m of skinView.meshes) {
    const a = m.attachment ? scene.attachments.find((x) => x.id === m.attachment) : null;
    if (m.attachment && (!a || !a.visible)) continue;
    for (const [name, buffer, size] of [["p", m.pos, 3], ["t", m.uv, 2], ["n", m.nor, 3]]) { const loc = gl.getAttribLocation(skinView.program, name); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
    gl.uniformMatrix4fv(u("model"), false, a ? attachmentMatrix(a) : m.matrix ?? IDENTITY);
    if (a) ids.push(a.id);
    gl.uniform3fv(u("tint"), [a ? ids.length / 255 : 0, 0, 0]);   // the tool itself hides what is behind it, and is nobody
    gl.drawArrays(gl.TRIANGLES, 0, a ? m.count : m.groups.reduce((n, g) => Math.max(n, g.start + g.count), 0));
  }
  const px = new Uint8Array(4);
  gl.readPixels(Math.round((at[0] / rect.width) * gl.canvas.width), Math.round((1 - at[1] / rect.height) * gl.canvas.height), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  drawSkinView();
  return px[3] > 0 && px[0] > 0 ? ids[px[0] - 1] ?? null : null;
}

const skinPartUrl = (s, part) => (s.models[part.name] ? `api/skins/${s.guid}/models/${encodeURIComponent(part.name)}?v=${s.models[part.name]}` : part.model ? `api/skins/game-models/${encodeURIComponent(part.model)}` : null);
// The tool's own attachment sets: on or off as the scene says, else as the base skin leaves them.
const skinExtraOn = (s, name) => { const mine = sceneOf(s).objects[name] ?? ""; return mine === "on" ? true : mine === "off" ? false : !!(s.extras ?? []).find((e) => e.name === name)?.on; };
// what the view shows of the tool: every part at its full detail (not the LOD1, LOD2... copies made for far away),
// but not a part of a set that is switched off (the ball itself, under a skin that swaps it for another model)
const skinViewParts = (s) => s.parts.filter((p) => !/LOD[1-9]\d*$/i.test(p.name) && skinPartUrl(s, p) && (!p.under || skinExtraOn(s, p.under)));
const sceneFiles = new Map();   // models already fetched, so a redraw of the page doesn't fetch them again
const sceneFile = (url) => {
  if (!sceneFiles.has(url)) sceneFiles.set(url, fetch(url, { credentials: "same-origin", headers: { "x-blueprint-panel": "1" } }).then((r) => (r.ok ? r.text() : "")).catch(() => ""));
  return sceneFiles.get(url);
};

async function startSkinView() {
  const canvas = document.querySelector("[data-skin-view]");
  const s = canvas && ui.skins?.skins.find((x) => x.guid === canvas.dataset.skinView);
  if (!canvas || !s) { skinView.gl = null; return; }
  const token = ++skinView.token;
  const gl = canvas.getContext("webgl", { antialias: true, alpha: true });
  const note = canvas.parentElement.querySelector("[data-skin-view-note]");
  if (!gl) { if (note) note.textContent = "This browser can't draw 3D here."; return; }
  if (skinView.guid !== s.guid) { skinView.yaw = 0.7; skinView.pitch = 0.25; skinView.zoom = 1; }
  const program = (vs, fs) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.error("skin view shader:", gl.getShaderInfoLog(sh));
      gl.attachShader(p, sh);
    }
    gl.linkProgram(p);
    return p;
  };
  Object.assign(skinView, { guid: s.guid, gl, meshes: [], texture: gl.createTexture(), hasTexture: false, program: program(VIEW_VS, VIEW_FS), lines: program(LINE_VS, LINE_FS), lineBuffer: gl.createBuffer() });
  const picture = (texture, img) => {
    // a power-of-two copy, so it can repeat and be smoothed
    const side = Math.min(2048, 2 ** Math.round(Math.log2(Math.max(img.width, img.height))));
    const c = document.createElement("canvas");
    c.width = c.height = side;
    c.getContext("2d").drawImage(img, 0, 0, side, side);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.generateMipmap(gl.TEXTURE_2D);
  };
  gl.bindTexture(gl.TEXTURE_2D, skinView.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([140, 158, 184, 255]));

  const parts = skinViewParts(s), scene = sceneOf(s);
  // the sets that are on, less what is already shown as a part
  const shown = new Set(parts.filter((p) => !s.models[p.name]).map((p) => p.model));
  const extraMeshes = (s.extras ?? []).filter((e) => skinExtraOn(s, e.name)).flatMap((e) => e.meshes.filter((m) => !shown.has(m.model)).map((m) => ({ ...m, set: e.name })));
  const [partTexts, attachmentTexts, extraTexts] = await Promise.all([
    Promise.all(parts.map((p) => sceneFile(skinPartUrl(s, p)))),
    Promise.all(scene.attachments.map((a) => (a.model === null ? "" : sceneFile(`api/skins/${s.guid}/attachments/${a.id}/model?v=${a.model}`)))),
    Promise.all(extraMeshes.map((m) => sceneFile(`api/skins/game-models/${encodeURIComponent(m.model)}`))),
  ]);
  if (token !== skinView.token || !canvas.isConnected) return;
  const buffer = (data) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], triangles = 0;
  // a model of the game's, where it sits on the tool (matrix: 16 numbers, column by column; none = as it is)
  const gameMesh = (text, matrix, extra) => {
    const m = text ? parseObj(text) : null;
    if (!m || !m.positions.length) return;
    const at = matrix && matrix.length === 16 ? matrix : null;
    for (let i = 0; i < m.positions.length; i += 3) {
      const x = m.positions[i], y = m.positions[i + 1], z = m.positions[i + 2];
      const p = at ? [at[0] * x + at[4] * y + at[8] * z + at[12], at[1] * x + at[5] * y + at[9] * z + at[13], at[2] * x + at[6] * y + at[10] * z + at[14]] : [x, y, z];
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
    }
    skinView.meshes.push({ pos: buffer(m.positions), uv: buffer(m.uvs), nor: buffer(m.normals), groups: m.groups, matrix: at ? new Float32Array(at) : null, extra });
    triangles += m.positions.length / 9;
  };
  partTexts.forEach((text, i) => gameMesh(text, parts[i].matrix, false)); // (a replacement model too: the game puts it on that part)
  extraTexts.forEach((text, i) => gameMesh(text, extraMeshes[i].matrix, true));
  scene.attachments.forEach((a, i) => {
    const m = attachmentTexts[i] ? parseObj(attachmentTexts[i]) : null;
    if (!m || !m.positions.length) return;
    const mesh = { pos: buffer(m.positions), uv: buffer(m.uvs), nor: buffer(m.normals), count: m.positions.length / 3, attachment: a.id, texture: null };
    skinView.meshes.push(mesh);
    if (a.texture !== null) {
      const img = new Image();
      img.onload = () => { if (token !== skinView.token) return; mesh.texture = gl.createTexture(); picture(mesh.texture, img); drawSkinView(); };
      img.src = `api/skins/${s.guid}/attachments/${a.id}/texture?v=${a.texture}`;
    }
  });
  if (min[0] === Infinity) { min = [-0.1, -0.1, -0.1]; max = [0.1, 0.1, 0.1]; }   // a tool with no model to show: room for attachments anyway
  skinView.centre = min.map((x, k) => (x + max[k]) / 2);
  skinView.radius = Math.max(0.01, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
  if (note) {
    note.textContent = (parts.length ? `${parts.map((p) => p.name + (s.models[p.name] ? " (yours)" : "")).join(", ")} · ${triangles} triangles. ` : s.parts.length ? "The game's models for this tool haven't been exported on the server's PC. " : "This tool has no model of its own to show here. ")
      + "Drag to turn, middle button to slide, scroll to zoom, click an attachment to pick it.";
  }
  drawSkinView();
  const url = s.textures.base !== null ? skinTextureUrl(s, "base") : skinTemplateUrl(skinBaseOf(s), "base");
  if (!url) return;
  const img = new Image();
  img.onload = () => { if (token !== skinView.token) return; picture(skinView.texture, img); skinView.hasTexture = true; drawSkinView(); };
  img.src = url;
}

// The pointer in the view, as in Unity's scene view: a handle drags the attachment (hold Ctrl to snap); anywhere else
// turns the view (so do the right button and Alt), the middle button slides it; a click picks what is under it.
document.addEventListener("pointerdown", (event) => {
  const canvas = event.target.closest?.("[data-skin-view]");
  if (!canvas || !skinView.mvp) return;
  canvas.setPointerCapture(event.pointerId);
  canvas.focus({ preventScroll: true });
  if (event.button === 1) event.preventDefault();   // (no scrolling the page with the middle button here)
  const rect = canvas.getBoundingClientRect(), at0 = [event.clientX - rect.left, event.clientY - rect.top];
  const grabbed = event.button === 0 && !event.altKey ? gizmoAt(at0, rect) : null;
  const a = pickedAttachment();
  let x = event.clientX, y = event.clientY, travelled = 0, move;
  if (!grabbed) {
    move = (e) => {
      const dx = e.clientX - x, dy = e.clientY - y;
      travelled += Math.abs(dx) + Math.abs(dy);
      if (event.button === 1) {   // slide the view
        const r = skinView.rot, k = (2 * skinView.dist * Math.tan(0.35)) / rect.height;
        for (let i = 0; i < 3; i++) skinView.centre[i] -= (r[i * 4] * dx - r[i * 4 + 1] * dy) * k;
      } else {
        skinView.yaw += dx * 0.01;
        skinView.pitch = Math.max(-1.5, Math.min(1.5, skinView.pitch + dy * 0.01));
      }
      x = e.clientX; y = e.clientY;
      drawSkinView();
    };
  } else {
    const h = grabbed.handle, tool = ui.skinTool3d, m = gizmoMatrix(a), L = gizmoSize();
    const start = { position: [...a.position], rotation: [...a.rotation], scale: [...a.scale], rows: anglesToRows(a.rotation) };
    const origin = sceneToScreen(a.position, rect);
    // an arrow, on screen: from the attachment to the arrow's tip
    const arrow = h.line ? (() => { const tip = sceneToScreen(transformPoint(m, h.line[1]), rect); return [tip[0] - origin[0], tip[1] - origin[1]]; })() : null;
    const along = (dx, dy) => (dx * arrow[0] + dy * arrow[1]) / (arrow[0] * arrow[0] + arrow[1] * arrow[1] || 1);   // in arrow lengths
    const ray0 = sceneRay(at0, rect), normal = h.plane !== undefined ? AXES[h.plane] : ray0.back, hit0 = rayOnPlane(ray0, start.position, normal);
    const snapTo = (value, step) => (step > 0 ? Math.round(value / step) * step : value);
    skinView.hot = h.id;
    let remembered = false;
    move = (e) => {
      const dx = e.clientX - x, dy = e.clientY - y, snap = e.ctrlKey;
      if (!remembered) { remembered = true; sceneRemember(); }   // the whole drag is one thing to undo
      if (tool === "move") {
        if (h.axis !== undefined) {
          a.position[h.axis] = start.position[h.axis] + along(dx, dy) * L;
          if (snap) a.position[h.axis] = snapTo(a.position[h.axis], ui.skinSnap.move);
        } else {
          const hit = rayOnPlane(sceneRay([e.clientX - rect.left, e.clientY - rect.top], rect), start.position, normal);
          if (hit && hit0) for (let k = 0; k < 3; k++) {
            if (h.plane === k) continue;
            a.position[k] = start.position[k] + hit[k] - hit0[k];
            if (snap) a.position[k] = snapTo(a.position[k], ui.skinSnap.move);
          }
        }
      } else if (tool === "rotate") {
        // along the ring, where it was grabbed: that many degrees around the ring's direction, on top of how it was turned
        const t = grabbed.tangent, len = Math.hypot(t[0], t[1]) || 1;
        let angle = ((dx * t[0] + dy * t[1]) / len) * 0.6;
        if (snap) angle = snapTo(angle, ui.skinSnap.rotate);
        a.rotation = rowsToAngles(turnAround(h.axis, angle, start.rows)).map((d) => Math.round(d * 1000) / 1000);
      } else {
        const factor = Math.max(0.02, h.axis !== undefined ? 1 + along(dx, dy) : 1 + (dx - dy) * 0.006);
        for (let k = 0; k < 3; k++) {
          if (h.axis !== undefined && k !== h.axis) continue;
          a.scale[k] = start.scale[k] * factor;
          if (snap) a.scale[k] = Math.max(ui.skinSnap.scale, snapTo(Math.abs(a.scale[k]), ui.skinSnap.scale)) * (start.scale[k] < 0 ? -1 : 1);
        }
      }
      sceneFields();
      sceneChanged();
    };
  }
  const up = (e) => {
    canvas.removeEventListener("pointermove", move); canvas.removeEventListener("pointerup", up); canvas.removeEventListener("pointercancel", up);
    if (!grabbed && event.button === 0 && travelled < 4 && e.type === "pointerup") {   // a click: pick what is there
      const id = attachmentAt(at0, rect);
      if (id !== ui.skinPicked) { ui.skinPicked = id; render(); }
    }
  };
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
});
// the handle under the pointer lights up
document.addEventListener("pointermove", (event) => {
  const canvas = event.target.closest?.("[data-skin-view]");
  if (!canvas || event.buttons || !skinView.mvp) return;
  const rect = canvas.getBoundingClientRect(), hot = gizmoAt([event.clientX - rect.left, event.clientY - rect.top], rect)?.handle.id ?? null;
  if (hot !== skinView.hot) { skinView.hot = hot; canvas.style.cursor = hot ? "pointer" : ""; drawSkinView(); }
});
document.addEventListener("contextmenu", (event) => { if (event.target.closest?.("[data-skin-view]")) event.preventDefault(); });
// renaming in the list, as in Unity's hierarchy: double-click or F2, Enter keeps it, Escape doesn't
const sceneRenameStart = (id) => { if (!id || id.startsWith("part:")) return; ui.skinPicked = id; ui.skinRenaming = id; render(`[data-scene-rename="${id}"]`); document.querySelector(`[data-scene-rename="${id}"]`)?.select(); };
function sceneRenameEnd(el, keep) {
  if (ui.skinRenaming !== el.dataset.sceneRename) return;
  const s = viewedSkin(), a = s && sceneOf(s).attachments.find((x) => x.id === el.dataset.sceneRename), name = el.value.trim();
  ui.skinRenaming = null;
  if (keep && a && name && name !== a.name) { sceneRemember(); a.name = name; sceneOf(s).dirty = true; }
  render(`[data-action="scene-pick"][data-id="${el.dataset.sceneRename}"]`);
}
document.addEventListener("dblclick", (event) => { const el = event.target.closest?.('[data-action="scene-pick"]'); if (el) sceneRenameStart(el.dataset.id); });
document.addEventListener("keydown", (event) => {
  const pick = event.target.closest?.('[data-action="scene-pick"]');
  if (pick && event.key === "F2") { event.preventDefault(); return sceneRenameStart(pick.dataset.id); }
  if (event.target.dataset?.sceneRename && (event.key === "Enter" || event.key === "Escape")) { event.preventDefault(); sceneRenameEnd(event.target, event.key === "Enter"); }
});
document.addEventListener("focusout", (event) => { if (event.target.dataset?.sceneRename) sceneRenameEnd(event.target, true); });   // the right button turns the view
document.addEventListener("wheel", (event) => {
  if (!event.target.closest?.("[data-skin-view]")) return;
  event.preventDefault();
  skinView.zoom = Math.max(0.3, Math.min(6, skinView.zoom * (event.deltaY < 0 ? 1.12 : 0.89)));
  drawSkinView();
}, { passive: false });
document.addEventListener("keydown", (event) => {
  // the view by keyboard: arrows turn it, + and - zoom, Q W E R pick the tool, F looks at the picked attachment
  if (!event.target.matches?.("[data-skin-view]") || event.ctrlKey || event.metaKey || event.altKey) return;
  const step = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, -0.15], ArrowDown: [0, 0.15] }[event.key];
  const tool = { q: "look", w: "move", e: "rotate", r: "scale" }[event.key.toLowerCase()];
  if (step) { skinView.yaw += step[0]; skinView.pitch = Math.max(-1.5, Math.min(1.5, skinView.pitch + step[1])); }
  else if (event.key === "+" || event.key === "=") skinView.zoom = Math.min(6, skinView.zoom * 1.12);
  else if (event.key === "-") skinView.zoom = Math.max(0.3, skinView.zoom * 0.89);
  else if (event.key.toLowerCase() === "f") { const a = pickedAttachment(); if (a) skinView.centre = [...a.position]; }
  else if (tool) {
    ui.skinTool3d = tool;
    for (const b of document.querySelectorAll('[data-action="scene-tool"]')) { const on = b.dataset.tool === tool; b.classList.toggle("btn-primary", on); b.classList.toggle("btn-quiet", !on); b.setAttribute("aria-pressed", on); }
  } else return;
  event.preventDefault();
  drawSkinView();
});

const uploadSkinModel = (guid, part, file, allLods, fit) =>
  panelUpload(`api/skins/${guid}/models/${encodeURIComponent(part)}?lods=${allLods ? 1 : 0}&fit=${fit ? 1 : 0}`, new Blob([file], { type: "application/octet-stream" })).then((v) => { sceneFiles.clear(); ui.skins = v; ui.skinView = guid; render(); });

// ---- the texture editor: paint on a skin's colour texture, shift its colours, put a picture on it ----
// Layers: the picture it started from (with the colour sliders applied) and, over it, what has been painted or placed.
function openTextureEditor({ title, url, save }) {
  const dialog = document.createElement("dialog");
  dialog.className = "bn-dialog tex-editor";
  dialog.innerHTML = `
    <form method="dialog" novalidate>
      <header class="tex-head"><h2>${esc(title)}</h2><button class="btn btn-quiet" type="button" data-tex="close">Close</button></header>
      <div class="tex-body">
        <div class="tex-stage"><canvas data-tex="canvas" tabindex="0" aria-label="The texture. Drag to paint."></canvas></div>
        <div class="tex-tools">
          <fieldset><legend>Colours of the whole texture</legend>
            <label>Hue <input type="range" min="-180" max="180" value="0" data-tex="hue"></label>
            <label>Saturation <input type="range" min="0" max="200" value="100" data-tex="sat"></label>
            <label>Brightness <input type="range" min="0" max="200" value="100" data-tex="bri"></label>
            <label>Contrast <input type="range" min="0" max="200" value="100" data-tex="con"></label>
          </fieldset>
          <fieldset><legend>Brush</legend>
            <label>Colour <input type="color" value="#2f6bff" data-tex="colour"> <input class="input tex-hex" value="#2f6bff" maxlength="7" spellcheck="false" data-tex="hex" aria-label="Brush colour value"></label>
            <label>Size <input type="range" min="1" max="200" value="24" data-tex="size"></label>
            <label>Softness <input type="range" min="0" max="100" value="20" data-tex="soft"></label>
            <label class="check"><input type="checkbox" data-tex="erase"> Erase paint (back to the texture underneath)</label>
            <button class="btn btn-quiet" type="button" data-tex="fill">Fill everything with this colour</button>
          </fieldset>
          <fieldset><legend>Picture (a logo, a decal)</legend>
            <label class="btn btn-quiet">Choose a picture<input type="file" accept="image/*" hidden data-tex="stamp-file"></label>
            <div data-tex="stamp-tools" hidden>
              <label>Across <input type="range" min="0" max="100" value="50" data-tex="sx"></label>
              <label>Down <input type="range" min="0" max="100" value="50" data-tex="sy"></label>
              <label>Size <input type="range" min="1" max="100" value="30" data-tex="ss"></label>
              <label>Turn <input type="range" min="-180" max="180" value="0" data-tex="sr"></label>
              <button class="btn" type="button" data-tex="stamp-place">Place it</button>
              <button class="btn btn-quiet" type="button" data-tex="stamp-cancel">Take it away</button>
            </div>
          </fieldset>
          <div class="tex-actions">
            <button class="btn btn-quiet" type="button" data-tex="undo">Undo</button>
            <button class="btn btn-quiet" type="button" data-tex="reset">Start over</button>
            <button class="btn btn-quiet" type="button" data-tex="download">Download PNG</button>
            <button class="btn btn-primary" type="button" data-tex="save">Save to the skin</button>
          </div>
          <p class="hint" data-tex="status">Loading the texture...</p>
        </div>
      </div>
    </form>`;
  const q = (name) => dialog.querySelector(`[data-tex="${name}"]`);
  const canvas = q("canvas"), ctx = canvas.getContext("2d");
  const paint = document.createElement("canvas"), pctx = paint.getContext("2d", { willReadFrequently: true });
  const shut = () => { dialog.close(); dialog.remove(); };   // (removed here too: a hidden tab is slow to say "closed")
  let base = null, stamp = null, undo = [], drawing = false, last = null, dirty = false;
  const filter = () => `hue-rotate(${q("hue").value}deg) saturate(${q("sat").value}%) brightness(${q("bri").value}%) contrast(${q("con").value}%)`;
  const stampBox = () => {
    const size = (q("ss").value / 100) * canvas.width, w = size, h = size * (stamp.height / stamp.width);
    return { x: (q("sx").value / 100) * canvas.width, y: (q("sy").value / 100) * canvas.height, w, h, turn: (q("sr").value * Math.PI) / 180 };
  };
  const drawStamp = (c) => { const b = stampBox(); c.save(); c.imageSmoothingQuality = "high"; c.translate(b.x, b.y); c.rotate(b.turn); c.drawImage(stamp, -b.w / 2, -b.h / 2, b.w, b.h); c.restore(); };
  const redraw = () => {
    if (!base) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.filter = filter();
    ctx.drawImage(base, 0, 0, canvas.width, canvas.height);
    ctx.filter = "none";
    ctx.drawImage(paint, 0, 0);
    if (stamp) drawStamp(ctx);
  };
  const SLIDERS = ["hue", "sat", "bri", "con"];
  const sliders = () => SLIDERS.map((k) => q(k).value);
  let shown = null, sliding = null;   // the sliders as last remembered; the slider being dragged (one drag is one step)
  const push = (step) => { undo.push(step); if (undo.length > 24) undo.shift(); dirty = true; };
  const remember = () => push({ paint: pctx.getImageData(0, 0, paint.width, paint.height), sliders: sliders() });
  const undoOne = () => {
    const step = undo.pop();
    if (!step) return void (q("status").textContent = "Nothing to undo.");
    if (step.paint) pctx.putImageData(step.paint, 0, 0);
    SLIDERS.forEach((k, i) => { q(k).value = step.sliders[i]; });
    shown = sliders(); sliding = null;
    redraw();
  };
  const spot = (event) => { const r = canvas.getBoundingClientRect(); return [((event.clientX - r.left) / r.width) * canvas.width, ((event.clientY - r.top) / r.height) * canvas.height]; };
  const stroke = (from, to) => {
    const size = Number(q("size").value) * (canvas.width / 1024), soft = q("soft").value / 100;
    pctx.save();
    pctx.globalCompositeOperation = q("erase").checked ? "destination-out" : "source-over";
    pctx.strokeStyle = q("colour").value;
    pctx.lineWidth = size; pctx.lineCap = "round"; pctx.lineJoin = "round";
    pctx.filter = soft > 0 ? `blur(${(size * soft * 0.35).toFixed(1)}px)` : "none";
    pctx.beginPath(); pctx.moveTo(...from); pctx.lineTo(to[0] + 0.01, to[1] + 0.01); pctx.stroke();
    pctx.restore();
  };
  canvas.addEventListener("pointerdown", (event) => { if (!base || stamp) return; canvas.setPointerCapture(event.pointerId); remember(); drawing = true; last = spot(event); stroke(last, last); redraw(); });
  canvas.addEventListener("pointermove", (event) => {
    if (stamp && event.buttons) { const [x, y] = spot(event); q("sx").value = (x / canvas.width) * 100; q("sy").value = (y / canvas.height) * 100; return redraw(); }
    if (!drawing) return;
    const now = spot(event); stroke(last, now); last = now; redraw();
  });
  const stop = () => { drawing = false; };
  canvas.addEventListener("pointerup", stop);
  canvas.addEventListener("pointercancel", stop);
  dialog.addEventListener("input", (event) => {
    const t = event.target.dataset.tex;
    if (t === "colour") q("hex").value = event.target.value;
    if (t === "hex" && /^#[0-9a-f]{6}$/i.test(event.target.value)) q("colour").value = event.target.value.toLowerCase();
    if (SLIDERS.includes(t)) {
      if (sliding !== t) { sliding = t; push({ paint: null, sliders: shown ?? SLIDERS.map((k) => (k === "hue" ? "0" : "100")) }); }
      shown = sliders();
    }
    redraw();
  });
  dialog.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z" && !event.target.matches?.('input[type="text"], input:not([type])')) { event.preventDefault(); event.stopPropagation(); undoOne(); }
  });
  dialog.addEventListener("paste", (event) => {
    const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    createImageBitmap(file).then((bitmap) => { stamp = bitmap; q("stamp-tools").hidden = false; q("status").textContent = "Pasted. Drag the picture where it goes, then Place it."; redraw(); })
      .catch(() => { q("status").textContent = "What is on the clipboard isn't a picture this browser can open."; });
  });
  dialog.addEventListener("change", (event) => {
    if (SLIDERS.includes(event.target.dataset.tex)) sliding = null;   // let go: the next drag is a new step
    if (event.target.dataset.tex !== "stamp-file" || !event.target.files?.[0]) return;
    createImageBitmap(event.target.files[0]).then((bitmap) => { stamp = bitmap; q("stamp-tools").hidden = false; q("status").textContent = "Drag the picture where it goes, then Place it."; redraw(); })
      .catch(() => { q("status").textContent = "That file isn't a picture this browser can open."; });
    event.target.value = "";
  });
  const finished = () => new Promise((resolve) => { const s = stamp; stamp = null; redraw(); stamp = s; canvas.toBlob(resolve, "image/png"); });
  dialog.addEventListener("click", async (event) => {
    const t = event.target.closest("[data-tex]")?.dataset.tex;
    if (event.target === dialog || t === "close") { if (!dirty || await ask("Close without saving what you changed?", { yes: "Close", danger: false })) shut(); return; }
    if (t === "fill") { remember(); pctx.fillStyle = q("colour").value; pctx.fillRect(0, 0, paint.width, paint.height); redraw(); }
    if (t === "stamp-place" && stamp) { remember(); drawStamp(pctx); stamp = null; q("stamp-tools").hidden = true; q("status").textContent = "Placed."; redraw(); }
    if (t === "stamp-cancel") { stamp = null; q("stamp-tools").hidden = true; redraw(); }
    if (t === "undo") undoOne();
    if (t === "reset") { remember(); pctx.clearRect(0, 0, paint.width, paint.height); for (const k of SLIDERS) q(k).value = k === "hue" ? 0 : 100; shown = sliders(); sliding = null; redraw(); }
    if (t === "download") { const blob = await finished(); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "texture.png"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); redraw(); }
    if (t === "save") {
      q("status").textContent = "Saving...";
      try { await save(await finished()); dirty = false; shut(); toast("Texture saved"); } catch (err) { q("status").textContent = err.message; redraw(); }
    }
  });
  dialog.addEventListener("cancel", (event) => { if (dirty) { event.preventDefault(); q("close").click(); } });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  const img = new Image();
  img.onload = () => {
    // 2048 on the long side whatever it started as: a small texture of the game's is enlarged, so what is painted or
    // placed on it stays sharp in the game
    const scale = 2048 / Math.max(img.width, img.height);
    canvas.width = paint.width = Math.round(img.width * scale);
    canvas.height = paint.height = Math.round(img.height * scale);
    ctx.imageSmoothingQuality = pctx.imageSmoothingQuality = "high";
    base = img;
    q("status").textContent = `${canvas.width} x ${canvas.height}. Drag on the texture to paint.`;
    redraw();
  };
  img.onerror = () => {
    // nothing to start from: a plain grey one
    canvas.width = canvas.height = paint.width = paint.height = 1024;
    const blank = document.createElement("canvas"); blank.width = blank.height = 8;
    const b = blank.getContext("2d"); b.fillStyle = "#8c9eb8"; b.fillRect(0, 0, 8, 8);
    base = blank;
    q("status").textContent = "No texture to start from, so a plain one. Drag to paint.";
    redraw();
  };
  img.src = url ?? "data:,";
}

// A normal map from a picture: bright = raised. Each pixel's slope becomes its colour (the usual blue-ish map).
async function normalFromColour(blob, strength) {
  const img = await createImageBitmap(blob);
  const scale = Math.min(1, 2048 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h), out = ctx.createImageData(w, h);
  const height = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) height[i] = (0.299 * src.data[i * 4] + 0.587 * src.data[i * 4 + 1] + 0.114 * src.data[i * 4 + 2]) / 255;
  for (let y = 0; y < h; y++) {
    const up = ((y + h - 1) % h) * w, down = ((y + 1) % h) * w, row = y * w;
    for (let x = 0; x < w; x++) {
      const nx = -(height[row + (x + 1) % w] - height[row + (x + w - 1) % w]) * strength;
      const ny = (height[down + x] - height[up + x]) * strength; // rows run downwards, the map's green runs up
      const len = Math.hypot(nx, ny, 1), i = (row + x) * 4;
      out.data[i] = Math.round((nx / len * 0.5 + 0.5) * 255);
      out.data[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
      out.data[i + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

// One flat shine for the whole tool: how reflective (0-1) in the colour, how glossy (0-1) in the transparency.
function plainSpec(reflective, glossy) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const ctx = canvas.getContext("2d");
  const data = ctx.createImageData(8, 8), c = Math.round(reflective * 255), a = Math.round(glossy * 255);
  for (let i = 0; i < 64; i++) { data.data[i * 4] = c; data.data[i * 4 + 1] = c; data.data[i * 4 + 2] = c; data.data[i * 4 + 3] = a; }
  ctx.putImageData(data, 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}
const uploadSkinTexture = (guid, slot, blob) =>
  panelUpload(`api/skins/${guid}/textures/${slot}`, new Blob([blob], { type: "application/octet-stream" })).then((v) => { ui.skins = v; render(); });

// ---- Clothing: custom looks for the game's avatar items (GET /looks). The game side is in kb/systems/avatar-items.md ----
// A look is one material: a mask texture whose red, green and blue areas are filled with the look's colours (black
// takes the base colour), an optional logo on top, and cloth normal/shine maps. Two builders make new ones:
// a recolour keeps everything of an existing look but its colours; a custom look can also bring its own textures.
const LOOK_SLOT_INFO = {
  base: ["Mask", "Which colour goes where: its red, green and blue areas take the three area colours, black takes the base colour."],
  decal: ["Logo", "A picture on top (a shirt's print), tinted by the logo colour. Transparent where there is none. Only on items that have a logo."],
  normal: ["Normal map", "Fake surface detail (weave, seams). Empty keeps the item's own."],
  spec: ["Shine", "Where it is shiny and how sharp the shine is. Empty keeps the item's own."],
  emission: ["Glow", "Parts that light up on their own. Only on items that glow."],
};
const LOOK_AREAS = ["_Base_Col", "_Red_Col", "_Green_Col", "_Blue_Col"];
const lookTextureUrl = (l, slot) => `api/looks/${l.guid}/textures/${slot}?v=${l.textures[slot]}`;
const lookTemplateUrl = (name) => `api/looks/templates/${encodeURIComponent(name)}`;
const swatchDots = (colors) => `<span class="look-dots" aria-hidden="true">${LOOK_AREAS.filter((c) => colors[c]).map((c) => `<i style="background:${esc(colors[c])}"></i>`).join("")}</span>`;
// what a card shows: the saved look with whatever has been changed and not saved yet
const lookColours = (l) => ({ ...l.colors, ...(ui.lookDraft[l.guid] ?? {}) });

function clothingPage() {
  const v = ui.looks;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Custom Clothing</h1>
      <p class="lede">New looks for Rec Room's own clothing. A look is a new swatch on an item: the same shape, with colours (and, for custom looks, textures) of your own. Players with the Blueprint patch see them; gift one to a player the same way as any other clothing.</p>
    </header>`;
  if (!v) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const kind = ui.lookKind === "custom" ? "custom" : "recolor";
  const swatches = ui.lookSwatches ?? [];
  const picked = swatches.find((b) => b.desc === ui.lookPick) ?? null;
  const results = (ui.lookBases ?? []).map((b) => `
    <button class="look-swatch${picked && b.item === picked.item ? " is-on" : ""}" type="button" data-action="look-item" data-item="${esc(b.item)}" data-desc="${esc(b.desc)}">${swatchDots(b.colors)}<span>${esc(b.name)}</span></button>`).join("");
  const open = v.looks.find((l) => l.guid === ui.lookView) ?? v.looks[0] ?? null;
  const making = ui.lookNew || !v.looks.length;
  const bar = `
    <section class="section">
      <div class="sb-bar look-bar">
        ${v.looks.length ? `<label class="sb-field sb-grow">Your looks
          <select class="select" data-action-select="look-pick" aria-label="Which look to work on">${v.looks.map((l) => `<option value="${l.guid}"${l === open ? " selected" : ""}>${esc(l.name)} (${l.kind === "custom" ? "custom" : "recolour"} of ${esc(l.base?.name ?? "a missing item")})</option>`).join("")}</select></label>` : '<span class="hint">No looks yet. Make the first one below.</span>'}
        ${v.looks.length ? `<button class="btn${making ? "" : " btn-primary"}" type="button" data-action="look-new-toggle">${making ? "Cancel" : "New look"}</button>` : ""}
      </div>
    </section>`;
  const builder = !making ? "" : `
    <section class="section">
      <div class="section-head"><div><h2>New look</h2>
        <p>${kind === "recolor"
          ? "Recolour builder: pick an item, pick one of its swatches to start from, then change its colours to anything. It keeps that swatch's material, mask, normal map and logo."
          : "Custom clothing builder: pick an item and a swatch to start from, then replace any of its textures with your own (a new mask, a new logo, a normal map) and set any colours."}</p></div>
        <div class="look-tabs" role="tablist">
          <button class="btn${kind === "recolor" ? " btn-primary" : " btn-quiet"}" type="button" role="tab" aria-selected="${kind === "recolor"}" data-action="look-kind" data-kind="recolor">Recolour builder</button>
          <button class="btn${kind === "custom" ? " btn-primary" : " btn-quiet"}" type="button" role="tab" aria-selected="${kind === "custom"}" data-action="look-kind" data-kind="custom">Custom clothing builder</button>
        </div></div>
      <div class="field"><label for="look-search">1. Find an item</label>
        <input class="input" id="look-search" data-input="look-search" value="${esc(ui.lookSearch)}" placeholder="tee, hoodie, beanie..." autocomplete="off"></div>
      ${ui.lookSearch.trim() ? `<div class="look-results">${results || '<p class="hint">Nothing in the game is called that.</p>'}</div>` : ""}
      ${swatches.length ? `
        <div class="field"><label>2. Start from one of its swatches (${swatches.length})</label>
          <div class="look-results">${swatches.map((b) => `<button class="look-swatch${b === picked ? " is-on" : ""}" type="button" data-action="look-swatch" data-desc="${esc(b.desc)}" title="${esc(b.material)}">${swatchDots(b.colors)}<span>${esc(b.name)}</span></button>`).join("")}</div></div>` : ""}
      ${picked ? `
        <form class="look-new" data-form="look-new" novalidate>
          <div class="field"><label for="look-name">3. Name it</label><input class="input" id="look-name" name="name" maxlength="60" value="${esc((picked.name + " (Blueprint)").slice(0, 60))}" autocomplete="off"></div>
          <button class="btn btn-primary" type="submit">Create ${kind === "recolor" ? "recolour" : "custom look"}</button>
        </form>` : ""}
    </section>`;

  const cards = (open && !making ? [open] : []).map((l) => {
    const colours = lookColours(l), base = l.base, model = ui.lookMode !== "texture";
    const dirty = !!ui.lookDraft[l.guid];
    const rows = Object.keys(v.colours).filter((c) => c in colours).map((c) => `
      <div class="look-colour">
        <span>${esc(v.colours[c])}</span>
        <input type="color" value="${esc(colours[c])}" data-look-colour="${c}" aria-label="${esc(v.colours[c])} colour">
        <input class="input" value="${esc(colours[c])}" maxlength="7" spellcheck="false" data-look-hex="${c}" aria-label="${esc(v.colours[c])} colour value">
        ${base?.colors[c] ? `<button class="btn btn-quiet" type="button" data-action="look-colour-reset" data-guid="${l.guid}" data-key="${c}" title="Back to ${esc(base.name)}'s ${esc(base.colors[c])}">Reset</button>` : ""}
      </div>`).join("");
    const decal = l.decal ?? base?.decal;
    const hasLogo = l.kind === "custom" && (l.textures.decal !== null || !!base?.textures.decal);
    const extras = l.kind !== "custom" ? "" : `
      ${hasLogo ? `<div class="look-colour"><span>Logo size and place</span>
        ${["Width", "Height", "Across", "Up"].map((label, i) => `<input class="input look-num" type="number" step="0.01" value="${decal ? decal[i] : i < 2 ? 1 : 0}" data-look-decal="${i}" title="${label}${i < 2 ? ": bigger number = smaller logo" : ""}" aria-label="Logo ${label.toLowerCase()}">`).join("")}</div>` : ""}
      <div class="look-colour"><span>Glow strength</span><input class="input look-num" type="number" min="0" max="20" step="0.1" value="${l.glow ?? base?.glow ?? 0}" data-look-glow aria-label="Glow strength"></div>`;
    const slots = l.kind !== "custom" ? "" : `<div class="skin-slots">${Object.keys(v.slots).map((slot) => {
      const [label, what] = LOOK_SLOT_INFO[slot];
      const has = l.textures[slot] !== null;
      const template = base?.templates[slot];
      return `
        <div class="skin-slot">
          <div class="skin-thumb${has || template ? "" : " is-empty"}">${has ? `<img src="${lookTextureUrl(l, slot)}" alt="${label} texture of ${esc(l.name)}" loading="lazy">` : template ? `<img class="is-base" src="${lookTemplateUrl(template)}" alt="${esc(base.name)}'s ${label.toLowerCase()}" loading="lazy">` : `<span>${base?.textures[slot] ? "the item's own" : "none"}</span>`}</div>
          <strong>${label}${has ? "" : template || base?.textures[slot] ? " (the item's own)" : ""}</strong>
          <span class="hint">${what}</span>
          <div class="skin-slot-actions">
            <label class="btn btn-quiet">${has ? "Replace" : "Upload"}<input type="file" accept="image/png,image/jpeg" hidden data-action-file="look-texture" data-guid="${l.guid}" data-slot="${slot}"></label>
            ${template ? `<a class="btn btn-quiet" href="${lookTemplateUrl(template)}" download="${esc(template)}.png">Download the item's</a>` : ""}
            ${slot === "base" || slot === "decal" || slot === "emission" ? `<button class="btn btn-quiet" type="button" data-action="look-texture-edit" data-guid="${l.guid}" data-slot="${slot}">Edit</button>` : ""}
            ${has ? `<button class="btn btn-quiet" type="button" data-action="look-texture-remove" data-guid="${l.guid}" data-slot="${slot}">Remove</button>` : ""}
          </div>
        </div>`;
    }).join("")}</div>`;
    return `
      <article class="section look-card" data-look="${l.guid}">
        <form data-form="look-edit" data-guid="${l.guid}" novalidate>
          <div class="skin-head">
            <input class="input" name="name" value="${esc(l.name)}" maxlength="60" aria-label="Look name">
            <span class="chip">${l.kind === "custom" ? "Custom" : "Recolour"}</span>
            <span class="secondary inline">of ${esc(base?.name ?? "an item that no longer exists")}</span>
            <label class="check"><input type="checkbox" name="enabled"${l.enabled ? " checked" : ""}> In the game</label>
            <button class="btn${dirty ? " btn-primary" : ""}" type="submit">Save${dirty ? " changes" : ""}</button>
            <button class="btn btn-quiet" type="button" data-action="look-delete" data-guid="${l.guid}">Delete</button>
          </div>
          <div class="look-body">
            <figure class="look-figure">
              <div class="look-tabs" role="tablist" aria-label="Preview">
                <button class="btn${model ? " btn-primary" : " btn-quiet"}" type="button" role="tab" aria-selected="${model}" data-action="look-mode" data-mode="model">Model</button>
                <button class="btn${model ? " btn-quiet" : " btn-primary"}" type="button" role="tab" aria-selected="${!model}" data-action="look-mode" data-mode="texture">Texture</button>
              </div>
              ${model
                ? `<canvas class="look-preview look-model" width="480" height="480" data-look-model="${l.guid}" role="img" aria-label="${esc(l.name)} on the item's model. Drag to turn it."></canvas>
                   <figcaption class="hint">The item's model with these colours. Drag to turn, scroll to zoom.</figcaption>`
                : `<canvas class="look-preview" width="320" height="320" data-look-preview="${l.guid}" role="img" aria-label="Flat preview of ${esc(l.name)}"></canvas>
                   <figcaption class="hint">The item's texture laid out flat, with these colours${base?.textures.decal || l.textures.decal !== null ? " (its logo in the corner: see Model for where it sits)" : ""}.</figcaption>`}
            </figure>
            <div class="look-colours">${rows}${extras}</div>
          </div>
        </form>
        ${slots}
        <p class="hint">Item id: <code>${esc(l.desc)}</code> · made by ${esc(l.createdBy || "?")} ${when(l.createdAt)}.${l.kind === "custom" ? " Textures follow the item's layout: download the item's own and paint over it. 1024 x 1024 works best." : ""}</p>
      </article>`;
  }).join("");
  return head + bar + builder + cards;
}

// The flat previews. A mask's pixels are kept per card, so dragging a colour only re-mixes them.
const lookImages = new Map();
function lookImage(url) {
  if (!lookImages.has(url)) lookImages.set(url, new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  }));
  return lookImages.get(url);
}
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

async function paintLook(canvas) {
  const l = ui.looks?.looks.find((x) => x.guid === canvas.dataset.lookPreview);
  if (!l) return;
  const card = canvas.closest(".look-card"), size = canvas.width, ctx = canvas.getContext("2d", { willReadFrequently: true });
  const maskUrl = l.textures.base !== null ? lookTextureUrl(l, "base") : l.base?.templates.base ? lookTemplateUrl(l.base.templates.base) : null;
  const decalUrl = l.textures.decal !== null ? lookTextureUrl(l, "decal") : l.base?.templates.decal ? lookTemplateUrl(l.base.templates.decal) : null;
  if (canvas._maskUrl !== maskUrl) {
    canvas._maskUrl = maskUrl;
    canvas._mask = null;
    const img = maskUrl ? await lookImage(maskUrl) : null;
    if (canvas._maskUrl !== maskUrl || !canvas.isConnected) return;
    if (img) {
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(img, 0, 0, size, size);
      ctx.globalCompositeOperation = "source-over";
      canvas._mask = ctx.getImageData(0, 0, size, size);
    }
  }
  const colour = (key) => { const v = card.querySelector(`[data-look-hex="${key}"]`)?.value; return /^#[0-9a-f]{6}$/i.test(v ?? "") ? hexRgb(v) : null; };
  const base = colour("_Base_Col") ?? [128, 128, 128], red = colour("_Red_Col") ?? base, green = colour("_Green_Col") ?? base, blue = colour("_Blue_Col") ?? base;
  const out = ctx.createImageData(size, size), mask = canvas._mask?.data;
  for (let i = 0; i < size * size * 4; i += 4) {
    const r = mask ? mask[i] / 255 : 0, g = mask ? mask[i + 1] / 255 : 0, b = mask ? mask[i + 2] / 255 : 0;
    for (let c = 0; c < 3; c++) {
      let x = base[c] + (red[c] - base[c]) * r;
      x += (green[c] - x) * g;
      x += (blue[c] - x) * b;
      out.data[i + c] = x;
    }
    out.data[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  const decal = decalUrl ? await lookImage(decalUrl) : null;
  if (!decal || !canvas.isConnected) return;
  // the logo sits on the model by a layout of its own (not this texture's), so here it is a picture in the corner:
  // the Model view shows where it lands
  const w = size * 0.34, h = w * (decal.height / decal.width), x = size - w - 8, y = size - h - 8;
  ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
  ctx.fillRect(x - 4, y - 4, w + 8, h + 8);
  const tint = colour("_DecalColor") ?? [255, 255, 255];
  const layer = document.createElement("canvas");
  layer.width = layer.height = size;
  const lc = layer.getContext("2d");
  lc.drawImage(decal, x, y, w, h);
  lc.globalCompositeOperation = "multiply";
  lc.fillStyle = `rgb(${tint.join(",")})`;
  lc.fillRect(0, 0, size, size);
  lc.globalCompositeOperation = "destination-in";
  lc.drawImage(decal, x, y, w, h);
  ctx.drawImage(layer, 0, 0);
}
// ---- the clothing builders' model preview: the item's own model wearing the look, to turn around ----
// One hidden WebGL canvas draws for every card (a page can't hold many 3D canvases); each card's own canvas gets the
// picture copied in. The colouring is the game's: the mask's red, green and blue areas take the look's colours, the
// logo goes on top.
const lookGl = { gl: null, program: null, meshes: new Map(), textures: new Map(), views: {} };
// t is the mesh's first UV set (the mask); t2 its second, which is where the game puts a logo.
const LOOK_VS = `attribute vec3 p; attribute vec2 t; attribute vec2 t2; attribute vec3 n; uniform mat4 mvp; uniform mat4 rot; varying vec2 vt; varying vec2 vt2; varying vec3 vn;
  void main() { vt = t; vt2 = t2; vn = mat3(rot) * n; gl_Position = mvp * vec4(p, 1.0); }`;
const LOOK_FS = `precision mediump float; varying vec2 vt; varying vec2 vt2; varying vec3 vn; uniform sampler2D mask; uniform sampler2D logo;
  uniform vec3 cBase; uniform vec3 cRed; uniform vec3 cGreen; uniform vec3 cBlue; uniform vec3 cLogo; uniform vec4 place; uniform float hasMask; uniform float hasLogo;
  void main() {
    vec3 m = hasMask > 0.5 ? texture2D(mask, vt).rgb : vec3(0.0);
    vec3 c = mix(cBase, cRed, m.r); c = mix(c, cGreen, m.g); c = mix(c, cBlue, m.b);
    if (hasLogo > 0.5) { vec2 uv = vt2 * place.xy + place.zw; vec4 d = texture2D(logo, uv);
      float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0); c = mix(c, d.rgb * cLogo, d.a * inside); }
    vec3 nn = normalize(vn); float light = 0.5 + 0.5 * abs(dot(nn, normalize(vec3(0.35, 0.6, 0.72)))) + 0.1 * abs(dot(nn, vec3(-0.6, -0.2, 0.3)));
    gl_FragColor = vec4(c * light, 1.0); }`;

function lookGlStart() {
  if (lookGl.gl) return lookGl.gl;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 480;
  const gl = canvas.getContext("webgl", { antialias: true, alpha: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, LOOK_VS], [gl.FRAGMENT_SHADER, LOOK_FS]]) {
    const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.error("clothing view shader:", gl.getShaderInfoLog(sh));
    gl.attachShader(p, sh);
  }
  gl.linkProgram(p);
  Object.assign(lookGl, { gl, program: p });
  return gl;
}
function lookMesh(item) {
  if (!lookGl.meshes.has(item)) lookGl.meshes.set(item, fetch(`api/looks/models/${encodeURIComponent(item)}`, { credentials: "same-origin", headers: { "x-blueprint-panel": "1" } })
    .then((r) => (r.ok ? r.text() : "")).then(async (text) => {
      const m = text ? parseObj(text) : null, gl = lookGl.gl;
      if (!m || !m.positions.length) return null;
      // the second UV set, one "u v" per point of the file; a mesh without one has no place for a logo
      const second = await fetch(`api/looks/models/${encodeURIComponent(item)}/uv1`, { credentials: "same-origin", headers: { "x-blueprint-panel": "1" } }).then((r) => (r.ok ? r.text() : "")).catch(() => "");
      const flat = second ? second.split(/\s+/).filter(Boolean).map(Number) : null;
      const uv2 = new Float32Array(m.from.length * 2);
      if (flat && flat.length === m.points * 2) m.from.forEach((point, i) => { uv2[i * 2] = flat[point * 2]; uv2[i * 2 + 1] = flat[point * 2 + 1]; });
      const buffer = (data) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < m.positions.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], m.positions[i + k]); max[k] = Math.max(max[k], m.positions[i + k]); }
      return { pos: buffer(m.positions), uv: buffer(m.uvs), uv2: buffer(uv2), logo: !!flat && flat.length === m.points * 2, nor: buffer(m.normals), count: m.positions.length / 3, centre: min.map((x, k) => (x + max[k]) / 2), radius: Math.max(0.01, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2) };
    }).catch(() => null));
  return lookGl.meshes.get(item);
}
function lookTexture(url, repeat) {
  if (!url) return Promise.resolve(null);
  if (!lookGl.textures.has(url)) lookGl.textures.set(url, lookImage(url).then((img) => {
    if (!img) return null;
    const gl = lookGl.gl, side = Math.min(1024, 2 ** Math.round(Math.log2(Math.max(img.width, img.height)))), c = document.createElement("canvas");
    c.width = c.height = side;
    c.getContext("2d").drawImage(img, 0, 0, side, side);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (!repeat) { gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); }
    return tex;
  }));
  return lookGl.textures.get(url);
}

async function paintLookModel(canvas) {
  const l = ui.looks?.looks.find((x) => x.guid === canvas.dataset.lookModel);
  const gl = lookGlStart(), note = canvas.parentElement.querySelector("figcaption");
  if (!l || !gl) { if (note && !gl) note.textContent = "This browser can't draw 3D here. Use the texture view."; return; }
  const card = canvas.closest(".look-card");
  const maskUrl = l.textures.base !== null ? lookTextureUrl(l, "base") : l.base?.templates.base ? lookTemplateUrl(l.base.templates.base) : null;
  const logoUrl = l.textures.decal !== null ? lookTextureUrl(l, "decal") : l.base?.templates.decal ? lookTemplateUrl(l.base.templates.decal) : null;
  const [mesh, mask, logo] = await Promise.all([lookMesh(l.base?.item ?? l.desc.split(",")[0]), lookTexture(maskUrl, true), lookTexture(logoUrl, false)]);
  if (!canvas.isConnected) return;
  if (!mesh) { if (note) note.textContent = "This item's model hasn't been exported on the server's PC (tools/kb/export_look_meshes.py). Use the texture view."; return; }
  const view = (lookGl.views[l.guid] ??= { yaw: 0.5, pitch: 0.1, zoom: 1 });
  const colour = (key, fallback) => { const v = card.querySelector(`[data-look-hex="${key}"]`)?.value; return /^#[0-9a-f]{6}$/i.test(v ?? "") ? hexRgb(v).map((x) => x / 255) : fallback; };
  const base = colour("_Base_Col", [0.5, 0.5, 0.5]);
  const w = gl.canvas.width, h = gl.canvas.height;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
  // (avatar meshes are stored lying down, z up: stood upright first, then turned by the view)
  const upright = new Float32Array([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  const rot = mat4mul(mat4mul(new Float32Array([1, 0, 0, 0, 0, cp, sp, 0, 0, -sp, cp, 0, 0, 0, 0, 1]), new Float32Array([cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1])), upright);
  const dist = (mesh.radius * 2.9) / view.zoom, f = 1 / Math.tan(0.35), near = dist / 50, far = dist * 4 + mesh.radius * 4;
  const proj = new Float32Array([f, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
  const toCentre = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -mesh.centre[0], -mesh.centre[1], -mesh.centre[2], 1]);
  const back = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -dist, 1]);
  const p = lookGl.program, u = (name) => gl.getUniformLocation(p, name);
  gl.useProgram(p);
  gl.uniformMatrix4fv(u("mvp"), false, mat4mul(proj, mat4mul(back, mat4mul(rot, toCentre))));
  gl.uniformMatrix4fv(u("rot"), false, rot);
  gl.uniform3fv(u("cBase"), base); gl.uniform3fv(u("cRed"), colour("_Red_Col", base)); gl.uniform3fv(u("cGreen"), colour("_Green_Col", base)); gl.uniform3fv(u("cBlue"), colour("_Blue_Col", base));
  gl.uniform3fv(u("cLogo"), colour("_DecalColor", [1, 1, 1]));
  const st = [0, 1, 2, 3].map((i) => Number(card.querySelector(`[data-look-decal="${i}"]`)?.value ?? (l.decal ?? l.base?.decal ?? [1, 1, 0, 0])[i]));
  gl.uniform4fv(u("place"), st.every(Number.isFinite) ? st : [1, 1, 0, 0]);
  gl.uniform1f(u("hasMask"), mask ? 1 : 0); gl.uniform1f(u("hasLogo"), logo && mesh.logo ? 1 : 0);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, mask); gl.uniform1i(u("mask"), 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, logo); gl.uniform1i(u("logo"), 1);
  for (const [name, buffer, size] of [["p", mesh.pos, 3], ["t", mesh.uv, 2], ["t2", mesh.uv2, 2], ["n", mesh.nor, 3]]) {
    const loc = gl.getAttribLocation(p, name);
    if (loc < 0) continue;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }
  gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(gl.canvas, 0, 0, canvas.width, canvas.height);
}
// a card's preview, whichever kind it is showing
const repaintLookCard = (card) => { const m = card.querySelector("[data-look-model]"), t = card.querySelector("[data-look-preview]"); if (m) paintLookModel(m); if (t) paintLook(t); };
document.addEventListener("pointerdown", (event) => {
  const canvas = event.target.closest?.("[data-look-model]");
  if (!canvas) return;
  canvas.setPointerCapture(event.pointerId);
  const view = (lookGl.views[canvas.dataset.lookModel] ??= { yaw: 0.5, pitch: 0.1, zoom: 1 });
  let x = event.clientX, y = event.clientY;
  const move = (e) => { view.yaw += (e.clientX - x) * 0.01; view.pitch = Math.max(-1.5, Math.min(1.5, view.pitch + (e.clientY - y) * 0.01)); x = e.clientX; y = e.clientY; paintLookModel(canvas); };
  const up = () => { canvas.removeEventListener("pointermove", move); canvas.removeEventListener("pointerup", up); canvas.removeEventListener("pointercancel", up); };
  canvas.addEventListener("pointermove", move); canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
});
document.addEventListener("wheel", (event) => {
  const canvas = event.target.closest?.("[data-look-model]");
  if (!canvas) return;
  event.preventDefault();
  const view = (lookGl.views[canvas.dataset.lookModel] ??= { yaw: 0.5, pitch: 0.1, zoom: 1 });
  view.zoom = Math.max(0.4, Math.min(5, view.zoom * (event.deltaY < 0 ? 1.12 : 0.89)));
  paintLookModel(canvas);
}, { passive: false });

const paintLooks = () => { for (const canvas of document.querySelectorAll("[data-look-preview]")) paintLook(canvas); for (const canvas of document.querySelectorAll("[data-look-model]")) paintLookModel(canvas); };

let lookSearchTimer = 0;
function lookSearch() {
  clearTimeout(lookSearchTimer);
  lookSearchTimer = setTimeout(async () => {
    const q = ui.lookSearch.trim();
    try { ui.lookBases = q ? (await call("GET", "/looks/bases?q=" + encodeURIComponent(q))).bases : []; } catch (err) { toast(err.message); }
    render('[data-input="look-search"]', { keepTyped: true });
  }, 250);
}
async function lookPickItem(item, desc) {
  try { ui.lookSwatches = (await call("GET", "/looks/bases?item=" + encodeURIComponent(item))).bases; } catch (err) { return toast(err.message); }
  ui.lookPick = ui.lookSwatches.some((b) => b.desc === desc) ? desc : ui.lookSwatches[0]?.desc ?? "";
  render();
}
const lookSaved = (v, message) => { ui.looks = v; render(); toast(message); };
const uploadLookTexture = (guid, slot, blob) =>
  panelUpload(`api/looks/${guid}/textures/${slot}`, new Blob([blob], { type: "application/octet-stream" })).then((v) => { lookImages.clear(); lookGl.textures.clear(); ui.looks = v; render(); });

// ---- Items: the whole items database (GET /items): look through it, take things out, put them back ----
const ITEM_TABS = [["avatar", "Clothing"], ["equipment", "Skins"], ["consumable", "Consumables"]];
let itemsTimer = null;
async function loadItems() {
  const q = new URLSearchParams({ kind: ui.itemsKind, q: ui.itemsSearch, offset: String(ui.itemsOffset) });
  try { ui.items = await call("GET", "/items?" + q); } catch (err) { toast(err.message); }
}
const itemsReload = () => loadItems().then(() => render());
function itemsPage() {
  const v = ui.items;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Items</h1>
      <p class="lede">Every item the game has: clothing, equipment skins and consumables. Delete one and it is gone from the game for everyone (gifting, the store's pickers, inventories). Nothing is erased: a deleted item waits at the bottom of this page and can be put back.</p>
    </header>`;
  if (!v) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const last = Math.min(v.offset + v.items.length, v.total);
  return head + `
    <section class="section">
      <div class="sb-bar items-bar">
        <div class="look-tabs" role="tablist" aria-label="Kind of item">${ITEM_TABS.map(([key, label]) => `<button class="btn${key === v.kind ? " btn-primary" : " btn-quiet"}" type="button" role="tab" aria-selected="${key === v.kind}" data-action="items-kind" data-kind="${key}">${label} <span class="count">${v.counts[key]}</span></button>`).join("")}</div>
        <label class="sb-field sb-grow">Search <input class="input" data-input="items-search" value="${esc(ui.itemsSearch)}" placeholder="A name, an id, or a tool like MakerPen" autocomplete="off"></label>
      </div>
      ${v.items.length ? `<ul class="items-list">${v.items.map((i) => `
        <li class="items-row">
          <div class="items-main"><strong>${esc(i.name)}</strong>${i.tool ? ` <span class="chip">${esc(toolLabel(i.tool))}</span>` : ""}<code>${esc(i.key)}</code></div>
          <button class="btn btn-quiet" type="button" data-action="item-remove" data-kind="${i.kind}" data-key="${esc(i.key)}" data-name="${esc(i.name)}">Delete</button>
        </li>`).join("")}</ul>` : '<p class="hint">Nothing matches that.</p>'}
      <div class="items-pager">
        <button class="btn btn-quiet" type="button" data-action="items-page" data-step="-60"${v.offset > 0 ? "" : " disabled"}>Previous</button>
        <span class="hint">${v.total ? `${v.offset + 1} to ${last} of ${v.total}` : "0 items"}</span>
        <button class="btn btn-quiet" type="button" data-action="items-page" data-step="60"${last < v.total ? "" : " disabled"}>Next</button>
      </div>
    </section>
    <section class="section">
      <div class="section-head"><div><h2>Deleted <span class="count">${v.removed.length}</span></h2><p>Out of the game. Put one back and everyone who had it has it again.</p></div></div>
      ${v.removed.length ? `<ul class="items-list">${v.removed.map((i) => `
        <li class="items-row">
          <div class="items-main"><strong>${esc(i.name)}</strong> <span class="chip">${esc(ITEM_TABS.find(([k]) => k === i.kind)?.[1] ?? i.kind)}</span><code>${esc(i.key)}</code><span class="hint">deleted by ${esc(i.removedBy || "?")} ${when(i.removedAt)}</span></div>
          <button class="btn" type="button" data-action="item-restore" data-kind="${i.kind}" data-key="${esc(i.key)}">Put back</button>
        </li>`).join("")}</ul>` : '<p class="hint">Nothing has been deleted.</p>'}
    </section>`;
}

// ---- Gift boxes: custom box types (GET /giftboxes). The game side is in kb/systems/gift-boxes.md ----
// A gift carries a number that picks its box; a custom type is a new number with its own wrap and text.
const giftBoxWrapUrl = (b) => `api/giftboxes/${b.context}/wrap?v=${b.wrap}`;
const giftBoxTemplateUrl = (name) => `api/giftboxes/templates/${encodeURIComponent(name)}`;

function giftBoxesPage() {
  const v = ui.giftBoxes;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Custom Gift Boxes</h1>
      <p class="lede">Your own kinds of gift box: a wrap you paint, a line of text, or one of the game's chests. Send a gift in one by choosing it under "Gift box" wherever the panel sends gifts. Players with the Blueprint patch see it; everyone else sees a plain box.</p>
    </header>`;
  if (!v) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const shapes = (chosen) => Object.entries(v.shapes).map(([value, label]) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(label)}</option>`).join("");
  const plain = v.templates.includes("GiftBox_Tex") ? "GiftBox_Tex" : v.templates[0];
  const cards = v.boxes.map((b) => {
    const wraps = b.shape === "";
    const start = ui.giftBoxStart[b.context] ?? plain;
    return `
      <article class="section skin-card" data-giftbox="${b.context}">
        <form class="skin-head" data-form="giftbox-edit" data-context="${b.context}" novalidate>
          <input class="input" name="name" value="${esc(b.name)}" maxlength="60" aria-label="Box name">
          <span class="chip">Number ${b.context}</span>
          <label class="check"><input type="checkbox" name="enabled"${b.enabled ? " checked" : ""}> In the game</label>
          <button class="btn" type="submit">Save</button>
          <button class="btn btn-quiet" type="button" data-action="giftbox-delete" data-context="${b.context}">Delete</button>
          <div class="giftbox-fields">
            <div class="field"><label for="gb-label-${b.context}">Text on the box</label><input class="input" id="gb-label-${b.context}" name="label" value="${esc(b.label)}" maxlength="80" placeholder="From the Blueprint team"></div>
            <div class="field"><label for="gb-shape-${b.context}">Shape</label><select class="select" id="gb-shape-${b.context}" name="shape">${shapes(b.shape)}</select></div>
          </div>
        </form>
        ${wraps ? `
        <div class="skin-slots">
          <div class="skin-slot">
            <div class="skin-thumb${b.wrap !== null || plain ? "" : " is-empty"}">${b.wrap !== null ? `<img src="${giftBoxWrapUrl(b)}" alt="Wrap of ${esc(b.name)}" loading="lazy">` : plain ? `<img class="is-base" src="${giftBoxTemplateUrl(plain)}" alt="The game's plain wrap" loading="lazy">` : "<span>the game's plain wrap</span>"}</div>
            <strong>Wrap${b.wrap !== null ? "" : " (the game's plain one)"}</strong>
            <span class="hint">The box's paper and ribbon, laid out flat.</span>
            <div class="skin-slot-actions">
              <label class="btn btn-quiet">${b.wrap !== null ? "Replace" : "Upload"}<input type="file" accept="image/png,image/jpeg" hidden data-action-file="giftbox-wrap" data-context="${b.context}"></label>
              <button class="btn btn-quiet" type="button" data-action="giftbox-wrap-edit" data-context="${b.context}">Edit</button>
              ${b.wrap !== null ? `<button class="btn btn-quiet" type="button" data-action="giftbox-wrap-remove" data-context="${b.context}">Remove</button>` : ""}
            </div>
          </div>
          ${v.templates.length ? `
          <div class="skin-slot">
            <div class="skin-thumb"><img src="${giftBoxTemplateUrl(start)}" alt="The game's ${esc(start)} wrap" loading="lazy"></div>
            <strong>Start from one of the game's</strong>
            <select class="select" data-action-select="giftbox-start" data-context="${b.context}" aria-label="Which of the game's wraps to start from">${v.templates.map((t) => `<option value="${esc(t)}"${t === start ? " selected" : ""}>${esc(t.replace(/^GiftBox_|_Tex/gi, "").replace(/_/g, " ") || "Plain")}</option>`).join("")}</select>
            <div class="skin-slot-actions">
              <button class="btn btn-quiet" type="button" data-action="giftbox-wrap-edit" data-context="${b.context}" data-template="${esc(start)}">Edit this one</button>
              <a class="btn btn-quiet" href="${giftBoxTemplateUrl(start)}" download="${esc(start)}.png">Download</a>
            </div>
          </div>` : ""}
        </div>` : `<p class="hint">This shape is one of the game's chests, drawn as it is: only the wrapped gift box takes a wrap.</p>`}
        <p class="hint">Made by ${esc(b.createdBy || "?")} ${when(b.createdAt)}. Gifts already sent in a box keep its number: delete the box and they open as plain ones.</p>
      </article>`;
  }).join("");
  return head + `
    <form class="section" data-form="giftbox-new" novalidate>
      <div class="section-head"><div><h2>New gift box</h2><p>It gets its own number. Give it a wrap afterwards.</p></div></div>
      <div class="field"><label for="giftbox-name">Name</label><input class="input" id="giftbox-name" name="name" maxlength="60" placeholder="Blueprint box" autocomplete="off"></div>
      <div class="field"><label for="giftbox-label">Text on the box</label><input class="input" id="giftbox-label" name="label" maxlength="80" placeholder="From the Blueprint team" autocomplete="off"></div>
      <div class="field"><label for="giftbox-shape">Shape</label><select class="select" id="giftbox-shape" name="shape">${shapes("")}</select></div>
      <button class="btn btn-primary" type="submit">Create</button>
    </form>
    ${cards || '<section class="section"><p class="hint">No custom gift boxes yet.</p></section>'}`;
}
// (the gift forms list the boxes from the shared state, so that is read again after a change here)
const giftBoxesSaved = (v, message) => { ui.giftBoxes = v; toast(message); return refresh().then(() => render()); };
const uploadGiftBoxWrap = (context, blob) =>
  panelUpload(`api/giftboxes/${context}/wrap`, new Blob([blob], { type: "application/octet-stream" })).then((v) => { ui.giftBoxes = v; render(); });

// ---- Launcher: what every player's launcher installs (GET /launcher) ----
const LAUNCHER_PLACES = [
  ["BepInEx/plugins/BlueprintPatch.dll", "The Blueprint patch (BlueprintPatch.dll)"],
  ["@launcher", "The launcher itself (BlueprintLauncher.exe)"],
  ["", "Somewhere else in the game folder..."],
];
const bytesText = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : n >= 1024 ? Math.round(n / 1024) + " KB" : n + " bytes");
function launcherPage() {
  const l = ui.launcher;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Launcher</h1>
      <p class="lede">What the Blueprint launcher installs on every player's PC. Publish a file here and each launcher downloads it the next time it starts. Rec Room itself isn't sent from here: the launcher gets the build from Steam with the player's own account.</p>
    </header>`;
  if (!l) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const link = location.origin + "/launcher/download";
  const hasLauncher = l.files.some((f) => f.path === "@launcher");
  const waiting = l.local.filter((f) => f.found && !f.same);
  const rows = l.files.map((f) => `
    <tr>
      <td><strong>${esc(f.path === "@launcher" ? "The launcher (BlueprintLauncher.exe)" : f.path)}</strong><span class="secondary">${bytesText(f.size)} · published ${when(f.at)} · ${esc(f.sha256.slice(0, 12))}</span></td>
      <td><button class="btn btn-quiet" type="button" data-action="launcher-remove" data-path="${esc(f.path)}">Remove</button></td>
    </tr>`).join("");
  return head + `
    <form class="section" data-form="launcher-info" novalidate>
      <div class="section-head"><div><h2>This update</h2><p>The version and notes players see in the launcher. Last changed ${l.updatedAt ? when(l.updatedAt) : "never"}.</p></div></div>
      <div class="field"><label for="l-version">Version</label><input class="input input-short" id="l-version" name="version" value="${esc(l.version)}" placeholder="1.0.0" autocomplete="off"></div>
      <div class="field"><label for="l-notes">Patch notes</label><textarea class="input area" id="l-notes" name="notes" rows="5" placeholder="What's new in this update">${esc(l.notes)}</textarea></div>
      <button class="btn btn-primary" type="submit">Save</button>
    </form>
    <section class="section">
      <div class="section-head"><div><h2>Files</h2><p>${l.files.length ? "Each launcher keeps these the same as here." : "Nothing published yet."}</p></div>
        <button class="btn btn-primary" type="button" data-action="launcher-local" ${waiting.length ? "" : "disabled"} title="The patch and the launcher as they were last built on the server's PC">${waiting.length ? "Publish this PC's build (" + waiting.length + " changed)" : "This PC's build is published"}</button></div>
      ${l.files.length ? `<table class="table"><tbody>${rows}</tbody></table>` : ""}
      <p class="hint">${l.local.map((f) => esc(f.path === "@launcher" ? "launcher" : f.path.split("/").pop()) + ": " + (!f.found ? "not built on this PC" : f.same ? "published" : "built, not published yet")).join(" · ")}</p>
    </section>
    <form class="section" data-form="launcher-upload" novalidate>
      <div class="section-head"><div><h2>Publish a file</h2><p>From your own PC. It replaces what's there under the same place.</p></div></div>
      <div class="field"><label for="l-file">File</label><input class="input" id="l-file" name="file" type="file"></div>
      <div class="field"><label for="l-place">Installs to</label>
        <select class="select" id="l-place" name="place">${LAUNCHER_PLACES.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></div>
      <div class="field"><label for="l-path">Place in the game folder</label><input class="input" id="l-path" name="path" placeholder="BepInEx/plugins/Something.dll" autocomplete="off">
        <span class="hint">Only used for "somewhere else". A path inside the game folder, like BepInEx/config/blueprint.patch.cfg.</span></div>
      <button class="btn btn-primary" type="submit">Publish</button>
    </form>
    <section class="section">
      <div class="section-head"><div><h2>The link for new players</h2><p>${hasLauncher ? "Send this. It downloads the launcher, which installs everything else." : "Publish the launcher first, then this link downloads it."}</p></div></div>
      <div class="field"><input class="input" readonly value="${esc(link)}" onclick="this.select()"></div>
    </section>
    <form class="section" data-form="launcher-build" novalidate>
      <div class="section-head"><div><h2>The build and the tools</h2><p>Where the launcher gets Rec Room and the mod loader. Leave these alone unless a link stops working.</p></div></div>
      <div class="field"><label for="l-manifest">Steam manifest of the build</label><input class="input" id="l-manifest" name="steamManifest" value="${esc(l.steam.manifest)}" autocomplete="off">
        <span class="hint">Rec Room is app ${l.steam.app}, depot ${l.steam.depot}. This number picks the June 2023 build.</span></div>
      <div class="field"><label for="l-bepinex">BepInEx (.zip)</label><input class="input" id="l-bepinex" name="bepinexUrl" value="${esc(l.tools.bepinex)}" autocomplete="off">
        <input class="input" name="bepinexSha256" value="${esc(l.tools.bepinexSha256 ?? "")}" placeholder="its SHA-256" autocomplete="off" spellcheck="false"></div>
      <div class="field"><label for="l-depot">DepotDownloader (.zip)</label><input class="input" id="l-depot" name="depotDownloaderUrl" value="${esc(l.tools.depotDownloader)}" autocomplete="off">
        <input class="input" name="depotDownloaderSha256" value="${esc(l.tools.depotDownloaderSha256 ?? "")}" placeholder="its SHA-256" autocomplete="off" spellcheck="false">
        <span class="hint">Launchers only unpack a zip whose SHA-256 matches. A new link needs its hash.</span></div>
      <button class="btn" type="submit">Save</button>
    </form>`;
}

function storePage() {
  const st = ui.store, sf = ui.storefront;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Store</h1>
      <p class="lede">What each storefront sells and for how much. Changes are saved on the server straight away, kept through restarts, and players see them the next time they open that store.</p>
    </header>`;
  if (!st || !sf) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const currencies = Object.entries(st.currencies);
  const currencySelect = (name, value) => `<select class="select input-short" name="${name}">${currencies.map(([v, l]) => `<option value="${v}"${Number(v) === value ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const q = (ui.storeSearch ?? "").trim().toLowerCase();
  const matches = sf.items.filter((i) => !q || i.name.toLowerCase().includes(q) || i.key.toLowerCase() === q || String(i.id) === q);
  const rows = matches.slice(0, STORE_SHOWN).map((i) => `
    <tr>
      <td><strong>${esc(i.name)}</strong><span class="secondary">${STORE_KINDS[i.kind] ?? i.kind} · rarity ${i.rarity} · #${i.id}${i.set ? " · set: " + esc(i.set) : ""}</span></td>
      <td><form class="store-row" data-form="store-item" data-id="${i.id}" novalidate>
        <input class="input input-short" name="price" type="text" inputmode="numeric" data-number min="0" step="1" value="${i.prices[0]?.price ?? 0}" aria-label="Price">
        ${currencySelect("currencyType", i.prices[0]?.currencyType ?? 2)}
        <label class="check"><input type="checkbox" name="featured"${i.featured ? " checked" : ""}> Featured</label>
        <input class="input input-short" name="set" value="${esc(i.set)}" placeholder="Set" aria-label="Item set" list="store-sets">
        <button class="btn" type="submit">Save</button>
        <button class="btn btn-quiet" type="button" data-action="store-remove" data-id="${i.id}">Remove</button>
      </form></td>
    </tr>`).join("");
  return head + `
    <section class="section">
      <div class="chips" role="group" aria-label="Storefront">
        ${st.storefronts.map((f) => `<a class="chip" href="#/store/${f.type}" aria-pressed="${f.type === sf.type}">${esc(f.name)} <span class="secondary inline">${f.items}${f.edited ? " · edited" : ""}</span></a>`).join("")}
      </div>
    </section>
    <form class="section" data-form="store-add" novalidate>
      <div class="section-head"><div><h2>Sell something in ${esc(sf.name)}</h2><p>Any item in the game. New ones go to the top of the store.</p></div></div>
      <fieldset class="panel edit">
        <legend>New item</legend>
        <div class="pair">
          <div class="field"><label for="sa-kind">What</label>
            <select class="select" id="sa-kind" data-gift="kind" name="kind">
              <option value="avatar">Clothing and accessories</option>
              <option value="equipment">Equipment skins</option>
              <option value="consumable">Consumables</option>
            </select></div>
          <div class="field combo" data-gift="pick-field"><label for="sa-search">Item</label>
            <input class="input" id="sa-search" data-gift="search" placeholder="Start typing a name" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="sa-list">
            <input type="hidden" data-gift="item" name="key">
            <ul class="combo-list" id="sa-list" data-gift="list" role="listbox" hidden></ul></div>
        </div>
        <div class="pair">
          <div class="field"><label for="sa-price">Price</label><input class="input input-short" id="sa-price" name="price" type="text" inputmode="numeric" data-number min="0" step="1" value="500"></div>
          <div class="field"><label>Currency</label>${currencySelect("currencyType", 2)}</div>
        </div>
        <div class="field"><label for="sa-set">Item set (optional)</label><input class="input" id="sa-set" name="set" list="store-sets" placeholder="Items with the same set name are grouped"></div>
        <label class="check"><input type="checkbox" name="featured"> Featured</label>
        <div class="edit-actions"><button class="btn btn-primary" type="submit">Put it up for sale</button></div>
      </fieldset>
    </form>
    <section class="section">
      <div class="section-head"><div><h2>${esc(sf.name)}: ${sf.items.length.toLocaleString()} items</h2>
        <p>${sf.edited ? "Edited in the panel." : "The original, untouched."}${matches.length > STORE_SHOWN ? ` Showing the first ${STORE_SHOWN} of ${matches.length.toLocaleString()}; search to find the rest.` : ""}</p></div>
        ${sf.edited ? `<button class="btn btn-danger" type="button" data-action="store-reset" data-id="${sf.type}">Reset to the original</button>` : ""}</div>
      <datalist id="store-sets">${[...new Set(sf.items.map((i) => i.set).filter(Boolean))].map((n) => `<option value="${esc(n)}"></option>`).join("")}</datalist>
      <input class="input" type="search" data-input="store-search" placeholder="Search by name or item id" value="${esc(ui.storeSearch ?? "")}">
      <div class="panel"><table class="table">
        <thead><tr><th>Item</th><th>Price</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="2"><span class="secondary">Nothing matches.</span></td></tr>'}</tbody>
      </table></div>
    </section>`;
}

async function reloadStore() {
  ui.store = await call("GET", "/store");
  ui.storefront = await call("GET", "/store/" + ui.storefront.type);
  render();
}

// The weekly challenge: this week's five (picked by the server each week), and the reward for finishing them.
function challengePage() {
  const c = ui.challenge;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Weekly challenge</h1>
      <p class="lede">The challenges on the watch. Five new ones every Wednesday at 21:00 UTC, the same for everyone. Finish enough of them and the reward arrives as a gift box.</p>
    </header>`;
  if (!c) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const r = c.reward;
  const n = (v) => Number(v).toLocaleString();
  return head + `
    <section class="section">
      <div class="section-head"><div><h2>This week</h2><p>${esc(when(c.week.startAt))} to ${esc(when(c.week.endAt))}. ${n(c.started)} ${c.started === 1 ? "player has" : "players have"} made progress; ${n(c.finished.length)} finished.</p></div></div>
      <div class="panel"><ol class="challenge-list">${c.week.challenges.map((ch) => `<li><strong>${esc(ch.description)}</strong><span class="hint">${esc(ch.tooltip)}</span></li>`).join("")}</ol></div>
      ${c.finished.length ? `<p class="hint finished-list">Finished: ${c.finished.map((f) => `<a class="person-link" href="#/players/${f.id}">${esc(f.displayName ?? "#" + f.id)}</a>`).join(", ")}</p>` : ""}
    </section>
    <section class="section">
      <div class="section-head"><div><h2>Choose the challenges</h2>
        <p>${c.chosen ? "You've picked these, so they stay the same every week until you change them." : "Right now they're picked at random, five new ones every week. Choose your own here."} Up to five; leave a row on "Nothing" to have fewer. Progress players already made on a challenge you keep is kept.</p></div></div>
      <fieldset class="panel edit challenge-picks">
        <legend>Challenges</legend>
        ${[0, 1, 2, 3, 4].map((i) => {
          const cur = c.week.challenges[i];
          const kinds = [["games", "Finish games"], ["win", "Win (quests: complete them)"], ["ai", "Defeat enemies (quests)"]];
          return `<div class="pick-row">
            <select class="select" data-challenge-pick="${i}" aria-label="Challenge ${i + 1}">
              <option value="">Nothing</option>
              ${kinds.map(([k, label]) => `<optgroup label="${label}">${c.options.filter((o) => o.kind === k).map((o) => `<option value="${o.id}" data-kind="${o.kind}" data-default="${o.defaultCount}" ${cur?.id === o.id ? "selected" : ""}>${esc(o.room)}</option>`).join("")}</optgroup>`).join("")}
            </select>
            <input class="input input-short" type="text" inputmode="numeric" data-number min="1" max="100" step="1" data-challenge-count="${i}" aria-label="How many for challenge ${i + 1}" value="${cur && cur.id && c.options.find((o) => o.id === cur.id)?.kind !== "win" ? cur.count : ""}" ${!cur || c.options.find((o) => o.id === cur.id)?.kind === "win" ? "disabled" : ""} placeholder="How many">
          </div>`;
        }).join("")}
        <div class="edit-actions">
          <button class="btn btn-primary" type="button" data-action="challenge-pick-save">Use these challenges</button>
          ${c.chosen ? '<button class="btn btn-quiet" type="button" data-action="challenge-pick-random">Go back to random challenges each week</button>' : ""}
        </div>
      </fieldset>
    </section>
    <section class="section">
      <div class="section-head"><div><h2>Reward</h2>
        <p>Right now: <strong>${r ? esc(r.name) : "nothing"}</strong>${r?.random ? " (a random skin, a different one each week)" : r ? (r.kind === "avatar" ? " (clothing)" : " (equipment skin)") : ""}. Anyone who already owns it gets a 4-star box instead.</p></div></div>
      <fieldset class="panel edit">
        <legend>Change it</legend>
        <div class="pair">
          <div class="field"><label for="c-kind">What</label>
            <select class="select" id="c-kind" data-gift="kind">
              <option value="avatar" ${r && !r.random && r.kind === "avatar" ? "selected" : ""}>Clothing and accessories</option>
              <option value="equipment" ${r && (r.random || r.kind === "equipment") ? "selected" : ""}>Equipment skins</option>
            </select></div>
          <div class="field combo" data-gift="pick-field"><label for="c-search">Item</label>
            <input class="input" id="c-search" data-gift="search" placeholder="Start typing a name" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="c-list">
            <input type="hidden" data-gift="item">
            <ul class="combo-list" id="c-list" data-gift="list" role="listbox" hidden></ul></div>
        </div>
        <div class="field"><label for="c-required">Challenges to finish for it (of 5)</label>
          <input class="input input-short" id="c-required" data-challenge="required" type="text" inputmode="numeric" data-number min="1" max="5" step="1" value="${c.required}"></div>
        <div class="edit-actions">
          <button class="btn btn-primary" type="button" data-action="challenge-save">Save</button>
          ${r && !r.random ? '<button class="btn btn-quiet" type="button" data-action="challenge-random">Go back to a random skin each week</button>' : ""}
        </div>
        <p class="hint">A change shows on the watch the next time a player opens it. Anyone who already got this week's reward keeps what they got.</p>
      </fieldset>
    </section>`;
}

// BlueNet: every photo players take, newest first, like RecNet's photo feed. Click one to see it big.
const PHOTO_KINDS = { 1: "Photo", 2: "Outfit", 3: "Room picture", 4: "Profile picture", 5: "Invention picture" };
function blueNetPage() {
  const b = ui.bluenet;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1 class="bn-title">BlueNet <svg viewBox="0 0 1080 760" aria-hidden="true"><use href="#bluenet-mark"/></svg></h1>
      <p class="lede">Every photo players take with the Share Camera, newest first, with who took it and where. Click one to see it full size.</p>
      ${b ? `<dl class="facts"><div><dt>Photos</dt><dd>${Number(b.total).toLocaleString()}</dd></div></dl>` : ""}
    </header>`;
  if (!b) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const tiles = b.photos.map((ph, i) => `
    <figure class="bn-tile">
      <button class="bn-photo" type="button" data-action="bn-open" data-index="${i}" aria-label="Open ${esc(ph.player.displayName ?? "this")}'s photo">
        <img src="../svc/img/${encodeURI(ph.name)}" alt="" loading="lazy">
        ${ph.private ? '<span class="pill bn-pill">Private</span>' : ph.type !== 1 ? `<span class="pill bn-pill">${PHOTO_KINDS[ph.type] ?? "Picture"}</span>` : ""}
      </button>
      <figcaption>
        <img class="bn-pfp" src="../svc/img/${encodeURI(ph.player.profileImage)}" alt="" loading="lazy">
        <span class="bn-who">${ph.player.username ? `<a class="person-link" href="#/players/${ph.player.id}">${esc(ph.player.displayName)}</a>` : `<span>Account ${ph.player.id} (deleted)</span>`}
          <span class="secondary inline">${ph.room ? esc(ph.room.name ?? "a room") + " · " : ""}${esc(ago(Date.parse(ph.createdAt)))}${ph.cheers ? ` · ${ph.cheers} ${ph.cheers === 1 ? "cheer" : "cheers"}` : ""}</span></span>
      </figcaption>
    </figure>`).join("");
  return head + `
    <section class="section">
      <div class="section-head"><div><h2>Recent photos</h2></div>
        <span class="switch-row"><button class="switch" type="button" role="switch" aria-checked="${!!ui.bluenetAll}" aria-labelledby="bn-all-label" data-action="bn-all"></button><span id="bn-all-label">Outfit, room and profile pictures too</span></span></div>
      ${tiles ? `<div class="bn-grid">${tiles}</div>` : '<div class="panel"><div class="empty"><strong>No photos yet</strong>They show up here as soon as someone takes one in the game.</div></div>'}
      ${b.more ? '<div class="edit-actions"><button class="btn" type="button" data-action="bn-more">Show older photos</button></div>' : ""}
    </section>`;
}

// The enlarged photo, over the page. Arrow keys go to the next and previous ones.
function openPhoto(index) {
  const list = ui.bluenet?.photos ?? [];
  const ph = list[index];
  if (!ph) return;
  let dialog = document.querySelector(".bn-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.className = "bn-dialog";
    document.body.append(dialog);
    dialog.addEventListener("close", () => dialog.remove());
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight") openPhoto(Number(dialog.dataset.index) + 1);
      if (event.key === "ArrowLeft") openPhoto(Number(dialog.dataset.index) - 1);
    });
  }
  dialog.dataset.index = index;
  const tagged = ph.tagged.filter((t) => t.displayName);
  dialog.innerHTML = `
    <div class="bn-big">
      <img src="../svc/img/${encodeURI(ph.name)}" alt="${esc(ph.description || "Photo by " + (ph.player.displayName ?? "a player"))}">
      ${index > 0 ? '<button class="bn-nav bn-prev" type="button" aria-label="Newer photo" data-step="-1">‹</button>' : ""}
      ${index < list.length - 1 ? '<button class="bn-nav bn-next" type="button" aria-label="Older photo" data-step="1">›</button>' : ""}
    </div>
    <div class="bn-info">
      <div class="bn-who">
        <img class="bn-pfp" src="../svc/img/${encodeURI(ph.player.profileImage)}" alt="">
        <span>${ph.player.username ? `<a class="person-link" href="#/players/${ph.player.id}" data-close>${esc(ph.player.displayName)}</a> <span class="secondary inline">@${esc(ph.player.username)}</span>` : `Account ${ph.player.id}`}
          <span class="secondary">${esc(when(ph.createdAt))}${ph.room ? " in " + esc(ph.room.name ?? "a room") : ""}${ph.private ? " · private" : ""} · ${ph.cheers} ${ph.cheers === 1 ? "cheer" : "cheers"}</span></span>
      </div>
      ${ph.description ? `<p class="bn-desc">${esc(ph.description)}</p>` : ""}
      ${tagged.length ? `<p class="hint">With ${tagged.map((t) => `<a class="person-link" href="#/players/${t.id}" data-close>${esc(t.displayName)}</a>`).join(", ")}</p>` : ""}
      <div class="dialog-actions">
        <a class="btn btn-quiet" href="../svc/img/${encodeURI(ph.name)}" target="_blank" rel="noopener">Open full size</a>
        ${can("playerAdmin") && ph.player.username ? `<button class="btn" type="button" data-privacy>${ph.private ? "Make public" : "Make private"}</button>` : ""}
        ${can("playerAdmin") ? `<button class="btn btn-danger" type="button" data-delete>Delete</button>` : ""}
        <button class="btn btn-quiet" type="button" data-close>Close</button>
      </div>
    </div>`;
  for (const el of dialog.querySelectorAll("[data-close]")) el.addEventListener("click", () => dialog.close());
  for (const el of dialog.querySelectorAll("[data-step]")) el.addEventListener("click", () => openPhoto(index + Number(el.dataset.step)));
  dialog.querySelector("[data-privacy]")?.addEventListener("click", async () => {
    try {
      await call("PATCH", `/players/${ph.player.id}/photos/${ph.id}`, { private: !ph.private });
      ph.private = !ph.private;
      render();
      toast(ph.private ? "Photo is private: only they can see it" : "Photo is public");
      openPhoto(index);
    } catch (err) { toast(err.message); }
  });
  dialog.querySelector("[data-delete]")?.addEventListener("click", async () => {
    if (!await ask("Delete this photo? It's gone from their profile for good.")) return;
    try {
      await call("DELETE", `/players/${ph.player.id}/photos/${ph.id}`);
      list.splice(index, 1);
      ui.bluenet.total = Math.max(0, ui.bluenet.total - (ph.type === 1 ? 1 : 0));
      render();
      toast("Photo deleted");
      if (list.length) openPhoto(Math.min(index, list.length - 1)); else dialog.close();
    } catch (err) { toast(err.message); }
  });
  if (!dialog.open) dialog.showModal();
}

// The loading screen's tips: edited here as a list, then saved together.
const photoLabel = (name) => name.startsWith("tips/") ? "Uploaded photo" : name === "tip.jpg" ? "Hangout (default)" : name.replace(/\.(jpe?g|png)$/i, "").replace(/([a-z])([A-Z])/g, "$1 $2");
function tipsPage() {
  const t = ui.tips;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Loading screen</h1>
      <p class="lede">The tips at the bottom of the loading screen, and the photo behind each one. The game goes through them while a room loads, the photo changing with the tip.</p>
    </header>`;
  if (!t) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const cards = t.tips.map((tip, i) => `
    <div class="panel tip-card${tip.on ? "" : " is-off"}" data-tip-index="${i}">
      <div class="tip-preview" style="background-image:url('../svc/img/${encodeURI(tip.image)}')">
        <div class="tip-preview-text"><strong data-preview="title">${esc(tip.title)}</strong><span data-preview="message">${esc(tip.message)}</span></div>
      </div>
      <div class="tip-fields">
        <div class="field"><label>Title</label><input class="input" data-tip-field="title" data-index="${i}" maxlength="60" value="${esc(tip.title)}" placeholder="Optional"></div>
        <div class="field"><label>Message</label><textarea class="input area" rows="2" data-tip-field="message" data-index="${i}" maxlength="240">${esc(tip.message)}</textarea></div>
        <div class="field"><label>Photo</label>
          <span class="tip-photo-row">
            <select class="select" data-tip-field="image" data-index="${i}">
              ${tip.image.startsWith("tips/") ? `<option value="${esc(tip.image)}" selected>Uploaded photo</option>` : ""}
              ${t.images.map((n) => `<option value="${esc(n)}" ${n === tip.image ? "selected" : ""}>${esc(photoLabel(n))}</option>`).join("")}
            </select>
            <label class="btn btn-quiet file-btn">Upload<input type="file" accept="image/*" data-action-file="tip-image" data-index="${i}" hidden></label>
          </span></div>
        <div class="tip-actions">
          <span class="switch-row"><button class="switch" type="button" role="switch" aria-checked="${tip.on}" aria-label="Show this tip" data-action="tip-on" data-index="${i}"></button><span>Shown</span></span>
          <button class="btn btn-quiet" type="button" data-action="tip-move" data-index="${i}" data-dir="-1" ${i === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
          <button class="btn btn-quiet" type="button" data-action="tip-move" data-index="${i}" data-dir="1" ${i === t.tips.length - 1 ? "disabled" : ""} aria-label="Move down">↓</button>
          <button class="link" type="button" data-action="tip-remove" data-index="${i}">Remove</button>
        </div>
      </div>
    </div>`).join("");
  return head + `
    <section class="section">
      <div class="section-head"><div><h2>${t.tips.length} ${t.tips.length === 1 ? "tip" : "tips"}</h2>
        <p>Photos can be a built-in room photo or one you upload (any image: it's converted for the game). Changes reach players the next time their game loads the tips.${ui.tipsDirty ? " <strong>You have unsaved changes.</strong>" : ""}</p></div></div>
      <div class="tip-list">${cards || '<p class="hint">No tips. The loading screen shows none.</p>'}</div>
      <div class="edit-actions">
        <button class="btn" type="button" data-action="tip-add">Add a tip</button>
        <button class="btn btn-primary" type="button" data-action="tips-save">Save tips</button>
        <button class="btn btn-quiet" type="button" data-action="tips-reset">Back to the default tips</button>
      </div>
    </section>`;
}

function boardPage() {
  const b = ui.board;
  if (!b) return `<header class="band">${markPattern}${bandArt}<h1>Community board</h1></header>`;
  const img = (name) => name ? `<img class="board-thumb" src="../svc/img/${encodeURIComponent(name)}" alt="">` : `<span class="board-thumb"></span>`;
  const playerOptions = state.players.map((p) => `<option value="${p.account}" ${p.account === b.featuredPlayerId ? "selected" : ""}>${esc(p.name)} (@${esc(p.username)})</option>`).join("");
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Community board</h1>
      <p class="lede">The board on every dorm's wall: the MOTD, the featured creator and rooms, and the photo and video walls. Players see changes the next time their dorm loads.</p>
    </header>
    <form class="section" data-form="board" novalidate>
      <div class="edit-grid">
        <fieldset class="panel edit">
          <legend>MOTD</legend>
          <div class="field"><label for="b-msg">Message of the day</label><input class="input" id="b-msg" name="message" maxlength="120" value="${esc(b.message)}"></div>
          <div class="field"><label for="b-url">"More info" link</label><input class="input" id="b-url" name="moreInfoUrl" maxlength="500" value="${esc(b.moreInfoUrl)}" placeholder="Optional"></div>
        </fieldset>
        <fieldset class="panel edit">
          <legend>Featured</legend>
          <div class="field"><label for="b-player">Featured creator</label><select class="select" id="b-player" name="featuredPlayerId">${playerOptions}</select></div>
          <div class="field"><label for="b-title">Their title on the board</label><input class="input" id="b-title" name="featuredTitle" maxlength="60" value="${esc(b.featuredTitle)}" placeholder="Featured Creator"></div>
          <div class="field"><label for="b-rooms">Featured rooms (room ids, comma separated)</label><input class="input" id="b-rooms" name="featuredRoomIds" value="${esc(Array.isArray(b.featuredRoomIds) ? b.featuredRoomIds.join(", ") : b.featuredRoomIds)}" placeholder="Empty: the first public rooms"></div>
        </fieldset>
        <fieldset class="panel edit edit-wide">
          <legend>Photos (the #RecRoom on Instagram wall)</legend>
          <ul class="board-list">${b.images.map((i, n) => `
            <li>${img(i.imageName)}
              <input class="input" data-board="image-url" data-index="${n}" value="${esc(i.url)}" placeholder="Link when it's clicked (optional)" aria-label="Photo link">
              <button class="link" type="button" data-action="board-remove" data-kind="images" data-index="${n}">Remove</button></li>`).join("") || '<li class="hint">No photos yet.</li>'}</ul>
          <label class="btn btn-quiet file-btn">Add a photo<input type="file" accept="image/*" data-action-file="board-photo" hidden></label>
        </fieldset>
        <fieldset class="panel edit edit-wide">
          <legend>Videos (the #RecRoom on YouTube wall)</legend>
          <ul class="board-list">${b.videos.map((v, n) => `
            <li>${img(v.thumbnail)}
              <span class="board-video">
                <input class="input" data-board="video-title" data-index="${n}" value="${esc(v.title)}" placeholder="Title" aria-label="Video title">
                <input class="input" data-board="video-description" data-index="${n}" value="${esc(v.description)}" placeholder="Description" aria-label="Video description">
                <input class="input" data-board="video-url" data-index="${n}" value="${esc(v.sourceUrl)}" placeholder="Link, e.g. the YouTube page (optional)" aria-label="Video link">
                <span class="hint">${esc(v.blobName)}${v.thumbnail ? "" : " · no thumbnail yet"}</span>
              </span>
              <span class="board-video-actions">
                <label class="btn btn-quiet file-btn">${v.thumbnail ? "Change" : "Add"} thumbnail<input type="file" accept="image/*" data-action-file="board-thumb" data-index="${n}" hidden></label>
                <button class="link" type="button" data-action="board-remove" data-kind="videos" data-index="${n}">Remove</button>
              </span></li>`).join("") || '<li class="hint">No videos yet.</li>'}</ul>
          <label class="btn btn-quiet file-btn">Add a video (MP4 or WebM)<input type="file" accept="video/mp4,video/webm" data-action-file="board-video" hidden></label>
          <span class="board-yt">
            <input class="input" data-board="youtube" placeholder="Or paste a YouTube link" aria-label="YouTube link" autocomplete="off" spellcheck="false">
            <button class="btn btn-quiet" type="button" data-action="board-youtube">Add from YouTube</button>
          </span>
          <span class="hint">Up to 200 MB. Keep them short: every player downloads the video when they look at the board.</span>
        </fieldset>
      </div>
      <div class="edit-actions">
        <button class="btn btn-primary" type="submit">Save the board</button>
        <span class="hint">Uploads only go on the board once you save.</span>
      </div>
    </form>`;
}

// ---- Rooms: importing (GET /room-import). A room from Rec Room's data export, or one save (.room / .binpb) ----
function roomImportSection() {
  const info = ui.roomImport, done = ui.roomImported;
  const report = !done ? "" : `
    <div class="import-report" role="status">
      ${done.rooms.map((r) => `
        <div class="import-room">
          <strong><a href="#/rooms/${r.id}">${esc(r.name)}</a></strong>${r.wasCalled && r.wasCalled !== r.name ? ` <span class="hint">(was ${esc(r.wasCalled)})</span>` : ""}
          <ul>${r.subRooms.map((s) => `<li>${esc(s.name)}: ${s.empty ? "no save, starts empty" : `${s.kept} of ${s.objects} objects${s.version > s.toVersion ? `, brought down from version ${s.version} to ${s.toVersion}` : `, version ${s.version} (no change needed)`}${Object.keys(s.dropped ?? {}).length ? `; left out: ${Object.entries(s.dropped).map(([what, n]) => n + " x " + esc(what)).join(", ")}` : ""}`}</li>`).join("")}
          ${r.notes.map((n) => `<li class="hint">${esc(n)}</li>`).join("")}</ul>
        </div>`).join("")}
      ${done.skipped.length ? `<p class="hint">Not imported: ${done.skipped.map(esc).join("; ")}</p>` : ""}
      ${!done.rooms.length && !done.skipped.length ? '<p class="hint">Nothing in there looked like a room.</p>' : ""}
    </div>`;
  return `
    <section class="section">
      <details class="import-box"${ui.roomImportOpen ? " open" : ""} data-action-toggle="room-import-open">
        <summary><strong>Import a room</strong> <span class="hint">from Rec Room's data export, or a .room / .binpb save</span></summary>
        <form class="import-form" data-form="room-import" novalidate>
          <div class="pair">
            <div class="field"><label for="ri-path">A folder or file on the server's PC</label>
              <input class="input" id="ri-path" name="path" autocomplete="off" spellcheck="false" placeholder="C:\\Users\\...\\RecRoomDataExport\\Rooms\\MyRoom"></div>
            <div class="field"><label for="ri-owner">Owner</label>
              <input class="input" id="ri-owner" name="owner" autocomplete="off" placeholder="A username (empty: the first player)"></div>
          </div>
          <div class="pair">
            <div class="field"><label for="ri-base">Base room for a save by itself</label>
              <select class="select" id="ri-base" name="base">${(info?.bases ?? []).map((b) => `<option value="${b.id}"${/maker/i.test(b.name) ? " selected" : ""}>${esc(b.name)}</option>`).join("")}</select></div>
            <div class="field"><label for="ri-name">Name (optional)</label><input class="input" id="ri-name" name="name" maxlength="32" autocomplete="off"></div>
          </div>
          <div class="row-actions">
            <button class="btn btn-primary" type="submit">Import from that path</button>
            <label class="btn file-btn">Upload a .zip, .room or .binpb<input type="file" accept=".zip,.room,.binpb" data-action-file="room-import" hidden></label>
          </div>
          <p class="hint">A room's export folder (the one with RoomDetails.json), a folder of several, or a zip of one brings in every subroom with its picture. Saves from later versions of the game are brought down to this one${info ? ` (version ${info.gameVersion})` : ""}: objects this game doesn't have are left out, and the report says which. Imported rooms start private.</p>
        </form>
        ${report}
      </details>
    </section>`;
}

function roomsPage() {
  const list = ui.rooms ?? [];
  const query = ui.roomSearch.trim().toLowerCase();
  const shown = list.filter((r) => (ui.roomFilter === "all" || (ui.roomFilter === "official" ? r.official : ui.roomFilter === "dorms" ? r.isDorm && !r.official : !r.official && !r.isDorm))
    && (!query || r.name.toLowerCase().includes(query) || r.creator.toLowerCase().includes(query)));
  const live = list.filter((r) => r.instances.some((i) => i.players.length));
  const filters = [["all", "Everything"], ["official", "Official"], ["dorms", "Dorms"], ["player", "Player rooms"]];
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Rooms</h1>
      <p class="lede">Every room on the server: the official ones, and each player's dorm. Open one to change it or roll back what was built in it.</p>
      <dl class="facts">
        <div><dt>Rooms</dt><dd>${list.length}</dd></div>
        <div><dt>With people in now</dt><dd>${live.length}</dd></div>
        <div><dt>Dorms</dt><dd>${list.filter((r) => r.isDorm && !r.official).length}</dd></div>
      </dl>
    </header>
    ${can("rooms") ? roomImportSection() : ""}
    <section class="section">
      <div class="section-head">
        <div class="chips" role="group" aria-label="Show">
          ${filters.map(([key, label]) => `<button class="chip" type="button" aria-pressed="${ui.roomFilter === key}" data-action="room-filter" data-id="${key}">${label}</button>`).join("")}
        </div>
        <input class="input" type="search" placeholder="Search rooms or creators" aria-label="Search rooms" value="${esc(ui.roomSearch)}" data-input="room-search">
      </div>
      ${shown.length ? `<div class="panel"><table class="table">
        <thead><tr><th>Room</th><th>Made by</th><th>Visibility</th><th>Visits</th><th>In it now</th></tr></thead>
        <tbody>${shown.map((r) => {
          const people = r.instances.flatMap((i) => i.players);
          return `<tr>
            <td><span class="person">${avatar(r.name.replace(/^@/, ""), false, r.imageName)}<span><a class="person-name person-link" href="#/rooms/${r.id}">${esc(r.name)}</a><span class="secondary">${r.official ? (r.isDorm ? "The template every dorm is made from" : "Official") : r.isDorm ? "Dorm" : "Player room"}, room ${r.id}</span></span></span></td>
            <td data-label="Made by">${esc(r.creator)}</td>
            <td data-label="Visibility">${VISIBILITY[r.accessibility] ?? r.accessibility}</td>
            <td data-label="Visits">${r.visits}</td>
            <td data-label="In it now">${people.length ? `<span class="dot on"></span>${people.map(esc).join(", ")}` : `<span class="secondary">Nobody</span>`}</td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>` : `<div class="empty"><strong>No rooms match</strong>Try a different filter or search.</div>`}
    </section>`;
}

// The room's on/off settings the panel edits, as the game names them.
const ROOM_SWITCHES = [
  ["CloningAllowed", "Others can clone it"], ["SupportsScreens", "Screens"], ["SupportsWalkVR", "Walk VR"], ["SupportsTeleportVR", "Teleport VR"],
  ["SupportsVRLow", "Low-end VR"], ["SupportsQuest2", "Quest 2"], ["SupportsMobile", "Mobile"], ["SupportsJuniors", "Juniors allowed"],
  ["SupportsLevelVoting", "Level voting"], ["ExcludeFromLists", "Hidden from room lists"], ["ExcludeFromSearch", "Hidden from search"],
  ["IsRRO", "Rec Room Original"], ["IsRecRoomApproved", "Rec Room approved"],
];
const ROOM_ROLES = [[30, "Co-owner"], [20, "Moderator"], [10, "Host"]];
const nameOf = (id) => { const pl = state.players.find((x) => x.account === id); return pl ? `${pl.name} (@${pl.username})` : id === 1 ? "Coach" : "account " + id; };

function roomPage(detail) {
  const r = detail.room, official = r.CreatorAccountId === 1;
  const roles = (r.Roles ?? []).filter((x) => x.AccountId !== r.CreatorAccountId && x.Role > 0);
  const photos = ui.roomPhotos?.photos ?? null;
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <a class="link back" href="#/rooms">All rooms</a>
      <h1>${esc(r.Name)}</h1>
      <p class="lede">Room ${r.RoomId}${official ? (r.IsDorm ? ", the template every player's dorm is made from" : ", an official room") : r.IsDorm ? ", a dorm" : ""}. ${VISIBILITY[r.Accessibility] ?? ""}. Made by ${esc(nameOf(r.CreatorAccountId))}. Changes reach players in the room straight away.</p>
    </header>
    <form class="section" data-form="room" data-id="${r.RoomId}" novalidate>
      <div class="edit-grid">
        <fieldset class="panel edit">
          <legend>Details</legend>
          <div class="field"><label for="r-name">Name</label>
            <input class="input" id="r-name" name="name" maxlength="32" value="${esc(r.Name)}" ${official ? "disabled" : ""}>
            ${official ? '<span class="hint">The game finds official rooms by name, so it stays as it is.</span>' : ""}</div>
          <div class="field"><label for="r-desc">Description</label>
            <textarea class="input area" id="r-desc" name="description" rows="3" maxlength="1000">${esc(r.Description ?? "")}</textarea></div>
          <div class="pair">
            <div class="field"><label for="r-vis">Visibility</label>
              <select class="select select-tall" id="r-vis" name="accessibility">${Object.entries(VISIBILITY).map(([k, v]) => `<option value="${k}" ${Number(k) === r.Accessibility ? "selected" : ""}>${v}</option>`).join("")}</select></div>
            <div class="field"><label for="r-max">Max players${(r.SubRooms ?? []).length > 1 ? " (first subroom)" : ""}</label>
              <input class="input" id="r-max" name="maxPlayers" type="text" inputmode="numeric" data-number min="1" max="100" value="${r.SubRooms?.[0]?.MaxPlayers ?? ""}"></div>
          </div>
          <div class="pair">
            <div class="field"><label for="r-warn">Content warnings (number)</label>
              <input class="input" id="r-warn" name="warningMask" type="text" inputmode="numeric" data-number min="0" value="${r.WarningMask ?? 0}">
              <span class="hint">The game's warning flags added up; 0 for none.</span></div>
            <div class="field"><label for="r-cwarn">Custom warning</label>
              <input class="input" id="r-cwarn" name="customWarning" maxlength="100" value="${esc(r.CustomWarning ?? "")}"></div>
          </div>
          <div class="field"><label>Settings</label>
            <span class="room-switches">${ROOM_SWITCHES.map(([key, label]) => `<label class="check"><input type="checkbox" name="sw-${key}" ${r[key] === true ? "checked" : ""}> ${label}</label>`).join("")}</span></div>
        </fieldset>
        <fieldset class="panel edit">
          <legend>Picture</legend>
          <div class="room-picture">
            ${r.ImageName ? `<img src="../svc/img/${encodeURIComponent(r.ImageName)}" alt="The room's picture">` : `<span class="secondary">No picture</span>`}
          </div>
          <span class="hint">What the room shows in lists, on its page and while it loads.</span>
          <label class="btn btn-quiet file-btn">Upload a picture<input type="file" accept="image/*" data-action-file="room-picture" data-id="${r.RoomId}" hidden></label>
          <details class="room-photos" ${ui.roomPhotosOpen ? "open" : ""} data-action-toggle="room-photos">
            <summary>Pick from photos</summary>
            ${photos === null ? `<p class="hint">Loading photos…</p>` : photos.length ? `<div class="photo-pick">${photos.map((ph) => `
              <button type="button" class="photo-pick-item${ph.name === r.ImageName ? " is-on" : ""}" data-action="room-pick-photo" data-id="${r.RoomId}" data-name="${esc(ph.name)}" title="${ph.takenHere ? "Taken in this room" : "Taken elsewhere"} by ${esc(nameOf(ph.by))}">
                <img src="../svc/img/${encodeURIComponent(ph.name)}" alt="" loading="lazy"></button>`).join("")}</div>` : `<p class="hint">No photos yet. Photos taken in this room come first.</p>`}
          </details>
        </fieldset>
      </div>
      <div class="edit-actions"><button class="btn btn-primary" type="submit">Save changes</button></div>
    </form>

    <section class="section">
      <div class="section-head"><div><h2>People who run it</h2><p>Co-owners can build, save, restore saves and change its settings. Moderators and hosts help in the room. Players added here get the role at once, with no invite to accept.</p></div></div>
      <div class="panel">
        <ul class="steam-links">
          <li><span><strong>${esc(nameOf(r.CreatorAccountId))}</strong> <span class="pill owner">Creator</span></span><span></span></li>
          ${roles.map((x) => `<li><span>${esc(nameOf(x.AccountId))} <span class="pill">${ROOM_ROLES.find(([v]) => v === x.Role)?.[1] ?? "Role " + x.Role}</span></span>
            <button class="btn btn-quiet" type="button" data-action="room-role-remove" data-id="${r.RoomId}" data-account="${x.AccountId}">Remove</button></li>`).join("")}
        </ul>
      </div>
      <form class="add-form" data-form="room-role" data-id="${r.RoomId}" novalidate>
        <div class="field"><label for="rr-player">Player</label><input class="input" id="rr-player" name="player" list="rr-players" autocomplete="off" spellcheck="false" placeholder="Username or account id"></div>
        <datalist id="rr-players">${state.players.map((pl) => `<option value="${esc(pl.username)}">${esc(pl.name)}</option>`).join("")}</datalist>
        <div class="field"><label for="rr-role">Role</label><select class="select" id="rr-role" name="role">${ROOM_ROLES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
        <button class="btn btn-primary" type="submit">Add</button>
      </form>
      ${r.IsDorm ? "" : `<form class="add-form" data-form="room-creator" data-id="${r.RoomId}" novalidate>
        <div class="field"><label for="rc-player">Hand the room to</label><input class="input" id="rc-player" name="player" list="rr-players" autocomplete="off" spellcheck="false" placeholder="Username or account id">
          <span class="hint">They become its creator; ${esc(nameOf(r.CreatorAccountId))} stays on as co-owner.</span></div>
        <button class="btn btn-primary" type="submit">Hand over</button>
      </form>`}
    </section>

    <section class="section">
      <div class="section-head"><div><h2>What's built in it</h2><p>Every save, newest first. The live one is what the room loads. A save made in game outside a dorm is only staged until it's made live, so after a restart the room still loads the live one: make the staged save live here if a build seems to have gone missing.</p></div></div>
      <div class="edit-grid">
        ${(r.SubRooms ?? []).map((s) => {
          const saves = detail.saves[s.SubRoomId] ?? [];
          const current = s.CurrentSave?.SubRoomDataSaveId;
          return `<div class="panel subroom">
            <strong>${esc(s.Name || "Main")}</strong> <span class="secondary">subroom ${s.SubRoomId}, ${s.MaxPlayers ?? "?"} players</span>
            <p class="hint">${s.CurrentSave?.DataBlob ? "Live save from " + ago(t(s.CurrentSave.CreatedAt)) + "." : "Nothing live: it loads as the empty room."}</p>
            ${saves.length ? `<ul class="log saves">${saves.slice(0, 15).map((v) => `<li><span>${v.SubRoomDataSaveId === current ? '<span class="pill ok">Live</span> ' : v.SubRoomDataSaveId === s.StagedSubRoomDataSaveId ? '<span class="pill">Staged</span> ' : ""}Save ${v.SubRoomDataSaveId}${v.SavedByAccountId ? " by " + esc(nameOf(v.SavedByAccountId)) : ""}${v.Description ? ": " + esc(v.Description) : ""}</span><time>${ago(t(v.CreatedAt))}</time>
              ${v.SubRoomDataSaveId === current ? "<span></span>" : `<button class="btn btn-quiet" type="button" data-action="room-restore" data-id="${r.RoomId}" data-sub="${s.SubRoomId}" data-save="${v.SubRoomDataSaveId}">Make live</button>`}</li>`).join("")}</ul>` : ""}
            ${s.CurrentSave ? `<button class="btn btn-danger" type="button" data-action="room-clear" data-id="${r.RoomId}" data-sub="${s.SubRoomId}">Clear what's built</button>` : ""}
          </div>`;
        }).join("")}
      </div>
    </section>`;
}

function loginsPage() {
  const me = state.me, owner = can("logins");
  const created = ui.newLogin ? `
      <div class="handover" role="status">
        <p><strong>One-time password for ${esc(ui.newLogin.username)}</strong></p>
        <p class="handover-code"><code>${esc(ui.newLogin.password)}</code>
          <button class="btn btn-quiet" type="button" data-action="copy" data-id="${esc(ui.newLogin.password)}" data-what="Password">Copy</button></p>
        <p class="secondary">Send it to them privately. It is shown this once, and they'll be asked to choose their own password when they sign in.</p>
        <button class="link" type="button" data-action="dismiss-handover">Done</button>
      </div>` : "";
  const form = owner ? `
      <form class="add-form" data-form="login" novalidate>
        <div class="field">
          <label for="new-user">Username</label>
          <input class="input" id="new-user" name="username" autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="24" ${ui.loginError ? 'aria-invalid="true" aria-describedby="login-msg"' : ""}>
        </div>
        <div class="field">
          <label for="new-role">Role</label>
          <select class="select select-tall" id="new-role" name="role">${grantableRoles().map((r) => `<option value="${r}">${ROLE_NAMES[r]}</option>`).join("")}</select>
        </div>
        <button class="btn btn-primary" type="submit">Create login</button>
        <p class="form-msg" id="login-msg" role="alert">${esc(ui.loginError)}</p>
      </form>${created}` : `
      <p class="band-note">Only an owner or co-owner can create, reset or remove panel logins. You're signed in as ${me.role === "Admin" ? "an admin" : "a moderator"}.</p>`;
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
        <thead><tr><th>Login</th><th>Role</th><th>Created</th><th>Last signed in</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
        <tbody>${state.logins.map((l) => `
          <tr>
            <td><span class="person">${avatar(l.username, false, pictureOf(l.username))}<span class="person-name">${esc(l.username)}</span>
              ${l.username === me.username ? '<span class="secondary">This is you</span>' : ""}${l.mustChange ? '<span class="pill">One-time password</span>' : ""}</span></td>
            <td data-label="Role">${owner && l.username !== me.username && (l.role !== "Owner" || me.role === "Owner")
              ? `<select class="select" data-input="login-role" data-id="${esc(l.username)}" aria-label="Role for ${esc(l.username)}">${grantableRoles().map((r) => `<option value="${r}" ${r === l.role ? "selected" : ""}>${ROLE_NAMES[r]}</option>`).join("")}</select>`
              : rolePill(l.role)}</td>
            <td data-label="Created">${ago(t(l.createdAt))}</td>
            <td data-label="Last signed in">${ago(t(l.lastSignIn))}</td>
            <td>${owner && l.username !== me.username && (l.role !== "Owner" || me.role === "Owner") ? `
              ${l.role !== "Owner" ? `<button class="btn btn-quiet" type="button" data-action="reset-login" data-id="${esc(l.username)}">Reset password</button>` : ""}
              <button class="btn btn-danger" type="button" data-action="remove-login" data-id="${esc(l.username)}">Remove</button>` : ""}</td>
          </tr>`).join("")}</tbody>
      </table></div>
    </section>
    <section class="section">
      <div class="section-head"><div><h2>Your password</h2></div></div>
      <form class="add-form" data-form="password" novalidate>
        <div class="field">
          <label for="pw-current">Current password</label>
          <input class="input" id="pw-current" name="current" type="password" autocomplete="current-password">
        </div>
        <div class="field">
          <label for="pw-next">New password, at least 8 characters</label>
          <input class="input" id="pw-next" name="next" type="password" autocomplete="new-password">
        </div>
        <button class="btn btn-primary" type="submit">Change password</button>
        <p class="form-msg" role="alert">${esc(ui.passwordError)}</p>
      </form>
    </section>
    <section class="section">
      <div class="section-head"><div><h2>What each role can do</h2></div></div>
      <dl class="roles">${Object.entries(ROLES).map(([name, does]) => `<div><dt>${name}</dt><dd>${does}</dd></div>`).join("")}</dl>
    </section>`;
}


function maintenancePanel(m) {
  if (!m) return "";
  const when = m.at ? new Date(m.at) : null;
  if (m.active) {
    return `
      <div class="section-head"><div><h2>Maintenance is on</h2><p>Only developers and moderators can log in. Everyone else is told the server is down for maintenance.</p></div></div>
      <button class="btn btn-primary" type="button" data-action="maintenance-end">End maintenance</button>`;
  }
  if (when) {
    return `
      <div class="section-head"><div><h2>Maintenance scheduled</h2><p>Starts ${esc(when.toLocaleString())}. Games online were warned and get reminders at 30, 15, 5 and 1 minutes; then everyone but developers and moderators is signed out until you end it.${m.message ? " Message: " + esc(m.message) : ""}</p></div></div>
      <button class="btn btn-quiet" type="button" data-action="maintenance-cancel">Cancel it</button>
      <button class="btn" type="button" data-action="maintenance-now">Start it now</button>`;
  }
  return `
    <div class="section-head"><div><h2>Schedule maintenance</h2><p>Every game online gets the game's own "maintenance in N minutes" warning, with reminders as it gets close. At that time everyone but developers and moderators is signed out and can't log back in until you end it.</p></div></div>
    <form class="add-form" data-form="maintenance" novalidate>
      <div class="field"><label for="mt-min">Starts in</label><input class="input" id="mt-min" name="in" autocomplete="off" spellcheck="false" placeholder="15m, 1h, 2 hours. Empty: right now"></div>
      <div class="field"><label for="mt-msg">Message (optional)</label><input class="input" id="mt-msg" name="message" maxlength="300" placeholder="Back in about 20 minutes"></div>
      <button class="btn btn-primary" type="submit">Schedule</button>
    </form>`;
}


const TEST_ACTIONS = [
  ["friend-request", "Send a friend request"], ["accept", "Accept their friend request"], ["unfriend", "Unfriend"],
  ["block", "Block"], ["unblock", "Unblock"], ["mute", "Mute"], ["unmute", "Unmute"],
  ["message", "Send a chat message"], ["gift", "Send a random gift"],
  ["join", "Join them in their room"], ["accept-invite", "Accept their room invite"], ["accept-role", "Accept room role invites (co-owner etc.)"],
  ["cheer", "Cheer them (message text: helpful, general, sportsman, great host or creative)"],
  ["introduce", "Introduce them to a friend (message text: the friend's account id)"], ["report", "Report them (message text: the details)"],
];
const REL = ["none", "request sent", "request received", "friends"];

function testingPage() {
  const t = ui.testing ?? { players: [], realPlayers: [], names: {} };
  const targets = t.realPlayers.map((p) => `<option value="${p.account}">${esc(p.username)}</option>`).join("")
    || '<option value="" disabled selected>Nobody is online</option>';
  const nobody = t.realPlayers.length === 0;
  const rows = t.players.map((p) => {
    const about = p.relationships.filter((r) => r.RelationshipType || r.Ignored || r.Muted).map((r) => {
      const who = t.names?.[r.PlayerID] ?? "#" + r.PlayerID;
      const bits = [REL[r.RelationshipType] ?? "", r.Ignored ? "blocked" : "", r.Muted ? "muted" : ""].filter((b) => b && b !== "none");
      return `${esc(who)}: ${bits.join(", ")}`;
    }).join(" · ");
    return `
      <form class="panel test-player" data-form="test-act" data-id="${p.account}" novalidate>
        <div class="section-head"><div><h3>${esc(p.username)} <span class="hint">account ${p.account}${p.online ? " · online" : ""}</span></h3>
          <p class="hint">${about || "No friends, blocks or mutes yet."}</p></div></div>
        <div class="pair">
          <div class="field"><label>Acts on (online players only)</label><select class="select" name="who">${targets}</select></div>
          <div class="field"><label>Do</label><select class="select" name="todo">${TEST_ACTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
        </div>
        <div class="field"><label>Message text (for a chat message, an introduction or a report)</label><input class="input" name="text" maxlength="500" placeholder="Hi from a test player"></div>
        <button class="btn btn-primary" type="submit"${nobody ? " disabled" : ""}>Do it</button>
        <button class="btn btn-quiet" type="button" data-action="test-online" data-id="${p.account}" data-on="${!p.online}">${p.online ? "Show as offline" : "Show as online"}</button>
        <button class="link" type="button" data-action="test-remove" data-id="${p.account}">Remove this test player</button>
      </form>`;
  }).join("");
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Testing</h1>
      <p class="lede">Made-up players for trying things from a real game: they send you friend requests, block or mute you, message and gift you, and show up online. You act for them here.</p>
    </header>
    <section class="section">
      <div class="section-head"><div><h2>Test players</h2><p>They're ordinary accounts nobody logs in to, named Test_1, Test_2 and so on. Removing one removes its friends, blocks and messages too.</p></div></div>
      <button class="btn" type="button" data-action="test-make">Make a test player</button>
      ${rows || '<p class="hint">None yet.</p>'}
    </section>`;
}

function serverPage() {
  const s = state.server, owner = can("settings");
  const photonReady = s.photon.realtime && s.photon.voice;
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Server</h1>
      <p class="lede">How the server is set up, and what the game has been asking it for.</p>
      <dl class="facts">
        <div><dt>Up for</dt><dd>${uptime(s.uptimeSeconds)}</dd></div>
        <div><dt>Port</dt><dd>${s.port}</dd></div>
        <div><dt>Photon apps</dt><dd>${photonReady ? "Set" : s.photon.realtime ? "Voice missing" : "Not set"}</dd></div>
        <div><dt>Unanswered</dt><dd>${s.unanswered.length}</dd></div>
      </dl>
    </header>

    <section class="section">
      <div class="section-head"><div><h2>Coach announcement</h2><p>Shows as a message from Coach on the screen of the ${s.hubConnected} ${s.hubConnected === 1 ? "game" : "games"} connected right now, and lands in every player's inbox so whoever is offline reads it when they next log in.</p></div></div>
      <form class="add-form" data-form="broadcast" novalidate>
        <div class="field"><label for="bc-text">Announcement</label><input class="input" id="bc-text" name="message" maxlength="500" autocomplete="off" placeholder="New rooms are up in the Rec Center!"></div>
        <label class="check"><input type="checkbox" name="keep" checked> Keep it in everyone's inbox</label>
        <button class="btn btn-primary" type="submit">Announce</button>
      </form>
    </section>

    <section class="section">
      ${can("maintenance") ? maintenancePanel(s.maintenance) : ""}
    </section>

    <section class="section">
      <div class="section-head"><div><h2>Settings</h2>${owner ? "" : "<p>Only the owner can change these.</p>"}</div></div>
      <div class="panel settings">
        <div class="setting">
          <div><strong>Require a verified Steam login</strong>
            <p>Steam signs each login, and the server checks that signature. With this on, a login it can't check is refused. With it off, that login is let in on the Steam ID the game claims and marked in the audit log.</p></div>
          <button class="switch" type="button" role="switch" aria-checked="${state.settings.requireSteamTicket}" aria-label="Require a verified Steam login" data-action="require-ticket" ${owner ? "" : "disabled"}></button>
        </div>
        <form class="setting" data-form="owner-steam" novalidate>
          <div><strong>Owner's Steam account</strong>
            <p>The Steam account that is made a Developer when its game account is created. Leave it empty and that goes to whoever gets account 2, the first player account ever made.</p>
            <p class="form-msg" role="alert">${esc(ui.settingsError)}</p></div>
          <span class="setting-field">
            <input class="input" name="steam" autocomplete="off" spellcheck="false" placeholder="7656119..." aria-label="Owner's Steam ID" value="${esc(state.settings.ownerSteamId)}" ${owner ? "" : "disabled"}>
            ${owner ? '<button class="btn btn-quiet" type="submit">Save</button>' : ""}
          </span>
        </form>
        <form class="setting" data-form="black-avatar" novalidate>
          <div><strong>Black avatar colours</strong>
            <p>The skin and hair colour ids a player with the Black avatar switch is drawn in. The game's colours have no names, so empty boxes use the last skin and hair colours in its lists (normally the darkest). If that isn't black in game, try another id from <code>static/starting-avatar.json</code>.</p></div>
          <span class="setting-field">
            <input class="input" name="skin" autocomplete="off" spellcheck="false" placeholder="Skin colour id" aria-label="Black avatar skin colour id" value="${esc(state.settings.blackAvatarSkinColor ?? "")}" ${owner ? "" : "disabled"}>
            <input class="input" name="hair" autocomplete="off" spellcheck="false" placeholder="Hair colour id" aria-label="Black avatar hair colour id" value="${esc(state.settings.blackAvatarHairColor ?? "")}" ${owner ? "" : "disabled"}>
            ${owner ? '<button class="btn btn-quiet" type="submit">Save</button>' : ""}
          </span>
        </form>
        <div class="setting">
          <div><strong>Photon apps</strong>
            <p>${photonReady
              ? `Realtime and voice are set${s.photon.chat ? ", and chat" : " (chat isn't)"}, region ${esc(s.photon.region)}.`
              : "Rooms, voice and chat run on Photon. Until the app ids are set, every room loads offline."} They are credentials: they're saved in <code>data/config.json</code> on the server and never shown here again. Leave a box empty to keep what's there.</p>
            ${owner ? `<form class="photon-form" data-form="photon" novalidate>
              <input class="input" name="realtimeAppId" autocomplete="off" spellcheck="false" placeholder="Realtime app id${s.photon.realtime ? " (set)" : ""}" aria-label="Photon Realtime app id">
              <input class="input" name="voiceAppId" autocomplete="off" spellcheck="false" placeholder="Voice app id${s.photon.voice ? " (set)" : ""}" aria-label="Photon Voice app id">
              <input class="input" name="chatAppId" autocomplete="off" spellcheck="false" placeholder="Chat app id${s.photon.chat ? " (set)" : ""}" aria-label="Photon Chat app id">
              <input class="input" name="region" autocomplete="off" spellcheck="false" placeholder="Region (${esc(s.photon.region)})" aria-label="Photon region">
              <button class="btn btn-quiet" type="submit">Save Photon apps</button>
            </form>` : ""}</div>
          <span class="pill ${photonReady ? "ok" : ""}">${photonReady ? "Set" : "Not set"}</span>
        </div>
        <div class="setting">
          <div><strong>Address for friends</strong>
            <p>${s.publicUrl ? `Friends' games are told to use <code>${esc(s.publicUrl)}</code>.` : "Not set, so each game keeps using whatever address it reached the server on. That works as long as friends put your forwarded address in their patch settings."}</p></div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h2>Unanswered requests</h2><p>Things the game asked for that the server doesn't do yet. This is the to-do list.</p></div>
        ${s.unanswered.length ? '<button class="btn btn-quiet" type="button" data-action="clear-unanswered">Clear list</button>' : ""}
      </div>
      ${s.unanswered.length ? `
      <div class="panel"><table class="table">
        <thead><tr><th>Request</th><th>Times</th><th>Last asked</th></tr></thead>
        <tbody>${s.unanswered.map((u) => `
          <tr><td><span class="pill">${esc(u.method)}</span> <span class="steamid">${esc(u.path)}</span></td>
            <td data-label="Times">${u.count}</td><td data-label="Last asked">${ago(u.last)}</td></tr>`).join("")}</tbody>
      </table></div>` : `<div class="empty"><strong>Nothing unanswered</strong>Start the game and anything the server can't answer shows up here.</div>`}
    </section>

    <section class="section">
      <div class="section-head"><div><h2>Latest requests</h2><p>The most recent ${s.recent.length} things the game asked for, newest first.</p></div></div>
      ${s.recent.length ? `<ul class="log panel requests">${s.recent.map((r) => `
        <li><span><span class="dot ${r.stub ? "denied" : r.status < 400 ? "on" : "admin"}"></span><span class="pill">${esc(r.method)}</span> <span class="steamid">${esc(r.path)}</span></span>
          <time>${r.status}${r.stub ? " (unanswered)" : ""}</time><time>${clock(r.at)}</time></li>`).join("")}</ul>`
      : `<div class="empty"><strong>No requests yet</strong>The game hasn't talked to this server since it started.</div>`}
    </section>`;
}

const AUDIT_KINDS = [["all", "Everything"], ["login", "Logins"], ["denied", "Turned away"], ["account", "Accounts"], ["economy", "Purchases and gifts"], ["moderation", "Moderation"], ["room", "Rooms"], ["admin", "Panel changes"]];
const AUDIT_DOTS = { login: "on", denied: "denied", economy: "economy", moderation: "denied", room: "room" };
// The details an entry keeps, as label: value lines. Player and room ids link to their pages.
function auditDetails(a) {
  const lines = [];
  const link = (id) => `<a class="person-link" href="#/players/${id}">${esc(state.players.find((p) => p.account === id)?.name ?? "account " + id)}</a>`;
  if (a.accountId) lines.push(["Player", link(a.accountId)]);
  if (a.steamId) lines.push(["Steam", `<span class="steamid">${esc(a.steamId)}</span>`]);
  for (const [key, value] of Object.entries(a.data ?? {})) {
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) continue;
    if (key === "changes" || key === "changed") continue; // already spelled out in the entry's own text
    const shown = key === "roomId" && can("rooms") ? `<a class="person-link" href="#/rooms/${value}">room ${esc(value)}</a>`
      : (key === "to" || key === "by") && Number.isInteger(value) ? link(value)
      : typeof value === "object" ? `<code>${esc(JSON.stringify(value))}</code>` : esc(String(value));
    lines.push([key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase(), shown]);
  }
  return lines;
}
function auditRow(a, when, withAction) {
  const who = a.who ? `<strong>${esc(a.who)}</strong>` : a.steamId ? `<span class="steamid">${a.steamId}</span>` : "";
  const dot = AUDIT_DOTS[a.kind] ?? "admin";
  const canAllow = withAction && a.kind === "denied" && a.steamId && can("whitelist") && !state.whitelist.some((w) => w.id === a.steamId);
  const details = withAction ? auditDetails(a) : [];
  const line = `<span><span class="dot ${dot}"></span>${who} ${esc(a.text)}</span><time>${when}</time>`;
  return `<li class="${details.length ? "has-details" : ""}">${details.length ? `<details><summary>${line}</summary>
      <dl class="audit-details">${details.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl></details>` : line}
    ${canAllow ? `<button class="btn btn-quiet" type="button" data-action="allow-denied" data-id="${a.steamId}">Add to whitelist</button>` : "<span></span>"}</li>`;
}

function auditPage() {
  const searching = ui.auditRows !== null && ui.auditRows !== undefined;
  const source = searching ? ui.auditRows : state.audit;
  const rows = source.filter((a) => ui.filter === "all" || a.kind === ui.filter);
  let lastDay = "", list = "";
  for (const a of rows) {
    const day = dayLabel(t(a.at));
    if (day !== lastDay) { list += `${lastDay ? "</ul>" : ""}<h3 class="log-day">${day}</h3><ul class="log panel">`; lastDay = day; }
    list += auditRow(a, clock(t(a.at)), true);
  }
  if (lastDay) list += "</ul>";
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Audit log</h1>
      <p class="lede">Every login (with where it came from), everyone turned away, wrong passwords, every account change, every purchase and gift, kicks, votes to kick and room bans, what's saved and changed in rooms, and every change made from this panel (with who made it and from where). Click an entry for its details.</p>
    </header>
    <section class="section">
      <form class="add-form audit-search" data-form="audit-search" novalidate>
        <div class="field"><label for="au-q">Search</label><input class="input" id="au-q" name="q" data-input="audit-q" value="${esc(ui.auditQuery ?? "")}" placeholder="A name, item, room, Steam id, address…" autocomplete="off"></div>
        <div class="field"><label for="au-who">Player</label><input class="input" id="au-who" name="who" data-input="audit-who" list="au-players" value="${esc(ui.auditWho ?? "")}" placeholder="Anyone" autocomplete="off"></div>
        <datalist id="au-players">${state.players.map((p) => `<option value="${esc(p.username)}">${esc(p.name)}</option>`).join("")}</datalist>
        <button class="btn btn-primary" type="submit">Search</button>
        ${searching ? `<button class="btn btn-quiet" type="button" data-action="audit-clear">Show the latest</button>` : ""}
      </form>
      <div class="chips" role="group" aria-label="Show">
        ${AUDIT_KINDS.map(([key, label]) => `<button class="chip" type="button" aria-pressed="${ui.filter === key}" data-action="filter" data-id="${key}">${label}</button>`).join("")}
      </div>
      ${rows.length ? list : `<div class="empty" style="margin-top:18px"><strong>Nothing here</strong>${source.length ? "Try a different filter." : searching ? "Nothing matches that search." : "Logins and changes will be listed here."}</div>`}
      ${source.length >= 200 ? `<p><button class="btn btn-quiet" type="button" data-action="audit-older">Load older entries</button></p>` : ""}
    </section>`;
}

// Runs the audit search (or pages further back with older: true).
async function auditSearch({ older = false } = {}) {
  const who = (ui.auditWho ?? "").trim().replace(/^@/, "");
  const account = /^\d+$/.test(who) ? who : state.players.find((p) => p.username.toLowerCase() === who.toLowerCase())?.account ?? "";
  if (who && account === "") throw new Error(`Nobody called "${who}".`);
  const shown = ui.auditRows ?? state.audit;
  const params = new URLSearchParams({ q: ui.auditQuery ?? "", account: String(account), kind: ui.filter ?? "all", limit: "200" });
  if (older && shown.length) params.set("before", String(shown.at(-1).id));
  const found = await call("GET", "/audit?" + params);
  ui.auditRows = older ? [...shown, ...found] : found;
}

// ---------------------------------------------------------------- render and events

let shownPage = null;   // what the last render showed, so entrances play on a real page change only

// What someone has typed but not sent, by field, so a redraw can put it back. A field is known by its id, or by
// its form (or fieldset) and name; the n-th of several alike counts too.
function fieldKeys() {
  const seen = new Map(), keys = new Map();
  for (const el of $app.querySelectorAll("input, textarea, select")) {
    if (el.type === "hidden" || el.type === "file" || el.dataset.input) continue;
    // (boxes the page keeps track of itself, and redraws from that: a look's colours, a model's place, the pickers)
    if (el.dataset.actionSelect || Object.keys(el.dataset).some((k) => /^(look|scene|normal)/.test(k))) continue;
    const scope = el.closest("form, fieldset, [data-id]");
    const where = scope ? [scope.dataset.form, scope.dataset.id, scope.dataset.guid, scope.querySelector("legend, h2")?.textContent].join("|") : "";
    const base = el.id ? "#" + el.id : where + "|" + (el.name || el.dataset.gift || el.getAttribute("aria-label") || el.placeholder || el.tagName);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    keys.set(el, base + "|" + n);
  }
  return keys;
}
function typedFields() {
  const kept = new Map();
  for (const [el, key] of fieldKeys()) {
    if (el.type === "checkbox" || el.type === "radio") { if (el.checked !== el.defaultChecked) kept.set(key, { checked: el.checked }); continue; }
    if (el.tagName === "SELECT") { if ([...el.options].some((o) => o.selected !== o.defaultSelected)) kept.set(key, { value: el.value }); continue; }
    if (el.value !== el.defaultValue) kept.set(key, { value: el.value });
  }
  return kept;
}
function putBackTyped(kept) {
  if (!kept.size) return;
  for (const [el, key] of fieldKeys()) {
    const was = kept.get(key);
    if (!was) continue;
    if ("checked" in was) el.checked = was.checked;
    else el.value = was.value;
  }
}

function render(focusSelector, { keepTyped = false } = {}) {
  // Slow ambient motion (the waves, the floating logo) restarts whenever the page is redrawn; a negative delay
  // equal to the time so far drops each one back where it was.
  document.documentElement.style.setProperty("--phase", `-${(performance.now() / 1000).toFixed(2)}s`);
  if (screen !== "app") {
    if (screen === "loading") return;
    $app.innerHTML = screen === "setup" ? setupPage() : screen === "password" ? passwordPage() : signInPage();
    shownPage = screen;
    document.title = (screen === "setup" ? "Set up" : screen === "password" ? "Choose your password" : "Sign in") + " | Blueprint admin";
    document.querySelector(focusSelector || ".signin-form .input")?.focus();
    return;
  }
  const key = currentPage();
  const player = key === "players" && ui.player && currentPlayerId() === ui.player.account ? ui.player : null;
  const room = key === "rooms" && ui.room ? ui.room : null;
  const showing = player ? "player-" + player.account : room ? "room-" + room.room.RoomId : key;
  const changed = showing !== shownPage;
  // In the builders every redraw keeps what has been typed but not saved: an upload or a new base skin redraws the
  // page, and used to put the name box back to the saved name. (Their forms are told apart by the skin's or look's id.)
  const typed = (keepTyped || key === "skins" || key === "clothing") && !changed ? typedFields() : null;
  const focusedKey = typed ? fieldKeys().get(document.activeElement) : null;
  $app.innerHTML = shell(key, player ? playerPage(player) : room ? roomPage(room) : pages[key].render(), changed);
  shownPage = showing;
  if (typed) {
    putBackTyped(typed);
    if (focusedKey) for (const [el, k] of fieldKeys()) if (k === focusedKey) el.focus();
  }
  if (changed) window.scrollTo(0, 0);   // a new page opens at its top, not wherever the last one was scrolled to
  ui.flash = null;
  document.title = `${pages[key].title} | Blueprint admin`;
  if (focusSelector) {
    const el = document.querySelector(focusSelector);
    if (el) {
      el.focus();
      if (el.type === "search") { const v = el.value; el.value = ""; el.value = v; }
      else if (el.setSelectionRange && el.type !== "password") el.setSelectionRange(el.value.length, el.value.length);
    }
  }
  if (key === "clothing") paintLooks();
  if (key === "skins") { startSkinView(); normalPreview(); }
}

// Shows a problem with the player form without redrawing it, so nothing typed is lost.
function showPlayerError(form) {
  const box = form.querySelector(".form-msg-top");
  box.textContent = ui.playerError;
  box.scrollIntoView({ block: "center", behavior: "smooth" });
}

/**
 * "Are you sure?" in the panel's own dialog, answering true or false. The browser's own confirm box has a
 * "don't let this page show more dialogs" option: once ticked, it answers no without asking, and every
 * remove button that asks first stopped doing anything.
 */
function ask(message, { yes = "Yes", no = "Cancel", danger = true } = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "ban-dialog confirm-dialog";
    dialog.innerHTML = `
      <form method="dialog" novalidate>
        <p class="confirm-text">${esc(message)}</p>
        <div class="dialog-actions">
          <button class="btn btn-quiet" type="button" data-answer="no">${esc(no)}</button>
          <button class="btn ${danger ? "btn-ban" : ""}" type="submit" data-answer="yes">${esc(yes)}</button>
        </div>
      </form>`;
    let answer = false;
    dialog.querySelector('[data-answer="no"]').addEventListener("click", () => dialog.close());
    dialog.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); answer = true; dialog.close(); });
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener("close", () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector('[data-answer="yes"]').focus();
  });
}

// A ban or unban from the player page, then the page again with the new state.
// The ban popup, from the Players list or a player's page: a reason they'll see and how long it lasts.
// It lives outside the page, so a redraw underneath doesn't close it.
const BAN_LENGTHS = [["1h", "1 hour"], ["1d", "1 day"], ["7d", "7 days"], ["30d", "30 days"], ["permanent", "Permanent"]];
function openBanDialog(id, name) {
  document.querySelector(".ban-dialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.className = "ban-dialog";
  dialog.innerHTML = `
    <form method="dialog" novalidate>
      <h2>Ban ${esc(name)}</h2>
      <p class="hint">They're refused at login until it runs out, and signed out of the game right now.</p>
      <div class="field"><label for="ban-reason">Reason</label>
        <input class="input" id="ban-reason" name="reason" maxlength="300" autocomplete="off" placeholder="What they'll see when the game refuses them"></div>
      <div class="field"><label for="ban-length">How long</label>
        <input class="input" id="ban-length" name="length" autocomplete="off" spellcheck="false" placeholder="30m, 2h, 7d, 1w, or permanent">
        <span class="ban-chips">${BAN_LENGTHS.map(([v, l]) => `<button class="chip" type="button" data-length="${v}">${l}</button>`).join("")}</span></div>
      <p class="form-msg" role="alert"></p>
      <div class="dialog-actions">
        <button class="btn btn-quiet" type="button" value="cancel" data-close>Cancel</button>
        <button class="btn btn-ban" type="submit">Ban</button>
      </div>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form"), msg = dialog.querySelector(".form-msg");
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  // a click on the dimmed backdrop (outside the box) closes it too
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  for (const chip of dialog.querySelectorAll("[data-length]")) {
    chip.addEventListener("click", () => {
      form.length.value = chip.dataset.length;
      msg.textContent = "";
      for (const c of dialog.querySelectorAll("[data-length]")) c.classList.toggle("is-on", c === chip);
    });
  }
  form.length.addEventListener("input", () => { msg.textContent = ""; for (const c of dialog.querySelectorAll("[data-length]")) c.classList.toggle("is-on", c.dataset.length === form.length.value.trim()); });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const length = form.length.value.trim();
    if (!length) { msg.textContent = "Type how long the ban lasts, like 30m, 2h or 7d, or pick one."; return form.length.focus(); }
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true; msg.textContent = "";
    try {
      await call("POST", "/players/" + id + "/ban", { reason: form.reason.value.trim(), length });
      dialog.close();
      ui.player = null;
      await refresh(); await loadRoute(); render();
      toast(`Banned ${name}. They've been signed out of the game.`);
    } catch (err) {
      msg.textContent = err.message;
      submit.disabled = false;
    }
  });
  dialog.showModal();
  form.reason.focus();
}

function reloadPlayerAfter(request, done) {
  ui.busy = true;
  return request
    .then(async () => { ui.player = null; await refresh(); await loadRoute(); render(); toast(done); })
    .catch((err) => toast(err.message))
    .finally(() => { ui.busy = false; });
}

function caseCall(id, payload, done) {
  ui.busy = true;
  return call("POST", "/cases/" + id, payload)
    .then(async () => { await refresh(); await loadRoute(); render(); toast(done); })
    .catch((err) => toast(err.message))
    .finally(() => { ui.busy = false; });
}

// An image the game can show. Unity reads only PNG and JPEG, so anything else the browser opens (WebP,
// GIF, AVIF, BMP...) is redrawn here as a JPEG before it's uploaded. JPEGs are redrawn too, which bakes in
// a phone photo's EXIF rotation (the game ignores it); PNGs stay PNG. `square` crops to the middle, for
// profile pictures; `max` caps the longest side.
async function gameImage(file, { square = false, max = 4096 } = {}) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error((file.name || "That file") + " isn't an image this browser can open."); }
  let sx = 0, sy = 0, sw = bitmap.width, sh = bitmap.height;
  if (square) { const side = Math.min(sw, sh); sx = (sw - side) / 2; sy = (sh - side) / 2; sw = sh = side; }
  const scale = Math.min(1, max / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale)); canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext("2d");
  const png = file.type === "image/png";
  if (!png) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); } // a JPEG has no transparency
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, png ? "image/png" : "image/jpeg", 0.92));
  if (!blob) throw new Error("Couldn't convert " + (file.name || "that image") + ".");
  return blob;
}

const panelUpload = (url, blob) =>
  fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": blob.type, "x-blueprint-panel": "1" }, body: blob })
    .then(async (r) => { const data = await r.json().catch(() => null); if (!r.ok) throw new Error(data?.error || "The upload failed."); return data; });

// A video's first frame, as a JPEG, drawn in the browser: the thumbnail the board shows for it.
function firstFrame(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true; video.playsInline = true; video.preload = "auto"; video.src = url;
    const fail = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read a frame from that video, so it has no thumbnail. Add one by hand.")); };
    video.addEventListener("error", fail, { once: true });
    video.addEventListener("loadeddata", () => { video.currentTime = Math.min(0.1, (video.duration || 1) / 2); }, { once: true });
    video.addEventListener("seeked", () => {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1280 / (video.videoWidth || 1280));
      canvas.width = Math.round((video.videoWidth || 1280) * scale); canvas.height = Math.round((video.videoHeight || 720) * scale);
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => { URL.revokeObjectURL(url); blob ? resolve(blob) : fail(); }, "image/jpeg", 0.88);
    }, { once: true });
  });
}

const uploadBoardMedia = (body, type) =>
  fetch("api/board/media", { method: "POST", credentials: "same-origin", headers: { "content-type": type, "x-blueprint-panel": "1" }, body })
    .then(async (r) => { const data = await r.json().catch(() => null); if (!r.ok) throw new Error(data?.error || "The upload failed."); return data.name; });

// ---- stress test ----

const STRESS_DONE = ["done", "stopped", "failed"];
let stressTimer = null;
// While a run is going and the Stress page is open, its numbers are fetched once a second.
function watchStress() {
  clearTimeout(stressTimer);
  const run = ui.stress?.run;
  if (!run || STRESS_DONE.includes(run.phase)) return;
  stressTimer = setTimeout(async () => {
    if (currentPage() !== "stress") return;
    try { ui.stress = await call("GET", "/stress"); } catch { return; }
    if (currentPage() === "stress" && !document.activeElement?.closest?.("[data-form=stress]")) render(undefined, { keepTyped: true });
    watchStress();
  }, 1000);
}

// A small line chart of one number over the run.
function sparkline(points, key, label, unit) {
  if (!points.length) return "";
  const values = points.map((p) => p[key]);
  const max = Math.max(1, ...values), w = 260, h = 48;
  const path = values.map((v, i) => `${i ? "L" : "M"}${(i / Math.max(1, values.length - 1) * w).toFixed(1)},${(h - (v / max) * (h - 4) - 2).toFixed(1)}`).join(" ");
  return `<figure class="spark"><figcaption>${label}: <strong>${values.at(-1)}${unit}</strong> <span class="hint">peak ${max}${unit}</span></figcaption>
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2"/></svg></figure>`;
}

function stressPage() {
  const info = ui.stress;
  if (!info) return `<header class="band">${markPattern}${bandArt}<h1>Stress test</h1></header>`;
  const run = info.run, running = run && !STRESS_DONE.includes(run.phase);
  const s = run?.settings;
  const results = run ? `
    <section class="section">
      <div class="section-head"><div><h2>${running ? "Running" : run.phase === "done" ? "Last run" : run.phase === "stopped" ? "Last run (stopped early)" : "Last run failed"}</h2>
        <p>${s.players} players for ${s.seconds}s, started by ${esc(run.by || "?")} ${ago(t(run.startedAt))}. ${run.phase === "setting up" ? "Making the players..." : run.phase === "cleaning up" ? "Cleaning up..." : ""}${run.error ? " Error: " + esc(run.error) : ""}</p></div>
        ${running ? '<button class="btn btn-danger" type="button" data-action="stress-stop">Stop</button>' : ""}</div>
      ${run.rating ? `<div class="panel stress-rating rating-${run.rating.word}">
        <span class="stars" aria-label="${run.rating.stars} out of 5 stars">${"★".repeat(run.rating.stars)}${"☆".repeat(5 - run.rating.stars)}</span>
        <strong>${run.rating.score}%</strong> <span class="rating-word">${run.rating.word}</span>
        <span class="secondary">p95 ${run.rating.p95Ms}ms · lost ${run.rating.lost.errors} for errors, ${run.rating.lost.speed} for speed, ${run.rating.lost.eventLoop} for event loop, ${run.rating.lost.hub} for hub</span>
      </div>` : ""}
      <dl class="facts stat-facts">
        <div><dt>Time</dt><dd>${run.elapsedSeconds}s</dd></div>
        <div><dt>Requests</dt><dd>${run.total.count.toLocaleString()}</dd></div>
        <div><dt>Per second</dt><dd>${run.total.perSecond}</dd></div>
        <div><dt>Server errors</dt><dd class="${run.total.errors ? "bad" : ""}">${run.total.errors}</dd></div>
        <div><dt>Refused (4xx)</dt><dd>${run.total.refused}</dd></div>
        <div><dt>Hub sockets</dt><dd>${run.hub.connected}/${run.hub.sockets}</dd></div>
        <div><dt>Hub frames</dt><dd>${run.hub.frames.toLocaleString()}</dd></div>
        ${run.eventLoopDelay ? `<div><dt>Event loop delay</dt><dd>${run.eventLoopDelay.p99Ms}ms p99</dd></div>` : ""}
      </dl>
      <div class="spark-row">
        ${sparkline(run.timeline, "requests", "Requests/s", "")}
        ${sparkline(run.timeline, "rssMB", "Memory", " MB")}
        ${sparkline(run.timeline, "lagMs", "Event loop delay", " ms")}
      </div>
      ${run.cleanup ? `<p class="hint">${run.cleanup.kept ? `Kept the ${run.cleanup.players} stress players and what they made.` : `Cleaned up: ${run.cleanup.players} players, ${run.cleanup.rooms} rooms, ${run.cleanup.rows} rows, ${run.cleanup.files} files.${run.cleanup.problems?.length ? " Problems: " + esc(run.cleanup.problems.join("; ")) : ""}`}</p>` : ""}
      <div class="panel"><table class="table">
        <thead><tr><th>Action</th><th>Done</th><th>Per s</th><th>Refused</th><th>Errors</th><th>p50</th><th>p95</th><th>p99</th><th>Slowest</th></tr></thead>
        <tbody>${run.actions.map((a) => `
          <tr class="${a.errors ? "is-paused" : ""}">
            <td><strong>${esc(a.name)}</strong><span class="secondary">${esc(info.areas.find((x) => x.key === a.area)?.label ?? a.area)}${a.errors && a.lastError ? " · " + esc(a.lastError) : ""}</span></td>
            <td data-label="Done">${a.count}</td><td data-label="Per s">${a.perSecond}</td><td data-label="Refused">${a.refused}</td>
            <td data-label="Errors">${a.errors}</td><td data-label="p50">${a.p50}ms</td><td data-label="p95">${a.p95}ms</td><td data-label="p99">${a.p99}ms</td><td data-label="Slowest">${a.max}ms</td>
          </tr>`).join("") || '<tr><td colspan="9"><span class="secondary">Nothing yet.</span></td></tr>'}</tbody>
      </table></div>
    </section>` : "";
  return `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Stress test</h1>
      <p class="lede">A swarm of made-up players plays against the server through the same calls the game makes, all at once, as fast as it answers. You see how many calls each part handles, how slow it gets, and whether anything breaks. Everything the swarm makes is removed afterwards.</p>
    </header>
    <form class="section" data-form="stress" novalidate>
      <div class="section-head"><div><h2>New run</h2><p>Real players keep playing during a run, but the server will be slower for them. Up to ${info.limits.players} players and ${info.limits.seconds} seconds.</p></div></div>
      <div class="panel edit">
        <div class="pair">
          <div class="field"><label for="st-players">Players</label><input class="input" id="st-players" name="players" type="text" inputmode="numeric" data-number min="1" max="${info.limits.players}" value="${s?.players ?? 25}"></div>
          <div class="field"><label for="st-seconds">Seconds</label><input class="input" id="st-seconds" name="seconds" type="text" inputmode="numeric" data-number min="5" max="${info.limits.seconds}" value="${s?.seconds ?? 30}"></div>
        </div>
        <div class="field"><label>What to test</label>
          <span class="check-grid">${info.areas.map((a) => `<label class="check" title="${esc(a.actions.join(", "))}"><input type="checkbox" name="area" value="${a.key}" ${!s || s.areas.includes(a.key) ? "checked" : ""}> ${esc(a.label)}</label>`).join("")}</span></div>
        <button class="btn btn-primary" type="submit" ${running ? "disabled" : ""}>Start the stress test</button>
      </div>
    </form>
    ${results}`;
}

// The board form's typed-in values, kept in ui.board so an upload or a removal doesn't lose them.
function readBoardForm(form) {
  if (!form || !ui.board) return;
  const b = ui.board;
  b.message = form.message.value; b.moreInfoUrl = form.moreInfoUrl.value;
  b.featuredPlayerId = Number(form.featuredPlayerId.value); b.featuredTitle = form.featuredTitle.value;
  b.featuredRoomIds = form.featuredRoomIds.value;
  form.querySelectorAll("[data-board]").forEach((input) => {
    const i = Number(input.dataset.index);
    if (input.dataset.board === "image-url") b.images[i].url = input.value;
    if (input.dataset.board === "video-title") b.videos[i].title = input.value;
    if (input.dataset.board === "video-description") b.videos[i].description = input.value;
    if (input.dataset.board === "video-url") b.videos[i].sourceUrl = input.value;
  });
}

// Run a change on the server, then show the result. Anything that goes wrong is said out loud.
async function act(work, { focus, done } = {}) {
  if (ui.busy) return;
  ui.busy = true;
  try {
    const result = await work();
    await refresh();
    render(typeof focus === "function" ? focus(result) : focus);
    if (done) toast(typeof done === "function" ? done(result) : done);
    return result;
  } catch (err) {
    toast(err.message);
    if (screen === "app") { try { await refresh(); } catch { /* already said */ } render(); }
  } finally {
    ui.busy = false;
  }
}

async function enter(work, focus) {
  if (ui.busy) return;
  ui.busy = true;
  try {
    await work();
    ui.signInError = "";
    await refresh();
    await loadRoute();
    render();
  } catch (err) {
    ui.signInError = err.message;
    render(focus);
  } finally {
    ui.busy = false;
  }
}

document.addEventListener("submit", async (event) => {
  const form = event.target, kind = form.dataset.form;
  if (!kind) return;
  event.preventDefault();

  if (kind === "skin-new") {
    return call("POST", "/skins", { name: form.name.value, baseGuid: form.baseGuid.value, prefabName: form.tool.value })
      .then((v) => { ui.skins = v; ui.skinView = v.made; ui.skinPicked = null; render(); toast("Skin made: it is open below."); document.querySelector(".skin-card")?.scrollIntoView({ block: "start", behavior: "smooth" }); }).catch((err) => toast(err.message));
  }
  if (kind === "skin-edit") {
    // the one Save: the skin's name and settings, and whatever was moved, added or switched in its scene
    return call("PATCH", "/skins/" + form.dataset.guid, { name: form.name.value, enabled: form.enabled.checked, baseGuid: form.baseGuid.value })
      .then((v) => { delete skinNameDrafts[form.dataset.guid]; ui.skins = v; return saveSkinScene(form.dataset.guid); })
      .then(() => { render(); toast("Saved. Players see it within a minute."); }).catch((err) => toast(err.message));
  }

  if (kind === "giftbox-new") {
    return call("POST", "/giftboxes", { name: form.name.value, label: form.label.value, shape: form.shape.value })
      .then((v) => giftBoxesSaved(v, "Gift box made: number " + v.made)).catch((err) => toast(err.message));
  }
  if (kind === "giftbox-edit") {
    return call("PATCH", "/giftboxes/" + form.dataset.context, { name: form.name.value, label: form.label.value, shape: form.shape.value, enabled: form.enabled.checked })
      .then((v) => giftBoxesSaved(v, "Saved. Players see it within a minute.")).catch((err) => toast(err.message));
  }
  if (kind === "room-import") {
    const path = form.path.value.trim();
    if (!path) return toast("Type the folder or file to import, or upload one.");
    toast("Importing...");
    return call("POST", "/room-import/path", { path, owner: form.owner.value.trim(), base: form.base.value, name: form.name.value.trim() })
      .then(async (v) => { ui.roomImported = v; ui.roomImportOpen = true; ui.rooms = null; await loadRoute(); render(); toast(v.rooms.length ? "Imported " + v.rooms.map((r) => r.name).join(", ") : "Nothing was imported"); })
      .catch((err) => toast(err.message));
  }
  if (kind === "look-new") {
    return call("POST", "/looks", { name: form.name.value, kind: ui.lookKind === "custom" ? "custom" : "recolor", baseDesc: ui.lookPick })
      .then((v) => { ui.lookPick = ""; ui.lookSwatches = null; ui.lookView = v.made; ui.lookNew = false; lookSaved(v, "Look made. Set its colours below."); document.querySelector(`[data-look="${v.made}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }); })
      .catch((err) => toast(err.message));
  }
  if (kind === "look-edit") {
    const guid = form.dataset.guid, colors = {};
    for (const el of form.querySelectorAll("[data-look-hex]")) colors[el.dataset.lookHex] = el.value.trim().toLowerCase();
    const body = { name: form.name.value, enabled: form.enabled.checked, colors };
    const decal = [...form.querySelectorAll("[data-look-decal]")].map((el) => Number(el.value));
    if (decal.length === 4) body.decal = decal;
    const glow = form.querySelector("[data-look-glow]");
    if (glow) body.glow = Number(glow.value);
    return call("PATCH", "/looks/" + guid, body)
      .then((v) => { delete ui.lookDraft[guid]; lookSaved(v, "Saved. Players see it within a minute."); }).catch((err) => toast(err.message));
  }

  if (kind === "launcher-info") {
    return call("PATCH", "/launcher", { version: form.version.value, notes: form.notes.value })
      .then((l) => { ui.launcher = l; render(); toast("Saved: launchers show version " + l.version); }).catch((err) => toast(err.message));
  }
  if (kind === "launcher-build") {
    const change = { steamManifest: form.steamManifest.value };
    const tools = ui.launcher?.tools ?? {};
    // (a link is only sent when it or its hash changed: the server wants the hash with every new link)
    if (form.bepinexUrl.value.trim() !== tools.bepinex || form.bepinexSha256.value.trim() !== (tools.bepinexSha256 ?? "")) { change.bepinexUrl = form.bepinexUrl.value; change.bepinexSha256 = form.bepinexSha256.value; }
    if (form.depotDownloaderUrl.value.trim() !== tools.depotDownloader || form.depotDownloaderSha256.value.trim() !== (tools.depotDownloaderSha256 ?? "")) { change.depotDownloaderUrl = form.depotDownloaderUrl.value; change.depotDownloaderSha256 = form.depotDownloaderSha256.value; }
    return call("PATCH", "/launcher", change)
      .then((l) => { ui.launcher = l; render(); toast("Saved"); }).catch((err) => toast(err.message));
  }
  if (kind === "launcher-upload") {
    const file = form.file.files[0], path = form.place.value || form.path.value.trim();
    if (!file) return toast("Choose a file first.");
    if (!path) return toast("Say where in the game folder it goes.");
    toast("Uploading " + file.name + "...");
    return panelUpload("api/launcher/files?path=" + encodeURIComponent(path), new Blob([file], { type: "application/octet-stream" }))
      .then((l) => { ui.launcher = l; render(); toast("Published " + (path === "@launcher" ? "the launcher" : path)); }).catch((err) => toast(err.message));
  }

  if (kind === "sign-in") {
    const username = form.username.value.trim(), password = form.password.value;
    if (!username) { ui.signInError = "Type your username."; return render("#username"); }
    if (!password) { ui.signInError = "Type your password."; render("#password"); document.querySelector("#username").value = username; return; }
    return enter(() => call("POST", "/session", { username, password }), "#password").then(() => {
      if (screen === "sign-in") document.querySelector("#username").value = username;
    });
  }
  if (kind === "setup") {
    const username = form.username.value.trim(), password = form.password.value;
    if (password !== form.again.value) { ui.signInError = "The two passwords don't match."; render("#password"); document.querySelector("#username").value = username; return; }
    return enter(() => call("POST", "/setup", { username, password }), "#username").then(() => {
      if (screen === "setup") document.querySelector("#username").value = username;
    });
  }
  if (kind === "first-password") {
    return enter(() => call("PUT", "/password", { current: form.current.value, next: form.next.value }), "#current");
  }

  if (kind === "add") {
    ui.draftId = form.steam.value; ui.draftName = form.nick.value.trim();
    if (!ui.draftId.trim()) { ui.formError = "Paste a Steam ID first."; return render("#steam"); }
    ui.busy = true;
    return call("POST", "/whitelist", { steam: ui.draftId, name: ui.draftName })
      .then(async (made) => {
        ui.formError = ""; ui.draftId = ""; ui.draftName = ""; ui.search = ""; ui.flash = made.id;
        await refresh(); render("#steam");
        toast(`Added ${made.name || made.id} to the whitelist`);
      })
      .catch((err) => { ui.formError = err.message; render("#steam"); })
      .finally(() => { ui.busy = false; });
  }
  if (kind === "rename") {
    const id = form.dataset.id, name = form.name.value.trim();
    ui.renaming = null;
    return act(() => (name ? call("PATCH", "/whitelist/" + id, { name }) : Promise.resolve()), { focus: `[data-action="rename"][data-id="${id}"]` });
  }
  if (kind === "login") {
    const username = form.username.value.trim(), role = form.role.value;
    ui.busy = true;
    return call("POST", "/logins", { username, role })
      .then(async (made) => { ui.loginError = ""; ui.newLogin = made; await refresh(); render(); })
      .catch((err) => { ui.loginError = err.message; render("#new-user"); document.querySelector("#new-user").value = username; })
      .finally(() => { ui.busy = false; });
  }
  if (kind === "password") {
    ui.busy = true;
    return call("PUT", "/password", { current: form.current.value, next: form.next.value })
      .then(() => { ui.passwordError = ""; render(); toast("Password changed"); })
      .catch((err) => { ui.passwordError = err.message; render("#pw-current"); })
      .finally(() => { ui.busy = false; });
  }
  if (kind === "player") {
    const id = form.dataset.id, body = {};
    for (const name of ["displayName", "username", "bio", "profileImage", "role"]) {
      if (form[name] && !form[name].disabled) body[name] = form[name].value;
    }
    for (const name of ["level", "xp", "tokens"]) if (form[name] && !form[name].disabled) body[name] = Number(form[name].value);
    if (form.password && !form.password.disabled && form.password.value) body.password = form.password.value;
    body.banned = form.querySelector('[data-action="player-ban-toggle"]')?.getAttribute("aria-checked") === "true";
    if (!form.querySelector('[data-action="player-ban-toggle"]')) delete body.banned;
    const dev = form.querySelector('[data-action="player-devlocker-toggle"]');
    if (dev && !dev.disabled) body.devLocker = dev.getAttribute("aria-checked") === "true";
    form.querySelectorAll('[data-action="player-flag"]').forEach((sw) => { if (!sw.disabled) body[sw.dataset.flag] = sw.getAttribute("aria-checked") === "true"; });
    const cheers = {};
    form.querySelectorAll("[data-cheer]").forEach((input) => { if (!input.disabled && input.value !== "") cheers[input.dataset.cheer] = Number(input.value); });
    if (Object.keys(cheers).length) body.cheers = cheers;
    if (form.fakeSubscribers && !form.fakeSubscribers.disabled) body.fakeSubscribers = form.fakeSubscribers.value.trim() === "" ? null : Number(form.fakeSubscribers.value);
    try {
      if (!form.data.disabled) body.data = JSON.parse(form.data.value.trim() || "{}");
    } catch (err) {
      ui.playerError = "The extra account data isn't valid JSON: " + err.message;
      return showPlayerError(form);
    }
    try {
      if (!form.avatar.disabled) body.avatar = form.avatar.value.trim() ? JSON.parse(form.avatar.value) : null;
    } catch (err) {
      ui.playerError = "The avatar isn't valid JSON: " + err.message;
      return showPlayerError(form);
    }
    ui.busy = true;
    return call("PATCH", "/players/" + id, body)
      .then(async (result) => {
        ui.playerError = ""; ui.player = null;
        await refresh(); await loadRoute(); render();
        toast(result.changed.length ? "Saved: " + result.changed.join(", ") : "Nothing was changed");
      })
      .catch((err) => { ui.playerError = err.message; showPlayerError(form); })
      .finally(() => { ui.busy = false; });
  }
  if (kind === "create-player") {
    const body = { username: form.username.value.trim(), steamId: form.steamId.value.trim(), role: form.role.value };
    ui.busy = true;
    return call("POST", "/players", body)
      .then(async (made) => {
        ui.createError = "";
        await refresh();
        location.hash = "#/players/" + made.account;   // straight to the new account, to fill in the rest
        toast(`Created ${made.username}, account ${made.account}`);
      })
      .catch((err) => {
        ui.createError = err.message; render("#np-username");
        const again = document.querySelector('[data-form="create-player"]');
        again.username.value = body.username; again.steamId.value = body.steamId; again.role.value = body.role;
      })
      .finally(() => { ui.busy = false; });
  }
  if (kind === "player-delete") {
    const id = form.dataset.id, name = ui.player?.username;
    ui.busy = true;
    return call("DELETE", "/players/" + id, { confirm: form.confirm.value })
      .then(async () => { ui.player = null; await refresh(); location.hash = "#/players"; render(); toast(`Deleted ${name}'s account`); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "player-steam") {
    const steam = form.steam.value.trim();
    if (!steam) return toast("Paste a Steam ID first.");
    ui.busy = true;
    return call("POST", "/players/" + form.dataset.id + "/steam", { steam })
      .then(async () => { ui.player = null; await refresh(); await loadRoute(); render(); toast("Linked. It shows in their account picker next time the game starts."); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "ip-ban") {
    if (!form.ip.value.trim()) return toast("Type an IP address first.");
    return reloadPlayerAfter(call("POST", "/ipbans", { ip: form.ip.value.trim(), reason: form.reason.value.trim() }), "Address banned");
  }
  if (kind === "stress") {
    const areas = [...form.querySelectorAll("[name=area]:checked")].map((c) => c.value);
    if (!areas.length) return toast("Pick at least one thing to test.");
    const players = Number(form.players.value), seconds = Number(form.seconds.value);
    if (!await ask(`Start a stress test: ${players} players for ${seconds} seconds? The server will be slower while it runs.`)) return;
    ui.busy = true;
    return call("POST", "/stress", { players, seconds, areas })
      .then(async () => { ui.stress = await call("GET", "/stress"); render(); watchStress(); toast("Stress test started"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "tc-plan") {
    if (!form.name.value.trim()) return toast("Give the plan a name.");
    return tcCall("POST", "/testcases/plans", { name: form.name.value, description: form.description.value }, "Test plan made");
  }
  if (kind === "tc-case") {
    if (!form.title.value.trim()) return toast("Say what to check.");
    return tcCall("POST", `/testcases/plans/${form.dataset.id}/cases`, { title: form.title.value, roomName: form.roomName.value, description: form.description.value, tags: form.tags.value, link: form.link.value }, "Test case added");
  }
  if (kind === "store-item") {
    const price = Number(form.price.value);
    if (!Number.isInteger(price) || price < 0) return toast("A price is a whole number from 0 up.");
    ui.busy = true;
    return call("PATCH", `/store/${ui.storefront.type}/items/${form.dataset.id}`, { price, currencyType: Number(form.currencyType.value), featured: form.featured.checked, set: form.set.value })
      .then(async (row) => { await reloadStore(); toast(`Saved ${row.name}`); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "store-add") {
    const price = Number(form.price.value);
    if (!form.key.value) return toast("Pick an item from the list first.");
    if (!Number.isInteger(price) || price < 0) return toast("A price is a whole number from 0 up.");
    ui.busy = true;
    return call("POST", `/store/${ui.storefront.type}/items`, { kind: form.kind.value, key: form.key.value, price, currencyType: Number(form.currencyType.value), featured: form.featured.checked, set: form.set.value })
      .then(async (row) => { await reloadStore(); toast(`${row.name} is for sale`); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "case") {
    const payload = { action: form.todo.value, reason: form.reason.value.trim(), notes: form.notes.value, length: form.length.value, closeOthers: form.closeOthers.checked };
    if (payload.action === "ban" && !payload.length.trim()) return toast("Type how long the ban lasts, like 30m, 2h, 7d, or permanent.");
    return caseCall(form.dataset.id, payload, { warn: "Warned", kick: "Kicked (if they were in a room)", ban: "Banned", dismiss: "Dismissed" }[payload.action]);
  }
  if (kind === "board") {
    readBoardForm(form);
    const b = ui.board;
    ui.busy = true;
    return call("PUT", "/board", { ...b, featuredRoomIds: String(b.featuredRoomIds).split(/[\s,]+/).filter(Boolean).map(Number) })
      .then((saved) => { ui.board = saved; render(); toast("Board saved. Players see it next time their dorm loads."); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "test-act") {
    ui.busy = true;
    return call("POST", "/testing/players/" + form.dataset.id + "/act", { action: form.todo.value, target: Number(form.who.value), text: form.text.value })
      .then(async () => { ui.testing = await call("GET", "/testing"); render(); toast("Done"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "maintenance") {
    ui.busy = true;
    const startsNow = !form.in.value.trim();
    if (startsNow && !await ask("Start maintenance right now? Everyone but staff is signed out at once.")) { ui.busy = false; return; }
    return call("POST", "/maintenance", { in: form.in.value, message: form.message.value })
      .then(async () => { await refresh(); render(); toast(startsNow ? "Maintenance is on; players were signed out" : "Maintenance scheduled; everyone online was warned"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "player-message" || kind === "broadcast") {
    const text = form.message.value.trim();
    if (!text) return toast("Type a message first.");
    ui.busy = true;
    const path = kind === "broadcast" ? "/broadcast" : "/players/" + form.dataset.id + "/message";
    return call("POST", path, kind === "broadcast" ? { message: text, keep: form.keep?.checked !== false } : { message: text })
      .then((r) => { form.message.value = ""; toast(kind === "broadcast" ? `Announced (${r.sent} online now)` : "Message sent"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "photon") {
    const body = {};
    for (const name of ["realtimeAppId", "voiceAppId", "chatAppId", "region"]) if (form[name].value.trim()) body[name] = form[name].value.trim();
    if (!Object.keys(body).length) return toast("Nothing typed, so nothing changed.");
    return act(() => call("PUT", "/photon", body), { done: "Photon apps saved. Games pick them up on their next room join." });
  }
  if (kind === "room") {
    const id = form.dataset.id;
    const body = { description: form.description.value, accessibility: Number(form.accessibility.value), customWarning: form.customWarning.value, warningMask: Number(form.warningMask.value || 0) };
    if (!form.name.disabled) body.name = form.name.value;
    if (form.maxPlayers.value.trim()) body.maxPlayers = Number(form.maxPlayers.value);
    for (const [key] of ROOM_SWITCHES) body[key] = form["sw-" + key].checked;
    ui.busy = true;
    return call("PATCH", "/rooms/" + id, body)
      .then(async (r) => { ui.room = null; await loadRoute(); render(); toast(r.changed.length ? "Room saved" : "Nothing was changed"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "room-role" || kind === "room-creator") {
    const id = form.dataset.id, who = form.player.value.trim();
    if (!who) return toast("Type a username or account id");
    if (kind === "room-creator" && !await ask(`Hand this room to ${who}? They become its creator.`, { yes: "Hand it over" })) return;
    ui.busy = true;
    return call("POST", "/rooms/" + id + (kind === "room-role" ? "/roles" : "/creator"), kind === "room-role" ? { player: who, role: Number(form.role.value) } : { player: who })
      .then(async () => { ui.room = null; await loadRoute(); render(); toast(kind === "room-role" ? "Done: they have the role now" : "Handed over"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "audit-search") {
    ui.auditQuery = form.q.value.trim();
    ui.auditWho = form.who.value.trim();
    if (!ui.auditQuery && !ui.auditWho) { ui.auditRows = null; return render(); }
    return auditSearch().then(() => render()).catch((err) => toast(err.message));
  }
  if (kind === "black-avatar") {
    ui.busy = true;
    return call("PUT", "/settings", { blackAvatarSkinColor: form.skin.value, blackAvatarHairColor: form.hair.value })
      .then(async () => { await refresh(); render(); toast("Black avatar colours saved"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (kind === "owner-steam") {
    ui.busy = true;
    return call("PUT", "/settings", { ownerSteamId: form.steam.value })
      .then(async () => { ui.settingsError = ""; await refresh(); render(); toast("Owner's Steam account saved"); })
      .catch((err) => { ui.settingsError = err.message; render(); })
      .finally(() => { ui.busy = false; });
  }
});

document.addEventListener("click", async (event) => {
  const brand = event.target.closest(".brand");
  if (brand) logoRain(brand);   // just the easter egg: the logo goes nowhere

  // a click anywhere but an item search closes its dropdown
  for (const list of document.querySelectorAll(".combo-list:not([hidden])")) {
    if (!list.closest(".combo").contains(event.target)) list.hidden = true;
  }

  const el = event.target.closest("[data-action]");
  if (!el) return;
  const { action, id } = el.dataset;

  if (action === "sign-out") {
    return call("DELETE", "/session").catch(() => {}).then(() => { state = null; screen = "sign-in"; ui.newLogin = null; render(); });
  }
  if (action === "rename") { ui.renaming = id; return render(".rename .input"); }

  if (action === "toggle") {
    const entry = state.whitelist.find((w) => w.id === id), next = !entry.allowed;
    el.setAttribute("aria-checked", String(next));   // let the switch slide while the server answers
    return act(() => call("PATCH", "/whitelist/" + id, { allowed: next }), {
      focus: `[data-action="toggle"][data-id="${id}"]`,
      done: next ? `${entry.name} can log in again` : `Paused ${entry.name}`,
    });
  }
  if (action === "remove") {
    const entry = state.whitelist.find((w) => w.id === id);
    return act(() => call("DELETE", "/whitelist/" + id)).then((result) => {
      if (result) toast(`Removed ${entry.name} from the whitelist`, () => act(() => call("POST", "/whitelist/restore", result.removed)));
    });
  }
  if (action === "whitelist-on") {
    const next = !state.settings.whitelistOn;
    el.setAttribute("aria-checked", String(next));
    return act(() => call("PUT", "/settings", { whitelistOn: next }), {
      focus: '[data-action="whitelist-on"]',
      done: next ? "Whitelist is on" : "Whitelist is off: anyone with the patch can log in",
    });
  }
  if (action === "require-ticket") {
    const next = !state.settings.requireSteamTicket;
    el.setAttribute("aria-checked", String(next));
    return act(() => call("PUT", "/settings", { requireSteamTicket: next }), {
      focus: '[data-action="require-ticket"]',
      done: next ? "Logins Steam can't confirm are now refused" : "Unconfirmed Steam logins are let in again",
    });
  }
  if (action === "allow-denied") {
    return act(() => call("POST", "/whitelist", { steam: id, name: "" })).then((made) => {
      if (!made) return;
      ui.renaming = id; ui.flash = id;
      location.hash = "#/whitelist";
      render(".rename .input");
      toast("Added to the whitelist. Give them a name so you know who it is.");
    });
  }
  if (action === "ban") {
    const player = state.players.find((p) => String(p.account) === id);
    if (!player.banned) return openBanDialog(id, player.name);
    return act(() => call("DELETE", "/players/" + id + "/ban"), { done: `Unbanned ${player.name}` });
  }
  if (action === "ban-open") return openBanDialog(id, el.dataset.name);
  if (action === "room-filter") { ui.roomFilter = id; return render(`[data-action="room-filter"][data-id="${id}"]`); }
  if (action === "audit-clear") { ui.auditRows = null; ui.auditQuery = ""; ui.auditWho = ""; return render(); }
  if (action === "audit-older") return auditSearch({ older: true }).then(() => render()).catch((err) => toast(err.message));
  if (action === "room-role-remove") {
    if (!await ask("Take their role in this room away?")) return;
    return act(async () => { await call("DELETE", `/rooms/${id}/roles/${el.dataset.account}`); ui.room = null; await loadRoute(); }, { done: "Removed" });
  }
  if (action === "room-pick-photo") {
    return act(async () => { await call("PATCH", "/rooms/" + id, { imageName: el.dataset.name }); ui.room = null; await loadRoute(); }, { done: "That's the room's picture now" });
  }
  if (action === "room-restore" || action === "room-clear") {
    const sub = el.dataset.sub;
    const path = "/rooms/" + id + "/subrooms/" + sub + (action === "room-restore" ? "/restore" : "/clear");
    ui.busy = true;
    return call("POST", path, action === "room-restore" ? { saveId: Number(el.dataset.save) } : {})
      .then(async () => { ui.room = null; await loadRoute(); render(); toast(action === "room-restore" ? "That save is live now. It loads next time the room opens." : "Cleared. The room loads empty next time it opens."); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "stress-stop") {
    return call("DELETE", "/stress").then(() => toast("Stopping; it cleans up first")).catch((err) => toast(err.message));
  }
  if (action === "player-unban") return reloadPlayerAfter(call("DELETE", "/players/" + id + "/ban"), "Unbanned");
  if (action === "player-reset-password") {
    ui.busy = true;
    return call("POST", "/players/" + id + "/password/reset")
      .then(async (r) => { ui.player = null; await refresh(); await loadRoute(); ui.resetPassword = { account: Number(id), password: r.password }; render(); toast("Password reset. Copy it now: it isn't shown again."); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "ip-ban") {
    const reason = prompt("Ban " + id + "? Nobody will be able to log in from it.\n\nReason (optional):");
    if (reason === null) return;
    return reloadPlayerAfter(call("POST", "/ipbans", { ip: id, reason, accountId: Number(el.dataset.account) || null }), "Address banned; everyone on it was signed out");
  }
  if (action === "ip-unban") return reloadPlayerAfter(call("DELETE", "/ipbans/" + encodeURIComponent(id)), "Ban lifted");
  if (action === "case-note" || action === "case-reopen") {
    const form = el.closest("form");
    return caseCall(id, { action: action === "case-note" ? "note" : "reopen", notes: form.notes.value }, action === "case-note" ? "Notes saved" : "Reopened");
  }
  if (action === "board-youtube") {
    const form = el.closest("form"), link = form.querySelector('[data-board="youtube"]').value.trim();
    if (!link) return toast("Paste a YouTube link first.");
    readBoardForm(form);
    ui.busy = true;
    toast("Downloading from YouTube... this can take a minute.");
    return call("POST", "/board/youtube", { url: link })
      .then((v) => {
        ui.board.videos.push({ blobName: v.video, thumbnail: v.thumbnail, title: v.title, description: "", sourceUrl: v.sourceUrl });
        render();
        toast("Added. Save the board to put it up.");
      })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "board-remove") {
    readBoardForm(el.closest("form"));
    ui.board[el.dataset.kind].splice(Number(el.dataset.index), 1);
    return render();
  }
  if (action === "test-make" || action === "test-online" || action === "test-remove") {
    const request = action === "test-make" ? call("POST", "/testing/players", { count: 1 })
      : action === "test-online" ? call("POST", "/testing/players/" + id + "/act", { action: el.dataset.on === "true" ? "online" : "offline" })
      : call("DELETE", "/testing/players/" + id);
    ui.busy = true;
    return request
      .then(async () => { ui.testing = await call("GET", "/testing"); await refresh(); render(); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "maintenance-end" || action === "maintenance-cancel" || action === "maintenance-now") {
    ui.busy = true;
    return call(action === "maintenance-now" ? "POST" : "DELETE", action === "maintenance-now" ? "/maintenance/start" : "/maintenance")
      .then(async () => { await refresh(); render(); toast(action === "maintenance-now" ? "Maintenance is on" : action === "maintenance-end" ? "Maintenance is over" : "Maintenance cancelled"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "player-flag") return el.setAttribute("aria-checked", String(el.getAttribute("aria-checked") !== "true"));
  if (action === "player-devlocker-toggle") {   // part of the form: saved with everything else
    return el.setAttribute("aria-checked", String(el.getAttribute("aria-checked") !== "true"));
  }
  if (action === "badge-toggle") {   // part of the form: the count is what makes the badge theirs
    const input = el.closest("form").querySelector(`[data-cheer="${el.dataset.cheerKey}"]`);
    const has = Number(input.value) > 0;
    input.value = has ? 0 : 100;   // the game may want more than one to unlock it
    el.classList.toggle("is-on", !has);
    el.setAttribute("aria-pressed", String(!has));
    return;
  }
  if (action === "bn-open") return openPhoto(Number(el.dataset.index));
  if (action === "bn-all") {
    ui.bluenetAll = !ui.bluenetAll;
    return act(async () => { ui.bluenet = await call("GET", "/bluenet?all=" + (ui.bluenetAll ? 1 : 0)); });
  }
  if (action === "bn-more") {
    const last = ui.bluenet.photos.at(-1);
    return act(async () => {
      const older = await call("GET", "/bluenet?all=" + (ui.bluenetAll ? 1 : 0) + "&before=" + last.id);
      ui.bluenet = { ...older, photos: [...ui.bluenet.photos, ...older.photos] };
    });
  }
  if (action && action.startsWith("tip")) {
    const t = ui.tips, i = Number(el.dataset.index);
    const changed = () => { ui.tipsDirty = true; render(); };
    if (action === "tip-on") { t.tips[i].on = !t.tips[i].on; return changed(); }
    if (action === "tip-move") {
      const j = i + Number(el.dataset.dir);
      [t.tips[i], t.tips[j]] = [t.tips[j], t.tips[i]];
      return changed();
    }
    if (action === "tip-remove") { t.tips.splice(i, 1); return changed(); }
    if (action === "tip-add") {
      t.tips.push({ title: "", message: "", image: t.images.find((n) => n === "tip.jpg") ?? t.images[0], on: true });
      ui.tipsDirty = true; render();
      return document.querySelector(`[data-tip-field="message"][data-index="${t.tips.length - 1}"]`)?.focus();
    }
    if (action === "tips-save") {
      return act(async () => { ui.tips = await call("PUT", "/tips", { tips: t.tips }); ui.tipsDirty = false; }, { done: "Tips saved. Players get them next time the game loads them." });
    }
    if (action === "tips-reset") {
      if (!await ask("Put the default tips back? Your own tips and uploaded photos are removed.")) return;
      return act(async () => { ui.tips = await call("POST", "/tips/reset"); ui.tipsDirty = false; }, { done: "The default tips are back" });
    }
  }
  if (action === "challenge-pick-save" || action === "challenge-pick-random") {
    let challenges = null;
    if (action === "challenge-pick-save") {
      challenges = [...document.querySelectorAll("[data-challenge-pick]")].filter((sel) => sel.value).map((sel) => {
        const count = document.querySelector(`[data-challenge-count="${sel.dataset.challengePick}"]`);
        return { id: Number(sel.value), ...(count.disabled || count.value === "" ? {} : { count: Number(count.value) }) };
      });
      if (!challenges.length) return toast("Pick at least one challenge.");
    }
    return act(async () => { ui.challenge = await call("PUT", "/challenge", { challenges }); },
      { done: challenges ? "Saved. Players see these the next time they open their watch." : "Back to random challenges each week" });
  }
  if (action === "challenge-save" || action === "challenge-random") {
    const box = el.closest("fieldset");
    const body = { required: Number(box.querySelector('[data-challenge="required"]').value) };
    if (action === "challenge-random") body.reward = null;
    else {
      const key = box.querySelector('[data-gift="item"]').value;
      if (key) body.reward = { kind: box.querySelector('[data-gift="kind"]').value, key };
      else if (box.querySelector('[data-gift="search"]').value.trim()) return toast("Pick the item from the list as you type.");
    }
    return act(async () => { ui.challenge = await call("PUT", "/challenge", body); },
      { done: () => action === "challenge-random" ? "The reward is a random skin each week again" : "Saved. The reward is " + (ui.challenge.reward?.name ?? "set") });
  }
  if (action === "tc-pass-start") return tcCall("POST", `/testcases/plans/${id}/passes`, {}, "Test pass started: testers see it in the game");
  if (action === "tc-pass-close") return tcCall("POST", `/testcases/passes/${id}/close`, {}, "Test pass closed");
  if (action === "tc-case-delete") {
    if (!await ask("Remove this test case?")) return;
    return tcCall("DELETE", `/testcases/cases/${id}`, undefined, "Removed");
  }
  if (action === "tc-plan-delete") {
    if (!await ask("Delete this whole plan, its test cases and every pass of it?")) return;
    return tcCall("DELETE", `/testcases/plans/${id}`, undefined, "Plan deleted");
  }
  if (action === "giftbox-delete") {
    if (!await ask("Delete this gift box type? Gifts already sent in it will open as plain boxes.")) return;
    return call("DELETE", "/giftboxes/" + el.dataset.context).then((v) => giftBoxesSaved(v, "Deleted")).catch((err) => toast(err.message));
  }
  if (action === "giftbox-wrap-remove") {
    return call("DELETE", `/giftboxes/${el.dataset.context}/wrap`).then((v) => { ui.giftBoxes = v; render(); toast("Removed: the game's plain wrap is used"); }).catch((err) => toast(err.message));
  }
  if (action === "giftbox-wrap-edit") {
    const b = ui.giftBoxes.boxes.find((x) => String(x.context) === el.dataset.context);
    const plain = ui.giftBoxes.templates.includes("GiftBox_Tex") ? "GiftBox_Tex" : ui.giftBoxes.templates[0];
    const url = el.dataset.template ? giftBoxTemplateUrl(el.dataset.template) : b.wrap !== null ? giftBoxWrapUrl(b) : plain ? giftBoxTemplateUrl(plain) : null;
    return openTextureEditor({ title: "Wrap of " + b.name, url, save: (blob) => uploadGiftBoxWrap(b.context, blob) });
  }
  if (action === "look-mode") { ui.lookMode = el.dataset.mode; return render(); }
  if (action === "look-kind") { ui.lookKind = el.dataset.kind; return render(); }
  if (action === "look-item") return lookPickItem(el.dataset.item, el.dataset.desc);
  if (action === "look-swatch") { ui.lookPick = el.dataset.desc; return render(); }
  if (action === "look-colour-reset") {
    const look = ui.looks.looks.find((l) => l.guid === el.dataset.guid);
    (ui.lookDraft[look.guid] ??= {})[el.dataset.key] = look.base.colors[el.dataset.key];
    return render();
  }
  if (action === "items-kind") { ui.itemsKind = el.dataset.kind; ui.itemsOffset = 0; return itemsReload(); }
  if (action === "items-page") { ui.itemsOffset = Math.max(0, ui.itemsOffset + Number(el.dataset.step)); return itemsReload(); }
  if (action === "item-remove") {
    if (!await ask(`Delete "${el.dataset.name}" from the game? Nobody will have it or be able to get it until it is put back (from the Deleted list on this page).`, { yes: "Delete" })) return;
    return call("DELETE", `/items/${el.dataset.kind}/${encodeURIComponent(el.dataset.key)}`).then(() => { toast("Deleted. It is in the Deleted list below."); return itemsReload(); }).catch((err) => toast(err.message));
  }
  if (action === "item-restore") return call("POST", `/items/${el.dataset.kind}/${encodeURIComponent(el.dataset.key)}/restore`).then(() => { toast("Put back"); return itemsReload(); }).catch((err) => toast(err.message));
  if (action === "look-new-toggle") { ui.lookNew = !ui.lookNew; return render(); }
  if (action === "look-delete") {
    if (!await ask("Delete this look and its textures? Players who own it keep the entry, but it will look like the item's default.")) return;
    return call("DELETE", "/looks/" + el.dataset.guid).then((v) => { delete ui.lookDraft[el.dataset.guid]; lookSaved(v, "Deleted"); }).catch((err) => toast(err.message));
  }
  if (action === "look-texture-remove") {
    return call("DELETE", `/looks/${el.dataset.guid}/textures/${el.dataset.slot}`).then((v) => { lookImages.clear(); lookSaved(v, "Removed: the item's own is used"); }).catch((err) => toast(err.message));
  }
  if (action === "skin-texture-default") {
    // the tool's own texture, copied in as this skin's: a starting point to edit
    const s = ui.skins.skins.find((x) => x.guid === el.dataset.guid), slot = el.dataset.slot;
    if (s.textures[slot] !== null && !await ask("Replace this skin's " + SKIN_SLOT_INFO[slot][0].toLowerCase() + " texture with the default item's?", { yes: "Replace", danger: false })) return;
    return fetch(skinTemplateUrl(skinToolOf(s).skins[0], slot), { credentials: "same-origin", headers: { "x-blueprint-panel": "1" } })
      .then((r) => { if (!r.ok) throw new Error("The default item's texture isn't on the server."); return r.blob(); })
      .then((blob) => { ui.skinView = s.guid; return uploadSkinTexture(s.guid, slot, blob); })
      .then(() => toast("The default item's " + SKIN_SLOT_INFO[slot][0].toLowerCase() + " texture is in. Edit paints on it.")).catch((err) => toast(err.message));
  }
  if (action === "skin-view") { ui.skinView = el.dataset.guid; ui.skinPicked = null; return render(); }
  if (action === "scene-tool") { ui.skinTool3d = el.dataset.tool; return render(); }
  if (action === "scene-pick") {
    if (ui.skinPicked === el.dataset.id) return;
    ui.skinPicked = el.dataset.id;
    return render(`[data-action="scene-pick"][data-id="${el.dataset.id}"]`);
  }
  if (action === "scene-rename") return sceneRenameStart(el.dataset.id);
  if (action === "skin-new") {
    const like = ui.skins.skins.find((x) => x.guid === ui.skinView) ?? ui.skins.skins[0];
    return call("POST", "/skins", { name: "New skin", baseGuid: "", prefabName: like?.prefabName ?? "[MakerPen]" })
      .then((v) => { ui.skins = v; ui.skinView = v.made; ui.skinPicked = null; render('.sb-bar input[name="name"]'); toast("New skin. Name it, pick its item, and build."); }).catch((err) => toast(err.message));
  }
  if (action === "scene-duplicate") {
    const guid = el.dataset.guid;
    return saveSkinScene(guid).then(() => call("POST", `/skins/${guid}/attachments/${el.dataset.id}/duplicate`))
      .then((v) => { ui.skins = v; delete ui.skinScene[guid]; ui.skinPicked = v.made; render(); toast("Copied. Move the copy where it goes."); }).catch((err) => toast(err.message));
  }
  if (action === "scene-texture-edit") {
    const guid = el.dataset.guid, id = el.dataset.id, a = pickedAttachment();
    return openTextureEditor({ title: "Texture of " + (a?.name ?? "the model"), url: `api/skins/${guid}/attachments/${id}/texture?v=${a?.texture ?? 0}`,
      save: (blob) => saveSkinScene(guid).then(() => panelUpload(`api/skins/${guid}/attachments/${id}/texture`, new Blob([blob], { type: "application/octet-stream" }))).then((v) => { ui.skins = v; delete ui.skinScene[guid]; render(); }) });
  }
  if (action === "skin-normal-use") {
    const source = document.querySelector("[data-normal-preview]")?.dataset.source;
    if (!source) return;
    toast("Making the normal map...");
    return lookImage(source).then((img) => { if (!img) throw new Error("The colour texture couldn't be loaded."); return new Promise((resolve) => normalMapCanvas(img, ui.skinNormal, 2048).toBlob(resolve, "image/png")); })
      .then((png) => uploadSkinTexture(el.dataset.guid, "normal", png)).then(() => toast("Normal map set")).catch((err) => toast(err.message));
  }
  if (action === "scene-undo") return sceneUndo(false);
  if (action === "scene-redo") return sceneUndo(true);
  if (action === "scene-reset") {
    const a = pickedAttachment();
    if (!a) return;
    sceneRemember();
    a.position = [0, 0, 0]; a.rotation = [0, 0, 0]; a.scale = [1, 1, 1];
    sceneOf(viewedSkin()).dirty = true;
    return render();
  }
  if (action === "scene-delete") {
    if (!await ask("Delete this attachment and its model?")) return;
    const guid = el.dataset.guid;
    return saveSkinScene(guid).then(() => call("DELETE", `/skins/${guid}/attachments/${el.dataset.id}`))
      .then((v) => { ui.skins = v; delete ui.skinScene[guid]; ui.skinPicked = null; render(); toast("Deleted"); }).catch((err) => toast(err.message));
  }
  if (action === "skin-model-remove") {
    return call("DELETE", `/skins/${el.dataset.guid}/models/${encodeURIComponent(el.dataset.part)}`).then((v) => { ui.skins = v; ui.skinView = el.dataset.guid; render(); toast("Removed: the game's model is used"); }).catch((err) => toast(err.message));
  }
  if (action === "skin-texture-edit") {
    const s = ui.skins.skins.find((x) => x.guid === el.dataset.guid), slot = el.dataset.slot;
    const url = s.textures[slot] !== null ? skinTextureUrl(s, slot) : skinTemplateUrl(skinBaseOf(s), slot);
    return openTextureEditor({ title: `${SKIN_SLOT_INFO[slot][0]} of ${s.name}`, url, save: (blob) => { ui.skinView = s.guid; return uploadSkinTexture(s.guid, slot, blob); } });
  }
  if (action === "look-texture-edit") {
    const l = ui.looks.looks.find((x) => x.guid === el.dataset.guid), slot = el.dataset.slot;
    const url = l.textures[slot] !== null ? lookTextureUrl(l, slot) : l.base?.templates[slot] ? lookTemplateUrl(l.base.templates[slot]) : null;
    return openTextureEditor({ title: `${LOOK_SLOT_INFO[slot][0]} of ${l.name}`, url, save: (blob) => uploadLookTexture(l.guid, slot, blob) });
  }
  if (action === "skin-delete") {
    if (!await ask("Delete this skin and its textures? Players who own it keep the entry, but it will look like the default.")) return;
    return call("DELETE", "/skins/" + el.dataset.guid).then((v) => { ui.skins = v; ui.skinView = null; ui.skinPicked = null; render(); toast("Deleted"); }).catch((err) => toast(err.message));
  }
  if (action === "skin-texture-remove") {
    return call("DELETE", `/skins/${el.dataset.guid}/textures/${el.dataset.slot}`).then((v) => { ui.skins = v; render(); toast("Removed: the base skin's is used"); }).catch((err) => toast(err.message));
  }
  if (action === "skin-make-normal") {
    const skin = ui.skins.skins.find((s) => s.guid === el.dataset.guid);
    const strength = Number(el.parentElement.querySelector("[data-skin-strength]")?.value);
    if (!Number.isFinite(strength) || strength <= 0) return toast("Give the strength a number above 0.");
    toast("Making the normal map...");
    return fetch(skinTextureUrl(skin, "base"), { credentials: "same-origin", headers: { "x-blueprint-panel": "1" } })
      .then((r) => r.blob()).then((blob) => normalFromColour(blob, strength))
      .then((png) => uploadSkinTexture(skin.guid, "normal", png)).then(() => toast("Normal map made from the colour map")).catch((err) => toast(err.message));
  }
  if (action === "skin-make-spec") {
    const glossy = Number(el.parentElement.querySelector("[data-skin-gloss]")?.value);
    if (!Number.isFinite(glossy) || glossy < 0 || glossy > 1) return toast("Glossiness goes from 0 to 1.");
    return plainSpec(0.2, glossy).then((png) => uploadSkinTexture(el.dataset.guid, "spec", png)).then(() => toast("Plain shine set")).catch((err) => toast(err.message));
  }
  if (action === "launcher-remove") {
    const path = el.dataset.path;
    if (!await ask("Take " + (path === "@launcher" ? "the launcher" : path) + " out of the update? Launchers stop installing it; copies already on players' PCs stay.")) return;
    return call("DELETE", "/launcher/files?path=" + encodeURIComponent(path)).then((l) => { ui.launcher = l; render(); toast("Removed"); }).catch((err) => toast(err.message));
  }
  if (action === "launcher-local") {
    if (!await ask("Publish the patch and launcher as last built on the server's PC? Every player's launcher installs them the next time it starts.")) return;
    return call("POST", "/launcher/local").then((l) => { ui.launcher = l; render(); toast(l.published.length ? "Published " + l.published.length + " file(s)" : "Nothing had changed"); }).catch((err) => toast(err.message));
  }
  if (action === "store-remove") {
    if (!await ask("Take this item out of the store? Anyone who bought it keeps it.")) return;
    return call("DELETE", `/store/${ui.storefront.type}/items/${id}`).then(async () => { await reloadStore(); toast("Removed"); }).catch((err) => toast(err.message));
  }
  if (action === "store-reset") {
    if (!await ask("Put this storefront back the way it was? Every change made to it in the panel is undone.")) return;
    return call("POST", `/store/${id}/reset`).then(async () => { await reloadStore(); toast("Back to the original"); }).catch((err) => toast(err.message));
  }
  if (action === "gift-pick") {
    const box = el.closest("fieldset");
    box.querySelector('[data-gift="item"]').value = el.dataset.key;
    box.querySelector('[data-gift="search"]').value = el.dataset.name;
    box.querySelector('[data-gift="list"]').hidden = true;
    box.querySelector('[data-gift="search"]').setAttribute("aria-expanded", "false");
    return;
  }
  if (action === "mass-gift") {
    const box = el.closest("fieldset"), get = (n) => box.querySelector(`[data-gift="${n}"]`), kind = get("kind").value;
    const body = { kind, to: get("to").value, message: get("message").value, count: Number(get("amount").value) || 1, giftContext: Number(get("box").value), from: get("from").value.trim(), amount: Number(get("amount").value), key: get("item").value };
    if (!["tokens", "xp"].includes(kind) && !body.key) return toast("Pick the item from the list");
    if (!await ask(body.to === "online" ? "Send this to everyone online?" : "Send this to every player?")) return;
    ui.busy = true;
    return call("POST", "/gift/mass", body).then((r) => toast(`Sent to ${r.sent}` + (r.skipped ? ` (${r.skipped} already had it)` : ""))).catch((err) => toast(err.message)).finally(() => { ui.busy = false; });
  }
  if (action === "player-gift") {
    const box = el.closest("fieldset");
    const get = (name) => box.querySelector(`[data-gift="${name}"]`);
    const kind = get("kind").value;
    const body = { kind, message: get("message").value, count: Number(get("amount").value) || 1, giftContext: Number(get("box").value), from: get("from").value.trim() };
    if (kind === "tokens" || kind === "xp") body.amount = Number(get("amount").value);
    else {
      body.key = get("item").value;
      if (!body.key) return toast("Type a name, then pick the item from the list");
    }
    ui.busy = true;
    return call("POST", "/players/" + id + "/gift", body)
      .then((r) => toast(r.levelsReached?.length ? `Gift box sent: they're level ${r.level} now` : "Gift box sent"))
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "player-ban-toggle") {   // part of the form: saved with everything else
    return el.setAttribute("aria-checked", String(el.getAttribute("aria-checked") !== "true"));
  }
  if (action === "player-photo-privacy") {
    const nowPrivate = el.dataset.private !== "true";
    return act(async () => {
      await call("PATCH", "/players/" + id + "/photos/" + el.dataset.photo, { private: nowPrivate });
      ui.stats = await call("GET", "/players/" + id + "/stats").catch(() => ui.stats);
    }, { done: nowPrivate ? "Photo is private" : "Photo is public" });
  }
  if (action === "player-photo-delete") {
    if (!await ask("Delete this photo? It's gone from their photo wall for good.")) return;
    return act(async () => {
      await call("DELETE", "/players/" + id + "/photos/" + el.dataset.photo);
      ui.stats = await call("GET", "/players/" + id + "/stats").catch(() => ui.stats);
    }, { done: "Photo deleted" });
  }
  if (action === "player-picture-reset") {
    ui.busy = true;
    const unsaved = keepUnsaved(el);
    return call("DELETE", "/players/" + id + "/picture")
      .then(async () => { ui.player = null; await loadRoute(); render(); unsaved(); toast("Profile picture is the Blueprint logo again"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "player-steam-unlink") {
    ui.busy = true;
    return call("DELETE", "/players/" + id + "/steam/" + el.dataset.steam)
      .then(async () => { ui.player = null; await refresh(); await loadRoute(); render(); toast("Unlinked"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "player-clear-password") {
    ui.busy = true;
    return call("PATCH", "/players/" + id, { clearPassword: true })
      .then(async () => { ui.player = null; await refresh(); await loadRoute(); render(); toast("Password removed. They log in by Steam account only now."); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "player-discard") { ui.player = null; ui.playerError = ""; return loadRoute().then(() => render()); }
  if (action === "player-signout") {
    const name = ui.player?.displayName ?? "them";
    ui.busy = true;
    return call("POST", "/players/" + id + "/signout")
      .then(async () => { ui.player = null; await refresh(); await loadRoute(); render(); toast(`Signed ${name} out of the game`); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
  }
  if (action === "reset-login") {
    return act(() => call("POST", "/logins/" + encodeURIComponent(id) + "/reset")).then((made) => {
      if (made) { ui.newLogin = made; render(); }
    });
  }
  if (action === "remove-login") {
    return act(() => call("DELETE", "/logins/" + encodeURIComponent(id)), { done: `Removed ${id}'s login` });
  }
  if (action === "dismiss-handover") { ui.newLogin = null; return render(); }
  if (action === "clear-unanswered") return act(() => call("DELETE", "/unanswered"), { done: "List cleared" });
  if (action === "copy") {
    const what = el.dataset.what || "Steam ID";
    const failed = () => toast("Couldn't copy. Select it and copy it by hand.");
    if (navigator.clipboard) navigator.clipboard.writeText(id).then(() => toast(what + " copied"), failed);
    else failed();
    return;
  }
  if (action === "filter") { ui.filter = id; return render(`[data-action="filter"][data-id="${id}"]`); }
});

// The gift box picker: typing searches the item catalog and the matches drop down under the field.
let giftSearchTimer = null;
function giftSearch(box) {
  const get = (name) => box.querySelector(`[data-gift="${name}"]`);
  const kind = get("kind").value;
  get("pick-field").hidden = kind === "tokens" || kind === "xp";
  get("item").value = "";
  const list = get("list");
  if (kind === "tokens" || kind === "xp") { list.hidden = true; return; }
  clearTimeout(giftSearchTimer);
  giftSearchTimer = setTimeout(async () => {
    try {
      const items = await call("GET", "/catalog?kind=" + kind + "&q=" + encodeURIComponent(get("search").value));
      list.innerHTML = items.length
        ? items.map((i) => `<li><button type="button" role="option" data-action="gift-pick" data-key="${esc(i.key)}" data-name="${esc(i.name)}">${esc(i.name)}</button></li>`).join("")
        : '<li class="combo-empty">Nothing by that name</li>';
      list.hidden = false;
      get("search").setAttribute("aria-expanded", "true");
    } catch (err) { toast(err.message); }
  }, 150);
}

document.addEventListener("input", (event) => {
  const el = event.target;
  if (el.dataset.cheer) {
    const chip = el.closest("form")?.querySelector(`[data-action="badge-toggle"][data-cheer-key="${el.dataset.cheer}"]`);
    chip?.classList.toggle("is-on", Number(el.value) > 0);
  }
  if (el.dataset.tipField === "title" || el.dataset.tipField === "message") {
    ui.tips.tips[Number(el.dataset.index)][el.dataset.tipField] = el.value;
    ui.tipsDirty = true;
    const preview = el.closest(".tip-card")?.querySelector(`[data-preview="${el.dataset.tipField}"]`);
    if (preview) preview.textContent = el.value;
    return;
  }
  if (el.dataset.gift === "search") return giftSearch(el.closest("fieldset"));
  if (el.dataset.input === "items-search") { ui.itemsSearch = el.value; ui.itemsOffset = 0; clearTimeout(itemsTimer); itemsTimer = setTimeout(() => loadItems().then(() => render('[data-input="items-search"]')), 220); return; }
  if (el.dataset.input === "look-search") { ui.lookSearch = el.value; return lookSearch(); }
  if (el.dataset.sceneField) {
    const a = pickedAttachment(), value = Number(el.value);
    if (!a || el.value === "" || !Number.isFinite(value) || (el.dataset.sceneField === "scale" && value === 0)) return;
    sceneRememberOnce(el);
    a[el.dataset.sceneField][Number(el.dataset.i)] = value;
    return sceneChanged();
  }
  if (el.dataset.sceneColour !== undefined) { const a = pickedAttachment(); if (a) { sceneRememberOnce(el); a.color = el.value; sceneChanged(); } return; }
  if (el.dataset.normal) {
    ui.skinNormal[el.dataset.normal] = el.type === "checkbox" ? el.checked : Number(el.value);
    const shown = el.parentElement.querySelector("output");
    if (shown) shown.textContent = el.value;
    return normalPreview();
  }
  if (el.dataset.sceneSnap) { const value = Number(el.value); if (value > 0) ui.skinSnap[el.dataset.sceneSnap] = value; return; }
  if (el.dataset.lookColour || el.dataset.lookHex || el.dataset.lookDecal !== undefined) {
    // a colour's picker and its value box follow each other; the preview follows both, and nothing is saved until Save
    const card = el.closest(".look-card"), key = el.dataset.lookColour ?? el.dataset.lookHex;
    if (key) {
      const value = el.value.trim().toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(value)) return;
      const other = card.querySelector(el.dataset.lookColour ? `[data-look-hex="${key}"]` : `[data-look-colour="${key}"]`);
      if (other) other.value = value;
      (ui.lookDraft[card.dataset.look] ??= {})[key] = value;
      const save = card.querySelector('button[type="submit"]');
      save.classList.add("btn-primary"); save.textContent = "Save changes";
    }
    return void repaintLookCard(card);
  }
  if (el.dataset.input === "search") { ui.search = el.value; render('[data-input="search"]'); }
  if (el.dataset.input === "audit-q") ui.auditQuery = el.value;      // kept for redraws; searched on submit
  if (el.dataset.input === "audit-who") ui.auditWho = el.value;
  if (el.dataset.input === "player-search") { ui.playerSearch = el.value; render('[data-input="player-search"]'); }
  if (el.dataset.input === "room-search") { ui.roomSearch = el.value; render('[data-input="room-search"]'); }
  if (el.dataset.input === "store-search") { ui.storeSearch = el.value; render('[data-input="store-search"]'); }
  if (el.id === "steam") ui.draftId = el.value;
  if (el.id === "nick") ui.draftName = el.value;
});

document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.gift === "kind") return giftSearch(el.closest("fieldset"));
  if (el.dataset.challengePick !== undefined) {
    const opt = el.selectedOptions[0], count = document.querySelector(`[data-challenge-count="${el.dataset.challengePick}"]`);
    const counted = !!el.value && opt.dataset.kind !== "win";
    count.disabled = !counted;
    count.value = counted ? opt.dataset.default : "";
    return;
  }
  if (el.dataset.tipField === "image") {
    ui.tips.tips[Number(el.dataset.index)].image = el.value;
    ui.tipsDirty = true;
    return render();
  }
  if (el.dataset.actionFile === "tip-image" && el.files?.[0]) {
    const i = Number(el.dataset.index);
    ui.busy = true;
    toast("Uploading...");
    gameImage(el.files[0], { max: 1920 })
      .then((blob) => panelUpload("api/tips/image", blob))
      .then(({ name }) => { ui.tips.tips[i].image = name; ui.tipsDirty = true; render(); toast("Photo added. Save the tips to put it up."); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
    return;
  }
  if (el.dataset.actionFile === "skin-texture" && el.files?.[0]) {
    const file = el.files[0];
    toast("Uploading " + file.name + "...");
    uploadSkinTexture(el.dataset.guid, el.dataset.slot, file).then(() => toast(SKIN_SLOT_INFO[el.dataset.slot][0] + " texture set")).catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.actionFile === "look-texture" && el.files?.[0]) {
    const file = el.files[0];
    toast("Uploading " + file.name + "...");
    uploadLookTexture(el.dataset.guid, el.dataset.slot, file).then(() => toast(LOOK_SLOT_INFO[el.dataset.slot][0] + " texture set")).catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.sceneLook !== undefined) { const a = pickedAttachment(); if (a) { sceneRemember(); a.look = el.value; sceneOf(viewedSkin()).dirty = true; render(); } return; }
  if (el.dataset.sceneObject) { const s = viewedSkin(); if (s) { sceneRemember(); sceneOf(s).objects[el.dataset.sceneObject] = el.value; sceneChanged(); startSkinView(); } return; }
  if (el.dataset.sceneVisible) { const s = viewedSkin(), a = s && sceneOf(s).attachments.find((x) => x.id === el.dataset.sceneVisible); if (a) { sceneRemember(); a.visible = el.checked; sceneChanged(); } return; }
  if (el.dataset.actionFile === "scene-add" && el.files?.[0]) {
    const file = el.files[0], guid = el.dataset.guid;
    toast("Adding " + file.name + "...");
    saveSkinScene(guid).then(() => panelUpload(`api/skins/${guid}/attachments?name=${encodeURIComponent(file.name)}`, new Blob([file], { type: "application/octet-stream" })))
      .then((v) => { ui.skins = v; delete ui.skinScene[guid]; ui.skinView = guid; ui.skinPicked = v.made; render(); toast("Added. Move it into place with the tools."); }).catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.actionFile === "scene-texture" && el.files?.[0]) {
    const guid = el.dataset.guid;
    saveSkinScene(guid).then(() => panelUpload(`api/skins/${guid}/attachments/${el.dataset.id}/texture`, new Blob([el.files[0]], { type: "application/octet-stream" })))
      .then((v) => { ui.skins = v; delete ui.skinScene[guid]; render(); toast("Picture set"); }).catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.actionFile === "skin-model" && el.files?.[0]) {
    const file = el.files[0], lods = el.closest(".scene-inspector")?.querySelector("[data-skin-lods]")?.checked ?? false;
    const fit = el.closest(".scene-inspector")?.querySelector("[data-skin-fit]")?.checked ?? false;
    toast("Importing " + file.name + "...");
    uploadSkinModel(el.dataset.guid, el.dataset.part, file, lods, fit).then(() => toast("Model imported for " + el.dataset.part)).catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.actionFile === "giftbox-wrap" && el.files?.[0]) {
    toast("Uploading " + el.files[0].name + "...");
    uploadGiftBoxWrap(el.dataset.context, el.files[0]).then(() => toast("Wrap set")).catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.actionSelect === "giftbox-start") { ui.giftBoxStart[el.dataset.context] = el.value; render(); return; }
  if (el.dataset.actionSelect === "look-pick") { ui.lookView = el.value; ui.lookNew = false; return render(); }
  if (el.dataset.actionSelect === "skin-pick") { ui.skinView = el.value; ui.skinPicked = null; return render(); }
  if (el.dataset.actionSelect === "skin-item" || el.dataset.actionSelect === "skin-base") {
    // the item the skin is for, or the game skin it starts from: changed at once (the view and the textures follow)
    const guid = el.closest("form").dataset.guid, item = el.dataset.actionSelect === "skin-item";
    const skin = ui.skins.skins.find((x) => x.guid === guid);
    // a skin with work in it, moved to another item: its base skin and built-in extras start over, and its textures
    // were painted for the old item. Asked first: "New skin" is how a second skin is made
    const worked = item && skin && (Object.values(skin.textures).some((t) => t !== null) || skin.attachments.length > 0 || Object.keys(skin.models).length > 0);
    const sure = worked ? ask(`Turn "${skin.name}" into a skin for the ${toolLabel(el.value)}? It stops being a ${toolLabel(skin.prefabName)} skin: its textures and models stay but were made for that item, and its base skin starts over. To make a separate skin, press New skin instead.`, { yes: "Change the item", danger: false }) : Promise.resolve(true);
    sure.then((yes) => { if (!yes) { el.value = skin.prefabName; render(); return null; } return saveSkinScene(guid).then(() => call("PATCH", "/skins/" + guid, item ? { prefabName: el.value } : { baseGuid: el.value }))
      .then((v) => { ui.skins = v; delete ui.skinScene[guid]; ui.skinPicked = null; render(); toast(item ? "Now a skin for the " + toolLabel(el.value) : "Base skin changed: its textures are the starting point"); }); })
      .catch((err) => { toast(err.message); render(); });
    return;
  }
  if (el.dataset.actionSelect === "skin-tool") { ui.skinTool = el.value; render(); return; }
  if (el.dataset.actionFile === "room-import" && el.files?.[0]) {
    const file = el.files[0], form = el.closest("form");
    const q = new URLSearchParams({ filename: file.name, owner: form.owner.value.trim(), base: form.base.value, name: form.name.value.trim() });
    toast("Importing " + file.name + "...");
    panelUpload("api/room-import?" + q, new Blob([file], { type: "application/octet-stream" }))
      .then(async (v) => { ui.roomImported = v; ui.roomImportOpen = true; ui.rooms = null; await loadRoute(); render(); toast(v.rooms.length ? "Imported " + v.rooms.map((r) => r.name).join(", ") : "Nothing was imported"); })
      .catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.actionFile === "room-picture" && el.files?.[0]) {
    const file = el.files[0];
    ui.busy = true;
    gameImage(file, { max: 2048 })
      .then((blob) => panelUpload("api/rooms/" + el.dataset.id + "/image", blob))
      .then(async () => { ui.room = null; await loadRoute(); render(); toast("Room picture changed"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
    return;
  }
  if (el.dataset.actionFile === "player-picture" && el.files?.[0]) {
    const file = el.files[0];
    ui.busy = true;
    const unsaved = keepUnsaved(el);
    gameImage(file, { square: true, max: 1024 })
      .then((blob) => panelUpload("api/players/" + el.dataset.id + "/picture", blob))
      .then(async () => { ui.player = null; await refresh(); await loadRoute(); render(); unsaved(); toast("Profile picture changed"); })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
    return;
  }
  if (el.dataset.actionFile === "player-photos" && el.files?.length) {
    const files = [...el.files], id = el.dataset.id;
    const box = el.closest(".photo-post");
    const description = box?.querySelector('[name="photo-description"]')?.value ?? "";
    const hidden = box?.querySelector('[name="photo-private"]')?.checked ? "&private=1" : "";
    ui.busy = true;
    toast(files.length > 1 ? `Posting ${files.length} photos...` : "Posting...");
    (async () => {
      let posted = 0; const problems = [];
      for (const file of files) {
        try {
          await panelUpload(`api/players/${id}/photos?description=${encodeURIComponent(description)}${hidden}`, await gameImage(file));
          posted++;
        } catch (err) { problems.push(err.message); }
      }
      ui.stats = await call("GET", "/players/" + id + "/stats").catch(() => ui.stats);
      render();
      toast((posted ? `Posted ${posted} ${posted === 1 ? "photo" : "photos"} to their photo wall.` : "Nothing was posted.") + (problems.length ? " " + problems.join(" ") : ""));
    })().finally(() => { ui.busy = false; });
    return;
  }
  if (["board-photo", "board-video", "board-thumb"].includes(el.dataset.actionFile) && el.files?.[0]) {
    const file = el.files[0], kind = el.dataset.actionFile;
    if (file.size > 200 * 1024 * 1024) return toast("That file is over 200 MB.");
    readBoardForm(el.closest("form"));
    ui.busy = true;
    toast(kind === "board-video" ? "Uploading the video..." : "Uploading...");
    // photos and thumbnails are converted to what the game can show; videos go up as they are
    (kind === "board-video" ? Promise.resolve(file) : gameImage(file))
      .then((body) => uploadBoardMedia(body, body.type))
      .then(async (name) => {
        if (kind === "board-photo") ui.board.images.push({ imageName: name, url: "" });
        else if (kind === "board-video") {
          // the thumbnail is the video's first frame, unless the browser can't play the file
          let thumbnail = "", note = "";
          try { thumbnail = await uploadBoardMedia(await firstFrame(file), "image/jpeg"); } catch (err) { note = " " + err.message; }
          ui.board.videos.push({ blobName: name, thumbnail, title: file.name.replace(/\.[^.]+$/, ""), description: "", sourceUrl: "" });
          render();
          return toast("Added with its first frame as the thumbnail. Save the board to put it up." + note);
        } else ui.board.videos[Number(el.dataset.index)].thumbnail = name;
        render();
        toast("Added. Save the board to put it up.");
      })
      .catch((err) => toast(err.message))
      .finally(() => { ui.busy = false; });
    return;
  }
  if (el.dataset.input === "login-role") {
    act(() => call("PATCH", "/logins/" + encodeURIComponent(el.dataset.id), { role: el.value }), { done: "Role changed. They sign in again to use it." });
    return;
  }
  if (el.dataset.input === "role") {
    act(() => call("PATCH", "/players/" + el.dataset.account, { role: el.value }), { done: "Role changed. It applies the next time they log in." });
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && ui.renaming) { const id = ui.renaming; ui.renaming = null; render(`[data-action="rename"][data-id="${id}"]`); }
});

window.addEventListener("hashchange", async () => {
  ui.formError = ""; ui.loginError = ""; ui.passwordError = ""; ui.settingsError = ""; ui.playerError = ""; ui.createError = "";
  ui.resetPassword = null;   // a handed-over password is shown once, on the page it was made on
  if (screen !== "app") return;
  await loadRoute();
  render(ui.renaming ? ".rename .input" : undefined);
});

/** Whether any field on the page differs from how the page drew it (something typed but not sent yet). */
function pageHasEdits() {
  for (const el of $app.querySelectorAll("input, textarea, select")) {
    if (el.type === "search" || el.type === "hidden" || el.dataset.input) continue; // filters, not edits
    if (el.type === "checkbox" || el.type === "radio") { if (el.checked !== el.defaultChecked) return true; continue; }
    if (el.tagName === "SELECT") { if ([...el.options].some((o) => o.selected !== o.defaultSelected)) return true; continue; }
    if (el.value !== el.defaultValue) return true;
  }
  return false;
}

// Number fields take thousands commas (2,147,483,647). They are text fields, so the commas are dropped
// just before anything reads them: on submit, and on any button press in the form.
function stripCommas(event) {
  const scope = $app;
  for (const el of scope.querySelectorAll("input[data-number]")) el.value = el.value.replace(/[,\s_]/g, "");
}
window.addEventListener("submit", stripCommas, true);
window.addEventListener("click", (event) => { if (event.target.closest?.("button")) stripCommas(event); }, true);

// Keep the page current (who's online, new logins, what the game asked for) without getting in the
// way: never redraw while someone is typing, choosing or holding a one-time password on screen.
setInterval(async () => {
  if (screen !== "app" || ui.busy || document.hidden || ui.renaming || ui.newLogin || ui.player || ui.room) return;
  const active = document.activeElement;
  if (active && ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName)) return;
  if (pageHasEdits()) return; // typed into a form and clicked away: a redraw would wipe it
  const known = new Set((state.players ?? []).map((pl) => pl.account));
  try {
    await refresh();
    if (route()[0] === "rooms") await loadRoute();
    // someone may have started typing or opened something while that was fetched: then leave the page alone
    if (screen !== "app" || ui.busy || ui.renaming || ui.newLogin || ui.player || ui.room) return;
    const now = document.activeElement;
    if (now && ["INPUT", "SELECT", "TEXTAREA"].includes(now.tagName) && !now.dataset.input) return;
    render(undefined, { keepTyped: true }); // and should anything typed slip through, it's put back
    // a new account (someone just made one in the game): say so
    for (const pl of state.players ?? []) if (known.size && !known.has(pl.account)) toast(`New account: ${pl.name} (@${pl.username})`);
  } catch { /* the next tick will try again */ }
}, 4000);

(async function start() {
  try {
    if ((await call("GET", "/setup")).needed) { screen = "setup"; return render(); }
    try { await refresh(); await loadRoute(); } catch { screen = "sign-in"; }
    render();
  } catch (err) {
    $app.innerHTML = `<div class="signin"><div class="signin-card"><h1>Can't reach the server</h1><p>${esc(err.message)}</p></div></div>`;
  }
})();

// A player's page with unsaved changes: a reminder once you've stopped editing for a bit, and again if
// you leave the page.
let unsavedTimer = null;
function markUnsaved(event) {
  const form = event.target.closest?.('form[data-form="player"]');
  if (!form) return;
  if (event.type === "click" && !event.target.closest('[data-action="badge-toggle"], [data-action="player-flag"], [data-action="player-devlocker-toggle"]')) return;
  ui.playerUnsaved = true;
  clearTimeout(unsavedTimer);
  unsavedTimer = setTimeout(() => { if (ui.playerUnsaved && document.querySelector('form[data-form="player"]')) toast("You have unsaved changes. Click Save changes when you're done."); }, 8000);
}
for (const type of ["input", "change", "click"]) document.addEventListener(type, markUnsaved, true);
document.addEventListener("submit", (event) => { if (event.target.closest('form[data-form="player"]')) { ui.playerUnsaved = false; clearTimeout(unsavedTimer); } }, true);
document.addEventListener("click", (event) => { if (event.target.closest('[data-action="player-discard"]')) { ui.playerUnsaved = false; clearTimeout(unsavedTimer); } }, true);
window.addEventListener("hashchange", () => {
  if (ui.playerUnsaved) { ui.playerUnsaved = false; clearTimeout(unsavedTimer); toast("Your changes to that player weren't saved."); }
});
window.addEventListener("beforeunload", (event) => { if (ui.playerUnsaved) event.preventDefault(); });

// ---------------------------------------------------------------- the panel's own colour picker
// Every colour box in the panel (<input type="color">) opens this instead of the browser's (on Windows that is the old
// system dialog). A square for how strong and how bright, a strip for the hue, a box for the value, and swatches:
// Blueprint's own colours and the last ones used. The box it belongs to gets the colour as it changes ("input"
// events, as the browser's picker would send), so nothing else in the panel knows the difference.
const COLOUR_PRESETS = ["#ffffff", "#c8cede", "#6b7388", "#000000", "#ff3b3b", "#ff8a00", "#ffd400", "#2fd35f",
  "#00ffff", "#00c8ff", "#0a6cff", "#0000ff", "#8b5cf6", "#ff5cc8", "#101936", "#060914"];
const colourPop = { el: null, input: null, find: null, h: 0, s: 0, v: 1, first: "" };
const hsvHex = (h, s, v) => {
  const f = (n) => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return "#" + [f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, "0")).join("");
};
const hexHsv = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, max ? d / max : 0, max];
};
function recentColours() { try { return JSON.parse(localStorage.getItem("bp-colours") ?? "[]").filter((c) => /^#[0-9a-f]{6}$/.test(c)).slice(0, 8); } catch { return []; } }
function rememberColour(hex) { try { localStorage.setItem("bp-colours", JSON.stringify([hex, ...recentColours().filter((c) => c !== hex)].slice(0, 8))); } catch { /* private window: no list */ } }

// the box as it is now: a redraw of the page can replace the one the picker was opened from
function colourBox() {
  if (colourPop.input?.isConnected) return colourPop.input;
  const again = colourPop.find ? document.querySelector(colourPop.find) : null;
  if (again) colourPop.input = again;
  return again;
}
function colourSend(hex, done = false) {
  const box = colourBox();
  if (!box) return;
  if (box.value !== hex) { box.value = hex; box.dispatchEvent(new Event("input", { bubbles: true })); }
  if (done) box.dispatchEvent(new Event("change", { bubbles: true }));
}
function colourPaint(fromHex = false) {
  const p = colourPop.el, hex = hsvHex(colourPop.h, colourPop.s, colourPop.v);
  p.querySelector(".cp-area").style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${colourPop.h} 100% 50%))`;
  const dot = p.querySelector(".cp-dot");
  dot.style.left = colourPop.s * 100 + "%"; dot.style.top = (1 - colourPop.v) * 100 + "%"; dot.style.background = hex;
  p.querySelector(".cp-hue").value = colourPop.h;
  p.querySelector(".cp-now").style.background = hex;
  if (!fromHex) p.querySelector(".cp-hex").value = hex;
  return hex;
}
function closeColourPicker() {
  if (!colourPop.el) return;
  const hex = hsvHex(colourPop.h, colourPop.s, colourPop.v);
  if (hex !== colourPop.first) rememberColour(hex);
  colourPop.el.remove();
  colourPop.el = null;
  colourSend(hex, true);
  colourPop.input = null;
}
function openColourPicker(input) {
  closeColourPicker();
  const start = /^#[0-9a-f]{6}$/i.test(input.value) ? input.value.toLowerCase() : "#ffffff";
  // how to find the box again: its own data-* marks, inside the card or form it sits in
  const scope = input.closest("[data-look], [data-skin], form[data-guid]");
  const marks = Object.keys(input.dataset).map((k) => `[data-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}="${CSS.escape(input.dataset[k])}"]`).join("");
  const within = scope ? (scope.dataset.look !== undefined ? `[data-look="${CSS.escape(scope.dataset.look)}"] ` : scope.dataset.skin !== undefined ? `[data-skin="${CSS.escape(scope.dataset.skin)}"] ` : `form[data-guid="${CSS.escape(scope.dataset.guid)}"] `) : "";
  Object.assign(colourPop, { input, first: start, find: marks ? within + 'input[type="color"]' + marks : null });
  [colourPop.h, colourPop.s, colourPop.v] = hexHsv(start);
  const pop = document.createElement("div");
  pop.className = "colour-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Pick a colour");
  const swatch = (c) => `<button class="cp-swatch" type="button" data-cp-swatch="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`;
  const recent = recentColours();
  pop.innerHTML = `
    <div class="cp-area" data-cp="area"><div class="cp-dot"></div></div>
    <input class="cp-hue" type="range" min="0" max="360" step="1" data-cp="hue" aria-label="Hue">
    <div class="cp-row"><span class="cp-now"></span><input class="input cp-hex" maxlength="7" spellcheck="false" autocomplete="off" data-cp="hex" aria-label="Colour value, like #0a6cff"><button class="btn btn-quiet cp-done" type="button" data-cp="done">Done</button></div>
    <div class="cp-swatches">${COLOUR_PRESETS.map(swatch).join("")}</div>
    ${recent.length ? `<div class="cp-label">Used lately</div><div class="cp-swatches">${recent.map(swatch).join("")}</div>` : ""}`;
  (input.closest("dialog") ?? document.body).append(pop);   // (inside an open dialog, or it would sit under it)
  colourPop.el = pop;
  const box = input.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(box.left, innerWidth - w - 8)) + "px";
  pop.style.top = (box.bottom + 8 + h <= innerHeight ? box.bottom + 8 : Math.max(8, box.top - h - 8)) + "px";
  colourPaint();

  const area = pop.querySelector(".cp-area");
  const pick = (event) => {
    const r = area.getBoundingClientRect();
    colourPop.s = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width));
    colourPop.v = 1 - Math.max(0, Math.min(1, (event.clientY - r.top) / r.height));
    colourSend(colourPaint());
  };
  area.addEventListener("pointerdown", (event) => { area.setPointerCapture(event.pointerId); pick(event); });
  area.addEventListener("pointermove", (event) => { if (event.buttons) pick(event); });
  pop.addEventListener("input", (event) => {
    event.stopPropagation();   // these are the picker's own boxes, not the page's
    const t = event.target.dataset.cp;
    if (t === "hue") { colourPop.h = Number(event.target.value); colourSend(colourPaint()); }
    if (t === "hex") {
      const text = event.target.value.trim().toLowerCase(), hex = /^#?[0-9a-f]{6}$/.test(text) ? "#" + text.replace("#", "") : /^#?[0-9a-f]{3}$/.test(text) ? "#" + text.replace("#", "").replace(/./g, "$&$&") : null;
      if (hex) { [colourPop.h, colourPop.s, colourPop.v] = hexHsv(hex); colourPaint(true); colourSend(hex); }
    }
  });
  pop.addEventListener("change", (event) => event.stopPropagation());
  pop.addEventListener("click", (event) => {
    event.stopPropagation();
    const c = event.target.closest("[data-cp-swatch]")?.dataset.cpSwatch;
    if (c) { [colourPop.h, colourPop.s, colourPop.v] = hexHsv(c); colourSend(colourPaint()); }
    if (event.target.dataset.cp === "done") closeColourPicker();
  });
  pop.addEventListener("keydown", (event) => {
    if (event.key === "Escape" || (event.key === "Enter" && event.target.dataset.cp === "hex")) { event.preventDefault(); event.stopPropagation(); closeColourPicker(); }
  });
  pop.querySelector(".cp-hex").focus({ preventScroll: true });
  pop.querySelector(".cp-hex").select();
}
// a colour box is clicked (or Enter/Space on it): ours, not the browser's
document.addEventListener("click", (event) => {
  const box = event.target.closest?.('input[type="color"]');
  if (!box || box.disabled) return;
  event.preventDefault();
  if (colourPop.el && colourPop.input === box) return closeColourPicker();
  openColourPicker(box);
}, true);
document.addEventListener("pointerdown", (event) => {
  if (colourPop.el && !colourPop.el.contains(event.target) && !event.target.closest?.('input[type="color"]')) closeColourPicker();
}, true);
window.addEventListener("resize", closeColourPicker);

// ---------------------------------------------------------------- file boxes that survive a redraw, and the keyboard
// The page redraws itself now and then (new players, new reports). If that happened while a file dialog was open, the
// file box it belonged to was gone by the time a file was picked, and the upload silently never started. A box that
// has been clicked now keeps listening on its own: if it is off the page when its file arrives, what is left of its
// old page is put back (hidden) just long enough for the pick to be handled like any other.
document.addEventListener("click", (event) => {
  const box = event.target.closest?.('input[type="file"]');
  if (!box) return;
  box.value = "";   // so picking the same file a second time still counts as a change
  if (box._kept) return;
  box._kept = true;
  box.addEventListener("change", () => {
    if (box.isConnected || !box.files?.length) return;
    let top = box;
    while (top.parentNode) top = top.parentNode;
    const hold = document.createElement("div");
    hold.hidden = true;
    document.body.append(hold);
    hold.append(top);
    try { box.dispatchEvent(new Event("change", { bubbles: true })); } finally { hold.remove(); }
  });
}, true);

// Keys in the builders, wherever the pointer last clicked (not while typing in a box):
//   Ctrl+S save · Ctrl+Z / Ctrl+Y undo, redo (above) · Ctrl+C / Ctrl+V copy and paste the picked model · Ctrl+D duplicate
//   Delete remove it · Q W E R the view, move, rotate and scale tools · F look at the picked model
document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]") || colourPop.el || event.altKey) return;
  const page = currentPage(), ctrl = event.ctrlKey || event.metaKey, key = event.key.toLowerCase(), t = event.target;
  if (ctrl && key === "s" && (page === "skins" || page === "clothing")) {
    const save = document.querySelector(page === "skins" ? "[data-skin-save]" : '.look-card button[type="submit"]');
    if (!save) return;
    event.preventDefault();
    return save.click();
  }
  if (page !== "skins" || !viewedSkin()) return;
  const typing = t.isContentEditable || t.matches?.("textarea, select") || (t.matches?.("input") && !["checkbox", "color", "file", "range", "button"].includes(t.type));
  if (typing) return;
  const picked = pickedAttachment(), skin = viewedSkin();
  if (ctrl && key === "c") {
    if (!picked || String(getSelection() ?? "")) return;   // (text is selected: the browser's own copy)
    event.preventDefault();
    ui.skinClipboard = { guid: skin.guid, id: picked.id, name: picked.name };
    return toast(`Copied ${picked.name}. Ctrl+V pastes it.`);
  }
  if (ctrl && key === "v") {
    const clip = ui.skinClipboard;
    if (!clip) return;
    event.preventDefault();
    if (clip.guid !== skin.guid) return toast("That model was copied in another skin. Pasting works inside one skin for now: import it here instead.");
    return saveSkinScene(skin.guid).then(() => call("POST", `/skins/${skin.guid}/attachments/${clip.id}/duplicate`))
      .then((v) => { ui.skins = v; delete ui.skinScene[skin.guid]; ui.skinPicked = v.made; render(); toast("Pasted. Move it where it goes."); }).catch((err) => toast(err.message));
  }
  if (ctrl && key === "d") { if (!picked) return; event.preventDefault(); return document.querySelector('[data-action="scene-duplicate"]')?.click(); }
  if (ctrl) return;
  if (event.key === "Delete") { if (!picked) return; event.preventDefault(); return document.querySelector('[data-action="scene-delete"]')?.click(); }
  if (t.matches?.("[data-skin-view]") || t.dataset?.sceneRename !== undefined) return;   // (the view has these keys itself)
  const tool = { q: "look", w: "move", e: "rotate", r: "scale" }[key];
  if (tool) { event.preventDefault(); return document.querySelector(`[data-action="scene-tool"][data-tool="${tool}"]`)?.click(); }
  if (key === "f" && picked) { event.preventDefault(); skinView.centre = [...picked.position]; drawSkinView(); }
});


// ---- Badges: custom cheer badges (src/badges.js). Each has a name, a square picture and a number of its own; players
// who may wear one see it in "Choose Your Profile Badge", and it shows on their name tag and profile for everyone with
// the Blueprint patch. ----
function badgesPage() {
  const v = ui.badges;
  const head = `
    <header class="band">
      ${markPattern}
      ${bandArt}
      <h1>Custom Badges</h1>
      <p class="lede">Cheer badges of your own, beside Rec Room's (General, Helpful, Sportsmanship, Great Host, Creative, Developer). A player who may wear one finds it in Choose Your Profile Badge; once pinned it shows on their name tag and profile for everyone with the Blueprint patch.</p>
    </header>`;
  if (!v) return head + '<section class="section"><p class="hint">Loading...</p></section>';
  const roleChecks = (chosen, attr) => v.roles.map((r) => `<label class="check"><input type="checkbox" ${attr}="${esc(r)}"${chosen.includes(r) ? " checked" : ""}> ${esc(r)}s</label>`).join("");
  const bases = `
    <section class="section">
      <div class="section-head"><div><h2>Rec Room's badges</h2><p>The game's own six, to start from: download one, paint over it, and upload it as a new badge.</p></div></div>
      <div class="skin-slots">
        ${v.bases.map((n) => `
        <div class="skin-slot">
          <div class="skin-thumb"><img src="api/badges/bases/${encodeURIComponent(n)}" alt="${esc(n)} badge" loading="lazy"></div>
          <strong>${esc(n.replace(/([a-z])([A-Z])/g, "$1 $2"))}</strong>
          <a class="btn btn-quiet" href="api/badges/bases/${encodeURIComponent(n)}" download="${esc(n)}.png">Download</a>
        </div>`).join("")}
      </div>
    </section>`;
  const make = `
    <form class="section" data-form="badge-new" novalidate>
      <div class="section-head"><div><h2>New badge</h2><p>It gets its own number. Any picture: it's cropped to a square and made at most 512 pixels.</p></div></div>
      <div class="field"><label for="badge-new-name">Name</label><input class="input" id="badge-new-name" name="name" maxlength="40" placeholder="Beta tester" autocomplete="off"></div>
      <div class="field"><label>Who can wear it</label>
        <div class="skin-head">
          <label class="check"><input type="checkbox" name="everyone"> Everyone</label>
          ${roleChecks([], "data-badge-new-role")}
        </div>
        <div class="skin-head"><input class="input" name="players" placeholder="Specific players: @lunar, @coach" autocomplete="off"></div>
        <p class="hint">Specific players get it whatever else is ticked. Nothing ticked and no players: only the players you give it to later, on its card.</p></div>
      <div class="field"><label class="check"><input type="checkbox" name="colored" checked> Keep its own colours</label>
        <p class="hint">On: shown exactly as painted on name tags. Off: name tags tint it like Rec Room's own badges (the Rec Room Plus and party colours), for badges painted in the game's style.</p></div>
      <label class="btn btn-primary file-btn">Choose a picture and create<input type="file" accept="image/*" data-badge-file="new" hidden></label>
    </form>`;
  const cards = v.badges.map((b) => `
    <article class="section skin-card" data-badge-card="${b.category}">
      <div class="skin-head">
        <img class="pfp" src="../blueprint/badges/v1/${b.category}/image?v=${esc(b.version)}" alt="" width="56" height="56">
        <input class="input badge-name" data-badge="${b.category}" value="${esc(b.name)}" maxlength="40" aria-label="Badge name">
        <span class="chip">Number ${b.category}</span>
        <label class="btn btn-quiet file-btn">Change the picture<input type="file" accept="image/*" data-badge-file="${b.category}" hidden></label>
        <label class="check"><input type="checkbox" data-badge-colored="${b.category}"${b.colored ? " checked" : ""}> Keep its own colours</label>
        <button class="btn btn-quiet" type="button" data-badge-delete="${b.category}">Delete</button>
      </div>
      <div class="field"><label>Who can wear it</label>
        <div class="skin-head">
          <label class="check"><input type="checkbox" data-badge-everyone="${b.category}"${b.everyone ? " checked" : ""}> Everyone</label>
          ${b.everyone ? "" : roleChecks(b.roles, `data-badge-card-role="${b.category}" data-role`)}
        </div></div>
      ${b.everyone ? "" : `
      <div class="field"><label for="badge-give-${b.category}">Also given to</label>
        <div class="skin-head">
          ${b.granted.length ? b.granted.map((a) => `<span class="chip">@${esc(a.username)} <button class="link" type="button" data-badge-take="${b.category}" data-user="${a.id}" aria-label="Take it from @${esc(a.username)}">remove</button></span>`).join(" ") : '<span class="hint">Nobody one by one.</span>'}
        </div>
        <div class="skin-head">
          <input class="input" id="badge-give-${b.category}" placeholder="@username" data-badge-give-name="${b.category}" autocomplete="off">
          <button class="btn" type="button" data-badge-give="${b.category}">Give</button>
        </div></div>`}
    </article>`).join("");
  return head + bases + make + (cards || '<section class="section"><p class="hint">No badges yet.</p></section>');
}

// a picture made square (centre crop) and at most 512 pixels, as a PNG
function squarePng(file) {
  return createImageBitmap(file).then((bitmap) => {
    const side = Math.min(bitmap.width, bitmap.height), size = Math.min(side, 512);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    canvas.getContext("2d").drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  });
}

function badgeDone(promise, done) {
  ui.busy = true;
  return promise.then((v) => { ui.badges = v; render(); if (done) toast(done); }).catch((err) => toast(err.message)).finally(() => { ui.busy = false; });
}

document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset?.badgeFile && el.files?.[0]) {
    const which = el.dataset.badgeFile;
    if (which === "new") {
      const name = document.getElementById("badge-new-name")?.value.trim() ?? "";
      if (!name) { toast("Give the badge a name first."); el.value = ""; return; }
      const form = el.closest("form");
      const everyone = form?.everyone?.checked ? 1 : 0;
      const roles = [...(form?.querySelectorAll("[data-badge-new-role]:checked") ?? [])].map((x) => x.dataset.badgeNewRole).join(",");
      const colored = form?.colored?.checked === false ? 0 : 1;
      const players = (form?.players?.value ?? "").split(/[\s,]+/).map((x) => x.replace(/^@/, "").trim()).filter(Boolean);
      badgeDone(squarePng(el.files[0]).then((blob) => panelUpload(`api/badges?name=${encodeURIComponent(name)}&everyone=${everyone}&roles=${encodeURIComponent(roles)}&colored=${colored}`, blob))
        .then(async (v) => { for (const username of players) v = await call("POST", `/badges/${v.made}/grant`, { username, granted: true }); return v; }), "Badge made");
    } else badgeDone(squarePng(el.files[0]).then((blob) => panelUpload(`api/badges/${which}/picture`, blob)), "Picture changed");
    return;
  }
  if (el.dataset?.badgeCardRole) {
    const category = el.dataset.badgeCardRole;
    const roles = [...document.querySelectorAll(`[data-badge-card-role="${category}"]:checked`)].map((x) => x.dataset.role);
    badgeDone(call("PATCH", "/badges/" + category, { roles }), roles.length ? "Worn by " + roles.join(", ") + "s" : "Only the players it's given to");
    return;
  }
  if (el.dataset?.badgeColored) { badgeDone(call("PATCH", "/badges/" + el.dataset.badgeColored, { colored: el.checked }), el.checked ? "Keeps its own colours" : "Tinted like the game's badges"); return; }
  if (el.dataset?.badgeEveryone) badgeDone(call("PATCH", "/badges/" + el.dataset.badgeEveryone, { everyone: el.checked }), el.checked ? "Anyone can wear it" : "Only the players it's given to");
  if (el.classList?.contains("badge-name")) badgeDone(call("PATCH", "/badges/" + el.dataset.badge, { name: el.value }), "Renamed");
});

document.addEventListener("click", (event) => {
  const del = event.target.closest?.("[data-badge-delete]");
  if (del) {
    if (!confirm("Delete this badge? Anyone wearing it takes it off.")) return;
    badgeDone(call("DELETE", "/badges/" + del.dataset.badgeDelete), "Badge deleted");
    return;
  }
  const give = event.target.closest?.("[data-badge-give]");
  if (give) {
    const input = document.querySelector(`[data-badge-give-name="${give.dataset.badgeGive}"]`);
    const username = input?.value.trim();
    if (!username) { toast("Type a username first."); return; }
    badgeDone(call("POST", `/badges/${give.dataset.badgeGive}/grant`, { username, granted: true }), "Given to " + username);
    return;
  }
  const take = event.target.closest?.("[data-badge-take]");
  if (take) badgeDone(call("POST", `/badges/${take.dataset.badgeTake}/grant`, { accountId: Number(take.dataset.user), granted: false }), "Taken away");
});


// A skin's name as typed and not saved yet: the builder redraws after every texture, model or base change, and its name
// box used to be filled from the last saved name each time, so Save then saved the old name over the new one.
var skinNameDrafts = {};   // (var: the builder can draw before this line runs)
document.addEventListener("input", (event) => {
  const el = event.target;
  if (el.dataset?.skinName) skinNameDrafts[el.dataset.skinName] = el.value;
});
