# Blueprint server: working notes

Running notes for the "make everything work" push. Decisions, gotchas, what's left.

## Goal
Every RecNet call the 20230616 client makes gets a real answer. RecFlare (`Music\Blueprint\recflare\Recflare Server`,
MIT, djdevin) is the main reference and may be copied from; keep its license notice (static/RECFLARE-LICENSE.txt).
CannedNet 2023 (MIT, Lapis) and Deluxe are secondary references.

## How coverage is measured
`tools/coverage.mjs` fires every route RecFlare defines at the running server and lists the ones our
server logs as `[STUB]`, then filters to paths the 2023 client references in `stringliteral.json`.
- 2026-10-10: 159 unanswered routes referenced by the client.
- A replay that tries GET first hides POST-only routes. Read the `[STUB]` lines in the server log instead.

## Decision: port, don't run RecFlare
RecFlare can't run locally as-is (Wrangler + D1/KV/R2/Durable Object bindings; its README says local isn't
supported), and swapping to it would drop our panel, whitelist and Steam linking. D1 is SQLite, so its tables and
queries port straight into node:sqlite. Port feature by feature into src/recnet, with a test per feature.
- RecFlare sometimes defines a route twice: a stub in `api` and the real one in `econ`. The coverage script fires at
  RecFlare's service, so a few "missing" routes are ones we already answer elsewhere.

## Batches (in order)
1. Misc quick answers: voice/config, emoji whitelist, equipment/consumables getUnlocked, friend online status,
   charades words, kick/report sinks, playerwarnings, rooms verifyRole, platform notification categories,
   commerce reads, lists, deviceauthorization, matchmake club/event/invite.
2. Chat threads (DMs): /thread, /thread/withmembers, /thread/:id/message, party invite settings.
3. Images / photos: upload saved, v6 feeds, named, bulk, cheer, modify, delete, report.
4. Player events.
5. Clubs: create, get, delete, members, announcements, home club.
6. Inventions.
7. Custom avatar items.
8. Econ: room currencies, room keys, room consumables, wishlist, storefront buys, influencers.
9. Leaderboards, room comments, rooms delete / experience.

## Open problems
- Room bans aren't stored (rooms/:id/bans answers []). When they are, check them in /matchmake/invite too.
- The hub delivers a player's frames to their own sockets and to sockets subscribed to them (RecFlare does the
  same; the 2023 client never subscribes). If a client ever does, personal frames would leak to subscribers.
- PLAY as Coach went to a black screen and crashed after `config/v1/backtrace`. The Unity log was overwritten by a
  Rec Room Legacy session (they share LocalLow). `game\Play Blueprint.bat` now starts the game with
  `-logFile Player-Blueprint.log` so the next crash keeps its own log.

