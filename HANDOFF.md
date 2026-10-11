# HANDOFF: blueprint-server

Private Rec Room server for game build **20230616**, played by lunar's friends. Node + Express + node:sqlite.
Client side is a BepInEx 6 IL2CPP patch in a separate folder (not in this repo). Running notes live in `NOTES.md`; read it.

## Rules (from lunar)
- Never commit secrets. Photon app ids live only in `data/config.json` (gitignored). Never print them.
- Commit only when asked. Small commits, imperative subjects.
- Never edit a migration in `src/db.js` that has shipped. Add a new one. Applied live: 1 to 14.
- After a change: `npm test` (all must pass), then report the real output.
- Reference server: RecFlare (MIT, djdevin), a Cloudflare-Workers port. It isn't in this repo. Port features from it; don't invent shapes.
- Never point `tools/coverage.mjs` at a real account. It replays every route and once blanked lunar's avatar and filled his DB with junk. It now uses account 999999999.

## Layout
- `src/index.js`: mounts services under `/svc/<name>` on port 2306 (https). Admin panel is at `/admin` (http, same port).
- `src/db.js`: the `MIGRATIONS` array and DEFAULTS.
- `src/recnet/*.js`: one module per service area. Recent ports from RecFlare:
  - `moderation`, `chat`, `images`, `events`, `clubs`
  - `inventions`, `customitems`
  - `wallet` (balances, owned items, gifts, outfits, wishlist)
  - `store` (buyItem, bulkpurchase, purchaseInfos, ugcPurchasables bulk, lockeditems, buyInvention v2/v3)
- `test/*.test.js` with `test/harness.js`: each file spawns its own server on a random port. A rare "server did not start" is a port clash; re-run.
- `tools/coverage.mjs`: lists the RecFlare routes this server doesn't answer (logged as `[STUB]`).

## State (2026-10-11)
- Login and PLAY work: the dorm loads (fixed 2026-10-11, see NOTES.md). PLAY used to hang on a black screen right after `GET /api/avatar/v1/defaultbaseavataritems`: no matchmake call, Photon never connects.
  - Last fix attempted: deleted coverage junk from the live DB. That was 8 empty saves on dorm template room 1, 6 chat threads (the game rejected `/chat/thread` as "Malformed Response"), 7 blank messages, and 1 club.
  - Not yet confirmed fixed. If it still hangs, find what the client's PLAY flow awaits after the avatar loads (decompile it); RecFlare's client calls `/matchmake/none` or `/matchmake/dorm` next.
- `relationships/v1/bulkignoreplatformusers` now answers `[]`.
- Avatars without `OutfitSelections` are refused on save and re-rolled on read. An empty avatar caused login error `code: doll`.
- The Photon Chat app id is set again. It was wrongly blamed for `doll`.
- `store.js` has tests (test/store.test.js). Room economy is `roomecon.js` (test/roomecon.test.js).

- Cheer badge still doesn't stick in game (2026-10-11). lunar said not to work on it until after their break.
- Developers get the Maker Pen in every room (photon_access_token); saving still needs creator or co-owner.

## Next
1. Write `test/store.test.js`. Cover:
   - buyItem for yourself and as a gift
   - price mismatch (409)
   - not enough balance
   - bulk purchase with partial success
   - a custom item pays its creator
   - an invention pays its maker
   - a query drop rolls an item
2. 7c, room economy: room currencies, purchase offers, `roomCurrencies/v2/purchase`, room keys, room consumables.
3. Then:
   - leaderboards (4 routes)
   - curated/algorithmic lists
   - room delete and `rooms/:id/experience/player`
   - room comments
4. Client-side, not this repo:
   - Board videos sit on "downloading" forever (deferred by the user). The patch's VideoPlayer hook never installs:
     `UnityEngine.Video.VideoPlayer` isn't loaded when the plugin starts. Hook it lazily (retry on scene load) or reference UnityEngine.VideoModule.
   - Theme/skin: removed from the patch because it was too broken. It comes back in the modding stage, after the backend is completely done.
   - Error `code: name` on the first connect: the nameserver lookup fell back to g2xz.

## Gotchas
- 2023 enums are numeric. ReportCategory: -1 is a moderator block, 0 means not blocked.
- Hub notifications look like `{Id: String(type), Msg}`, and null fields are dropped.
- The client posts some routes the old GETs answered (moderationBlockDetails), so use `.all` when unsure.
- The client deserializes strictly. A missing non-nullable int or a null name fails the whole response; RecFlare's comments note which fields matter.
