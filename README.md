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

- Service discovery, login (Steam accounts, whitelist, bans, optional Steam ticket checking), accounts and profile edits.
- The startup config the game reads before login.
- The admin panel: whitelist, players (roles, bans), audit log, server page, panel logins with roles.

Everything else the game asks for is answered with a 404 and listed on the panel's **Server** page under
"Unanswered requests". That list is the to-do list.

## Credits

Blueprint's RecNet services are written against two reference servers:

- **[RecFlare](https://github.com/djdevin/recflare)** by djdevin (MIT). Route tables, response shapes, the Steam
  ticket check and the static catalogs in `static/` come from it. Its licence is in `static/RECFLARE-LICENSE.txt`.
- **Deluxe 2023**, for 2023-era response shapes.

Not affiliated with Rec Room Inc.