## Done
- 2026-10-11, panel and social round:
  - Self in People/Friends: `cachedlogin/forplatformids` (the game's Steam-friends lookup) returned every account on
    the caller's Steam ids, including the caller. It now skips the caller and any account sharing their Steam ids.
  - Built-in rooms were seeded (RecFlare's ImportRooms.json) with account 2 as co-owner of every one, so the first
    player could save over the Rec Center. Seed now keeps only the creator; a migration removes the seeded rows.
  - Room photos: static/room-images (RecFlare's img static, MIT). img serves uploads first, then these, with
    aliases (LaserTagCyberJunk, PaintballVR, Registration). A room with no load screen loads behind its picture.
  - Friend introductions (message 130) checked; blocks stop friend requests, messages and new chats both ways, and
    blocking ends a friendship.
  - Reports (PlayerReporting/v3/create, chatreport) are stored as cases (src/cases.js); panel Cases page closes them
    by warning (player_warnings + Coach message), kicking (staffKick), banning, or dismissing.
  - Bans carry ban_reason and banned_until (lifted on first read after expiry); the login refusal and
    moderationBlockDetails tell the player both. Panel: POST/DELETE /players/:id/ban.
  - Community board (src/board.js, setting communityBoard): panel Board page with photo/video uploads to
    data/images/board/; videos are served with ranges from img and cdn/video. Which URL the game fetches videos
    from is unconfirmed: watch the log for 404s after adding one.
  - Player stats on the panel (src/admin/stats.js, GET /players/:id/stats).
  - Test players: chat messages are real DMs; join you, accept your room invite, accept room role invites,
    introduce, report.
  - Tests: test/reports.test.js, test/board.test.js. 103 pass.
- 2026-10-11, player tools: per-player Rec Room Plus (hasPlus: CampusCard answers live, rn.plus claim),
  influencer / video partner (isInfluencer: token role), junior (isJunior: token role + rn.privilege
  BanVChat/BanRmChat, isJunior on the account), fakeSubscribers (subscriberCount + reputation). Password reset makes
  a one-time bp-xxxx-xxxx-xxxx password. IP bans (src/ipbans.js; account_ips, ip_bans): addresses recorded at each
  token issue, banned ones refused at /connect/token; uses the socket address, so behind a reverse proxy it would
  need the proxy's header trusted. Players tab search. Not done: store Plus prices, hardware bans (needs the patch
  to report hardware ids).
- Rooms parity with RecFlare: room bans (room_bans, room_ban_history; GET/POST/DELETE bans, bulk, history,
  isBanned both envelopes; banned players are kicked at once and refused by every matchmake path),
  subroom permissions (subroom_permissions; photon_access_token now RecFlare's table: only managers build by
  default, previously every visitor got delete-all), subroom move, exclude (staff), unityasset/baked bulk (none).
  transaction() now nests. Devlocker adds virtual consumable stacks of 999 (ids from 1.9e9, never consumed).
  Board: MOTD naming, first-frame thumbnails in the panel, YouTube import via yt-dlp (BLUEPRINT_YTDLP).
  Typed durations (src/duration.js) for maintenance (empty = now) and bans (empty/zero refused).
- Cheer badge: the server side matches RecFlare (stored, pushed as ReputationUpdate, read back). Suspected
  cause in game: a pinned cheer shows with the count of that cheer received, and nobody had cheered lunar.
  Panel now sets cheer counts; test players can cheer for real; each pin is logged ("[cheer] account N
  pinned cheer C"). Coach's dorm was room 1 (the dorm template): getOrCreateDorm now skips it.
  Board videos: no request for the video ever reached the server. Patch now hooks VideoPlayer.url
  (src/Video.cs in blueprint-patch): logs "[Video] <url>", sends rec.net and https-to-us over plain http.
  Test harness picks a free port (random ports collided now and then).
- Cheer badge, take 2: the picker offers badges past the five cheers (the developer's Rec Room logo); the
  server refused any category it didn't know without a log line. Any integer from -1 up is now stored.
- Maker Pen everywhere is a panel switch (makerPenEverywhere), no longer part of the Developer role.
- Password login: username in any case, with or without @.
- Chat filter (src/slurs.js): swearing and any Unicode pass; slurs are masked through leetspeak, symbols,
  spacing, repeats, invisible characters, look-alike letters and letter emoji. Long slurs anywhere in a word,
  short ones only whole. Used by sanitize/v1, isPure, Messages-app chat, bios, room descriptions; names and
  room names with one are refused. Word-list check: 149 of 370k English words flagged, nearly all obscure.
- data/config.json is written with blank Photon ids on first run; the log says what's missing.
- Stress tests (src/stress.js, panel page "Stress test"): a swarm of Stress_N players over loopback, every
  area, per-action latency/errors, req/s, memory, event-loop delay, hub sockets; cleans up after itself.
  Stress players don't count towards room visits and aren't logged (x-blueprint-stress, loopback only).
- Alpaca Shirt removed from the default unlocked items (the starting outfit uses the plain crew neck).
- Batch 1 (2026-10-10): src/recnet/moderation.js (instantKick, roomModKick, voteToKick, playerwarnings, verifyRole),
  match invites + /matchmake/invite/:id, emoji whitelist, charades, gifts/generate, friendOnlineStatus, voice config,
  commerce / platformnotifications / moderation services. Tests: test/moderation.test.js. 159 -> 134 missing.
  - Kicks go through sendToDorm() in match.js plus a ModerationKick (22) frame.
- Batch 2: src/recnet/chat.js (threads, DMs, party chat, read pointers, snooze/favorite, privacy, live push as
  ChatMessageReceived). Tests: test/chat.test.js. Shared test setup moved to test/harness.js. 134 -> 128.
- Batch 3: src/recnet/images.js (share camera uploads, photo lists with private-for-owner, tagged feed, room wall,
  slideshow, bulk, cheers, description/accessibility/delete, in-game profile pictures, reports, tagging setting).
  multipart() moved to common.js. New tables images, image_cheers, reports. Tests: test/images.test.js.
- Batch 4: src/recnet/events.js (create/edit/cancel, RSVPs, bulk invites into the inbox as type 81, browser,
  search by #tag and words, live/room/club lists, reports) + /matchmake/event/:id. Tables events, event_attendees,
  event_tags; messages.player_event_id. Tests: test/events.test.js.
- Batch 5: src/recnet/clubs.js (create/modify/delete, join modes, ranks, members, search, announcements, gallery,
  clubhouse, home club, creator subscriptions) + /matchmake/club/:id and a live most-active-clubhouses list.
  Tables clubs, club_members, club_announcements. Tests: test/clubs.test.js.
- Batch 6: src/recnet/inventions.js (save v6/v9 against the uploaded .inv with its SHA-256, publish, search incl.
  @creator, tags, cheers, lineage ownership, v1/v2 edits, unpublish, delete; grantInvention() for the store) and
  src/recnet/customitems.js (multipart create, private-to-maker, edit, search, bulk, delete, report). Both keep the
  whole client record as JSON plus indexed copies. multipart() gained fileNamed(). Tests: test/creations.test.js.
- Batch 7a: src/recnet/wallet.js (token balances with the startingTokens setting, default 10000; owned avatar items,
  equipment, custom items; consumables; gift boxes; saved outfits; wishlists; influencers via account data
  isInfluencer). Panel player editor has a Tokens field (PATCH tokens). test/harness.js has panelOwner().
  Tests: test/wallet.test.js.
  - The vote's reason is stored on the calling ballot, so the kicked player sees why (RecFlare sends the deciding
    ballot's reason, which is usually empty).
- moderationBlockDetails answers POST (the 2023 client POSTs it; a 404 there was "code: block").
- hile / referee answer POST; account/bulk answers POST.

## 7b store purchases — IN PROGRESS (2026-10-10, stopped for usage)
- `src/recnet/store.js` written and mounted on /svc/api and /svc/econ (before the extras):
  buyItem, items/bulkpurchase, POST items/purchaseInfos, ugcPurchasables/v1/items/bulk,
  avatar/v1/lockeditems/bulk (catalog built from the storefronts; an empty request still answers []),
  buyInvention v2 (GET) and v3 (POST). The lockeditems [] stubs were removed from extras.js.
- Imports checked against wallet/customitems/inventions exports. `npm test` 65/65, but there is NO store test yet.
- The live server has NOT been restarted with store.js. It still runs the 23:56 build.
- Left to do: write test/store.test.js (buyItem self + gift, price mismatch 409, insufficient balance,
  bulk partial success, custom item pays creator, invention purchase pays maker, query-drop roll);
  then restart live, re-run coverage, then 7c (room economy).
- The community.js GET items/purchaseInfos [] stub is still there; the client's real verb is unconfirmed.
- Test harness: random ports sometimes collide ("server did not start"); a re-run passes.
- Photon Chat app id (2026-10-10): setting one made login fail with LOGIN_CODE_DOLL (21), raised right after
  /player/connection-info. Cleared it again and login works. Check the id is a Photon *Chat* app (not Realtime/PUN)
  with custom auth off, before trying again.
- LOGIN_CODE_DOLL (2026-10-10) was NOT the chat id: tools/coverage.mjs ran as account 2 and POSTed {} to avatar/v2/set,
  blanking lunar's avatar. Now avatars without OutfitSelections are refused and treated as missing (re-rolled);
  coverage uses nonexistent account 999999999. The old avatar is not recoverable; DB backed up as data/*.bak-doll.
  Other account-2 data the replay may have written is unchecked. The chat id may be fine: retry it.
- PLAY black screen (2026-10-10): the last call before the hang was POST relationships/v1/bulkignoreplatformusers (unhandled). It now answers []. Not yet confirmed to be the cause.
- PLAY still hangs with bulkignore fixed. No record of PLAY ever reaching the dorm on this build.
  The last requests are avatar/v2, avatar/v4/items, quickPlay getandclear (matches RecFlare), config/v2,
  backtrace, defaultbaseavataritems. After that the game sends no requests and Player.log is silent until quit.
  No matchmake/goto call is ever made. The cdn/sigs/0e72ba09... 404 is a "File check failed" (RecFlare 404s it too).
  "Uploading Crash Report" lines are only that 404. Next: find what the PLAY flow awaits after
  defaultbaseavataritems (Ghidra: callers around the dorm load / Photon connect). Check whether Photon
  connects at all; the PingNetworkRegions wait took 5s.
- 2026-10-11: deleted coverage junk from the live DB (backup data/*.bak-junk): 6 chat threads, 8 empty saves on dorm template room 1, 7 blank messages, club 1. The chat list had failed as Malformed Response.
- 2026-10-11: PLAY BLACK SCREEN FIXED. Cause was the client patch, not the server: blueprint-patch src/Photon.cs set
  AppSettings.FixedRegion, so Photon skipped GetRegions and the region list the login flow awaits never arrived
  (no error, no request; PLAY never sent matchmake). Removed in blueprint-patch 5e821f0. Dorm loads.
  - Photon needs a PUN app for realtime (a Realtime-type app was in use before) and a Voice app; chat is optional.
  - There is no offline mode: with no app ids Photon rejects the join at 0%.
  - /voice/config must be { AccountId: '', ApiKey: '' }; {} fails as "Failed to download ToxMod configuration".
- 2026-10-11 (after first dorm load): progression.js (XP from game rewards, levels, level gifts, cheers,
  SetSelectedCheer stored); relationships answer PlayerID (capital D); buyItem refuses as NotEnoughCredit (no more
  negative balance on screen); profile edits push SelfAccountUpdate/AccountUpdate; room names match case-insensitively
  (the dorm door asks for "dormroom"); /rooms/base lists only rooms tagged base; room clone/create, name/description/
  image (Success/Value/ErrorId/Error envelope), tags, roles + invites, ownership transfer, subrooms, delete, room XP;
  lists.js (algorithmiclists rows). Tests: progression.test.js, rooms.test.js.
  - Open: private rooms from the watch (need a log of the attempt); externalfriendinvite/v1/getplatformreferrers
    (no known shape); room bans still not stored.
- 2026-10-11 (panel batch): gift boxes from the panel (catalog search; static/catalog.json built by
  tools/build-catalog.mjs from our storefronts + RecFlare's Watch_EnumValue_3/skins dumps); devlocker (account data
  devLocker: the whole catalog is served as owned, nothing written); Coach announcements land in every inbox too;
  scheduled maintenance (maintenance.js: ServerMaintenance 25 warnings, Logout 6 + sign-out at start, logins refused
  for non-staff until ended, survives restarts); Testing page (test players act on real players: friend, block, mute,
  message, gift, online). Co-owner invites arrive as message type 62 in the inbox. Relationship rows to yourself are
  deleted (migration) and never listed. Invention saves tidy a bad name instead of refusing (a holotar save got 400);
  refusals are logged. Cheer category accepted by name too, and an unknown one is logged.
- 2026-10-11: the panel can have several Owners (all equal; the last one can't be removed or demoted; you can't
  remove yourself); roles change from the Panel logins page. Only an owner changes Coach's Steam links. Migration
  links Fedora's Steam account (76561199824427545) to Coach and whitelists it. Panel gifts: item search is a dropdown,
  and the gift box type (gift context) is chosen; default 500 (store gift box), since context 0 can show
  "cannot display". Private rooms from the watch work.

## lunar's bug list (2026-10-11)
1. Events: creating says "An Error Occurred" but the event still appears. Joining is untested.
2. Broadcasting / broadcast volume: assume broken, check it.
3. "Photos in this room" (new and most cheered) is empty for photos taken in the room.
4. Room cheer/favorite: verify it works.
5. Going to a private RecCenter from inside RecCenter sends you to the dorm, with no error.
6. Weekly challenges: completing individual challenges must work.
7. Clothing: every item must be in the catalog and searchable with the dev locker (the Bishop set is missing).
8. Community board videos: does the patch need to handle them?
9. Panel: switch a photo between private and public (from the photos list and the player profile).
10. Panel: create test cases (they can't be made in game).
11. Scheduled maintenance sometimes sends only a coach message instead of running the maintenance event.
12. Stress test: show a rating (stars, percent, good/bad/shitty).
Minecraft (decided 2026-10-12): the Minecraft server is hosted alongside the Rec Room server (same machine, started together).
Future (modding stage): launcher (VR/screen), redo the skin, dev cheats in the watch, custom watch themes and a fully customizable watch, the Minecraft stuff, custom item skins, custom consumables, clothing recolors, maybe Rec Room Studio.
Done 2026-10-11 (bug list):
- 1 events: PlayerEvent.Tags as {Tag,Type} (build > 20230414). Also similar rooms answers a page, referral progress is an object, objectives cleargroup is an object.
- 2 broadcasting: POST playerevents/v1/broadcast added; the body field names are guessed, untested in game.
- 3 room photos: the feed was fine, the photos were private.
- 4 room cheers: rooms/cheeredby/me added, with tests.
- 5 private instance: send the room's own instance type plus isPrivate (type 1 = invalid -> dorm).
- 6 challenges: the server path is tested. In game, untested until a challenge is completed.
- 7 clothing: static/wardrobe.json from the game's AvatarItemWardrobeRuntimeConfig (tools/build-wardrobe.py) merged into the catalog. Bishop is in. ~1880 unnamed wardrobe ids (materials?) are skipped.
- 8 board videos: patch-side, still open (the VideoPlayer hook never installs).
- 9 panel photo public/private (BlueNet + profile). 10 panel test cases (Cases page).
- 11 maintenance: the game only shows its notice at 1-60 min. "Now" sent 0, which showed nothing. Now clamped, plus a 60-min reminder.
- 12 stress rating (score %, stars, good/okay/bad/shitty).
- subscriptions: unsubscribe (DELETE subscription/{id}, subscription/v1/cancel) and top/creators/today.

## Planned (not started, lunar said "not rn", 2026-10-11): panel room importer
- Panel section to import rooms as playable rooms from uploaded zips or .room files (a room's saves, datablobs,
  thumbnail and json, plus only the asset bundles it uses).
- Also import from archival sites by room link, e.g. archive.splootybean.com (Rooms/, ParsedData/, Inventions/).
  One room at a time, picked by lunar. Fetch only that room's files and only the asset bundles its BakedUnityAsset
  json lists. No bulk crawling: the archive's NOTICE.txt asks crawlers to go easy (no rate limit) and asks AI
  scrapers to stop.
- Credit imported rooms ("from the Splootybean archive"); the owner says credit is optional but appreciated.
- Before building: look at one room folder's layout, ideally one lunar downloads or names.
- 2026-10-11 wrap-up: instance browser rows are {RoomInstanceId, RoomId, SubRoomId, IsFull, CreatedAt, PlayerIds}
  (from the game's own formatter; a missing PlayerIds list fails the whole answer). Bug report attachments
  (/svc/bugreporting/ado/file) take the report id under any id-like field or query, or else go on the player's
  latest report from the last hour; the body may be multipart, raw or text. In game, the private rooms fix
  and test case management are confirmed working. Next session: VPS move (copy data/ by hand), then the
  room importer (see Planned).

## 2026-10-12: lunar's bug list, round 2
- Gifts/purchases/kicks reaching everyone: the game calls SubscribeToPlayers for its friends, and notifyPlayers
  delivered to subscribers too. Every friend got your gift boxes, consumables, DMs, room updates and ModerationKick
  frames (a friend being kicked kicked everyone following them: the likely "kicked out of nowhere"). Now every
  notification goes only to the player it's for. The "10k − 3k = 2k" was the same leak: balance frames set an
  absolute total, so a friend's balance overwrote yours on screen.
- Store: Plus players' games post the discounted price (409 "An error occurred" before; RecFlare's band ported);
  gifts the receiver owns (or has via dev locker) are refused as AlreadyOwned, in the panel too; refused buys push
  the real balance; negative balances clamped (migration 29). Main store is the real store from RecFlare's 2025
  dump, limited to items 20230616 is known to have (tools/build-store.mjs, static/client-items.json). A panel-edited
  sf3 in data/storefronts still wins: Reset it on the Store page to get the new one.
- Subscriptions: fakeSubscribers is now extra on top of real ones (subscribing to Coach looked like it did nothing);
  SubscribedCount is real.
- Presence: a game whose hub connection closes and doesn't come back in 20s is shown gone (room remembered, so a
  live game's heartbeat puts it back instead of sending it to the dorm).
- Levels: level frames go to every connected game. Untested in game whether the client applies another player's.
- Passwords: a typed wrong password at the Steam login is refused (it was ignored); panel reset/change signs the
  account out everywhere; reset passwords last 24h; 5 wrong in 15 min locks password logins 15 min; password logins
  audited with IP and whether the Steam account is linked.
- Accounts: create_account keeps the posted username (fields tried: username/Username/userName/displayName...; a
  refusal is logged with what the game sent, so check the log after the next new account). @name change sets the
  display name too.
- Rooms: single save / no_unity_assets shapes as RecFlare (restore screen); co-owners edit name/description/image;
  refusals answer the envelope and are logged; saves log whether they went live or were only staged (a staged save
  isn't what the room loads, which looks like a lost build: make it live from the panel's room page). A second game
  logging in to an account already playing (shared Coach) is logged.
- Vote kick: needs 2+ yes votes and a majority of the room minus the accused; owners/moderators/staff can't be voted.
- Room economy: getAllBalances and roomConsumable/room/:id/me answer real data (RecFlare stubs both).
- Panel: own confirm dialog (the browser's "don't show again" made every confirm() answer no); typed text survives
  refreshes; profile pictures in the squares; room management page; finer permissions with Admin (all but
  maintenance/stress/settings/logins) and new Community Team; black avatar switch (colour ids are a Server-page
  setting, since the game's colours carry no names: check in game and change if it isn't black); hide avatar served
  the colour lists instead of an avatar (fixed); audit log much deeper (economy/moderation/room kinds, old→new
  values, panel login + IP, search, player filter, details, paging).
- Not server-side: quests have no music (nothing in the configs we serve controls it; look at the patch).
- Custom shirts on sale errored for buyers. Every custom item was served with PurchaseInfo null (as RecFlare does),
  though the store search asks for it; now published items carry it. Plus price band for custom items too; a
  custom-only bag needs no StorefrontType. Untested in game: if it still fails, the server log has a "[store]" line
  saying why and what the game sent.

## 2026-10-12: RecCraft (Minecraft) in Blueprint, multiplayer
lunar's rules: Minecraft's code runs INSIDE Rec Room (embedded JVM, as RecCraft did in LegacyPatch); only the
world/server moves out of his game and runs alongside the Blueprint server. Everything must sync. Other players
see your Steve, your builds and your nametag (your Rec Room @username) even while they are normal Rec Room
players. People without Minecraft can't play as Steve but still see it all. MC chat <-> Rec Room chat, slurs
become [REDACTED] the same way. Watch settings tab for Minecraft waits until the game's UI is reverse engineered.
- Source of truth for our old code: Documents\steveworks\reccraft (rr\*.cs, native\rcjvm.c) and the Java in
  Documents\steveworks\mcp-reborn-1.20\src\main\java\dev\lunar\reccraft (+ hooks in net\minecraft, marked "RecCraft").
  That src tree is NOT in git: back up before editing (reccraft\mcp-src-backup-*).
- Done: patch\craft = BlueprintCraft plugin (guid blueprint.craft), our rr\*.cs moved in, compiles against
  Blueprint's interop. Paths come from BepInEx\config\blueprint.craft.cfg (src\Paths.cs). Theme.cs (the Minecraft UI
  theme lunar had removed) was left out. NOT deployed or run in game yet.
- Plan: (A) Java: per-player state (Ctx) so the one Minecraft server hosts many Steves + viewers, and Link (localhost
  TCP) so the Blueprint server can drive it. (B) server\src\minecraft.js: starts Minecraft with the server, relays
  games <-> Link over a websocket with the game token (names = @usernames), filters chat. (C) plugin: Jvm calls go to
  the server when connected; draw other Steves + nametags; viewer mode without Minecraft. (D) chat both ways.
- No Mojang code or textures get shipped to people who don't own Minecraft: viewers draw from what the server
  sends (and their own jar if they have one).
- STATUS 2026-10-12 (end of session). Built and checked with the real Minecraft, NOT yet run in the game:
  - Java (mcp-reborn-1.20 src, dev.lunar.reccraft): Ctx.java (per-game state; Bridge.enter() swaps the old statics),
    Link.java (localhost TCP, little-endian frames; calls run from Bridge.tick, never as server tasks: a task that
    does submit().join() waits on itself). Bridge.attach is called every loop of the server, so it returns early.
    Steves keep their inventory in <world>/reccraft-players/<uuid>.dat. Minecraft stops itself 2 min after the
    Blueprint server goes away; a restarted server picks a running Minecraft back up (data/minecraft/link.key).
    Rebuild: gradlew classes (JAVA_HOME = jdk-21). RRL's RecCraft uses the same classes: solo mode is unchanged.
  - Server: src/minecraft.js (starts Minecraft from data/config.json "minecraft", world in data/minecraft, relays
    /svc/minecraft/hub). Names come from the token. Watchers (no "Owns Minecraft" switch, not Developer) can't
    spawn/build/use Steve commands. chat + Rec Room lines go through censorSlurs. Room key + shared floor height in
    data/minecraft/rooms.json (op ROOM). test/minecraft.test.js (stand-in Link); tools/mc-check.mjs = the real thing,
    19 checks, all pass. npm test 164/165 (youtube.test.js EPERM as before).
  - Plugin patch\craft (BlueprintCraft.dll, deployed to game\BepInEx\plugins\BlueprintCraft with rcjvm.dll):
    Net.cs (websocket, token read off the game's own requests, section cache kept current by "B" events, poses lerped
    between ticks), Others.cs (other Steves + @name tags, for Steves and Rec Room players alike), Flat.cs (no jar:
    blocks in the texture's overall colour from the server; no Mojang textures are sent). World calls go to the
    server when it has Minecraft; "model"/"itemmodel"/block names/Steve's mesh are answered by the JVM in the game
    when it is up. A friend with their own Minecraft 1.20.1 plays as Steve with no Minecraft code on their PC.
    Kill switch: BepInEx\config\reccraft.disabled.
  - Live server: config has minecraft enabled; it starts with the next server start (not restarted by me: the
    launcher owns the tunnel).
- NOT DONE: Rec Room chat <-> Minecraft chat inside the game (server side is ready: op SAY in, "C <name> text" events
  out; the plugin doesn't touch Rec Room's chat UI yet). Hiding your Rec Room avatar from the others while you are
  Steve. Mobs for watchers without Minecraft (no textures). Movement is simulated on the server (friends will feel
  their ping; prediction with the in-game JVM is the fix). Entities arrive at 20 Hz without smoothing. Boss bars are
  shared by all Steves. Barriers are never cleared on a shared world. The Minecraft watch tab (waits for the UI RE).
- Sounds: Bridge "pcm" decodes into C:/Users/lunar/Documents/steveworks/reccraft/pcm (fixed path in the Java) from the
  path the game sends. Works on lunar's PC (plugin reads that folder when it exists). Friends get NO Minecraft sounds
  until decoding happens on their own PC (needs an ogg decoder in the plugin, e.g. NVorbis).

## 2026-10-12 (later): one-file patch, launcher, first in-game run of RecCraft
- RecCraft is INSIDE BlueprintPatch.dll now (lunar: one file for friends). patch\src\craft\*.cs, started by
  RecCraft.Craft.Install from Plugin.Load; rcjvm.dll is an embedded resource unpacked to %TEMP%\reccraft.
  patch\craft and the BlueprintCraft plugin are gone; settings are the [Minecraft] section of blueprint.patch.cfg.
  A loaded plugin DLL can't be overwritten but CAN be renamed aside while the game runs.
- First in-game run (lunar, Blueprint game): the port works (JVM boots, self-test PASS, Steve, building). It ran in
  its OWN world: the game never connected to the server's Minecraft, and nothing was logged about why. Fixed blind:
  the token is now read with HTTPRequest.GetFirstHeaderValue and from AddHeader/SetHeader hooks, and Net.cs logs
  "the Blueprint server is at ...", "signed in", "can't connect ...: why", "not connected yet: ...". READ THOSE LINES
  in Player-Blueprint.log first next time. The websocket code itself is proven outside the game (scratch wstest).
  An unauthenticated websocket through the workers.dev address answers 502, not 401: that's normal, not a fault.
- Steve dead on arrival in a new room: he was left in the last room's area when you switched to your Rec Room
  body, that room's barrier floor is cleared on leaving, he fell into the void. Now a room change while switched
  off (stage 5) goes back to stage 0 (line up + scan first), and Bridge.spawnSteve revives a dead Steve.
- F3+F4 cycles creative > survival > spectator (through /gamemode, so chat says which).
- Entities are only re-meshed when a tick arrives on a shared world (20/s instead of every frame). lunar says
  Minecraft is laggy: not profiled yet, ask where (frame rate vs input delay) and measure before changing more.
- Builds belong to a room INSTANCE (minecraft.js worldKey): the room's own key goes to the first live instance and
  keeps its builds; a second live copy of the same room gets "roomId:sub#2". Same instance = same builds + Steves.
- Launcher: server\src\launcher.js (feed: /launcher/manifest, /launcher/file/<sha256>, /launcher/download), panel
  page Launcher (permission "launcher": Owner/CoOwner only), test\launcher.test.js, tools\launcher-check.mjs (real
  exe, 9 checks pass). The app is launcher\blueprint-launcher (lunar's repo): WPF on .NET Framework 4.8 so it is
  one 126 KB exe with nothing to install; --sync and --shot are for checking it without clicking. It gets Rec Room
  from Steam with the player's own account (DepotDownloader, QR or username), BepInEx from its release page, and
  our files from the feed; it replaces itself when the panel has a newer launcher. NOT tried: the Steam download
  step and the real BepInEx download (links checked to exist only).
- The live server must be restarted (with the bat) for: the launcher feed + page, instance-scoped builds, and the
  rebuilt Minecraft classes.
- 2026-10-12 evening, second in-game run: the log said "the Blueprint server is at wss://..." then "haven't seen the
  game's sign-in token": this build never shows its Authorization header to HTTPManager.SendRequest, AddHeader or
  SetHeader hooks. So the plugin now signs in with the id of the game's own hub connection, which it reads off the
  hub URL (wss://.../svc/notify/hub/v1?&id=<id>, seen in SendRequest/SendRequestImpl): /svc/minecraft/hub?hub=<id>,
  and the server (notify.js hubAccount) takes it only while that hub socket is open. NEEDS the restarted server.
- Steve not following your Rec Room body after switching back: ViewCam() returned our own first-person hand camera
  (highest depth, left where Steve was). ViewCam now returns Rec Room's camera when you're yourself and never the
  hand camera; SpawnAsSteve reads s_rrCam.
- Others.cs hides a player's Rec Room avatar for everyone else while they are Steve (Player.IHHGPICHFAO = account id).
  Untested in game.
- Launcher: an installed game is no longer changed on start; the big button says "Update" when the folder differs
  from what the panel published, and Play after. lunar's flow: upload BlueprintPatch.dll on the panel's Launcher page
  (or "Publish this PC's build"), friends press Update.
- ops.json / usercache.json / whitelist.json / banned-*.json in the game folder come from the Minecraft inside the
  game (relative paths = the process's folder). Harmless; the shared world's are in server\data\minecraft.
- 2026-10-12 night, FIRST SHARED SESSION (lunar + JDGS11): it connects (hub-id sign-in works), friend saw lunar's Steve
  and @lunar tag. Then: "blocks don't work, server unbelievably slow, mobs frozen". Causes and fixes:
  - Each TICK carried the whole entity frame (a pig is ~5 KB, villagers more) 20x a second to every game through the
    tunnel; Node dropped whole TICKs once 4 MB was queued, and the block-change events rode in those TICKs, so
    blocks never showed. Now three messages: TICK (poses, small, droppable), FRAME 104 (entities; only when changed,
    rationed to ~150 KB/s per game by size: every 2..10 ticks; droppable), EVENTS 105 (never dropped).
    OLD PATCH DLLs DON'T UNDERSTAND THIS: everyone needs the new BlueprintPatch.dll.
  - Mobs froze when nobody was Steve: Minecraft only ticks entities near a player. A watching game now holds a
    POST_TELEPORT region ticket around its view, renewed every tick (Link.tick).
  - lunar's own game went out through workers.dev and back: the plugin now tries wss://localhost:2306 first (only
    the real server accepts its hub id) and the server marks such a game "fast" (no rationing).
  - Spawn egg clicked at nothing put the mob at 0,-1000,0 (the miss marker went to useItemOn): "use" now skips the
    block part when y <= -1000.
  - Villagers bare: VillagerProfessionLayer.getHatData NPE'd on the null resource manager; patched in the MCP source
    (backup in reccraft\mcp-src-backup-20261012). Friend saw allays but no villagers: NOT explained yet, recheck.
  - Rec Room name tag still showed over a hidden avatar: Others.cs hides Player.AACGJOFLABJ (get_PlayerNameTag) too.
  - JDGS11 couldn't be Steve: his account has no "Owns Minecraft" switch on (log: "connected (watching)").
- Still slow by design: Steve's own movement is simulated on the server (ping + up to a tick each way). The real fix
  is predicting it in the game with the JVM that is already there. Link calls wait for the next tick (<= 50 ms).
  - "Friend saw allays but not villagers / mobs take forever to pop up": Rend.frame's level-of-detail throttle
    (lastDrawn) was keyed by entity only. It answers "same mesh as last time" for a mob drawn recently, and with two
    games in a room the second was told that about mobs it had never been sent. Now keyed by game + entity.
    tools\mc-check.mjs covers it (the watcher must be sent the pig while a Steve is in the room): 27 checks pass.
- Frame rate (lunar: "frame lag is kind of an issue"), 2026-10-12 late:
  - On a shared world the game no longer runs a Minecraft SERVER in its own process. It waits up to 6 s for the
    shared world; if it is there, the JVM is started with dev.lunar.reccraft.Lookup (Bootstrap only: models, item
    models, block names, Steve's mesh; proven standalone: java @lookup.args --selftest) instead of
    net.minecraft.server.Main. No shared world after 6 s: the full in-process server as before.
  - "[RecCraft] cost per frame, avg/worst ms over N frames: world .., entities .., other Steves .., lights ..,
    sounds+particles .., Steve .., gui .., ALL .." is logged every 10 s (RrHooks.cs CostReport). READ IT before
    optimising anything else: nothing in the C# has been profiled yet, this is the first measurement.
- Options > Max Framerate (Ui.cs FpsTick): 10..250 fps or Unlimited, saved as maxFps in BepInEx\Blueprint\craft\options.txt. Sets Application.targetFrameRate with vsync off, restores Rec Room's own values on Unlimited. Untested in game.
- Rec Room enemy spawn eggs without being master: RrSpawnEggItem now tells every game in the user's room
  (Bridge.pushRoom, by Ctx.group); Ents.cs SpawnRrEnemy only hatches in the game that is the room's master
  (Helpers.cs IsRoomMaster: Player.KAHKBOBKOHE = get_PhotonPlayer, .JFPICALLGCC = IsMasterClient). The master needs
  the patch and a connection to the shared world. Explosions hurt Rec Room enemies from the master's game only (was
  once per game in the room). STILL per game, so possibly multiplied: Rec Room bullets/melee hurting Minecraft mobs
  (Ents.cs scans every bullet in the room, not just yours).
- TNT is one world's TNT: tools\mc-check.mjs now checks the watcher gets the explosion + destroyed blocks, and the egg
  announcement (29 checks, all pass). It uses its own free Minecraft port (BLUEPRINT_MC_GAME_PORT) so it can run
  while the real server's Minecraft is up. Rebuilding the Java while the real one runs: restart it after.
- FIRST REAL FRAME MEASUREMENT (lunar's log, 2026-10-12 ~18:20): ALL ~20 ms/frame, of which "gui" 15-19 ms, "Steve"
  ~2 ms with 80-650 ms spikes, entities ~0.5 ms with 20-100 ms spikes, world ~0.1. The GUI cost was Upload():
  Texture2D.SetPixels32(managed Color32[]) makes Il2CppInterop copy the array into the game one element at a time (a
  call per pixel, two full-screen layers). Now LoadRawTextureData with a pinned pointer (one copy). RULE: never hand
  a big managed array to an interop method, and never index an Il2Cpp array in a loop; use the pointer APIs.
  The log line now ends "; gui redraws N" (per 10 s). Not yet looked at: what in SteveTick spikes (blocking server
  questions on the main thread: spawn, room, block names) and why the GUI redraws so often.
- Click delay on a shared world: the game thread sent each command and waited for its answer, then asked for the
  inventory and waited again. Now only respawn/recipes/advancements/map/wipe wait; everything else is sent and
  forgotten (NetRpcAsync) and the inventory is asked for without waiting. Server: Link calls run as server tasks
  between ticks (Link.inCall + a 2-line MinecraftServer.scheduleExecutables patch) instead of once per tick.
  Still inherent: Steve's swing/movement is what the server sends back (ping + a tick). Prediction not built.
- Lookup mode forgot the grass/foliage colour maps (Bridge.attach did them): grass tops were black. Fixed in Lookup.
- Crouch: poses were blended across the crouch change; now a tick where [18] flips is taken as is.
- Corner picture (PiP live view): camera offset is taken between upright heads (yaw only), so looking down no
  longer swings it onto Steve's legs.
- F3+F4 is Minecraft's switcher now (Gui.cs GameModeSwitcherTick/DrawGameModeSwitcher: hold F3, tap F4, release F3;
  creative, survival, adventure, spectator; gamemode_switcher.png from the player's jar).
- lunar 18:25: "froze because the server froze in the rec center, blocks nowhere to be seen, so buggy". That session
  ran the build BEFORE the GUI/async fixes. What the game log shows: 18:21:56 "room changed" -> 18:21:59 "room
  'reccenter'": RoomAnchor waited the full 3 s on the main thread for the room question (the freeze), got nothing,
  and fell back to the scene name = an area no other player uses. WHY the server didn't answer is NOT known (no
  server log existed). Changes:
  - The room question never blocks: World.cs RoomKeyTick asks without waiting, again every second (30 tries) until
    the server names the room, then re-anchors there; Steve isn't spawned until then (RoomKnown, 10 s cap). The
    floor proposal is async too (FloorArrived). NetSpawn waits 1.5 s at most (was 5).
  - Server now writes everything to data\server.log (5 MB, .old kept), times requests over 250 ms, logs "[SLOW] the
    server was stuck for N ms" when its event loop stalls, and survives uncaught errors (logged as [ERROR]) instead
    of dying. minecraft.js handlers are wrapped. NEXT TIME "the server froze": read data\server.log first.
  - Every use/rclick/destroy answer is logged in the game log again (async path): "-> PASS" with a block in hand
    means the server saw an empty hand or a miss; "-> CONSUME" means it placed.
  - Open: "conflict between Rec Room functions and Minecraft ones" (lunar didn't say which; Rec Room's screen-mode
    HUD and key hints are still drawn while Steve). Blocks not showing in the Rec Center is unconfirmed after
    these fixes.

## RecCraft: PARKED by lunar 2026-10-12 evening ("lets put this off for now and work on other shit")
Open when he comes back to it (reported by him, not investigated):
- Jack can't see the items lunar holds as Steve. Expected: the server sends each other Steve's main/off-hand item
  ids and armour (TICK "others"), but Others.cs only draws the body and the name tag. Never built.
- A friend still can't become Steve with F4. Check, in order: his game log line "can't play as Steve: ..." (says
  whether it's no Minecraft 1.20.1 jar on his PC or the server not allowing the account), the "Owns Minecraft"
  switch on his player page, and "connected (watching)" in data\minecraft\logs\latest.log.
- Allays showed up in the Rec Center when the friend joined that weren't there for lunar alone. Not looked at
  (per-game entity snapshot / frame rationing / the watcher's chunk ticket are the places to start).
- Still unconfirmed in game after the last fixes: blocks showing in the Rec Center, the 3 s freeze on room change,
  frame rate with the GUI fix, the F3+F4 switcher, black grass, the corner camera. Rec Room vs Minecraft key
  conflicts: lunar hasn't said which.

## 2026-10-12: the modding mission started (lunar: reverse engineer everything, mod anything, all synced)
- Read `Blueprint\kb\README.md` FIRST: the mission, the index (`kb\rr.db`, query with `python tools/kb/rr.py`), the
  method, the order of work. First system map: `kb\systems\equipment-skins.md` (EquipmentSkin / ToolSkinMapper:
  the game already supports mesh, material and attachment skins; open questions listed there).
- Not done: bulk export of decompiled code for all classes (stopped by a safety check in October; told lunar).
- Next: asset index (prefabs/meshes/materials/textures via UnityPy) into rr.db; decompile the skin guid lookup.
- Custom equipment skins v1 built end to end (see `kb\systems\equipment-skins.md`, section BUILT): server
  `src/skins.js` + migration 30 (additive: CREATE TABLE custom_skins; applies at the next server start), panel Skins
  page, patch `src/Skins.cs` (deployed). Untested in game. Tools: `tools/kb/dump_class.py` (reads any scripted
  asset's data), `tools/kb/export_skin_templates.py`, `tools/ghidra-scripts/DecompileSet.java` (a class at a time
  into `kb\decomp`). Python dependency added: TypeTreeGeneratorAPI (pip; field layouts from the dummy DLLs).
- `test/creations.test.js` failed once in a full run and passes alone (the usual start-up clash under load).
- Clothing mapped (kb\systems\avatar-items.md): an item id is `prefabGuid,combinationGuid` and the combination guid is
  three comma-joined guids pointing at an AvatarItemMaterial asset (one Material). All 1,933 looks exported to
  kb\data\AvatarItemMaterial.json. The load path is read; the hook for custom looks is planned there, not built.
- Order for the next session: (1) lunar tries a custom skin in game and reports the "[Skins]" log lines; (2) custom
  clothing looks per the plan in avatar-items.md; (3) asset replacement (login song); (4) RRUI / the watch;
  (5) gift boxes. The Minecraft items stay parked.
- Login song: the game's track is "RecRoomTheme2"; Music.cs now knows the name and mutes it from the first frame
  (kb\systems\asset-replacement.md). Deployed, untested in game.
- RRUI / the watch mapped: kb\systems\rrui.md (browser + routes + pages; all 351 pages in 30 route groups listed;
  `tools/kb/prefab.py` prints any prefab's tree). Asset replacement notes: kb\systems\asset-replacement.md.
  kb\README.md has a status table. Next decompiles: RRUI Router (to add a page), the clothing loader's JEHHDBBMLMF.
- Gift boxes mapped: kb\systems\gift-boxes.md (GiftPackageVariantMap: the gift's context number picks the box variant, material and label; 25 variants listed).
- Custom clothing looks v1 (2026-10-12): `src/looks.js` + migration 31 (`custom_looks`), feed `/blueprint/looks/v1`, panel Clothing page
  (recolour builder + custom clothing builder; permission `skins`), patch `src/Looks.cs`. `static/look-bases.json` and
  `data/look-templates` come from `tools/kb/export_look_bases.py [--textures]`. Test: `test/looks.test.js`. Not seen in game yet.
  lunar's asks (2026-10-12): swatches fully custom (any colours); recolours keep the item's material + normal map;
  next the SKIN builder gets model import + texture editing.
- Skin builder v2 (2026-10-12): model import (OBJ per tool part, rig transfer for animated parts), 3D preview and a texture
  editor on the Skins page; texture editor also on Clothing. Server `src/skins.js` (models/rigs, `static/skin-tools.json`),
  patch `src/ObjModel.cs` + `Skins.cs`. `tools/kb/export_skin_bases.py` must have been run on the server's PC for the
  game's models, rigs and the 3D preview (data/skin-templates/meshes). `test/skins.test.js` covers upload; its rig half
  only runs where that export exists in the test's data folder (it doesn't in CI-style runs): checked by hand in the browser.
- Live server still needs a restart by lunar for migrations 30 + 31 and all of the above.
- Custom gift box types (2026-10-12): `src/giftboxes.js` + migration 32, feed `/blueprint/giftboxes/v1`, panel Gift boxes page, patch
  `src/GiftBoxes.cs`; gift forms pick them under "Gift box". Test: `test/giftboxes.test.js`. Not seen in game yet.
- What lunar has to do before any of today's work shows in game: restart the server (migrations 30-32), start the game with the
  deployed patch, then try: a custom skin (with a model), a recolour, a custom look, a gift in a Blueprint box; send the `[Skins]`,
  `[Looks]`, `[GiftBoxes]` lines from BepInEx/LogOutput.log.
- 2026-10-12, after lunar's first in-game try: custom skin hooks confirmed working (Bucket built). His pens looked default because
  their base (SUPER PUMA) isn't in the 2023 build; 12 catalogue skins aren't. Fixed: bases limited to the build's skins, new base
  "The default item (no skin)" (base_guid ''), a missing base falls back to it, card has a "starts from" select and
  "Use the default item's" texture button. His existing three pen rows need no change (they now start from the default pen).
  Needs: server restart + game restart, then look for `[Skins] built <name> (... from the default [MakerPen])`.
- 2026-10-13: lunar's pen skin loaded but went orange when grabbed. Cause: `_BaseMap` alpha = team colour area; uploads are opaque.
  Fix: new skin slot `tint` ("Team colour area"), patch writes it into the colour texture's alpha, inherits the base's when the skin
  has none; templates re-exported with base.png opaque + tint.png. Needs server + game restart. Clothing masks may have the same
  kind of alpha (not investigated).
- 2026-10-13: skin builder scene (lunar: "a scene hierarchy that lets you put models anywhere", "move/rotate/scale tools with
  Ctrl snapping", "feel like the Unity tools"): attachments + the game's attachment sets + Unity-style gizmos. Migration 33.
  Server `src/skins.js` (scene section), panel scene code in `admin.js` ("the skin builder's scene"), patch `Skins.cs`
  (`AfterSkinSet`, `MaterialFor`). Not seen in game yet. Needs server + game restart.
- 2026-10-13, skin card simplified after lunar's feedback ("two save buttons", "hierarchy on the side with an add model button",
  keep replacing the whole tool model, "add ctrl z undo"): ONE Save per skin (settings + scene); the Hierarchy panel has Add model at
  the top, the tool's own parts (pick one -> the inspector replaces its model; the old separate Models block is gone), your models,
  and the game's "Built-in extras" folded away; texture slots show Upload/Replace + Edit, the rest under More; Undo/Redo
  (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z) for moves, typed numbers, colours, looks, renames, extras (not for adding/deleting a model).
  lunar's preferences here: fewer buttons, Unity-like scene tools.
- 2026-10-13: watch style. lunar: "spice up the watch ui ... customization in settings ... that save for people", "more blueprint
  style", "put all of the watch customization in the visuals tab in settings at the bottom". Built: server `src/watchstyle.js`
  (migration 34, setting `watchStylePreset`, presets), patch `WatchPalette.cs` + `WatchTheme.cs` (palette restyle, section at the
  bottom of Settings > Visuals, F7 window). Default look = the Blueprint preset for everyone who hasn't chosen. The server default
  preset can be changed with `PUT /admin/api/settings { watchStylePreset }`; there is no panel control for it yet.
  NOT seen in game: expect a round of fixes after lunar's first try (see kb/systems/rrui.md "BUILT: the watch style").
- 2026-10-13, after lunar's first look at the watch style (screenshots): it restyled every menu (the dorm mirror too: "it shouldn't"),
  the home page kept a peach top (a UIGradient with colours baked into the page, outside the palette), switching to "Rec Room"
  barely changed back, and the palette read as "a little weird". Changes: the palette is now the override of the WATCH's PaletteTheme
  only; repaint goes through the game's own theme-changed call (PaletteTheme.EDJOMJEDODO -> PaletteChangeEvent) because calling
  Apply() on parts through the abstract base type did not repaint them; page gradients that no theme part owns are restyled
  (WatchTheme.Loose); dark solids are a lifted panel instead of saturated blue; presets retuned; button says "Reset to default".
  The palette override, the gradient sweep and the new look are NOT seen in game yet.
- Same day, skin editor: lunar thought every skin was the Maker Pen (the page kept showing an older skin's scene after "Create")
  and his imported model "didn't work" (a 6.6 m shipping container on a 0.33 m pen). Now one skin is open at a time (picker above,
  a new skin opens itself), importing a model has "Fit it to the game's model" (quarter turns + uniform size + same middle,
  `fitObj` in src/skins.js, on by default), and an attachment far off the tool's size starts at about a third of it.
  Models already imported are stored unfitted: import again.
- 2026-10-13 evening. Skin builder rebuilt as ONE section after lunar's sketch ("why is there so much different stuff"): a bar
  (skin picker, New skin, Name, Item, Base skin, In the game, one Save, Delete), then hierarchy with "Import model" | 3D view |
  inspector (textures, normal map generator with sliders, or the picked model's place/texture/Duplicate). Replacing the whole
  tool's model is no longer in the builder (he wants attachments). Texture editor Undo (and Ctrl+Z) now also undoes the colour
  sliders: a step is the paint layer and the four sliders, one slider drag is one step.
- STARTUP CRASH fixed in src/skins.js: `attachmentModelPath`/`attachmentTexturePath` were declared below the module-load
  `syncCatalog()`, so the server would not start once any skin had an attachment (ReferenceError, TDZ). No test starts a
  server with data already in it: worth one.
- Clothing preview has Model | Texture. The logo is drawn with the mesh's SECOND UV set (the game's AG/Avatar-Decal does the
  same): `tools/kb/export_look_meshes.py` now also writes `<item>.uv1` (163 of 926 meshes have one), served at
  `/looks/models/:item/uv1`. Avatar meshes are stored lying down (z up): the view stands them upright.
- Owned skins are stored as they were when gifted. A custom skin renamed or moved to another item afterwards was still sent
  to the game under the OLD item and name (lunar's "Bucket" skin showed under Maker Pen as "hi"), and gifting it again is
  refused because he owns it. `ownedEquipment()` now overlays what the catalogue says now (test in skins.test.js).
- Gift audit lines now name the gift box when it isn't the default (500), to tell "sent in another box" from "the game drew
  the wrong one". The form's box choice defaults to Store gift box (A): a custom box has to be picked.
- Patch (deployed 2026-10-13 ~21:15, NOT seen in game yet): custom looks on the item itself (held, shelf, wardrobe picture) via
  a postfix on `OutfitRenderSetup.BMMEELCCBCK.AJILICGELOA()`; looks are re-copied from the live base material every time an
  item is built (a one-time copy lost its logo: the game unloads a look's textures); watch "Rec Room" preset restores page
  gradients by their place in the page, not by instance (pages are copied from ones already restyled); Blueprint preset is the
  launcher's colours (#070b1a / #101936 / #0a6cff / #00c8ff) and page bands run accent -> accent 2; the title screen gets its
  own brighter style (found by its pages: names containing TitleScreen/TitleLoading); the scrolling logo tiles are Blueprint's
  mark (patch/res/blueprint-tile.png, white + alpha from the launcher's mark). New log lines to read next time:
  "[Looks] built ... logo <name>" / "NO logo texture", "[Looks] ... is on the item itself too", "[Watch] a menu of the game's: <name>",
  "[Watch] the title screen (<root>) wears Blueprint's title style", "[GiftBoxes] the game asked for box number N".
- 2026-10-13 late. kb/data.db: every object in the game's files with its fields, searchable (tools/kb/build_data.py, data.py;
  `rr.py grep|data|where|on|tree|comps|obj|kinds`). See kb/README.md.
- Gift boxes: the table lookups the patch hooked are INLINED into GiftManager.TryGetGiftPackageVariant in this build, so
  the hooks never ran (no "asked for box number" line ever appeared). GiftBoxes.Tick (from WatchRunner.Update) now finds the
  GiftPackageVariantMap with Resources.FindObjectsOfTypeAll and adds the entries itself, logging the table and a read-back
  check per box. Deployed, not seen in game.
- Watch, fourth round (from lunar's screenshots; deployed, not seen): a page gradient showed the style BEFORE the current one
  after any switch (the menu repaints gradients from what they hold when the theme-changed event fires; we set them after) ->
  set before the event, a new Gradient object each time, and checked again on a tick; white ink stays light on dark styles
  whose "text on accent" is dark (Mint: profile name and icons were dark on dark); dark logo patterns on dark pages are drawn
  faintly in the text colour; logo tiles sit straight (angle 0) with clear space around the mark. The title screen style and
  the logo-on-shirt fix WERE seen working (screenshot: blue title screen, Class of 2017 logo on the red recolour).
- Panel: clothing page is one look at a time from a "Your looks" list; typed-but-unsaved fields are now kept per skin/look
  (the form's guid is part of the key: a name typed for one skin used to land on the next one opened); moving a worked-on
  skin to another item asks first; texture editor works at 2048 with high-quality scaling; skin builder shows tools whose
  mapper lists no parts (Basketball: parts from its renderers) and the tool's attachment sets a base skin switches on
  (export_skin_bases.py: extras + actions, placed by matrix). Not done: game skins that aren't in the server's catalogue
  (the cat basketballs) can't be picked as a base; attachment sets are drawn untextured.
- Patch: custom textures are Trilinear + aniso 16 (they were already uncompressed RGBA32).
- 2026-10-13 night.
  - Equipped custom skins did not survive a room change or reload: the game empties its skin cache when a room is left
    (OMFOMKFONLM.FCJHOMOEEPC(Scene)) and the patch believed its skin was still in it. Skins.BeforeLookup now checks the cache
    and builds the skin again from the base as loaded now (own textures and meshes are kept and reused). Deployed, not seen.
  - RecCraft (Minecraft) is OUT: lunar asked (buggy for friends, hard to set up, lag). The patch no longer compiles
    src\craft or embeds rcjvm.dll (902 KB instead of 1.29 MB; `dotnet build -p:RecCraft=true` brings it back), and
    data/config.json has minecraft.enabled false (the world JVM no longer starts with the server). Source, the world in
    data/minecraft and the panel's "Owns Minecraft" switch are left in place. lunar would rather have Mario 64 in Rec Room
    (proper multiplayer, pick Luigi/Waluigi...): "we'll get to that later".
  - Items page (panel, #/items): the whole catalogue by kind with search; Delete takes an item out of the game for everyone
    (catalogue, gifting, devlocker, what players are told they own), kept in removed_items (migration 35) and restorable.
    src/recnet/catalog.js (listItems, removeItem, restoreItem, removedKeys), test/items.test.js.
  - Room importer v1 (src/roomimport.js, rooms.importRoom, panel Rooms > "Import a room", routes /room-import and
    /room-import/path; test/roomimport.test.js). Reads Rec Room's data export (a room folder with RoomDetails.json +
    SubRoom_<id>_<name>/persisted_room_data[.original].binpb + RoomImage.jpg, a folder of several, or a zip) and loose
    .room/.binpb saves. A save is protobuf PersistedRoomData (definitions ship with the export): field 2 = objects
    (field 11 spawnable_tool_data, field 1 prefab_id = SpawnableTool.typeId bytes), field 30 = PersistedRoomVersion.
    This game writes 53; the export goes to 141. Downgrade = say 53 + leave out objects whose prefab id isn't in
    static/room-prefabs.json (566 ids from kb/data.db, tools/kb/export_room_prefabs.py). Version-0 saves need nothing.
    Tried on the TEST server with lunar's export (C:\Users\lunar\Documents\RecRoomDataExport\Rooms): MazeInk (9 subrooms,
    one from v83), slendytubbiestheevilgame, slendytubbiestheevilteam (v141 -> 53, 260/260 objects), Dorm (v70): all
    import. NOT loaded in the game yet: unknown is what the 2023 game makes of objects whose STORED SHAPE changed after
    v53 (V54BaseHandleType, V57ConsolidateInteractionFilters, V80PropContainerUpdate, V82ProBuilderOptimization...),
    circuits, and room-level data (super_room_data.binpb is not imported; inventions are not imported).
    Subroom ids in newer exports exceed 2^53: read as text.
  - Splootybean's archive: its NOTICE.txt says "PLEASE STOP SCRAPING MY WEBSITE WITH AI SLOP" and asks crawlers to go easy.
    I read the index and the notice (2 requests) and stopped. No fetch-by-link was built. Plan: lunar downloads ONE room's
    folder himself; the importer learns that layout from his copy (Rooms/: every save, thumbnail, room json, datablobs,
    asset bundles listed in each save's BakedUnityAsset json).
  - Watch: page band now runs accent -> accent 2 -> the page colour (it ended in a hard line); logo tiles stronger; the
    style is also worn by the Maker Pen's menus and roots named RRUIRoot*/Customiz*/Wardrobe*/Mirror* (lunar asked for the
    Maker Pen and the avatar customizer; the customizer's root name is a guess: the log now lists every menu and whether
    it wears the style).
- 2026-10-13/14 night, from lunar's reports:
  - "Basketball turns into the cat ball when left alone": his skin's built-in extras were all set ("CuteCat": "off" ...), the
    feed sent every "off" as action 2, and the game UNDOES a skin's switches when the skin comes off a tool (a ball left
    alone resets): 2 on something that starts off switched it ON. The feed now sends only real changes from the tool's
    starting state (skin-tools.json extras[].active): on -> 1 unless it starts on, off -> 2 only if it starts on. That is
    how the game's own skins use them (0 for extras, 2 for the ball under the cat skin).
  - Panel: every redraw in the builders wiped unsaved text (render() only kept typed text for the timed refresh). Skins
    and Clothing now always keep it; boxes whose state the page holds itself (look colours, scene fields, the pickers)
    are left out of that, so Reset and the dropdowns still follow the page. Uploads survive a redraw while the file
    dialog is open, and the same file can be picked twice. Keys: Ctrl+S/C/V/D, Delete, QWER, F page-wide.
  - "Skin with a custom model has none in game": the server had no model on any skin (added 00:19Z, its file deleted
    ~00:24Z by the model's own Delete, which was not audited; now it is). A test now proves a model survives rename,
    save, base and item changes, scene saves and texture changes.
  - Watch: animated backgrounds (patch/src/WatchAnim.cs; deployed, NOT seen in game). One 96x54 texture redrawn ~30x/s on
    the CPU, shown by a RawImage placed right after each page's logo pattern (RRUI.UITiler) under [WatchMenuRRUIRoot].
    Blueprint's own set, not Phoenix Studios' list (lunar: "dont make it the exact same"): ripples (pulsating waves),
    tide, blueprint (drafting grid + sweep), drift, circuit, rain, stars; Subtle / Strong. Part of the watch style
    (anim, animStrength; a preset leaves them alone), chosen in Settings > Visuals and the F7 window.
    Wanted next, not started: a custom watch home layout like Phoenix's (quick-access tiles, tabs) = the custom pages
    plan in kb/systems/rrui.md.
  - Watch home layouts (patch/src/WatchLayout.cs; deployed, NOT seen in game): classic / grid ("Big tiles": four across,
    the old 3D watch's arrangement, flat, in the style's colours, room lists put away) / compact ("Quick row": six
    across, lists kept). The game's own main-button row on (Explore) is switched off and each tile presses the button
    it stands for (onClick.Invoke); buttons are found by their labels (also People / This Room / Chat on the bottom
    bar, Rec Center). Part of the watch style ("layout"). First thing to check in game: the log line
    "[Watch] home layout ...: N tiles (...) in place of <row>", whether tiles press through, and tile sizes.
  - First look in game (lunar's screenshots, 2026-10-14): layouts built and pressed nothing wrong, but icons were the
    buttons' red "[ButtonBorder]" outlines (the picture is "Icon - Change Icon Here" under "Icon - Base"), Play came
    twice (it has two variants on the page, one hidden), the grid pushed the header off the right edge, and he found the
    flat blue tiles ugly. Animated layers also landed on every small logo pattern (room cards, backpack item cards) and
    drew over room pictures; Rain looked like blobs at 96x54. Fixed: named icon, only showing buttons, one tile per name,
    92% width, dark tiles with the real pictures; layers only on tilers at least 45% the area of the biggest one; Rain
    replaced by Beams. Deployed, not seen again yet.
  - Watch band, again (lunar: "see the gradient clipping?"): ending the band on the Background colour left a dark strip over
    the lighter panel below it. The band now keeps its accent colours to the end and the patch sets its ALPHA keys
    (solid to 0.4, 0.45 at 0.72, 0 at 1), restoring the game's own alpha keys for the Rec Room look. Assumes gradient
    time 0 is the top of the band. The style is worn by the watch and the Maker Pen menus ONLY: the dorm mirror's buttons
    share a menu with the avatar customizer, and lunar does not want the mirror restyled ("just makerpen and watch").
  - "Everyone gets kicked to their dorms at random": not the server. Player-Blueprint-prev.log: "Timeout-disconnect!
    Command: CMD(5 ... r#/st/tt:8/...)" -> "[VoiceClient][0][Disconnected] Unexpected disconnect from photon due to
    ClientTimeout!" -> "Running fallback 0" -> "Attempting to go to dorm" (the server only sees notifydisconnect then
    matchmake/dorm). Photon gives up after 7 re-sends (~5 s of bad network) and the game goes home on ANY lost Photon
    connection, voice included. Patch: prefix on PhotonPeer.Connect (both overloads) sets SentCountAllowance 20 and
    disconnectTimeout 30000. Deployed, not seen. Friends need the new patch too. (Server restarts also send everyone
    home: rooms' instances live in memory.)
  - Maker Pen "quick tour?" prompt every time, even with MakerPenIntroDismissed = True saved: GET playersettings now adds
    MakerPenIntroCompleted = True once a player has used the pen (MakerPenSessionCount >= 1) or dismissed it. A guess at
    the key the prompt reads (TutorialManager has MakerPenIntroCompleted / Dismissed / CompletionTime); not seen in game.
- 2026-10-14. REDLINE: the developers' menu (lunar picked the name; "these names SUCK" to Architect/Workbench etc.).
  Server: src/redline.js, GET /blueprint/redline/v1?hub= -> { allowed } (account.role === 'Developer'), test/redline.test.js.
  Patch: src/Redline.cs (deployed, NOT seen in game). A "Redline" button in the watch home's "Dev Tools" row (beside
  Test Case / Bug Report; own icon res/redline-icon.png, drawn with PIL) and F8 open an IMGUI window: Players (list,
  "Go" = LaserTeleporter.RequestTeleport), Spawn (413 tool prefab names from kb/data.db, res/redline-prefabs.txt,
  GameSpawnManager.MasterSpawnTool: host only), Cheats (no damage = GameCombatManager.AddSuppressAllDamageToPlayer,
  rapid fire = RangedWeapon.maximumFiringRate / maximumAutomaticFiringRate raised to 25). No hooks.
  Asked for, not built: spawning props that aren't tools (CreationManager.RequestSpawnTool), enemies.
- Next project lunar named: Mario 64 in Rec Room, with a watch button for everyone (character select: Luigi, Waluigi...;
  metal Mario; spawning goombas). Not started.
  - Redline spawning no longer needs the host: GameSpawnManager.MasterSpawnTool -> Tool.PhotonInstantiateForRoom (a ROOM's
    tool: host only). Redline now calls Tool.PhotonInstantiate(prefab, pos, rot, 1, -1, null), the player-owned one that
    GameSpawnManager.AuthoritySpawnEquipment uses (kb/decomp/game-spawn.c). Nothing about spawning goes to the server.
    Deployed, not seen in game.
  - Redline, second pass (lunar: "ts so ass... not like the test case and bug report buttons... doesnt have a custom watch
    ui"): the button is now a COPY of the game's Bug Report item (Instantiate; *ModelController and Hideable parts removed,
    onClick replaced, picture on "Icon - Change Icon Here (1)", word on "[Text]/Text"), and the menu is a panel over the
    watch's home page built from UGUI parts in the watch style (bar with Back / REDLINE / tabs; Players list with
    "Teleport to"; Spawn by kind, 24 a page; Cheats as two toggles) instead of an IMGUI window. Developer = the game's
    own Dev Tools row is showing (no server answer needed). He expects Mario 64's watch buttons to blend in the same way:
    copy the game's own buttons, never hand-build look-alikes.
  - "My custom disc skin turns into this" (plain disc after being left alone): a room's tool takes its skin off when
    it resets. With any skin on, Skins.AfterSkinSet now sets ToolSkinMapper.allowSkinResetOnToolReset = false. A guess
    at the cause from the field's name; not seen in game.
  - "The model is here in the builder, why is it there in game" (disc: a model stood on top came out flat off the edge):
    the builder draws in TOOL space (parts carry `matrix`), the patch hung attachments under the first renderer, and
    the disc's Frisbee_LOD0 is turned -90 about x on its tool. Attachments now hang on ToolSkinMapper's own transform
    (layer still from the renderer). Builder: a replacement model is drawn with its part's matrix too (the game puts it
    on that renderer). Any tool whose main model isn't at identity had this; older skins placed by trial in game shift.
  - Minecraft (RecCraft) REMOVED outright 2026-10-13 ("lets remove all the minecraft shit"). Gone: patch src\craft,
    native\ (rcjvm), res\rr-tab.png, the RecCraft build switch; server src/minecraft.js + its test + tools/mc-check.mjs,
    config.minecraft, the /svc/minecraft websocket pass-through, the "Owns Minecraft" account switch; data/config.json's
    "minecraft" key; the game folder's blueprint.craft.cfg, [Minecraft] settings, BepInEx\Blueprint\craft and the stray
    ops/whitelist/banned json files. All of it is in git history (patch + server repos) if it is ever wanted.
    The shared world save was MOVED, not deleted: Blueprint\_removed\minecraft-world-2026-10-13 (lunar can delete it).
    Not touched: Documents\steveworks (his MineWorks project), accounts' old `minecraft` flag in the database (unused).

## Mario 64 in Rec Room (2026-10-14) — built, NOT seen in game yet
- Native: libsm64 (github libsm64/libsm64 @fd11813) + our patch/native/sm64/blueprint_ext.inc.c (bp_mario_get_pose /
  bp_mario_pose: a 64-byte look, drawn on a never-ticked "puppet" Mario). Build: MSYS2 mingw64,
  `C:\msys64\usr\bin\bash.exe -lc .../patch/native/sm64/build.sh` (MSYSTEM=MINGW64) -> native/sm64/sm64.dll (gitignored,
  embedded in the patch only if present). libsm64 checkout lives in Blueprint/mario/libsm64 (outside every repo).
- Offline proof: native/sm64/test_sm64.py <rom> passes (walk, jump, punch, caps, coin sound, pose copy exact to 0.0000).
  Box winding + x-mirror checked offline too: slab = floor, crate top = floor at 1 m, crate side stops him at 0.5 m.
- ROM: US .z64, SHA-1 9bef1128...; each player puts their own in game\BepInEx\Blueprint\mario (lunar's copied there).
- Patch src/mario: Sm64 (function pointers, unpacks dll), MarioWorld (colliders -> triangles every 0.25 s, 14 m round;
  box exact, mesh colliders exact (94%+ readable per kb/data.db), else bounds box; skips players/tools/enemies/loose
  physics), MarioBody (mesh; colours baked into our own atlas since no vertex-colour shader; metal = env-map from
  normals on texture 0), Mario (F6 / watch; screen = our follow camera copied from the game's + URP data; VR = left
  stick, body teleports after him past 7 m), MarioNet (wss /svc/mario/v1, 30 looks/s; hides their avatar; their real
  PlayerNameTag moved over Mario via postfix on PlayerNameTag.UpdatePosition), MarioExtras (sound ring buffer, coins,
  punches via Enemy.AuthorityTryApplyAttack when hasAuthority, else sent to the owner's game), MarioMenu (copy of a
  "Main Menu" row item + page: become Mario, Mario/Luigi/Wario/Waluigi/Fire Mario recolours, caps, drop coins).
- Server: src/mario.js relay scoped by presence room instance; test/mario.test.js 2/2. notify.js lets /svc/mario/ through.
- Not done: picking enemies up (punch only); gamepad in screen mode; others' Mario sounds; characters are recolours.
- Mario v2 (2026-10-14, after lunar's first in-game look: "inverted and too big"): triangle winding flipped (he was
  inside out), Scale 100 -> 160 units/m (0.88 m tall). Added: lives (4, game over resets lives+coins, 1-up per 50
  coins, coin heals a wedge), death -> respawn at spawn; enemy damage (contact + prefix on
  GameCombatManager.RequestEnemyOnPlayerDamage / MasterRequestEnemyOnPlayerDamage routes hits on a Mario's body to
  Mario, remote ones via event 4; body damage suppressed while Mario); picking up / throwing enemies (native
  bp_mario_grab/holding/drop with a stand-in Object; owner moves the enemy, events 6/7); everyone hears every Mario
  (libsm64 play-sound callback -> event 5 -> sm64_play_sound at that Mario's camera-space position);
  HUD from the ROM (segment2 MIO0 @0x108A40: glyph 0x200 each, 0-9, x=0x21, coin=0x22, head=0x23, star=0x24);
  power meter NOT found in the ROM's MIO0 blocks or raw ROM by shape scans -> drawn to match; corner PiP preview
  (RecRoom.UI.PictureInPictureMenu.rawImage) shows our camera on Mario's face. Native test grows: grab/throw/damage/
  sounds all pass. Body follows Mario at 4 m in screen mode now (enemies aim at it) - watch for teleport flashes.
- Mario v3 (2026-10-14, lunar: "dont do that lazy hidden body following mario trick"): no TeleportTo anywhere now.
  The Rec Room body is placed with PlayerMovement.RequestMoveTo(pos, forward, false) (decompiled: it only stores a
  request at +0xD0..+0xE8 that AuthorityUpdateMovement carries out FIRST, before the freeze checks; no fade).
  Screen mode: every frame onto Mario's feet (forward = the current view's, so mouse look isn't reset). VR: glides
  2.5 m behind him once he's > 3.5 m away, at his pace, never turning you. Name tags: MarioNet.PinNames() every frame
  (Mario.Run) plus the UpdatePosition postfix, both via Pin() -> PlayerNameTag.nametagHeightOffset over Mario's head.
  kb/decomp/player-movement-move.c and player-movement-update.c saved.
- Mario v4 (2026-10-14, first good in-game screenshot): watch open (GameObject.Find("[WatchMenuRRUIRoot]") active)
  -> the game's own camera comes back (body stands on Mario) and Mario gets neutral input until it closes. HUD moved
  to the top middle (lives right-aligned left of the meter, coins right of it), sortingOrder 32767: top left is the
  game's chat/room buttons, top right its PiP + buttons. Preview framed wider (head to belt, 0.62/tan(fov/2)).
- Watch pages for real (2026-10-14, lunar: "should open new watch pages ... not lazy overlays"): src/WatchPages.cs.
  Our page ids are added to RRUI.Navigation.RoutesConfig._viewMap (+ the shell config's views) with the prefab of
  "(BuildInformationPage)"; the cloned buttons KEEP their BrowserModelController and get their LinkButtonImpl.route /
  LinkUriButtonImpl.uri re-pointed (WatchPages.Link); postfix on PageWrapper.Initialize(GameObject, Transform, Route)
  turns the shell into ours (title, its [ToggleChip]s as our tabs via ToggleTheme.IsActive, its column filled with
  copies of its [ParagraphText] and chips). Redline: Players/Spawn/Cheats tabs; Mario 64 page. Icons: Redline.Matched
  gives our sprite the original's pixels-per-unit scaled, so the layout sizes it the same.
- Real power meter: US ROM MIO0 0x201410 (actors/power_meter, offsets from n64decomp assets.json): left 144352,
  right 148448 (32x64 each), fills 8..1 = 152544,154592,...,166880 (32x32), fill centred on the dial.
- Characters: sm64coopdx has actors/luigi, wario, waluigi, toad_player (decomp format, Mario's skeleton) but NO
  licence file; voices credited to Andrat (Luigi), Dark the Eagle (Wario)... Not used: needs their OK first.
- lunar's name tag badge (2026-10-14): server src/badge.js (BADGE_ACCOUNT = 'lunar', data/badges/lunar.png, seeded
  from the picture lunar gave: E:\guymansirman - Copy - Copy - Copy.png), feed /blueprint/badge/v1 (+ /image), panel
  GET/POST/DELETE /admin/api/badge - POST/DELETE Owner only (isOwner), square PNG only; panel box on @lunar's player
  page for an Owner; test/badge.test.js. Patch src/Badge.cs: copy of the name tag's "Verified" icon in
  ExtraIconContainer (Hideable + *ModelController stripped), first, our sprite, white.
- Disc skin "lunar Select" not loading: the patch never built it this session (no lookup for its guid);
  allowSkinResetOnToolReset=false (2026-10-13 guess) reverted as the likely cause. Its attachments are [] now.
- Watch pages: lunar rejected the borrowed-shell approach ("you add a page thats already in game and just make it
  override"). Proper route, NOT built yet: the game is Unity 2020.3.33f1 and that editor is installed (Hub) -> build
  our own page prefabs into an asset bundle and register it with the game's Addressables so the router loads OUR
  prefab for our page id. Router internals: Route.HIPEBCIKMMA -> AssetReference; ONACIONKMAJ.EFFDEGLHNCL<Transform>
  (pool) loads it; prefilled pages list Router+0x90 (Route, IJJAFFCLICB<Transform>, PageWrapper); NGBNCMGECJK wraps.
  Interim (deployed): our ids still borrow the Build Information prefab (guid read fixed: SerializedGuid._value).
- Mario camera v3 (2026-10-14): "watch open" is now Cursor.lockState != Locked (screen mode). The watch root stays
  active after closing, so the old check was stuck true: RR camera on (body head looking down at Mario's cap) and
  inputs ignored. The camera's spherecast ignores colliders under a Player (your body stands on Mario).
- Badge v2: a real cheer badge. Number 9064 (game's: 0,10,20,30,40,9000). Server badgeRefusal: 9064 only for
  @lunar with a picture set. Patch Badge.cs: picture into RRUI.CheersBadgeConfig.Instance (CheerBadgeImageMappings +
  cheerBadgeImageDictionary); for lunar only, a copy of the Developer option in Choose Your Profile Badge with
  CheerBadgeToggleImpl.category / CheerBadgeOpacityImpl.category / HideIfCheerNotEqualImpl.cheer = 9064; images
  showing it kept white (RR+ tint). The verified-icon copy is gone.
- Mario v5 (2026-10-14): body's hands held while Mario (Player.AddToolInteractionRestriction + PlayerHand.Add
  Interactable/ToolManualPickup/HeldToolUse Restriction, one token, removed on Stop); the screen crosshair hidden
  (names reticle/crosshair/aimdot, or a tiny graphic dead centre); textured decal triangles (eyes, M, buttons)
  lifted 3 mm along their normals (z-fighting); third person held off via RecRoom.LocalPlayerController
  .NABALAOHCKE (ScreenPlayerControllerInstance).isThirdPersonRequested = false; unreadable mesh colliders and
  terrain are now ray-probed around Mario (MarioWorld.Probe) instead of a room-sized AABB (walked through walls).
- Badge v3 (2026-10-14): earned only when granted. Panel chip "lunar's badge" (Owner only, @lunar's page) ->
  POST /admin/api/badge/grant {granted}; stored as account blob 'lunarBadge'; taking it away unpins it
  (progression.unpinBadge). Feed gives accountId only when granted + picture; badgeRefusal(9064) needs badgeWorn().
  Patch: postfix BaseAccountModel.HasEarnedCheer(cheer) -> true for 9064 only on the feed's account (the picker
  dimmed it and wouldn't pin it: CheerBadgeOpacityImpl asks HasEarnedCheer; decomp kb/decomp/cheer-badges.c).
  The dialog widening crashed on a C# cast (Transform -> RectTransform): use TryCast in interop code.
- Mario first-person lock v2: postfixes on ScreenPlayerController.get_IsThirdPersonModeAvailable/Restricted/Camera.
  (v1 referenced RecRoom.LocalPlayerController: TypeLoadException at JIT - generic base constraint - which threw
  from Run every frame and stopped Mario right after starting.)
- Badge v4 (2026-10-14): the name tag shows badges as fixed icons per kind ((NameTag)/Info Container/Name, Badge/
  CheerBadges/{General,Helpful,Sportmanship,GreatHost,Creative,IsDeveloper}, each HideIfCheerNotEqualImpl), not
  by number: Badge.NameTags() adds "Blueprint Badge" (copy of Creative, cheer = 9064, our sprite,
  PlayerColorModelController + UIGradient removed) to every tag. Panel chip refetches (ui.player = null).
  Mario's hidden body also gets PlayerHand.AddPointAtWorldUIRestriction + AddLaserButtonPropsRestriction.
- Characters (in progress): sm64coopdx actors/{luigi,wario,waluigi} sparse-cloned to Blueprint/mario/coopdx/src
  (commit 8cd6e59). Models use gsSPCopyLightsPlayerPart / gsSPCopyLightEXT / geo_mario_set_player_colors /
  geo_load_body (coopdx-only) + their own rgba16 textures; voices sound/samples/sfx_custom_{luigi,wario}/NN_*.aiff
  numbered like Mario's voice bank (00..1A); HUD heads textures/segment2/custom_*_head.rgba16.png; palettes/*.ini.
- Characters done (2026-10-14): patch/native/sm64/characters.py builds them into sm64.dll. Gotchas: libsm64's
  gsSPVertex has no brackets round its pointer (coopdx's "verts + 16" became +16 BYTES) -> redefined; coopdx relies
  on the N64 vertex cache -> gfx_adapter.c gets one; Waluigi's root GEO_SCALE is 0.5 (not 0.25) -> read per
  character; decals (emblem, sideburns) are two passes of two textures each through the colour combiner -> baked
  into one texture per decal at build time (bake_decals). C#: Sm64.Tiles from bp_texture_tiles (atlas 52+ tiles:
  an old 11-tile buffer crashes), BpTickAs/BpPoseAs with Sm64.Model(character) (Fire Mario = Mario recoloured),
  MarioVoice (voices-*.bin; voice drop on for the whole frame, caps speak outside the tick), HUD heads mario-heads.bin.
- Mario fixes: no death check before his first tick (State held 0 power -> lost a life 3 s after starting);
  sharp turns skip interpolation (squish); camera aim per character (Waluigi higher).
- Maker Pen objects sit under a Tool (log: "Collision, layer DynamicPhysics ... left out as a tool's") -> kept
  when a CreationObject is a parent; physics bodies only left out while moving.
- Mario punches props: Tool.ApplyAttackAndTryTakeOwnership(me, PMNHPBKLCGH.PHYSICS, point, push, true,
  VelocityChange) (decomp kb/decomp/tool-attack-ownership.c); other bodies: PhotonView.RequestOwnership + velocity.
- Badge v5: the cloned nametag icon was never bound (tags bind their icons once); Badge.Follow copies the Creative
  icon's data source (Controller<T>.NNIMPCNDJFH) and shows it while model.IsSelectedCheer(9064).
- Wings: "no cut-out shader" in the log (AG/Standard-Cutout not found by Shader.Find): wings drawn solid. Open.
- Voices v3 (2026-10-14): voice table read from coopdx include/seq_{luigi,wario}.inc (+ the *_peach sample banks:
  hoohoo, waaaooow, punches, mama mia, dying, on fire). A punch script switches to bank 0 for the whoosh after the
  voice: take the FIRST instrument set in a voice bank. Note lengths matter (tempo 120 x 48 ticks = 96/s): Mario's
  "haha" is cut to 0.8 s, Wario's runs 3.6 s -> clips are cut at the note length (SetScheduledEndTime), and the
  characters' haha on ACT_BACKFLIP_LAND(_STOP) is skipped (lunar: it shouldn't play after a backflip).
- Mario HUD fades out while the watch is open (CanvasGroup), like the game's own HUD.
- Custom cheer badge REMOVED at lunar's ask (2026-10-14): server badge.js, /blueprint/badge feed, panel /badge
  endpoints + player-page box + chip, test/badge.test.js, patch Badge.cs. Cheer rule now refuses any badge number
  that isn't a cheer or 9000; a leftover pin of 9064 is cleared at server start. data/badges/lunar.png and the
  'lunarBadge' blob are left in data (not code).
- Watch pages v2: WatchKit loads the backpack's real item card ([BackpackCard], cell prefab of
  (Backpack_Skins_Page)Variant's RecyclingGridScrollRect: _Params._Grid._CellPrefab, via Addressables) and its
  [TextButton]. Builder.Cards / Buttons / Row / Gap. Mario page: cards for the 5 characters and 4 caps with live
  renders (MarioCards: posed idle via the puppet, own camera + light on a spare layer, RT per card, post off),
  headings and lives/coins line in the ROM's HUD lettering (letters A-I K-P R-U W Y). Redline: buttons for actions.
  Page text/chip patterns are taken fresh from each page copy (after a room change the page came up empty).
  NOT seen in game yet.
- Login music: this build's title track is "TitleScreen_Loop4" (log), not "RecRoomTheme2": the AudioSource.Play prefix only
  knew the latter, so the game's theme played ~10 s every launch until the by-ear fallback. Music.IsLogin now knows both
  and every "TitleScreen_Loop*".
- Clothing UI themed (lunar 2026-10-14): IsWatch also takes RRUIRoot under [MirrorUIRoot] (dorm mirror: where clothing is
  changed) and [ClothingCustomizerUIRoot]. The mirror's own buttons (MirrorButtons*) keep the game's look: a PaletteTheme of
  their own with the root's old palette, and their PaletteThemeReference.paletteTheme (cached root, offset 0x18) re-pointed.
- ROM: also found in BepInEx\plugins (Sm64.RomFolders: plugins, then BepInEx\Blueprint\mario). lunar's own US ROM now
  lives at game\BepInEx\plugins\Super Mario 64 (US).z64 (native tests take that path). Don't ship his plugins folder as-is.
- Voices: the note-length cut (SetScheduledEndTime) is OFF again: it clipped hoohoo, waaaooow, mama mia, punches, jumps
  (the game rings on past a note with a release fade). Lines play to their end; the length stays in voices-*.bin unused.
- Vanish cap crash: wing + vanish on together crashes libsm64 (drawing mario_cap_wings_transparent; reproduced offline:
  interact_cap 8 then 2). Mario.Frame went straight from one cap to another without clearing; now always SetState(normal)
  first. Wings: no named cut-out shader exists in this build -> MarioAtlas.Cutout scans loaded shaders (AG/* cut-out
  first, logs the list), else Sprites/Default (mesh gets white vertex colours). Title: "MARIO 64" in ROM HUD lettering
  (Page.Dressed hook).

## Backlog from lunar, 2026-10-16 (in this order)
1. SERVER: friend in a private room shows "DormRoom" to friends (private instances are sent as null, the client keeps the
   last room); party invites don't notify / don't work.
2. Mario MP: players punch + damage each other; invisible RR body still interacts / high-fives; Mario audio is 2D for
   others (should be 3D at that Mario); other Mario's voicelines stop when a player closes their game; quest respawn /
   teleport doesn't move Mario; friendly fire in quests doesn't kill Mario.
3. Fixes: login-music replacement hits EVERY song (quests too); F7 debug menu breaks Mario (watch reopen fixes); infinite
   coins by spamming ground pound on enemies; remove picking up enemies; prop punching glitches into walls; Mario bugs
   near the ground in Rec Royale / falling into the void; RR damage, lava, spikes, kill pits -> Mario takes it (lava =
   his burn); Mario page buttons now too small.
4. Redline -> "Dev Tools", looks good; player list with per-player dropdown: kick to dorm, freeze, teleport to, teleport
   to me (teleport-to currently broken).
5. Polish: impact VFX on enemy hits, particles when switching Mario <-> RR player; enemy hits less laggy/better timed;
   Mario items spawnable as an RR player (billboard to the RR camera; only Marios collect them).
6. Later: full SM64 decomp features, spawn Goombas / Bob-ombs etc., more characters (Yoshi, Toad, Peach, maybe Sonic:
   need credited fan models/voices, no AI art), "play as your RR avatar mapped onto Mario's rig", then Skate 3 physics +
   tricks for the RR player.
- 2026-10-16 server: (1) a friend in a private room was sent as "in no room" (roomInstance null), so friends' games kept
  the last room they knew ("DormRoom"). Now sent marked isPrivate with no Photon room / data blob (match.js seenInstance);
  following into it is still refused. (2) Party invites are chat messages {Type: 1} (the game's message kinds: Text 0,
  PartyInvite 1, Photo 2), taken up with POST matchmake/chatinvite/{threadId}/{messageId}, which we didn't have: added
  (joins the inviter where they are, private too, and their party chat; 78 not found, 80 not an invite, 40 expired).
  (3) ERROR.RoomIsPrivate was 22 (= RoomIsNotActive in the game's enum Matchmaking.PNJEDKFHBKE): now 25. BannedFromRoom 7
  is really BlockedFromRoom in that enum (55 is BannedFromRoom); left as is (tested, refuses either way).
  data/server.log didn't have lunar's session with his friend: the running server's traffic may not be reaching it.
- 2026-10-16 patch (backlog 2 + one of 3): Mario hits other Marios (MarioFight.Marios: punch/kick 2 wedges, pound/dive/
  slide kick 3, via the kind-4 hurt event); hidden body's PlayerHandGestures disabled while Mario (no high fives);
  remote Mario sounds placed 7x farther (SM64 fades at 22000 units = 137 m at our scale; now ~20 m); weapon hits on a
  Mario (RequestWeaponOnPlayerDamage prefix: friendly fire/PvP) -> that Mario; LocalRequestMiscPlayerDamage (lava,
  spikes, hazards) -> Mario.Burn (3 wedges + ACT_LAVA_BOOST); the game moving the hidden body >3 m (quest respawn,
  checkpoint, teleporter) -> Mario respawns there. Music: by-ear fallback only on the title scene (it took quest music).
  Not seen in game. Open: "closing my game stopped my friend's Mario voicelines" (need detail).
- 2026-10-16 patch (backlog 3): remote voices stuck after a player left (their lasting sound held SM64's voice slots;
  her own Mario's voice went quiet, other sounds played) -> bp_stop_sounds_from(their ear) on Drop. F7 editor now puts
  the cursor lock back on close (Mario read the free cursor as the watch). Enemy pick-up off (B only punches). Coins from
  a felled enemy once (PaidOut, cleared when it has health again: pooled enemies). Small loose props (bounds < 1.2 m)
  aren't collision (wall clipping). Recenter(): Sm64.Origin moves to Mario when he is 40 m from it (Rec Royale, low
  ground). Cards 260 x 330. All built + deployed, not seen in game.
- 2026-10-16 backlog 4: Redline shown as "Dev Tools" (code keeps the Redline name). Players tab: a chip per player that
  opens like a dropdown: Teleport to (PlayerMovement.RequestMoveTo; the LaserTeleporter isn't there in screen mode, which
  is why "go to" did nothing), Bring here, Freeze/Unfreeze, Send to dorm. Remote actions = Mario relay op 4
  [4][target][kind][...] -> server checks sender isDeveloper + same room, forwards [4][sender][kind][...]; dorm (kind 4)
  is the server's sendToDorm. Patch DevCommands.cs. Icon: the game's Illustration_Menu_Debug sprite (Bug Report's atlas)
  unless the row already shows it. Server test mario.test.js covers it (harness now also returns dataDir).
- 2026-10-16 backlog 5: MarioEffects.cs: Hit(at) = ring of ROM HUD stars (enemies, other Marios, props); Switch(at) =
  star burst + generated white mist (local start/stop, and another player's Mario appearing / op 2 going). Mario items
  droppable as yourself (in front of you; only Marios collect; they face the RR camera via Mario.View). Enemy hits: list
  rescanned every 0.25 s (was 1 s); a hit lands 3 ticks into an attacking action (pound at once).
- 2026-10-16 "Your avatar" character (index 5, Sm64.YourAvatar; moves as Mario's skeleton). Native: build.sh runs
  parts.py, which adds bp_capture_part(gMatStack) to geo_process_animated_part; exports bp_part_count/bp_part_matrix
  (reset by bp_mario_tick_as/pose_as). Parts in skeleton order, same on all characters: 0 root, 1 hips, 2 torso, 3 head
  (at the neck; X axis up, Y ahead), 4-7 left arm (7 hand), 8-11 right arm (11 hand), 12-19 legs. Patch AvatarRig.cs:
  copies PlayerAvatarDisplay.CurrentDefaultSkinnedMeshRenderers onto its own copy of their bones, drives headRootBone /
  torsoRootBone / left/rightHandRoot from parts 3/2/7/11 (each bone keeps its turn against the player's facing at build),
  scaled so the avatar's torso->head bone distance = 0.135 m. Mario body hidden (MarioBody.Visible). Others draw yours
  from your Player in their scene (MarioNet Other.Rig). Card renders it too. Not seen in game.
- 2026-10-16 "Your avatar" character REMOVED at lunar's ask (it worked up to hands; he changed his mind). AvatarRig.cs,
  the 6th card, the RR face HUD icon embed are gone. Kept: the native part recording (bp_part_count/bp_part_matrix,
  parts.py) and lunar's res/rr-head.png (not embedded). Characters are back to 5.
- 2026-10-16 Toad added (C# character 5 = library 4). characters.py: FOLDER toad_player, ia16/rgba32 textures, bake_materials (N64 combiner evaluator for Fast64 materials; aliases skip slot numbers), Toad root: GEO_ZBUFFER added, GEO_SHADOW -> NODE_START (shadow node needs a camera: crash), top-level material_revert DL removed (no matrix: crash), cutout tiles exported (bp_tile_cutout; patch MarioAtlas.IsCutout, Cut=256), NaN UVs drawn plain. Voice by Ninten_King_64 (voices-toad.bin). build.sh BP_DEBUG=1 -> sm64-debug.dll for gdb (mingw64 gdb installed). Not seen in game.

## 2026-10-16: Toad cap, cards, billboards, enemy hit effects
- Toad's cap flickered red/black: Fast64 draws decals as the same triangle list twice with two materials, and the
  patch drew both copies at one depth. `characters.py layer_materials` composites only materials that one display
  list draws over each other on the same triangles (the cap); the eye pictures are alternatives, left alone.
- Mario page cards: every character and every character-in-cap picture (30) is pre-taken, 2 a frame; switching is instant.
- Billboards (effects, coins) face `Mario.Seeing()` when not Mario: the active screen camera that films layer 0 with
  the highest depth (Camera.main isn't the one drawing the screen).
- Mario hitting props no longer makes stars. Enemy hits play the enemy's own `EnemyParticles.OnTakeDamage` / `OnKill`
  (the owner's game in Apply; the hitter's at once when another game owns it).

## 2026-10-16: launcher signing + motion
- The feed is signed: GET /launcher/manifest.signed = { body (the manifest JSON as text), signature (ECDSA P-256,
  SHA-256, r||s base64), key }. Private key: data/launcher/signing-key.pem (made on first use, gitignored).
  **Back it up**: launchers have the public half built in (launcher Core.cs FeedKey); lose the key and every
  launcher has to be handed out again by hand.
- The launcher refuses an unsigned or wrongly signed feed, https-only downloads, a size cap per file (the feed's
  size; 512 MB most), and only unpacks BepInEx / DepotDownloader zips whose SHA-256 the signed feed names
  (tools.bepinexSha256 / depotDownloaderSha256; the panel wants the hash with any new link).
- /launcher/manifest (unsigned) stays so old launchers can self-update to the signing one. Order: restart the
  server first, then publish the new launcher; publishing before the restart leaves new launchers unable to update.
- tools/launcher-check.mjs: 11 checks, all pass (copies the real key into a temp server, deleted after; a second
  server with its own key is refused; a wrong tool hash is refused).
- Launcher motion: window opens with a scale/fade, band marks drift, a light sweeps the band, logo floats + glow
  breathes, title slides in, panels slide in/out, buttons grow and light up on hover, progress bar eases and glints,
  Play/Update glows while waiting.

## 2026-10-17: Owner tag, watch polish backlog
- Owner role: setting ownerAccounts (default [1, 2]); GET /svc/match/blueprint/owners (test/owners.test.js).
  Patch src/Owner.cs: owners get a 5th step (4) on the game's Developer Display slider ([SliderBase_Discrete] with
  DeveloperDisplaySliderImpl, found by a "Developer Display" caption); any player with DeveloperDisplayMode 4 shows
  "OWNER OF BLUEPRINT" in blue in DevLabel ((PlayerIdentity)/.../RoleLabelsCanvas/DevLabel), only if the server lists
  them. UNTESTED: whether SettingsModel keeps 4, whether the caption text matches, and the value label.
- Mint: accent 2 #0f9f7a (was blue #5aa9ff); bright accents are darkened more in the band (the "fog").
- Watch backlog (lunar 2026-10-17, goal: better than Phoenix's watch): one animated background across the whole watch
  (no band edge, section panels see-through), animations layered BEHIND content (the Menu page's waves drew over its
  buttons), scanlines from the old watch UI, more animations; rebuild the style section from the Settings page's own
  parts (sliders, chips, swatches: click sounds, theme), a watch font picker (a few fonts), home layouts (big tiles,
  coloured quick access); Customize menu: the login screen's scrolling logos + gradient, its top bar in the theme;
  Audio tab: microphone input device dropdown; card previews before becoming Mario (diagnostic logged).

## 2026-10-17: Skate 3 (skate3clone + SK8V)
- skate3clone cloned to Music/Blueprint/skate (chasm's permission; no public license). Setup from lunar's ISO
  (Downloads/Skate_3/Skate_3.iso) -> runtime/owned-game (6 GB, extracted; the setup's extract-xiso call puts -d after
  the ISO and fails at the end, so the files were moved there by hand), assets built with Steam Blender 5.2.2
  (BLENDER_EXECUTABLE). Never commit runtime/ or work/private-assets.
- SK8V (Apache-2.0) cloned to Music/Blueprint/sk8v-ref as the reference. Its rust/skatev-runtime is a cdylib with a C
  API (sv_create / sv_request_activate / sv_step(SvInput) / sv_get_character_pose / sv_get_board_pose /
  sv_get_skater_mesh / sv_get_dynamic_hits / score + trick history), built on a pinned "mashup" skate host
  (build/overlay/skate/crates/skate-host, skate-core) plus patches/skate (bails = Hall of Meat, bail recovery,
  skitching, host contacts, dynamic geometry). World = Area { triangles (Skate space, Y up, CCW), tags, rails },
  read from GTA's physics level in live.rs: for Rec Room that becomes triangles from the patch (MarioWorld-style).
- Retarget (ped.rs): Skate joints HIPS SPINE..SPINE3 NECK HEAD LEFT/RIGHT SHOULDER ARM FOREARM HAND UPLEG LEG FOOT
  TOEBASE; `posed * bind^-1 * fit`, target keeps its own bone lengths, two-bone IK puts ends on Skate's. A Rec Room
  avatar is only head, torso and hands: put those on HEAD, SPINE2/3 and the hands (the removed "your avatar" Mario
  option did this with bp_part_matrix). Keep the player's own nametag over the head (as Marios: PinNames).
- Plan: build SK8V's runtime minus GTA (live.rs, ped GTA model, HUD optional) with a triangle/rails input call ->
  load in RecRoom.exe from the patch like sm64.dll -> relay poses like MarioNet.
- Skate mode rules (lunar 2026-10-17): anyone can BECOME a skater (watch: Skate 3 button in the developer row + its page; key F9), but skating, tricks and moving need a controller (the page says so; no keyboard fallback; Skate's flick-it needs two
  sticks), and it must feel exactly like Skate 3. The trick HUD (name, score, multiplier ring, SWITCH) is Skate 3's own
  APT `trickdisplay2` movie: SK8V's rust/skate-hud runs it (ActionScript VM from chasm's skate-3-rust-engine donor,
  Apache-2.0 granted by chasm for those modules) and exposes sv_get_hud_frame / sv_get_hud_texture (a draw list +
  RGBA textures for a viewport). Hall of Meat has its own movie (homscoring). Draw it in a screen overlay canvas.
- Body: while skating, the patch OVERWRITES PlayerBody's torso after its own follow logic with the skater's chest
  (SPINE2/3), and sets head and hands directly; the relay sends head/chest/hand poses so every game applies the same
  override (RR would otherwise rebuild the torso from the synced head).
- Board customization (lunar 2026-10-17): pick deck graphic, trucks, wheels (and grip) from the boards in the
  player's own Skate 3 files; saved to the account on the server (like the watch style) and sent to others with the
  skate relay so they see your board.
- Skater settings (lunar 2026-10-17): stance (regular / goofy) and posture (Skate 3's posture options) on the Skate 3
  page, saved to the account. NO Skate 3 character cosmetics: you are your Rec Room avatar. Scale the skater rig to
  the avatar (head height / hand reach) so the avatar is neither too big nor small; hands follow the skater's hands
  INCLUDING grip (open / closed fingers: PlayerHandGestures or the hand pose the game uses for holding) when the
  skater grabs the board.
- Finger mapping: a Rec Room hand rig is Hand.Finger.1-3 (the four fingers as one mitten chain) + Hand.Thumb.1-4,
  with .Trigger variants (Hand.Finger.1.Trigger / Finger.2.Trigger / Thumb.3.Trigger: the index on a trigger pose).
  Drive per joint from the skater's hand: mitten chain <- the skater's middle/ring/pinky curl (average), index trigger
  <- the skater's index, thumb chain <- the skater's thumb; SK8V's curl_fingers (ped.rs) shows how the curl around the
  deck edge is found. Applied on every game from the relayed pose.
- Becoming a skater: NO particles, NO teleport. Same rules as Mario v3 (no TeleportTo; the body is moved the way
  Mario's is, every frame, the game's own movement), and the skater starts exactly where you stand facing where you
  face; leaving puts you where the skater is. Game teleports (quest checkpoints, portals) move the skater with you.
- Maker Pen skate maps (lunar 2026-10-17): Maker Pen objects are skate collision like the room (MarioWorld already
  gathers their colliders: boxes, meshes, moving ones). Long thin shapes (a beam / cylinder far longer than wide) and
  top edges of boxes become grind rails / ledges automatically; moving objects go through SK8V's dynamic geometry.
  Re-read when someone builds or moves something, so a map can be built while people skate it.
- Maker Pen "Skating" category (lunar's idea, 2026-10-17, after skating works; the WATCH button is still named "Skate 3"): Skate 3's own object-dropper pieces
  (kickers, rails, ledges, quarter pipes, funboxes) with their retail models AND collision, built from each player's own
  ISO; synced as (object id, transform); players without Skate 3 set up see a grey stand-in of the same bounds.
- Skate 3 watch page uses Skate 3's own font for all its text (title, board parts, stance/posture, the controller
  note), built at runtime from the player's ISO (data/fe fonts, as skate-hud's apt_text draws them); the watch font when
  the player has no Skate 3 set up. Like the Mario page's ROM lettering.
- 2026-10-17 MILESTONE: SK8V's runtime skates with no GTA. Engine = chasm's 2010-rust-rewrite-mashup @ab43b8a (Apache-2.0)
  + SK8V's 49 patches (tools/fetch-upstreams.ps1, tools/prepare-skate-overlay.ps1, tools/build-rust.ps1 in sk8v-ref).
  Data: tools/skate/prepare_skate_only.py (Blueprint) runs only SK8V's Skate stages from the extracted disc ->
  Music/Blueprint/skate-data (skate-data/assets 205 MB, audio 1.3 GB). Added to the runtime (sk8v-ref, ours to keep in a
  fork): sv_set_world_triangles(rt, xyz*9 per tri, materials|null, count) -> StaticWorld.host (world.rs), Job::HostWorld
  (worker.rs). Test: rust/skatev-runtime/examples/flat_test.rs (200 m floor, virtual pad: A pulses = push): status
  READY after ~12-15 s preload (activate only when READY or it returns 0), ACTIVE, rides at z 0.09, pushes to 8.5 m/s,
  falls off the floor edge, air reset after 5 s. Coordinates are GTA space (metres, Z up) at the API.
- 2026-10-17 Skate 3 in Rec Room (patch src/skate/): Skate.cs (runtime load at room entry, F9, world from
  MarioWorld.Collect -> sv_set_world_triangles with winding flipped, activation 0.6 s after the world, room change
  clears the world, stance = runtime recreate with flag 8), SkateBoard.cs (board built from
  <data>/private/board/board-materials.json + PNGs, one mesh per board joint, lit AG/Standard-Opaque, placed by
  sv_get_skater_joints; skate->unity for a joint-relative vertex = (x, z, y) of inverse_bind*pos), SkateBody.cs
  (joints, chest facing, floor clamp), SkateCamera.cs (Skate's camera, own-avatar layers), SkateAudio.cs (AEMS per
  emitter -> 3D AudioSources, stopped on End), SkateTrickHud.cs (trickdisplay2 draw list via an ortho camera),
  SkateMenu.cs (watch page: stance, avatar show/hide, camera, posture, riding style), SkateHud.cs (message line).
  Runtime additions in sk8v-ref: sv_set_world_triangles, sv_get_skater_joints, sv_get_skater_joint_name.
  TODO: head/hand/finger takeover, session marker HUD + clearing on room change, board/deck customization, relay,
  Skate 3 font on the page, manual camera zoom (log the FOV), choppiness (interpolate between ticks), Mega Park later.

### Skate fixes (2026-10-17, later)
- Mouse look: SkateRig turns PlayerHead to the skater's facing every LateUpdate.
- Terrain fall-through: skate Collect uses ProbeWide (±32 m, 1.4 m step); world refresh at 12 m (was 20).
- Props: physics bodies are never skate ground now; your own avatar's colliders are off while skating (SkateRig.Hold).
- Avatar lag: the Player transform is also offset in Late to Skate.Want, so it draws on the skater the same frame.
- Hall of Meat stays up until the skater is back on the board (SK8V HomShow design), not a bug on our side.
- Owner tag: the name tag is a separate (PlayerIdentity), not under [Player]; Labels() now goes through PlayerRoleModel.NIPFEPAPDBM (its Player) and its RoleLabelsCanvas/DevLabel.
- Avatar cut off from RR animation while skating: PlayerBody.headWalkAnimator off, bodyWeightFollowTime ~0, AddCollisionDisabled(token).
- Bail mapping: SkateRig.Late moves the whole player so PlayerHead sits on the skater's HEAD (even below the floor clamp), head turned/tilted by NECK->HEAD, body hung from the head by the neck offset measured at Hold, tilted along HIPS->SPINE3.
- Owner tag v2 (own object): PlayerRoleModel's role check answer (closure NFLBMJLMEHM.HMNDFDOPAIM(bool), +0x10 model, +0x18 mode) is forced false for mode 3, so the game's DevLabel never shows "Volunteer Mod". BlueprintOwnerLabel = DevLabel copy built inactive with its PlayerRoleModelController stripped, blue text, shown for mode 3 owners. Decompiles: kb/decomp/player-role*.c.
- Rig v3: PlayerBody.UpdateBody skipped for your own body while skating (prefix). Head/body/hands turn with their skater joint's rotation (HEAD, SPINE3, LEFTHAND/RIGHTHAND) times a calibration taken on the first skating frame (SkateRig.Cal), so nothing is re-derived per frame (the bail flips).
- Coffin: SK8V's scoring catalog lists "coffin" with the grabs (entry 60), and the landing code only treats a coffin from air or a grind specially; a flat-ground coffin likely doesn't score. Unconfirmed against retail.
- TODO Maker Pen Skating droppers: must be real saved Maker Pen objects (lunar).
- Choppiness: sv_get_skater_joints returned the raw latest tick while sv_get_output's camera is blended and one step behind (Shared::at_step). Now Shared::joints_at_step + lerp/slerp by the same blend; flat_test prints joints (36, following the root). Runtime DLL redeployed.
- Finger curl (SkateFingers.cs): Skate's skeleton has no finger joints (36 joints, hands end at the wrist). Mitten bones Hand.Finger.1-3 / Hand.Thumb.2-4 bend about an axis worked out from the rig (sign: tip towards the thumb root); 22 deg riding, 78 deg gripping when a hand is within 16 cm of the truck-to-truck line (grabs).
- Q/E icons: they are [ControlDialogsCanvas]/HandActions Left|Right (not [ControlElement] Gestures, which is the right radial cluster). Hidden while skating, restored on End.
- HOM: kept Skate 3's behaviour (stays until back on the board), per lunar.
- Session marker: Skate's sim already had it (LB + d-pad down place, LB + d-pad up hold to return). Added to the overlay crate (build/overlay/skate/crates/skate-host: session_marker::Runtime::ui/clear, bridge::Session::marker_ui/clear_marker; NOTE the overlay is regenerated by tools/prepare-skate-overlay.ps1, re-apply if it is) and runtime exports sv_get_session_marker / sv_clear_session_marker. SkateMarkerHud.cs draws private/session-marker/hud.json (Skate's quick menu) while LB is held; place/return rows dim when unavailable; cleared on room change.
- Torso twist: (PlayerBodyParts)/Torso and /Head are Rigidbodies too (interpolated torso drawn where physics had it). Hold now makes every Rigidbody under the player kinematic with no interpolation and disables every RecRoom.RigidbodyEx; torso also placed via bodyRigidbody.
- Takeover (freeze, camera, rig, HUD) moved to Skate.TakeOver, run when the status first reads Active (was at RequestActivate: stale camera + frozen while "loading").
- Y on the board (lifecycle phase 4 Released, sv_lifecycle_get_state) ends skate mode: was the "broken third person" walking skater.
- Screen HUD while skating: [ControlDialogsCanvas], Global Left cluster, [NewTouchControlsCanvas], --- Cursor --- hidden; Global Right cluster (player preview, mic, emotes) kept.
- Reverted: Y no longer ends skate mode (lunar wants Skate 3's walk-with-board). GetLifecycle kept for later use.
- Facing rewrite: SkateBody.Chest = up hips->neck, forward = cross(RIGHTARM-LEFTARM, up) signed by the toes (GTA->Unity is a mirror, so the shoulder cross alone pointed backwards: the head faced away). Per-joint calibration (SkateRig.Mapped/Cal) removed; head/body/hands face from the chest frame every frame.
- TODO board customization: must sync in multiplayer (each player's deck/trucks/wheels choice travels with their skate state), per lunar.
- HUD add colour: Sprites/Default only multiplies; draws with add (Thrasher logo = black*tex + white) now use a CPU-baked texture copy (rgb*mul + add, alpha kept; mul alpha on the material), cached per (texture, mul, add) quantized to 1/63, cap 96.
- Jump bug: head height and the body's hang under the head were measured at get-on (mid-jump: body lagging, floor far). Now SkateRig.Standing measures both while not skating, only after the head has been still 0.35 s.
- HOM flip: the toe-signed facing re-decided every frame and flipped with flailing legs. Sign now settles after 30 clear frames (|dot| > 0.6) and stays until the next get-on (SkateBody.Unsettle); flat Facing keeps the last clear direction when lying face down/up.
- Skate font: SkateFont.cs builds a TMP_FontAsset at runtime from the player's prepared futuraheavy bitmap font (private/hud/runtime/trickdisplay.json "Futura Std Medium": metrics, glyph atlas_bounds, character map; atlas .rgba) with the game's TextMeshPro/Mobile/Bitmap shader; applied to the Skate page via new WatchPages.Page.Drawn / Dressed hooks. Untested in game.
- Rig offline check: sk8v-ref examples/rig_test.rs (scripted push/ollie/fall/Y off/walk/Y on, joints.csv) + tools/skate/rig_check.py (the patch's Chest/Facing/head/hand maths in numpy). Result 2026-10-17: sign settles +1 in 0.5 s and stays; 0 chest/flat/head flips; 0 undefined head directions; pops only at the ollie pop, the post-bail recover teleport and walk start (Skate's own motion). The test wall's winding faces the wrong way (the skater passes it); fix if a wall bail is needed.
- BUG (noted 2026-10-17, lunar): watch home background shows no scrolling logos (blue gradient only) in this theme. Look later.
- Skate multiplayer (SkateNet.cs): rides the Mario relay as op 3 events (no server change): kind 8 pose (226 bytes: version, flags board/hidden, grips, head/torso/hands + 7 board joints as f32 pos + i16x4 quat, room metres) at 30 Hz from SkateRig.Late; kind 9 gone (Skate.End). Receivers pose the skater's real RR avatar: their PlayerBody.UpdateBody skipped (SkateRig prefix via SkateNet.Skating), rigidbodies kinematic, RigidbodyEx/walk bob off, eased between the last two poses; board = SkateBoard.Spawn copy from the receiver's own Skate data; fingers via SkateFingers.Set; 3 s stale timeout. Untested (needs two games).
- Font NRE: a TMP_FontAsset from CreateInstance lacks inner tables; now Instantiate(the page's own font) and swap tables in, game font as fallback, kerning pairs cleared.
- Get-off ground clip: End now RequestMoveTo's you onto the floor under the skater (while skating the player root sits as low as the skater's crouch puts the head).
- Avatar scale: Skate's skater is full size with legs; a RR avatar has none and hung a leg-length over the board. The pose is now scaled about TRAJECTORY by config Skate.AvatarScale (0.62); a gripping hand goes to the real grab point (lerp by grip); head takes half the neck tilt. Board untouched.
- Terrain: TerrainCollider now gives real heightmap triangles (TerrainData.GetHeight per sample, 1 m cells, 32 m reach) instead of ray-probed patches (the HOM ragdoll fell through their gaps); other unreadable meshes probe at 1.0 m.
- Maker Pen Skate 3 props: research + plan in kb/systems/maker-pen-props.md. Saves store SpawnableToolConfig.UniqueId (field 11), so own configs with fixed GUIDs can save like real props. Pieces extracted: tools/skate/prepare_park.py -> skate-data/.../private/park (652 pieces, 207 textures). Next: configs + prefabs + palette category.
- Skate 3 Maker Pen props v1 (SkatePark.cs, untested): one RuntimeSpawnableToolConfigAsset per prepared park piece (652), UniqueId = MD5("blueprint-skate3-park:"+id) GUID, Category 16, prefabName "BlueprintSkate3/<id>". Hooks: DHMKFOKBAMB.BOPDAAOFEBB postfix (GUID dict), KPHLDNAOBOP/JAPAMIKAAFO prefix (category 16 list), EEACNDKFDDJ postfix (CategoryConfig "Skate 3" into Furniture's group); DGPPJJOFMJJ FBJEGBDELKP/NMONBJKILOB/IGDAMJMMDKO(3) prefixes build the prefab lazily (clone of the first Maker Pen furniture prop under an inactive holder, its renderers/colliders off, the piece's meshes + MeshColliders added, kinematic) and register it via IGDAMJMMDKO(name, go). Decompiles: kb/decomp/spawnable-registry.c, spawnable-prefab.c. Risks: anything else indexing per-category arrays by 16; palette image (paletteImageReference null).
- Props test 1: they show in search (registry/dictionary fine), but select-one-selects-all + no spawn + prefab never requested: every config read back an empty GUID (SerializedGuid re-reads its `bytes` when copied; only `_value` was set). Now bytes set too. No previews yet (needs per-prop pictures).
- Avatar full size on foot: Skate.OnFoot (lifecycle phase 3/4) eases the avatar scale to 1 while walking with the board.
- Props select-all/no-spawn root cause: the game identifies every prop by MBDDCNOKKCI, a fixed enum (0..565) mapped from GUIDs in DADJGGDAMKB.PNEBBMLGIEB / CFABAMKLMFI; ours read -1. Now numbered 20000 + catalog index in both tables (same on every PC: same game data).
- Rig v4 = puppet (SkatePuppet.cs): a look-only copy of your avatar's head/torso/hands (MonoBehaviours, joints, colliders, rigidbodies and everything but Transform/MeshFilter/MeshRenderer/SkinnedMeshRenderer stripped; LOD1+ renderers off), posed life size from the skater (head at HEAD+neck*0.09, torso hung by the standing neck offset, hands on hands, finger curl). Real avatar hidden, held still, only RequestMoveTo'd for the network. No scaling anymore (Skate.AvatarScale removed; no player-root offset). SkateNet sends the puppet's transforms.
- Quick fixes: difficulty easy (sv_set_difficulty 0; was 1 = normal), cursor shown while the watch is open in skate mode, stale "still loading" status cleared once Ready, F9 world wait 0.6 -> 0.25 s.
- TODO marker sounds: SK8V/donor emit SessionMarkerAudio FE event ids (0x0d6c88a3b91c828f, 0x66b3afe3b602918c, 0x7f135f9fd28f7f21) with no consumer anywhere; needs Skate's FE sound player.
- BUG noted (lunar): quests have no music at all (not even overridden by custom login music). Look later.
- TODO props previews: per-prop palette pictures.
- Props "None" root cause #2: number -> config goes DADJGGDAMKB.CFABAMKLMFI (number->GUID) -> DHMKFOKBAMB.OGHPCCNIKNE(guid, check=true) which needs PHMAKHCDOFN.AHFDLJGKMIK(asset) (stable hash valid) else logs and returns null. Our made-up SHA256 failed. Now StableHash = PHMAKHCDOFN.EDGGNGEMHGD(asset) (the game's own hasher, after Seed), plus a postfix net on AHFDLJGKMIK for our asset pointers. Numbers confirmed working in log (table 567 -> 1219).
- Puppet NRE: LODGroup.GetLODs() threw on the inactive copy; LOD levels now read from the live part and matched in the copy by path.
- TODO: "Skate 3" tab in the palette search's top filter row (Circuits/Components/Inventions/Props/Shapes: MakerPenPaletteSearchModel.subTabRoutePairs) if lunar still wants it after the Props row works.
- NEVER hook CreationManager.InstantiateRequestForSpawnableToolType (Nullable<Guid> arg): Il2CppInterop's trampoline NREs on every tool spawn -> joining a room bounces to login. Removed 2026-10-17.
- Props "Network error" root cause #3 (from the forwarded game log): "Failed to retrieve prefab BlueprintSkate3/<id>": DGPPJJOFMJJ.IGDAMJMMDKO(name, go) returns early when its second table (+0x18 CPIKLLEJINN) is null. Now the prefab goes straight into GJFPINNBENN (+0x10) and/or CPIKLLEJINN (created if both null).
- Puppet: only LOD0 avatar meshes copied (LODGroup levels >0 from the live avatar, plus a _LOD1+ name check); MaterialPropertyBlocks copied per renderer and per material (the face); head nod 0.25.
- Props identity (the bookshelf saves): a prop's identity is SpawnableTool.typeId (SerializedGuid; Tool.get_SpawnableToolType is looked up from it, cached at Tool+0x38 by Tool.JPFPEPBIIEJ). The copied prefab kept the base's, so save/clone/invention made bookshelves. Now set to the piece's GUID (with bytes).
- Props: Object Dropper only (catalog kind "dynamic": DMO_* 119 pieces), no Create-a-Park statics.
- Props previews: SkatePreviews.cs, prefix on ImposterRawImage.Set(FPHOHHJGEEN) (key = FPHOHHJGEEN.KDHKMLHKIIB, matched against prefab name / Skate3_<internal> / internal / guid); renders each piece once off-screen (preview layer, spot light on the camera) to a 256 RGBA texture and calls ImposterRawImage.Set(Texture). Unmatched skate-looking keys are logged.
- NEXT (lunar): board customization (decks/trucks/wheels, saved, synced in multiplayer).
- QUEUED (after Skate 3 is signed off): Portal 2 portal gun tool (backpack, equip/favourite, pull from back), seamless portals (walk/throw/push through, half-in hand visible out the other side). Assets from the player's own Portal 2 install. Memory: blueprint-portal-gun.
- Puppet hands: the real Hand SMRs have 0 materials (local hands are drawn by LocalMeshes); copied hands get LocalMeshes_LOD_0's hand/glove material (or its first). Torso leans half the skater's spine (Slerp(up, spine, 0.5)).
- Lag spikes: trick HUD tint key coarsened to 1/15 (1/63 baked new textures every frame of an animated colour); "[Skate] slow:" lines when the trick display or the room collision rebuild takes > 8 ms.
- Puppet round 11: LOD filter keeps renderers also in LOD0 (face + hands were in LOD0 and LOD1 and got switched off: "on False" in the face report). Neck = PlayerBody.neckVerticalOffset/neckHorizontalOffset (logged "[Skate] neck:"), not a standing measurement. Torso upright like RR (no lean) until the skater's spine tilts past 35 deg (full by 70: bails/lying).
- Lag: trick display tint now bakes only the UV patch a draw uses, integer maths (whole-atlas bakes were 68-237 ms per colour); terrain heights sampled once per vertex (dictionary) and reach 24 m (rebuild was 75 ms).
- Previews: hooked ImposterRawImage.SetInternal(FPHOHHJGEEN, Texture) too (the palette calls it directly), with a re-entry guard.
- Mega Park (in progress, paused): DIST_MegaPark is only the Create-a-Park stadium shell (6 models, 14k tris, 15 textures; extracted to skate-data/work/megapark/cache via donor prepare_mega_park.py). Obstacles aren't in worlddmo/missions; Skate 3's Mega Park is a Create-a-Park venue. Plan: Blueprint room ^SuperUltraMegaPark built client-side from each player's own dump (not an RR Studio bundle: that would ship retail content); obstacles from park pieces. Need the obstacle layout source next.
- Mega Park correction (lunar): it's part of the University district of the story map (worldDIST_University.big), Skate 3's most iconic spot, not the Create-a-Park venue. Paused until the Skate 3 palette row/tab work is done.
- Palette groups are only GAGDETS(0)/PROPS(1) (SpawnableToolCategoryConfig.CDOIJPEHNOM); search items are tagged [[groupName, categoryFriendlyName]] (FEAFHLEHFNO.CNBBGDKOFAM, key "group/category"). Props tab rows likely read the SpawnableToolCategoryConfig asset (DHMKFOKBAMB.GIAKHALCKAG / FEEAIFIBBGC) CategoryConfigs directly: Skate 3 CategoryConfig (Group PROPS) now appended to that array (logged "[Skate] the Skate 3 row is in the game's category list: ..."). Search top tabs are the fixed MakerPenPaletteSearchModel.CLJIINKKMPC enum + subTabRoutePairs: a Skate 3 tab is a separate job. Don't Harmony-hook CNBBGDKOFAM (ValueTuple struct return: same marshalling risk as the Nullable<Guid> crash).
- Puppet: inner part rest pose recorded while standing still (SkatePuppet.Remember from SkateRig.Standing, every 3 s) and applied to copies (head position was random: copied mid-animation).
- Search-bar Skate 3 tab: DROPPED (lunar). Keep only the Props-tab row.
- Puppet: face shows now (LOD fix). Reverted upright torso (lunar: body must move with animations) -> torso lean 0.75 of the skater's spine; neck back to the measured standing offset (x zeroed) since RR's neckVerticalOffset/neckHorizontalOffset left head and body apart. Hands still invisible: per-hand renderer report added ("[Skate] the skater's Left hand: ...").
- Props tab row: rows are UI objects bound by name to MakerPenPaletteSearchModel.GetPropListByCategory(category, ...) (0 direct callers: RRUI binding). SkateRow.cs clones the Kitchen row after it, renames title and every string field == "Kitchen" (Il2Cpp reflection) to "Skate 3", toggles it to refetch. Logs the fields changed.
- Still pending: watch background logos (lunar re-reported).

## Master + Skate 3 volume sliders (2026-10-17)
- `patch/src/MasterVolume.cs`: Settings > Audio gets a Master row, copied from the Music row in a `Slider.OnEnable` postfix (before the page is first drawn, so it never pops in).
- The game's `VolumeSliderImpl` Type enum has Overall = 0, but nothing uses it. Our row is answered in prefixes on `LIOBGIFKGDG` (refresh) and `CABABDGGBPC` (changed), which find it through the impl's slider (+0x30). It sets `AudioListener.volume`, saved in PlayerPrefs `Blueprint.MasterVolume` and applied at start.
- Skate 3 row (last): `SkateAudio.Level` multiplies every Skate 3 emitter's volume, PlayerPrefs `Blueprint.Skate3Volume`.

## Skater rig (2026-10-17)
- Neck: a fixed `_neckOffset (0, -0.55, -0.03)`, nothing measured per player. lunar signed it off ("finally its good").
- Hands: the local hand SMRs have no mesh, because first person draws them in `LocalMeshes_LOD_0`. `SkatePuppet.FirstPersonHands` copies that SMR onto the puppet hand copies; any bones outside the copies go to a zero-scale bone, so the forearm collapses away.
- Previews: the requests for our props have a null key. They're now matched by the card's title (`SkatePreviews.Title`). Still unconfirmed.
- Queued (lunar, after their usage resets): rework the Skate 3 watch page, with deck, truck and wheel search plus previews. The watch font is still slow to load.

## Portal gun v1 (2026-10-18)
- Assets: `tools/portal/vpk.py` extracts from Portal's VPK, `mdl2bp.py` converts MDL v44-48 to JSON (bones, skinned mesh, animations), and `pack.py` packs everything into `patch/native/portal/portal.zip`. That zip is gitignored, embedded in the DLL, and credited to Valve.
- Shaders: `unity/portal` (Unity 2020.3.33). The batch build `BlueprintPortalBuild.Bundles` produces the `blueprint-portal` bundle.
- Patch (`src/portal`):
  - `PortalGun` adds backpack tool type 4, made from the Feedback Tool prefab, and answers the prefab cache for `BlueprintPortalGun`.
  - Input: click/trigger fires blue, right-click or A/X fires orange, R fizzles both.
  - Network: MarioNet events 12 (place), 13 (reset), 14 (shot).
  - `Portals`: one oblique-clipped camera per portal (per eye in VR), and a frame of boxes around the hole when the wall is off.
  - `Through`: the player teleports via `RequestMoveTo` and gets the rotated velocity back via `RequestAdditionalArbitraryVelocity`; rigidbodies teleport (owner only) with a visual copy while half through.
- Not done yet: the VR hand coming out of the other portal on its own (avatar clipping).
- Not shipped yet: the patch has to be published from the launcher page.

## Rainbow hair dye (2026-10-18)
- `patch/src/HairRainbow.cs` adds a "Rainbow" dye (GUID 6c0f5a1e-0b1d-4e2a-9a7c-7a1b0e5ed0a1) to `HairColorVault` in an Awake postfix: added to the DyeColors list, the all-colours list and the by-id dictionary.
- The server stores HairColor as-is, so other players with the patch resolve the same GUID and see it too.
- The dye's colour is a marker, (0.996, 0.004, 0.502). Each frame, every player material colour property that equals the marker, plus the swatch Graphics, gets an animated HSV rainbow with breathing brightness, plus emission where the shader has it.

## Where things stand (2026-10-18, lunar on a break)
- **Portal gun:** works.
  - The backpack entry (type 4) is behind config `Portal.InBackpack`. It spawns separately from the game's tool loop, using the backpack's spawn data (Owner actor, Purpose 1, SuppressAnimInOut). Without that data no spawned tool can be picked up, the real Feedback Tool included.
  - Its own prefab (cloned from the Feedback Tool) keeps the clipboard renderers, giving them gun-sized ghost meshes for the "is it on screen" checks. The FeedbackTool script is destroyed.
- **Untested since the last build:**
  - Desktop clicks: the holding hand's mouse button fires blue, the other fires orange.
  - Whether the gun's sounds and animation play. Use the Probe report `sound`.
  - Bucket travel. Use the Probe report `through`; last time nothing was detected, but that session only had an orange portal.
- **Portal view:** the clip mode switch is in Dev Tools > Portals (this side / other side / off). Find which mode shows the room right; walls showed as sky. The `hidden` report lists renderers the game's culling switched off.
- **Not done:** the VR hand appearing through the portal is drawn (YouOut). Also not done: the gun's glass core material, prompt labels ("Comment" text), the backpack card picture, and the grip angle check.
- **Rainbow hair:** done and optimized (`HairRainbow.cs`).
- **Ideas lunar raised:**
  - Frutiger Aero theme for the game.
  - A spatial rainbow gradient hair shader (only if wanted).
- **Probe:** 127.0.0.1:7341, config `Debug.Probe`.
  - Reports: backpack, grab, portals, through, hidden, sound, test-real, test-clone, portal-on, portal-spawn.
  - Deploying only works while the game is closed.

## Holotar overhaul (started 2026-11-11; builds, NOT seen in game)
- patch/src/holotar/HolotarLength.cs: Slider3D row (copied from [spectatorstreamerscreen] FieldofView) on
  [HolotarStartRecordingScreen], 5-120 s, config Holotar.RecordSeconds; sets RecordableObject.maxRecordingDuration
  (offset 0x50; CV2 ships 300) and calls TryFinishRecording when progress hits 1. Layout: DetailPanel moved to -35/100 high,
  row at y 240 on the 800x450 screen (guessed from data, check in game).
- patch/src/holotar/HolotarSkate.cs: postfix HolotarPreviewPuppet.EEMNNAEEJNO(pose, part) puts the preview puppet's
  head/torso/hands on SkatePuppet's while skating, so recordings carry skate poses. Mirrored: x reflected, hands swapped (assumed).
- Still to do: board + Mario + grabbed objects need a Blueprint side track saved with the holotar (server-side, keyed by blob
  name from HolotarBase.MasterSetResourceBlobName) and drawn on HolotarPlaybackPuppet.
- Skate hand: lunar rejected mirroring the copy (mismatched gloves). Unmirror call removed; real cause still open.
- 2026-11-11 later: slider rebuilt from the holotar's own DetailPanel + the Slider3D alone (events emptied: the first copy
  fired SpectatorWatchUIFlow FOV/360 code), handle paletteClass = RecordButton's. Holotar skate pose now an offset from
  your own part (world placement put the head far up). Skate hand: copy's x flipped when its handedness (matrix det)
  differs from the game's part. Built, waiting on deploy (game was open).
- Maker Pen softlock: Advanced Creation Mode = player setting MakerPen_UseProUX; set False for account 2 in the DB.
  Pro UX UI logs "missing PaletteTheme reference" on [ToggleChip] tabs - the real fix is still to do.
- 2026-11-11: Del = gibs (patch/src/gibs/Gibs.cs): avatar baked + cut on a 12 cm grid into physics chunks, synced as
  MarioNet event 20 [seed]. Blood (Blood.cs) uses our own shaders, unity/blood -> bundle blueprint-blood (embedded from
  patch/native/blood): BloodDecal (procedural pool/splat/run, spread, wet relief, drying) + BloodLiquid (stretched
  particle streaks). Sim: gravity + raycast per step; splash crowns on hard hits; landings merge into nearby marks.
  Built, NOT seen in game. Keys: F6 Mario, F8 Mario, F9 Skate, F3 taken; full-body test is a Redline button (Players tab).
- Full body v1: (playervalidationfullbodydummy) + its PlayerAvatarDisplay dressing (SetCustomizationSettings +
  FNBOEDMCAJB(items,false,NCNAEMDIGDO,true)), VRIK effectors HeadEffector/LeftHandEffector/RightHandEffector on the
  player's PlayerHead/PlayerHand. Not seen dressed yet.
- 2026-11-11 portal pass (built, not seen): oblique clip skipped within 0.25 m (view clipped when walking up); rim
  inner band thinned (hazed the view); eye crossing = segment last frame -> this frame vs the plane (fast loops missed
  the crossing, fell through the floor), mouth reach 2 + 0.12*speed, exit speed capped 32 m/s, speed re-applied after one
  fixed step (was 50 ms); held (kinematic) things get a ghost through the portal; own renderers refreshed 4x/s.
  Gun: model axes measured from bones (barrel +x, up +y, hand on Base), holder takes RightHandPickupTransform's
  rotation, spring recoil on every shot, glass core Sprites/Default tinted by shot colour, normal map, no alpha clip.
- Blood bundle: built in unity/blood it was rejected ("not compatible with this newer version"); built in unity/portal
  (Assets/Blood + BloodBuild.cs) instead. Gibs: clothing off whole (submesh islands), skin chopped + flesh lining, hair
  vanishes, pieces on a layer the floor collides with, Del again = back together (event 21).
- Full body: dummy body + skin from whole avatar, bean torso bone folded (PlayerAvatarDisplay.torsoRootBone), hand/head
  rotations calibrated from finger/thumb bones, root placed before effectors. Not seen yet.
- 2026-11-11 custom cheer badges (server needs a restart): src/badges.js (custom_badges + badge_grants tables, numbers
  from 9100, everyone or granted), feed /blueprint/badges/v1 (+ /:n/image, "wearing" map), panel Badges tab (admin.js
  badgesPage), routes /admin/api/badges*, progression badgeRefusal -> mayWear. Patch Badges.cs: sprites into
  CheersBadgeConfig, HasEarnedCheer postfix, picker options cloned from Developer, name tag icon cloned from Creative
  shown from the feed. test/badges.test.js. Not seen in game.
- Skin builder name bug: the builder redraws after each action and refilled the name box from the saved name; typed
  names are now drafts (skinNameDrafts) until Save.
- Holotar extra track: patch holotar/HolotarTrack.cs records Mario pose (MarioNet.LastPose), board joints, held tools
  (mesh/material names) at 20 Hz in the recorder's coordinateRootTransform space; uploaded on
  HolotarBase.MasterSetResourceBlobName to PUT /blueprint/holotars/v1/<name> (server src/holotars.js); played on
  HolotarPlaybackPuppet.LateUpdate keyed by holotar.MKNFEAGIEOG (assumed = blob name: check the log line
  "extra track for the recording X"). Outfit changes mid-recording: NOT done.
- Badges, later the same day: roles per badge (custom_badges.roles JSON; feed "allowed" includes role holders),
  colored toggle (custom_badges.colored; off = copy the name tag's Creative icon tint), the game's own six exported to
  data/badges/base/*.png (downloadable in the panel; per-badge "keep its own colours" in builtin_badge_colors, patch
  keeps those icons white every frame), instant sync (UpdateSelectedCheer postfix -> re-read + MarioNet event 22),
  picker row moved into a ScrollRect + Scrollbar (Badges.Scroll) instead of widening the dialog. Panel tabs renamed
  Custom Skins / Custom Clothing / Custom Badges. All built, server needs a restart, nothing seen in game.
- IDEA QUEUED (lunar, 2026-11-11): new clothing type "Costumes": full player models ported from other games (first:
  TF2 Soldier) worn in Rec Room with their own animations driven by everything you do (walk, jump, grab, emotes),
  plus optional game mechanics (rocket jumping, rocket launcher/shovel working with paintball/quests, balanced).
  Not the same as src/tf2 (that runs real TF2 hidden beside RR). Builds on: VRIK driver from full body, Source model
  pipeline from portal (mdl2bp.py + GunRig), Skate puppet's "hide avatar, draw replacement" approach.
  lunar's clarification: a costume fully replaces your player AND its mechanics (movement, abilities, weapons), works
  like the game-mixing modes (Mario/Skate: in and out from the watch UI), and can be anything: TF2 classes, HL2
  characters, VRChat avatars, etc.
- Portal "only sky" view: Portals.Eye picked the highest-depth screen camera, which can be a UI-only camera; now only
  cameras drawing the Default layer qualify (logs "[Portal] seeing through camera X").
- 2026-11-11 (late): portal view camera = enabled camera nearest your PlayerHead (re-checked each second; the plain
  "Camera" picked before rendered from elsewhere: sky + ground). Travel push waits for the move to land (jolt).
  Off hand restricted while holding the portal gun (no point gesture on right click). Blood: wall hits splat then
  leak (Leaks), marks 400 / 180 s. Portal gun = [paintballgun] + model on its Gun bone (world scale 0.9, forward =
  handle->barrel). Through.Note also logs (why throws fail). Queued from lunar: M radial menu (explode, skate, mario,
  portal gun, FBA debug, own icons), portal gun dynamic core material + particles, world model at range/third person/
  dropped (later), two-handed hold pose, real portal-style walking through.

## M / N radial wheel (2026-11-11; builds, NOT seen in game)
- patch/src/RadialMenu.cs: clones the game's RadialShortcutMenuView, feeds it our page via DisplayPageConfig and
  aims with UpdateHighlightedEntry(mouse delta); release M/N or click picks, Esc closes. Off in VR, TF2, with a menu open.
- M: Explode/Pull Together, Clean Up, Skate 3, Mario 64, Portal Gun (backpack UseTool, like Maker Pen), Body Debug -> N page.
- N: Swap Body, Rescan, Body Report, Back. Icons: patch/tools/radial_icons/icons.py -> patch/res/radial (game-icons.net
  CC BY 3.0 + our own star and portal gun; credits in CREDITS.txt). Unknowns: whether the camera still turns while aiming.

## Ideas queue
- Vehicle overhaul (lunar, 2026-11-11): third-person driving like BeamNG/GTA, switchable views, speedometer, boost on the
  rally buggies, realistic engine/drivetrain/suspension simulation.

## 2026-11-11 later: fixes built, NOT deployed (game was open: MSB3021)
- Radial: game cursor via CursorSystem.ILDMJJJBNLN(RadialMenu config CursorSettings, owner, 11) + DMHGLHCFGBG each frame,
  direction via RadialShortcutMenu.GGEJKOHCKHG, Open() + scale ease-in; page turns no longer lock the wheel.
- Portal Gun entry: UseTool(type, true) (the bool is "into the hand"; false only spawned it).
- Gibs: skin chunks closed with flesh fans to a core point (were open sheets). Blood: cap 1200, specks dropped when full
  instead of evicting old marks.
- Skate hands: skater hand animators fed every parameter/layer weight of the real hands; OpenClosed eased to a grip on deck.
- Portal gun model: ModelInHand identity (x->z turn pointed the barrel left in game). Unverified.
- STILL OPEN: right-click off-hand still points; two-handed hold; gun materials; portal view black blobs (screenshot 494);
  FBA swap body (bean stays, only arms map, visible in Mario/Skate) - parked; Advanced Creation Mode; Skate camera
  transition (faster, smoother, view distortion); holotar sync checks; badges check.

## 2026-11-11 evening batch (deployed, NOT seen in game)
- Holotar: track now finishes when HolotarBase.MKNFEAGIEOG (recording name) changes after the start (flow/recorder never
  signalled the end; the destroyed-recorder path also kept). Sampling capped at RecordSeconds+15.
- Hair physics (src/HairPhysics.cs): Hair submesh of each avatar SMR re-skinned below a scalp line onto 10x4 spring
  strands under the head bone; verlet sim, head sphere + spine capsule collisions. Config [Hair] Physics, Bounce.
- Radial: cursor via il2cpp read of LocalPlayerController.screenController (interop type fails to load).
- Badges: name tags matched by their BaseAccountModel (tags live under PlayerIdentity_VisualRoot, not [Player]);
  worn badge from model.IsSelectedCheer; tags refreshed every 2 s / at once on change.
- Portal gun: own shader Blueprint/PortalGunLit (unity/portal, packed), shot glow on body + glass, ShotFx bolts/sparks,
  off hand pinned onto the gun for every holder (TwoHands), model pulled back 14 cm. Claws: data checked fine
  (posecheck/model space: barrel +x, claws top + two lower) - in-game claw angle still unexplained.
- Portals: faces on a free layer the view cams skip (black blobs); held tools drawn through; kinematic thrown props carried
  through (Flying); walking through carries only physics velocity (steering was double-added: the lurch).
- Holotar slider labels on even notches. Skate camera switch 0.45 s smootherstep + FOV punch/roll/arc.
- Skate watch theme (SkateWatchTheme.cs): Skate 3 page on screen -> whole watch in Skate 3 colours, Futura, concrete grain
  from BepInEx/Blueprint/skate3/concrete.png (exported via E:\Skate 3\skate 3 rust engine\src\tools\prepare_menu_movies.py
  into Blueprint/private/skate3-menus, private, never shipped).
- Perf.cs: per-system timings, log line [Perf] every 30 s, probe /patch?name=perf.
- Advanced Creation Mode research: kb/systems/proux-advanced-creation.md (agent).

## Costumes (started 2026-11-11; phase 1 built + deployed, NOT seen in game)
- lunar's spec: TF2 Soldier/Scout/Heavy/Spy as costumes (Customize > Costumes page, tab "Team Fortress 2", later other
  games); real models, viewmodels, mechanics + collision, stock weapons only, particles PORTED (not recreated) incl. blood,
  sounds, lip sync, voice commands -> RR chat, TF2 gibs + ragdolls, HUD, team colour + uber options per class, loading
  screen + customize preview show the costume, damage via RR combat (paintball/quests), saved on the server, others see
  the costume with the normal RR name tag. Unequip = your RR player back.
- Data: private/costumes (converted by tools/costumes/mdl2bp_tf2.py from the user's TF2: 4 classes + c_*_arms
  viewmodels + 11 stock c_ weapons, textures, icons/). Not shipped.
- Phase 1 (src/costumes/CostumeModel.cs + Costumes.cs): ModelRig plays Source sequences (blend grids, delta layers,
  autolayers), wearer hidden, model scaled eyes-to-head, TF2 body yaw, run/crouch/jump/land, primary bonemerged,
  RED/BLU/invun skins, MarioNet kind 30 [class, team, uber] every 4 s. Pick from the M wheel > Costumes (for now).
- Next: Customize tab (kb/systems/customize-costumes-tab.md), first person viewmodels, TF2 movement + hull, weapons,
  particles (PCF port), sounds (game_sounds scripts), HUD, damage/combat, gibs/ragdolls, lip sync (phonemes in WAVs),
  voice commands, server persistence (player setting), loading-screen/customize preview.
- Costumes, later: winding flip removed (TF2 converter winding is right: faces were inside out). Server: costumes table
  + /blueprint/costumes/v1 (hub-authenticated, test/costumes.test.js passes; live server NOT restarted, lunar to restart).
  Patch saves/loads via that route, asks for everyone in the room every 5 s. Customize > Costumes page
  (CostumesPage.cs: Torso page shell via WatchPages.ShellName/Native, chip on every category page via WatchPages.Made,
  tab "Team Fortress 2", option chips RED/BLU/Ubercharge, cards = [AvatarCustomizationItemCard] with TF2 class_sel art).
  Avatar previews (AnimatedPlayerPuppet: Customize, loading screen) show the costume.
- 2026-11-11 night, from lunar's test: PERF patch was 21 ms/frame (Perf.cs): scene-wide FindObjectsOfType in
  Owner (4/s), Badges, PortalGun, FullBody, Holotar, Costumes (every frame), Hair (all SMRs). Fixed: SceneCache.Players
  (1/s shared), intervals 2.5-3 s, SkateWatchTheme cached root, hair scans players' meshes every 3 s (LOD_0 only).
- ProUX: its world-space canvases have worldCamera null ("camera none") -> nothing hit; patch now assigns
  "Controller UI Camera" while active. Off-switch hook fixed (getter found via AccessTools.Property "IJJMPLLEDHF").
- Hair: long = hangs below the chin (lowest head-skinned non-hair vertex), swing starts chin-0.06; damping .26-.42,
  root-firm, 55 deg bend limit, per-step speed cap (jump bug).
- Costumes: winding flip restored (converter winding opposite to Unity's: 0.4% agree with normals). Flat red/blue =
  TF2 diffuse textures are flat; TF2's look needs its shading (VertexLitGeneric: normal map, half-lambert + lightwarp,
  phong, rim) -> TODO TF2 shader. Crouch no longer rescales. Page: localisation parts removed (chips said "Custom"),
  class art in [RecNetIcon]/Mask/Image, price/ink hidden.
- TODO (lunar): costume must REPLACE the player (TF2 movement/controller, not overlay on RR's animated avatar); uber =
  TF2 invun look (not flat blue); radial menus must be the game's own (DLCKEPLCPJM session: AddPage + OpenRadial +
  ScreenPlayerController.KKHHIEPEIBM registration: blocks camera, cursor) - current one has own mouse maths and the
  camera still turns.
- 2026-11-11: TF2 passthrough mode REMOVED at lunar's ask ("tf2 mode is passthrough and it doesnt even work"):
  patch/src/tf2, the two "Blueprint + TF2" .bat launchers and Blueprint/tf2 moved to _removed/tf2-passthrough (not
  deleted). F3 is free. Documents/source-sdk-2013 kept (TF2 game code reference for the costume port).
- Costume weapons + quests (lunar): "quests supporting costumes" = quest ENEMIES take damage from your TF2 weapons
  (GameCombatManager / Enemy damage path), plus paintball players.
- 2026-11-12 hard-implementation pass (lunar: hook the game's own events, no polling/toggling loose checks):
  ToolRegistry (Tool.Start/OnDestroy hooks) replaces FindObjectsOfType<Tool> (portal gun, holotar sampling, portal
  hand-through); HairPhysics rigs on PlayerAvatarDisplay.FNBOEDMCAJB postfix (+ once per room), Skate Begin/End call
  HairPhysics.Skating; Settings > Misc "Hair Physics" switch added on PageWrapper.Initialize (HairSetting.cs);
  SkateRow searches only the open Maker Pen menu; rainbow hair via players + watch only; holotar live preview draws the
  extra track on the preview puppet (Draw takes PlayerPuppet); portal gun two-hand moves only the off hand's "Mesh".
- 2026-11-12 fixes: Settings hair row = compact switch (Moderator Display copy) added in StaggeredPrefabSpawner.HPDMAFOFNIN
  postfix (the Misc ExtraToggles spawn); hair rigs 0.75 s after a dress (rigging mid-rebuild suspected of the room-change
  crash), validated each step, re-enable reseeds, head clearance +3 cm, dress window not cut short; portal overlap buffer
  64 -> 512 (walls/furniture filled it: thrown things never seen); holotar extra track mirrored on mirrored previews
  (IHOODCPOCNO); Costumes page: chip labels are plain TextMeshProUGUI (the game's text re-applies its word), cards 260x340
  in a grid + an Adjust row (RED/BLU/Ubercharge) under it while a costume is worn.
- 2026-11-12: holotar extra track REMOVED (lunar: "remove it all") -> _removed/holotar-extra-track/HolotarTrack.cs;
  server /blueprint/holotars route left (unused). Hair per-style fixes deferred (bob w/ bangs sticks out, feathered =
  back only, pigtails should swing). Gore sounds: asked lunar to approve OpenGameArt CC0 "Squish Sounds Effects"
  (EZduzziteh); opengameart.org DNS failed from here.
- COSTUME PORT started: src/costumes/Tf2Movement.cs = CGameMovement/CTFGameMovement port (HU units, 1 HU = 1.905 cm,
  66 tick, friction/accel/airaccel 10, air cap 30, jump 289, Scout air dash 268.3, step 18, hull 48x48x82/62, eyes
  68/45, class speeds 400/240/230/320, BoxCastAll vs Portals.Mask). Tf2Player.cs = takeover (freeze token,
  RequestMoveTo carry, first-person camera, WASD/Space/Ctrl), started from Costumes.Wear. Own model posed from the
  movement; others from MarioNet kind 31 state (yaw, pitch, vel, air/duck) at 20/s. Next: viewmodels, weapons,
  sounds (game_sounds scripts), particles (PCF), HUD, combat (players + quest enemies), gibs/ragdolls, lip sync,
  voice commands -> RR chat, uber/team per class, then the removed overlay leftovers.
- 2026-11-12 costume port, weapons: tools/costumes/ice.py decrypts TF2 .ctx weapon scripts (ICE key E2NcUkG2) ->
  private/costumes/weaponscripts; build_tf2.py -> weapons.json (14 stock weapons: damage/bullets/spread/fireDelay/
  reload/clip/projectile/effects + sounds resolved via game_sounds*.txt, 68 wavs extracted to private/costumes/sounds).
  Patch: Tf2Weapons.cs (slots 1/2/3, wheel, Q, LMB fire, RMB minigun spin, R reload; hitscan with x1.5..x0.5 falloff,
  melee 0.2 s delay 48 HU, knife backstab x6, viewmodel c_<class>_arms + bonemerged weapon on a private layer, TF2
  health 125/200/300/125); Tf2Combat.cs (Tf2Sound wav loader, Tf2Rockets 1100 HU/s, 146 HU blast 100->50%, self push
  DamageForce scale 10 air/5 ground, duck hull 55, soldier self dmg 60%, Tf2Fx placeholders via ShotFx); hits: enemies
  via MarioFight.HitEnemy (no coins), players via MarioNet kind 32 -> costumed: TF2 health/push, else
  GameCombatManager.LocalRequestMiscPlayerDamage. Spy sapper/disguise/cloak NOT done. Particles (PCF) NOT ported.
- Radial (real one): game radial session = DLCKEPLCPJM(manager, input=ScreenPlayerController.inputHandler(+0xE8),
  controller, player, EENOCBHGNFP page, GEDGEHLNGGJ button, mode); LPFKGKJPAJC opens (AddPage+OpenRadial),
  AMJAKICGJEE cancels, BOOFGHHIEIL updates. Blocker: button is an index into DMOPALDNMEG+0x40 handler array (a fake
  id throws in BGPHGFDKEPE/HJAFAILNMPO/... and in BHDLJBGKCCE callback registration). Next: drive an unused real
  button's handler from M, or prefix the input calls for our id.
- Rocket Jumper (lunar: the ONLY extra weapon, Soldier, toggled in his adjustments): model converted to
  private/costumes/weapons/c_rocketjumper.json; config Costumes.RocketJumper, event-30 flag bit 2, server option
  rocketJumper (soldier only; test updated, passes); no damage to others/self, full push, 60 reserve; Adjust chip
  "Rocket Jumper" shown only as Soldier.
- Enemy system: costumed players hit by quest enemies -> TF2 health (enemyDamage/100 * class max) via
  MarioFight.ToCostume in RequestEnemyOnPlayerDamage / MasterRequestEnemyOnPlayerDamage prefixes; TF2 weapon damage on
  enemies = damage/150 * enemy MaxHealth through MarioFight.HitEnemy (AuthorityTryApplyAttack / owner event).

## Field test 2026-11-11 (TF2 costumes, in the dorm, via the Probe's test-* reports)
- Fixed: the TF2 hull fell through the floor (box casts that start touching a surface return nothing in Unity).
  Sweeps now start 2 HU behind and skip faces we're leaving; spawn snaps to the floor by raycast.
- Fixed: shotguns (soldier/hwg) had no stats: the decrypted scripts start "fWeaponData" (stray byte). build_tf2.py matches *WeaponData.
- Fixed: clipless guns (minigun) never spent ammo.
- Passing: Soldier walk 240 HU/s, jump, rocket jump (3.2 m), slots 1-3; Scout 400 + jump; Heavy minigun spin-up then 10 shots/s;
  Spy 320 + knife; viewmodels render; M wheel opens with the game cursor and 8 entries; take-off restores the player.
- Not field tested: damage on quest enemies (needs a quest room), other players seeing you (needs a 2nd client),
  Customize > Costumes page look, hair, badges, portals.

## TF2 classes, the rest of the port (2026-11-12)
Server restarted with its own start script (new tunnel, worker address updated): /blueprint/costumes is live
(options now include rocketJumper).
New in patch/src/costumes (all field tested in the dorm through the Probe test-* reports, see FieldTest.cs):
- Tf2Audio.cs: TF2's soundscripts (13k, game_sounds*.txt: rndwave, volume, pitch, soundlevel), wav PCM + MS ADPCM,
  mp3 voice lines (NLayer). Weapons play by soundscript name.
- Tf2Particles.cs: TF2's PCF systems run from particles.json (tools/costumes/pcf2json.py) with TF2's SpriteCard
  materials + sprite sheets (particle_mats.py) and Blueprint/Tf2Sprite. Explosions (Wall/MidAir/_Jumper), rocket
  trails, crit rocket glow, tracers per weapon/team/crit, muzzle flashes, blood + surface impacts, crit_text,
  disguise smoke, medic-call bubble. Camera.main is null in RR: Tf2Particles.View() finds the screen camera.
- Blueprint/Tf2Character (unity/portal/Assets/Tf2): VertexLitGeneric phong as TF2 uses it (lightwarp, exponent
  maps, fresnel ranges, rim, normal maps), values per material from shading.json (tools/costumes/shading.py).
- Tf2Hud.cs + Tf2Text.cs: TF2's HUD from its own .res files (VGUI layout reader); distance-field panels baked with
  Source's shader maths (hud_assets.py); fonts pre-rendered to atlases (font_atlas.py) because this build can't
  rasterise loose fonts (a Unity Font from a bundle fell back to a serif). Health cross, ammo, class portrait, Spy
  disguise portrait, CLOAK meter, weapon crosshairs, voice/disguise menus.
- Tf2Voice.cs: voice menus resolved TF2's way (build_voice.py: voicecommands -> talker rules -> scenes.image ->
  soundscripts). Z opens menu 1/2/3 (Rec Room owns X and C), 1-9 says; "(Voice) MEDIC!" goes to RR chat
  (PlayerEmotes.LocalSendChatMessage); others hear it (event 35).
- Tf2Face.cs: lip sync + blinks, Source's C_BaseFlex visemes and RunFlexRules ported; flexes as blend shapes
  (flex_tf2.py writes <class>.flex.json + phonemes.json).
- Tf2Spy.cs: cloak (RMB, 10%/s drain, 3.3%/s regen, no attacking), disguise (4 -> 1/2/5/9, minus = team, 2 s smoke;
  attacking drops it), sapper held only (no buildings). Others see the fade and the disguise (event 30 flags).
- Tf2Death.cs: blast deaths gib (the .phy's break models, blood trails), others ragdoll (phy2json.py: solids,
  masses, joint limits); layer 27 so they land on StaticPhysics; 3 s death cam, respawn. Event 36.
- Tf2Net.cs: shots seen by others (event 34): muzzle+sound, tracers, visual rockets, swings.
- Random crits (2% x damage multiplier, 15% melee, 2 s streams for minigun/pistol), real backstab rule, fall
  damage, footsteps, pain lines, Heavy spun-up 110 HU/s no jump, Source fov (75 horizontal @4:3 -> 59.9 vertical)
  and viewmodel_fov 54 (viewmodel spread by the tangent ratio; a URP overlay camera broke RR's camera stack).
Not done / not verified: other players' view of all this (needs a 2nd client); quest enemy hits with the new
crit/blast paths; Customize > Costumes page look; the lip sync was verified by flex weights, not by eye.
Private data built by: extract_more.py, extract_sounds.py, build_tf2.py, build_voice.py, pcf2json.py,
particle_mats.py, shading.py, hud_assets.py, font_atlas.py, phy2json.py, flex_tf2.py, mdl2bp_tf2.py (gibs, rocket).

## TF2: PvP, kill feed, death screen (2026-11-12, later)
- Rec Room's screen buttons hidden while you're a class (Skate.Controls, now internal), top right kept.
- Kill feed (Tf2KillFeed.cs): TF2's HudDeathNotice look at the TOP LEFT, icons from mod_textures.txt +
  d_images*/dneg_images (tools/costumes/killicons.py), Verdana Bold atlas, names from /svc/accounts/account/bulk.
  Event 37. Victim sends player kills (last attacker within 10 s, from the hit packet), attacker sends enemy kills.
- Hit packet (32) now carries flags (blast, crit, backstab), class, slot, team. No friendly fire between classes on
  the same (real) team; backstabs use the victim class's body facing (TF2 players) or the enemy's.
- Death: 5 s TF2 death screen ("You were killed by", "Respawn in: N seconds"), HUD hidden, ragdoll/gibs; respawn
  resets health, clips, reserves, cloak. Remote impacts/blood (FxImpact), effects + gibs preloaded for any wearer.
Not verified (needs a second client): two classes killing each other, names in the feed for others, remote blood.

## TF2 field test 2026-11-12
- Particles: "Alpha Fade and Decay" was wrong (start_alpha used as the steady value). Now C_OP_FadeAndKill: fade in from start_alpha, out to end_alpha, SimpleSpline. Explosion coreflash/flashup were invisible before.
- TF2 camera: on a fresh launch it could copy a loading/UI camera (mask 0+22, near 0.3) instead of ScreenModeCamera -> room black from inside. Now prefers ScreenModeCamera, re-picks when it appears, re-enables the wrongly disabled one, syncs cullingMask/farClip.
- New probes: test-pfx (live systems incl. children: count/alpha/radius), test-cam, test-pos.

## TF2 camera, self-view, console (2026-11-12)
- The TF2 view now drives Rec Room's own ScreenModeCamera (pose + fov re-applied in RenderPipelineManager.beginCameraRendering) instead of a copied camera: sky, RR lighting/effects and the PiP work. Watch (cursor unlocked) gives the camera back unless the TF2 console has the mouse.
- PiP self-view ("PictureInPicture (PiP) Camera", mask 768) is posed on the class's face (Tf2Player.PoseSelfView: 1.4 m out, aim eyes-0.2).
- Tf2Console.cs: TF2 console on ~ (BackQuote). Layout 1:1 from SDK vgui_controls consoledialog.cpp + Frame.cpp + GameUI bounds (x sw/2-4o, y o, w sw/2+3o, h sh-8o, o=16*sh/480), raw-pixel metrics, TF SourceScheme colours, fonts ConsoleText Lucida 10 / Default Tahoma 16 / DefaultSmall Tahoma 12 / DefaultLarge Tahoma 18 / Marlett 14 (atlases: tools/costumes/font_atlas.py, Marlett needs encoding='symb').
  Typing goes into a hidden focused TMP_InputField (RR hotkeys stand down). Over RR's [NewScreenModeHUD] (order 32767, only sorting layer is Default) by dropping that canvas to 32766 while open.
  Commands: help cvarlist find clear echo toggleconsole hideconsole version status sv_cheats kill explode hurtme god buddha noclip impulse(101) slot1-3 joinclass jointeam say voicemenu disguise fov_desired viewmodel_fov cl_flipviewmodels r_drawviewmodel tf_use_min_viewmodels cl_showpos cl_showfps sv_gravity host_timescale tf_weapon_criticals particle_test_start/stop tf_particles_list. Cheats need sv_cheats 1.
  Probe: /console?open=1|0&cmd=...&type=...&step=±1.
- IL2CPP gotchas hit: GetWorldCorners into a managed Vector3[] returns zeros (use Il2CppStructArray<Vector3>); (RectTransform)transform cast throws (use Graphic.rectTransform).
- Untested by hand: physical key presses (~, typing, Tab, arrows) and mouse drag/resize/click; all exercised through the probe only.
- 2026-11-12 later: console drawn at canvas.scaleFactor = screen height / 720 (2x at 1440p). Added thirdperson/firstperson (cheat; cam_idealdist/right/up, wall-stopped, shows the Hidden In First Person layer), addcond/removecond/tf_list_conds (5 uber+invuln, 11 crits, 32 speed +40% cap 520, 74 giant 1.75x, 91 tiny 0.5x — size is local only), getpos/setpos/setang, cl_drawhud, fps_max, voice_menu_1/2/3, tf_respawn. Self-view: 2.4 m, aim -0.24, side 0.14.
- 2026-11-12 eyes: tools/costumes/eyes_tf2.py bakes EyeRefract's iris projection into the eyeball UVs (scale = 1/iris_scale + zoffset from mstudioeyeball_t; axes derived from the two fitted eye spheres because the meshes are stored on their side), eyeball materials -> $Iris png, iris textures clamp. Run after build_tf2.py. Pupils verified on Scout, Heavy, Spy (Soldier's are under the helmet).
- Fixed: class change while playing (console wrote MyClass directly; now Costumes.Wear + a guard restarting Tf2Player when MyClass != Tf2Player.Class). Fixed: per-class view height (65/68/75/75). Fixed: body anim set from the weapon script's WeaponType (Spy revolver = SECONDARY; he lay in bind pose before). Third person hides RR's own head (it's on Hidden In First Person too).
- Next (asked): TF2 class select / team menu / loadout 1:1. Extracted resource/ui/{teammenu,classselection,classmenu,classloadoutpanel,charinfo*,itemselectionpanel,econ/itemmodelpanel*}.res into private/costumes/src. Team menu = 3D scene models/vgui/UI_team01*.mdl with door animations; class select uses class model panels. Sticky Jumper needs the Demoman (not ported).
- 2026-11-12 pupils v2: Source's R_StudioEyeballPosition inverts again (scale = 1/(1/iris_scale + r_eyesize)) -> projection scale = stored iris_scale (1.667); zoffset not added. Eye spheres fitted with the model's radius (Heavy's shallow mesh fitted r 0.48 freely). Bake: restore <class>.json from scratchpad *.json.bak then run eyes_tf2.py.
- Console completion menu now VGUI Menu/MenuItem 1:1: width = widest item + 6 inset + 8 (Label::Content), item 22 tall, text White / armed Black on TFOrangeBright (MenuItem reads Menu.TextColor/ArmedTextColor -> SourceSchemeBase), RaisedBorder inset 0 0 1 1.
- Probe shot files land async: wait ~3-4 s before reading them (I misread a stale shot once).
- Class menu port (in progress): classselection.res read (base values; _hidef/_lodef are console-only and ignored on PC). Only scout/soldier/heavyweapons/spy (+ random over those 4) per lunar. Selection anims merged into the class jsons (selectionMenu_StartPose/Anim01|Anim0l/Idle; Spy's capitalised "SelectionMenu_"): class_select.vcd plays Anim01 then Idle. Background = models/vgui/UI_class01.mdl (materials models/vgui/class_wall, class_objects, class_select...), CModelPanel fov 16, origin (365,0,-40) angles (0,180,0); TFPlayerModel fov 25, origin (320,10,-49). Still to do: extract UI_class01 + vgui class_sel_sm_* images + loadout_bottom_gradient, render model panels to RT, buttons/labels/tips, then team menu (UI_team01 + door anims) and loadout (charinfoloadoutsubpanel/classloadoutpanel/itemselectionpanel) with Rocket Jumper (Sticky Jumper needs Demoman: asked lunar).
- 2026-11-12 pupils v3: eye_refract samples the iris at vSphereUv = corneaUv*0.5+0.25 (iris drawn 2x the projection); baked that. Lunar said v2 was way too small.
- Taunts (Tf2Taunt.cs, tools/costumes/taunts_tf2.py + vcd.py): TLK_PLAYER_TAUNT rules (talker/tf.txt + response_rules WeaponIs*) per class/stock weapon -> scenes; VCDs parsed with Valve's binary format (choreoscene/choreoevent RestoreFromBuffer): sequence, gesture, speak, expression (+ expression classes from expressions/*.txt, AddFlexSetting blend), flexanimation. Taunt sequences are delta + layer_tauntNN autolayers: the merge must keep the layers. Kill taunts per DoTauntAttack (Heavy Showdown, Spy fencing). Taunt cam per TurnOnTauntCam (150 HU at 300/s, 9 hull, mouse orbits). G or "taunt". Net kind 38. Spy sapper -> taunt02.vcd missing from scenes.image (no taunt, as TF2). TODO check: Soldier rocket-launcher taunt didn't show the launcher in a screenshot.
- Team/class menus (Tf2Menus.cs): built from teammenu.res / classselection.res / classtips*.res; CModelPanel ported (camera at origin looking +x, ScaleFOVByWidthRatio); UI_team01* + UI_class01 converted to private/costumes/menus (mdl2bp_tf2), drawn with the new Tf2Unlit shader (UnlitGeneric) on layer 31; the class model is an URP overlay camera in the menu camera's stack, its panel viewport done with an off-centre projection (URP overlays share the base viewport; base cameras can't composite). Class model layer 3. Keys "," / "." and changeclass/changeteam. KV parser fixed for conditions between key and block ("Footer" [$X360] {...}). Edit Loadout -> loadout not built yet.
- 2026-11-12 class menu model: CBaseModelPanel renders via CPotteryWheelPanel (ComputeProjectionMatrix -> MatrixBuildPerspectiveX): fov is horizontal over the panel aspect, no 4:3 scaling (the classes were 1.33x too big).
- Eyes v4: exact eyeball centres from the MDL (eyeball org through its bone's poseToBone, mstudiobone_t +96), matched to meshes by nearest centre (eyeball names are empty). Per-eye UVs come out mirror-symmetric. Not yet ported: EyeRefract's cornea glint/envmap/lightwarp and eyes following the view target (UVs are baked looking straight ahead).

## TF2 backlog (2026-11-12, lunar's list)
Done this pass (compiled, not yet tested in game): footsteps 1:1 (UpdateStepSound + CTFPlayer overrides), own body hidden while dead,
viewmodel overlay camera (depth cleared, no wall clip, not in mirrors), Costumes page (4 columns, ScrollRect, card "Settings" button
toggles options), Mario hides/stops TF2 class, minigun state sounds (WeaponSoundUpdate).
Hair physics: RR 20230616 has NO hair physics of its own (only Unity Cloth on a few scene props + a quality toggle);
HairPhysics.cs is ours. Needs per-style rules: only ponytail/pigtail/braid parts simulate, bun/braided bun = short,
cornrows/wrap styles must not "blow out" at rest, Dutch braid needs it, feathered back not bottom, scientist + ponytail buggy.
FBA on->off leaves torso ring (still open).
Pending: rocket Rest/Apply, move_y sign + animstate port, sensitivity, Z/X/C voice + E medic + Y chat, RR radials off, RR 3rd person
controls off, viewmodel anim transitions, 3rd-person weapon gestures, gib sounds/bounce, ragdolls, Heavy speed/sounds.
New: all 9 classes (Pyro, Demoman, Engineer w/ sentry/dispenser/teleporter + upgrades + infinite metal, Medic medigun/syringes/uber,
Sniper headshots/charge), Spy sapper + backstab.
- TF2: V still toggles Rec Room's third person while in TF2 mode (must be blocked); lunar: 'so much shit is broken' - full re-port pending.
- 2026-11-12: lunar: TF2 HUD hiding 'breaks everything' -> removed ALL hiding of Rec Room's HUD/canvases (Tf2Player Skate.Controls(false), Tf2Menus canvas disable, Tf2Console canvas reorder). Never hide RR's HUD again.

## Ideas backlog (lunar, 2026-11-12)
- Realistic ragdoll system (NaturalMotion Euphoria / GTA 4 style active ragdoll: powered joints, balance, stumble, brace, synced).
- Car explosions: critical damage -> fire + smoke -> explosion (shockwave), charred body, wheels break off as physics pieces, wreck stays.
- Cinematic mode (room replay director: record, scrub, free cam, keyframed shots, slow-mo, export).
- Game stockpile: many games as modes in RR (Blueprint arcade menu). Doom cabinet, HL2 gravity gun, GTA wanted stars,
  weather, destructible rooms, Blueprint garage (maker pen cars), photo mode, stunt scoring, demolition derby, time stop.
- VVR in RR: Chaz (doing now), then VVR story fully playable with grabbable/Maker Pen spawnable objects.
- iMessage-style chat: RR chat as iOS bubbles (blue/green customizable), exact look, send/receive animations and sounds.
- Play as RR enemies (Ghost Beard / Isle of Lost Skulls boss, flying goblins, witch, Jumbotron fireball/laser shooters) usable in any room, shooting at people. (lunar idea 2026-11-12)
- Watch bottom bar: add a CUSTOMIZE button (dorm mirror's customize icon) opening avatar/clothing customization in any room.
- Maker Pen: a VVR section spawning Chaz (selection centre = middle of his body) and all VVR props.
