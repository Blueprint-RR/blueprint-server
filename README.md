# blueprint-server
The backend :)

A replacement for RecNet (Rec Room's backend) for build **20230616**, June 16 2023, plus the admin
panel that runs it. One Node process, one SQLite file, one port.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer.

```bash
npm install
```

```bash
npm start
```

Or double-click `start-server.bat`.

- The game connects to `https://localhost:2306` (set that as `[Server] Url` in the patch's config).
- The admin panel is at `http://localhost:2306/admin/`.

The first time you open the panel it asks you to create the **owner login**. That only works from the
computer the server is running on. Then, before you start the game:

1. **Server page:** put your own Steam ID in "Owner's Steam account", so your game account gets id 2.
2. **Whitelist page:** add your Steam ID, and your friends'.

## Letting friends in

Forward the port (2306, TCP) on your router to this computer. Friends put
`https://<your public address>:2306` in their patch config. Everything they need comes from that one address.

## Settings that aren't in the panel

Create `data/config.json` (it is never committed):

```json
{
  "port": 2306,
  "publicUrl": "",
  "photonRealtimeAppId": "",
  "photonVoiceAppId": "",
  "photonChatAppId": "",
  "photonRegion": "us"
}
```

The Photon app ids are credentials: usage on them is billed to whoever owns the apps. They live in this
file and nowhere else.

## Where things are

| Path | What |
|---|---|
| `src/index.js` | Starts everything. The game's https and the panel's http share one port. |
| `src/recnet/` | The RecNet services the game talks to, one file each, mounted under `/svc/<service>`. |
| `src/admin/api.js` | The admin panel's API. Roles are enforced here. |
| `admin/` | The admin panel itself (a static page). |
| `src/db.js` | The database and its migrations. |
| `static/` | Catalogs served to the game as they are. |
| `data/` | Your database, certificate, signing key and config. **Never committed.** Back this folder up. |
| `test/` | `npm test` starts a throwaway server and walks the login and panel flows. |

## What works so far

Covered by `npm test` (21 end-to-end tests against a throwaway server). None of it has been tried by the
real game past the login screen yet.

- **Login:** service discovery, Steam accounts made automatically (or whitelist only), optional game
  passwords (hashed), bans, Steam ticket checking.
- **Accounts:** profiles and profile edits, avatars, default Blueprint profile picture.
- **Going places:** matchmaking into your own dorm and into the official rooms, joining friends,
  presence, and the Photon details the game asks the server for.
- **Building:** uploads, room saves (dorms publish straight away), save history, the CDN the game
  downloads saved rooms from.
- **Social:** friends, ignore, mute, favorite, messages, and the live notification hub, so friend
  requests and friends' whereabouts arrive while you play.
- **Everything else read at login:** settings, levels, reputation, community board, room lists,
  filters, moderation checks, store balance.
- **The admin panel:** whitelist, players (edit everything, message, sign out, ban, delete), rooms
  (live instances, edit, roll back or clear what was built), audit log, server page (unanswered
  requests, announcements to everyone online, Photon apps), panel logins with roles.

Everything else the game asks for is answered with a 404 and listed on the panel's **Server** page under
"Unanswered requests". That list is the to-do list.

## Credits

Blueprint's RecNet services are written against two reference servers:

- **[RecFlare](https://github.com/djdevin/recflare)** by djdevin (MIT). Route tables, response shapes, the Steam
  ticket check and the static catalogs in `static/` come from it. Its licence is in `static/RECFLARE-LICENSE.txt`.
- **Deluxe 2023**, for 2023-era response shapes.

Not affiliated with Rec Room Inc.
