// One SQLite file holds everything. node:sqlite ships with Node, so there is nothing native to build.
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { DATA_DIR } from './config.js'

export const db = new DatabaseSync(join(DATA_DIR, 'blueprint.db'))
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;')

// Each entry runs once, in order. Never edit one that has shipped: add a new one.
const MIGRATIONS = [
	`
	CREATE TABLE accounts (
		id            INTEGER PRIMARY KEY,
		username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
		display_name  TEXT NOT NULL,
		steam_id      TEXT UNIQUE,                 -- null for built-in accounts such as Coach
		role          TEXT NOT NULL DEFAULT 'Player',   -- Player | Moderator | Developer (in game)
		banned        INTEGER NOT NULL DEFAULT 0,
		profile_image TEXT NOT NULL DEFAULT 'DefaultProfileImage.jpg',
		bio           TEXT NOT NULL DEFAULT '',
		data          TEXT NOT NULL DEFAULT '{}',  -- everything else the game stores on an account
		level         INTEGER NOT NULL DEFAULT 1,
		xp            INTEGER NOT NULL DEFAULT 0,
		created_at    TEXT NOT NULL,
		last_login_at TEXT
	);

	-- Steam accounts that may log in to the game.
	CREATE TABLE whitelist (
		steam_id      TEXT PRIMARY KEY,
		name          TEXT NOT NULL DEFAULT '',
		allowed       INTEGER NOT NULL DEFAULT 1,
		added_by      TEXT NOT NULL,
		added_at      TEXT NOT NULL
	);

	-- Logins for the admin panel. Nothing to do with Steam or with game accounts.
	CREATE TABLE panel_logins (
		username        TEXT PRIMARY KEY COLLATE NOCASE,
		role            TEXT NOT NULL,             -- Owner | Admin | Moderator
		password_hash   TEXT NOT NULL,
		must_change     INTEGER NOT NULL DEFAULT 0,
		created_at      TEXT NOT NULL,
		last_sign_in_at TEXT
	);
	CREATE TABLE panel_sessions (
		token_hash TEXT PRIMARY KEY,
		username   TEXT NOT NULL REFERENCES panel_logins(username) ON DELETE CASCADE ON UPDATE CASCADE,
		created_at TEXT NOT NULL,
		expires_at TEXT NOT NULL
	);

	CREATE TABLE audit (
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		at         TEXT NOT NULL,
		kind       TEXT NOT NULL,                  -- login | denied | admin | account
		actor      TEXT,                           -- panel login or player name, when there is one
		steam_id   TEXT,
		account_id INTEGER,
		text       TEXT NOT NULL,
		data       TEXT NOT NULL DEFAULT '{}'
	);
	CREATE INDEX audit_at ON audit(at DESC);
	CREATE INDEX audit_kind ON audit(kind, at DESC);

	CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

	CREATE TABLE refresh_tokens (
		token_hash TEXT PRIMARY KEY,
		account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
		expires_at TEXT NOT NULL
	);
	`,
	`
	-- Things the game stores per account as one opaque blob it reads back whole: the avatar, and so on.
	CREATE TABLE account_blobs (
		account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
		kind       TEXT NOT NULL,
		data       TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (account_id, kind)
	);
	`,
	`
	-- Coach is the built-in developer account, at the level cap.
	UPDATE accounts SET level = 99, role = 'Developer' WHERE id = 1;
	`,
	`
	-- A game account's password, as a salted hash (see passwords.js). Null until one is set.
	ALTER TABLE accounts ADD COLUMN password_hash TEXT;
	`,
	`
	-- Per-player settings the game reads and writes as key/value pairs.
	CREATE TABLE player_settings (
		account_id INTEGER NOT NULL,
		key        TEXT NOT NULL,
		value      TEXT NOT NULL,
		PRIMARY KEY (account_id, key)
	);

	-- Rooms. Each is stored whole, as the PascalCase record the game reads; a few fields are copied
	-- into columns so they can be searched. Subrooms live inside the record.
	CREATE TABLE rooms (
		id          INTEGER PRIMARY KEY,
		name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
		creator_id  INTEGER NOT NULL,
		is_dorm     INTEGER NOT NULL DEFAULT 0,
		data        TEXT NOT NULL,
		visits      INTEGER NOT NULL DEFAULT 0,
		created_at  TEXT NOT NULL
	);
	CREATE INDEX rooms_creator ON rooms(creator_id);

	-- Every saved version of a subroom's scene. Nothing is overwritten, so this is the save history.
	CREATE TABLE subroom_saves (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		room_id     INTEGER NOT NULL,
		sub_room_id INTEGER NOT NULL,
		data        TEXT NOT NULL,
		created_at  TEXT NOT NULL
	);
	CREATE INDEX subroom_saves_sub ON subroom_saves(sub_room_id, id DESC);

	-- Cheers, favorites and visits, one row per player and room.
	CREATE TABLE room_interactions (
		account_id      INTEGER NOT NULL,
		room_id         INTEGER NOT NULL,
		cheered         INTEGER NOT NULL DEFAULT 0,
		favorited       INTEGER NOT NULL DEFAULT 0,
		last_visited_at TEXT,
		PRIMARY KEY (account_id, room_id)
	);

	-- What a room's circuits saved for one player.
	CREATE TABLE room_player_data (
		account_id INTEGER NOT NULL,
		room_id    INTEGER NOT NULL,
		data       TEXT NOT NULL,
		PRIMARY KEY (account_id, room_id)
	);
	`,
	`
	-- How one player stands with another, seen from the owner's side. A pair has a row each way.
	-- type: 0 none, 1 friend request sent, 2 friend request received, 3 friends.
	CREATE TABLE relationships (
		owner_id  INTEGER NOT NULL,
		other_id  INTEGER NOT NULL,
		type      INTEGER NOT NULL DEFAULT 0,
		favorited INTEGER NOT NULL DEFAULT 0,
		ignored   INTEGER NOT NULL DEFAULT 0,
		muted     INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (owner_id, other_id)
	);

	-- Messages between players (friend requests, game invites, texts). Kept until the player deletes them.
	CREATE TABLE messages (
		id             INTEGER PRIMARY KEY AUTOINCREMENT,
		from_player_id INTEGER NOT NULL,
		to_player_id   INTEGER NOT NULL,
		type           INTEGER NOT NULL,
		data           TEXT,
		room_id        INTEGER,
		sent_at        TEXT NOT NULL
	);
	CREATE INDEX messages_to ON messages(to_player_id, id);
	`,
	`
	-- Which Steam accounts can log in as which game accounts. Many to many: one person can have several
	-- accounts, and one account (Coach) can be shared by several people. accounts.steam_id is no longer
	-- read; what it held moves here.
	CREATE TABLE steam_links (
		steam_id   TEXT NOT NULL,
		account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
		linked_at  TEXT NOT NULL,
		PRIMARY KEY (steam_id, account_id)
	);
	CREATE INDEX steam_links_account ON steam_links(account_id);
	INSERT INTO steam_links (steam_id, account_id, linked_at) SELECT steam_id, id, created_at FROM accounts WHERE steam_id IS NOT NULL;
	UPDATE accounts SET steam_id = NULL;
	`,
	`
	-- Ballots in a vote to kick someone out of a room instance. init marks the ballot that called the vote.
	CREATE TABLE room_votes (
		id              INTEGER PRIMARY KEY AUTOINCREMENT,
		game_session_id INTEGER NOT NULL,
		player_id       INTEGER NOT NULL,       -- who is being voted on
		voter_id        INTEGER NOT NULL,
		response        INTEGER NOT NULL,       -- 1 = kick
		init            INTEGER NOT NULL DEFAULT 0,
		reason          TEXT NOT NULL DEFAULT '',  -- what the vote was called for, on the calling ballot
		voted_at        TEXT NOT NULL
	);
	CREATE INDEX room_votes_subject ON room_votes(game_session_id, player_id);
	CREATE INDEX room_votes_caller ON room_votes(voter_id, voted_at);

	-- Warnings a moderator hands a player.
	CREATE TABLE player_warnings (
		id               INTEGER PRIMARY KEY AUTOINCREMENT,
		player_id        INTEGER NOT NULL,
		moderator_id     INTEGER NOT NULL,
		report_category  INTEGER NOT NULL DEFAULT 0,
		display_reason   TEXT,
		moderator_note   TEXT,
		created_at       TEXT NOT NULL
	);
	CREATE INDEX player_warnings_player ON player_warnings(player_id, id);

	-- "Come join me" invites. Good for a few minutes; redeemed by matchmaking into the inviter's instance.
	CREATE TABLE room_invites (
		id             INTEGER PRIMARY KEY AUTOINCREMENT,
		from_player_id INTEGER NOT NULL,
		to_player_id   INTEGER NOT NULL,
		room_id        INTEGER,
		created_at     TEXT NOT NULL
	);
	`,
	`
	-- Chat (the watch's messages tab): threads, who is on them, and what was said.
	CREATE TABLE chat_threads (
		id                INTEGER PRIMARY KEY AUTOINCREMENT,
		name              TEXT,
		type              INTEGER NOT NULL DEFAULT 0,   -- 0 players, 1 club, 2 party
		latest_message_id INTEGER,
		created_at        TEXT NOT NULL
	);
	CREATE INDEX chat_threads_latest ON chat_threads(latest_message_id);
	CREATE TABLE chat_members (
		thread_id            INTEGER NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
		player_id            INTEGER NOT NULL,
		last_read_message_id INTEGER,
		snoozed_until        TEXT,
		is_favorited         INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (thread_id, player_id)
	);
	CREATE INDEX chat_members_player ON chat_members(player_id);
	CREATE TABLE chat_messages (
		id               INTEGER PRIMARY KEY AUTOINCREMENT,
		thread_id        INTEGER NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
		sender_id        INTEGER NOT NULL,             -- -5 for the system's "started a chat" notices
		sent_at          TEXT NOT NULL,
		contents         TEXT NOT NULL,                 -- the client's {"Type","Version","Data"} envelope, as sent
		moderation_state INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX chat_messages_thread ON chat_messages(thread_id, id);
	`,
	`
	-- Photos and other saved images players upload (share camera shots, room and outfit thumbnails...).
	-- The file is data/images/<name>; this is what the game knows about it.
	CREATE TABLE images (
		id                   INTEGER PRIMARY KEY AUTOINCREMENT,
		name                 TEXT NOT NULL UNIQUE,      -- e.g. sharecamera/2026-10-10/<uuid>.jpg
		player_id            INTEGER NOT NULL,
		type                 INTEGER NOT NULL DEFAULT 0, -- 1 share camera, 2 outfit, 3 room, 4 profile, 5 invention
		accessibility        INTEGER NOT NULL DEFAULT 1, -- 0 private, 1 public
		accessibility_locked INTEGER NOT NULL DEFAULT 0,
		description          TEXT,
		tagged_player_ids    TEXT NOT NULL DEFAULT '[]',
		room_id              INTEGER,
		player_event_id      INTEGER,
		cheer_count          INTEGER NOT NULL DEFAULT 0,
		comment_count        INTEGER NOT NULL DEFAULT 0,
		created_at           TEXT NOT NULL
	);
	CREATE INDEX images_player ON images(player_id);
	CREATE INDEX images_room ON images(room_id);
	CREATE TABLE image_cheers (
		player_id  INTEGER NOT NULL,
		image_id   INTEGER NOT NULL,
		cheered    INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL,
		PRIMARY KEY (player_id, image_id)
	);
	CREATE INDEX image_cheers_image ON image_cheers(image_id);

	-- Player reports (of a player, or of something they made). Kept for the panel.
	CREATE TABLE reports (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		reporter_id INTEGER NOT NULL,
		reported_id INTEGER,
		image_id    INTEGER,
		category    INTEGER,
		details     TEXT,
		created_at  TEXT NOT NULL
	);
	`,
	`
	-- Player events: a time, a room and who's going.
	CREATE TABLE events (
		id                                INTEGER PRIMARY KEY AUTOINCREMENT,
		creator_id                        INTEGER NOT NULL,
		image_name                        TEXT,
		room_id                           INTEGER NOT NULL DEFAULT 0,
		subroom_id                        INTEGER,
		club_id                           INTEGER,
		name                              TEXT NOT NULL,
		description                       TEXT NOT NULL DEFAULT '',
		start_time                        TEXT NOT NULL,
		end_time                          TEXT NOT NULL,
		attendee_count                    INTEGER NOT NULL DEFAULT 1,
		state                             INTEGER NOT NULL DEFAULT 0,
		accessibility                     INTEGER NOT NULL DEFAULT 1,   -- 0 private, 1 public, 2 unlisted
		is_multi_instance                 INTEGER NOT NULL DEFAULT 0,
		support_multi_instance_room_chat  INTEGER NOT NULL DEFAULT 0,
		default_broadcast_permissions     INTEGER NOT NULL DEFAULT 0,
		can_request_broadcast_permissions INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX events_creator ON events(creator_id);
	CREATE INDEX events_room ON events(room_id);
	CREATE INDEX events_club ON events(club_id);
	CREATE INDEX events_start ON events(start_time);
	-- Responses: 0 going, 1 interested, 2 can't go, 3 invited and not yet answered.
	CREATE TABLE event_attendees (
		id           INTEGER PRIMARY KEY AUTOINCREMENT,
		event_id     INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
		player_id    INTEGER NOT NULL,
		status       INTEGER NOT NULL,
		responded_at TEXT NOT NULL,
		UNIQUE (event_id, player_id)
	);
	CREATE INDEX event_attendees_player ON event_attendees(player_id);
	CREATE TABLE event_tags (
		event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
		tag      TEXT NOT NULL,
		type     INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (event_id, tag)
	);
	CREATE INDEX event_tags_tag ON event_tags(tag);

	ALTER TABLE reports ADD COLUMN event_id INTEGER;
	ALTER TABLE reports ADD COLUMN room_id INTEGER;
	-- Inbox messages about an event (invitations) say which one.
	ALTER TABLE messages ADD COLUMN player_event_id INTEGER;
	`,
	`
	-- Clubs. club_type 1 is a creator's subscription club: one per account, made on first use, and its
	-- members are that creator's subscribers.
	CREATE TABLE clubs (
		id                INTEGER PRIMARY KEY AUTOINCREMENT,
		name              TEXT NOT NULL,
		description       TEXT NOT NULL DEFAULT '',
		category          TEXT NOT NULL DEFAULT '',
		visibility        INTEGER NOT NULL DEFAULT 1,   -- 0 private, 1 public
		joinability       INTEGER NOT NULL DEFAULT 0,   -- 0 open, 1 invite only, 2 ask to join
		allow_juniors     INTEGER NOT NULL DEFAULT 1,
		main_image_name   TEXT NOT NULL DEFAULT 'DefaultImgPurple',
		club_type         INTEGER NOT NULL DEFAULT 0,
		clubhouse_room_id INTEGER,
		creator_id        INTEGER NOT NULL,
		is_rro            INTEGER NOT NULL DEFAULT 0,
		min_level         INTEGER NOT NULL DEFAULT 0,
		state             INTEGER NOT NULL DEFAULT 0,
		member_count      INTEGER NOT NULL DEFAULT 0,
		custom_tags       TEXT NOT NULL DEFAULT '[]',
		additional_images TEXT NOT NULL DEFAULT '[]',
		created_at        TEXT NOT NULL
	);
	CREATE INDEX clubs_creator ON clubs(creator_id);
	-- membership_type: -1 banned, 1 asked to join, 2 invited, 3 refused, 10 member, 20 moderator, 30 co-owner, 100 creator
	CREATE TABLE club_members (
		id              INTEGER PRIMARY KEY AUTOINCREMENT,
		club_id         INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
		account_id      INTEGER NOT NULL,
		membership_type INTEGER NOT NULL DEFAULT 0,
		created_at      TEXT NOT NULL,
		UNIQUE (club_id, account_id)
	);
	CREATE INDEX club_members_account ON club_members(account_id);
	CREATE TABLE club_announcements (
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		club_id    INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
		account_id INTEGER NOT NULL,
		title      TEXT NOT NULL DEFAULT '',
		body       TEXT NOT NULL DEFAULT '',
		image_name TEXT NOT NULL DEFAULT '',
		meta       TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL
	);
	CREATE INDEX club_announcements_club ON club_announcements(club_id);
	`,
	`
	-- Inventions (Maker Pen creations saved to share). The whole record the client reads is kept in data;
	-- the columns are copies of what lists filter and sort on, kept in step on every write.
	CREATE TABLE inventions (
		id               INTEGER PRIMARY KEY,
		creator_id       INTEGER NOT NULL,
		is_published     INTEGER NOT NULL DEFAULT 0,
		is_featured      INTEGER NOT NULL DEFAULT 0,
		hide_from_player INTEGER NOT NULL DEFAULT 0,
		accessibility    INTEGER NOT NULL DEFAULT 0,  -- 0 private, 1 public, 2 unlisted
		creation_room_id INTEGER,
		created_at       TEXT NOT NULL,
		data             TEXT NOT NULL
	);
	CREATE INDEX inventions_creator ON inventions(creator_id);
	CREATE TABLE invention_cheers (
		player_id    INTEGER NOT NULL,
		invention_id INTEGER NOT NULL,
		cheered      INTEGER NOT NULL DEFAULT 0,
		created_at   TEXT NOT NULL,
		PRIMARY KEY (player_id, invention_id)
	);
	-- Inventions a player has bought or been given (their own they always have).
	CREATE TABLE owned_inventions (
		account_id   INTEGER NOT NULL,
		invention_id INTEGER NOT NULL,
		acquired_at  TEXT NOT NULL,
		PRIMARY KEY (account_id, invention_id)
	);
	CREATE INDEX owned_inventions_invention ON owned_inventions(invention_id);

	-- Custom avatar items (player-made shirts and the like), the same way: data plus searchable copies.
	CREATE TABLE custom_avatar_items (
		id                TEXT PRIMARY KEY,
		creator_id        INTEGER NOT NULL,
		accessibility     INTEGER NOT NULL DEFAULT 0,
		outfit_type       INTEGER NOT NULL,
		price             INTEGER NOT NULL DEFAULT 0,
		is_featured       INTEGER NOT NULL DEFAULT 0,
		name_lower        TEXT NOT NULL DEFAULT '',
		description_lower TEXT NOT NULL DEFAULT '',
		created_at        TEXT NOT NULL,
		data              TEXT NOT NULL
	);
	CREATE INDEX custom_avatar_items_creator ON custom_avatar_items(creator_id);

	ALTER TABLE reports ADD COLUMN invention_id INTEGER;
	ALTER TABLE reports ADD COLUMN custom_avatar_item_id TEXT;
	`,
	`
	-- The economy. Balances per currency (2 = tokens); new players get the startingTokens setting.
	CREATE TABLE balances (
		account_id    INTEGER NOT NULL,
		currency_type INTEGER NOT NULL,
		amount        INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (account_id, currency_type)
	);
	-- What a player owns beyond the defaults: avatar items, equipment skins, custom avatar items.
	CREATE TABLE owned_avatar_items (
		account_id       INTEGER NOT NULL,
		avatar_item_desc TEXT NOT NULL,
		data             TEXT NOT NULL,
		PRIMARY KEY (account_id, avatar_item_desc)
	);
	CREATE TABLE owned_equipment (
		account_id        INTEGER NOT NULL,
		modification_guid TEXT NOT NULL,
		data              TEXT NOT NULL,
		PRIMARY KEY (account_id, modification_guid)
	);
	CREATE TABLE owned_custom_items (
		account_id            INTEGER NOT NULL,
		custom_avatar_item_id TEXT NOT NULL,
		acquired_at           TEXT NOT NULL,
		PRIMARY KEY (account_id, custom_avatar_item_id)
	);
	-- Consumables come in stacks; each grant is a row the client can use up by id.
	CREATE TABLE consumables (
		id                   INTEGER PRIMARY KEY AUTOINCREMENT,
		account_id           INTEGER NOT NULL,
		consumable_item_desc TEXT NOT NULL,
		count                INTEGER NOT NULL,
		created_at           TEXT NOT NULL
	);
	CREATE INDEX consumables_account ON consumables(account_id);
	-- Gift boxes waiting to be opened. What's inside was already given; opening one just clears it.
	CREATE TABLE gifts (
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		account_id INTEGER NOT NULL,
		data       TEXT NOT NULL,
		created_at TEXT NOT NULL
	);
	CREATE INDEX gifts_account ON gifts(account_id);
	-- Saved outfits, by slot.
	CREATE TABLE outfits (
		account_id INTEGER NOT NULL,
		slot       INTEGER NOT NULL,
		data       TEXT NOT NULL,
		PRIMARY KEY (account_id, slot)
	);
	-- Wishlists: store items (by purchasable item id) or custom avatar items (by guid).
	CREATE TABLE wishlist (
		id                    TEXT PRIMARY KEY,
		player_id             INTEGER NOT NULL,
		purchasable_item_id   INTEGER,
		custom_avatar_item_id TEXT,
		created_at            TEXT NOT NULL
	);
	CREATE INDEX wishlist_player ON wishlist(player_id);
	CREATE UNIQUE INDEX wishlist_player_purchasable ON wishlist(player_id, purchasable_item_id) WHERE purchasable_item_id IS NOT NULL;
	CREATE UNIQUE INDEX wishlist_player_custom ON wishlist(player_id, custom_avatar_item_id) WHERE custom_avatar_item_id IS NOT NULL;
	`,
	`
	-- A room's own economy. Currencies a room mints (offers sell them for tokens, as JSON), what players
	-- hold of them, the consumables a room lists and who owns them, and room keys and who holds them.
	CREATE TABLE room_currencies (
		currency_id     TEXT PRIMARY KEY,
		room_id         INTEGER NOT NULL,
		name            TEXT NOT NULL,
		description     TEXT NOT NULL,
		limit_amount    INTEGER NOT NULL,
		shape           INTEGER NOT NULL,
		color           INTEGER NOT NULL,
		image_name      TEXT,
		purchase_offers TEXT,
		created_at      TEXT NOT NULL,
		modified_at     TEXT NOT NULL
	);
	CREATE INDEX room_currencies_room ON room_currencies(room_id);
	CREATE TABLE room_balances (
		currency_id TEXT NOT NULL,
		player_id   INTEGER NOT NULL,
		amount      INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (currency_id, player_id)
	);
	CREATE TABLE room_consumables (
		room_consumable_id   TEXT PRIMARY KEY,
		room_id              INTEGER NOT NULL,
		name                 TEXT NOT NULL,
		description          TEXT NOT NULL,
		image_name           TEXT,
		price                INTEGER NOT NULL,
		purchase_currency_id TEXT,
		max_per_purchase     INTEGER NOT NULL DEFAULT 0,
		created_at           TEXT NOT NULL,
		modified_at          TEXT NOT NULL
	);
	CREATE INDEX room_consumables_room ON room_consumables(room_id);
	CREATE TABLE room_inventory (
		player_id     INTEGER NOT NULL,
		consumable_id TEXT NOT NULL,
		quantity      INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (player_id, consumable_id)
	);
	CREATE TABLE room_keys (
		id                   INTEGER PRIMARY KEY AUTOINCREMENT,
		replication_id       TEXT NOT NULL,
		room_id              INTEGER NOT NULL,
		key_type             INTEGER NOT NULL DEFAULT 0,
		name                 TEXT NOT NULL,
		description          TEXT NOT NULL,
		price                INTEGER NOT NULL,
		purchase_currency_id TEXT,
		image_name           TEXT,
		created_at           TEXT NOT NULL
	);
	CREATE INDEX room_keys_room ON room_keys(room_id);
	CREATE TABLE room_key_holders (
		room_key_id INTEGER NOT NULL,
		account_id  INTEGER NOT NULL,
		awarded_at  TEXT NOT NULL,
		PRIMARY KEY (room_key_id, account_id)
	);
	CREATE INDEX room_key_holders_account ON room_key_holders(account_id);
	`,
	`
	-- Cheers: what each player has been cheered for and the badge they pinned, and how many cheers
	-- they have left to give in their current 24-hour window. Game rewards claimed, for the hourly limit.
	CREATE TABLE reputation (
		account_id       INTEGER PRIMARY KEY,
		cheer_general    INTEGER NOT NULL DEFAULT 0,
		cheer_helpful    INTEGER NOT NULL DEFAULT 0,
		cheer_creative   INTEGER NOT NULL DEFAULT 0,
		cheer_great_host INTEGER NOT NULL DEFAULT 0,
		cheer_sportsman  INTEGER NOT NULL DEFAULT 0,
		selected_cheer   INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE player_cheer (
		player_id   INTEGER PRIMARY KEY,
		cheers_left INTEGER NOT NULL,
		created     TEXT NOT NULL
	);
	CREATE TABLE reward_status (
		account_id   INTEGER NOT NULL,
		reward_type  TEXT NOT NULL,
		gift_context TEXT NOT NULL DEFAULT '',
		granted_at   TEXT NOT NULL,
		grant_count  INTEGER NOT NULL DEFAULT 1,
		PRIMARY KEY (account_id, reward_type, gift_context)
	);
	`,
	`
	-- A player is never their own friend, blocked or muted (a row like that showed you in your own list).
	DELETE FROM relationships WHERE owner_id = other_id;
	`,
	`
	-- Fedora develops Blueprint with lunar: his Steam account logs in as Coach, and is on the whitelist.
	INSERT OR IGNORE INTO steam_links (steam_id, account_id, linked_at) SELECT '76561199824427545', 1, datetime('now') WHERE EXISTS (SELECT 1 FROM accounts WHERE id = 1);
	INSERT OR IGNORE INTO whitelist (steam_id, name, allowed, added_by, added_at) VALUES ('76561199824427545', 'Fedora', 1, 'setup', datetime('now'));
	`,
	`
	-- Fedora is co-owner of Blueprint: everything an owner does except making owners.
	UPDATE panel_logins SET role = 'CoOwner' WHERE username = 'fedora' COLLATE NOCASE;
	DELETE FROM panel_sessions WHERE username = 'fedora' COLLATE NOCASE;
	`,
	`
	-- Reports become cases the panel works through: open until someone closes one with an outcome.
	ALTER TABLE reports ADD COLUMN chat_message_id INTEGER;
	ALTER TABLE reports ADD COLUMN room_instance_type TEXT;
	ALTER TABLE reports ADD COLUMN status TEXT NOT NULL DEFAULT 'open';
	ALTER TABLE reports ADD COLUMN outcome TEXT;
	ALTER TABLE reports ADD COLUMN notes TEXT;
	ALTER TABLE reports ADD COLUMN handled_by TEXT;
	ALTER TABLE reports ADD COLUMN handled_at TEXT;
	CREATE INDEX reports_status ON reports(status, id);
	`,
	`
	-- Bans carry a reason the player is told, and can run out (banned_until; NULL = for good).
	ALTER TABLE accounts ADD COLUMN ban_reason TEXT;
	ALTER TABLE accounts ADD COLUMN banned_until TEXT;
	`,
	`
	-- The built-in rooms came seeded with account 2 (whoever played first) as a co-owner of every one,
	-- which let that player save over them. Those seeded roles (never changed by anyone) go; a role
	-- someone handed out since stays.
	UPDATE rooms SET data = json_set(data, '$.Roles', (
		SELECT json_group_array(json(value)) FROM json_each(rooms.data, '$.Roles')
		WHERE NOT (json_extract(value, '$.AccountId') = 2 AND json_extract(value, '$.Role') = 30 AND json_extract(value, '$.LastChangedByAccountId') IS NULL)
	)) WHERE id < 1000 AND json_type(data, '$.Roles') = 'array';
	`,
	`
	-- Where each account logs in from, and banned addresses.
	CREATE TABLE account_ips (
		account_id INTEGER NOT NULL,
		ip         TEXT NOT NULL,
		first_seen TEXT NOT NULL,
		last_seen  TEXT NOT NULL,
		logins     INTEGER NOT NULL DEFAULT 1,
		PRIMARY KEY (account_id, ip)
	);
	CREATE INDEX account_ips_ip ON account_ips(ip);
	CREATE TABLE ip_bans (
		ip         TEXT PRIMARY KEY,
		reason     TEXT,
		created_at TEXT NOT NULL,
		created_by TEXT,
		account_id INTEGER
	);
	`,
	`
	-- Players banned from one room (RecFlare's room_ban): the ban in force, one row per room and player,
	-- and the ones that ended. A null expires_at is for good. Kept out of the room record, which every
	-- player reads.
	CREATE TABLE room_bans (
		room_id    INTEGER NOT NULL,
		player_id  INTEGER NOT NULL,
		ban_mask   INTEGER NOT NULL DEFAULT 0,
		banned_by  INTEGER NOT NULL,
		created_at TEXT NOT NULL,
		reason     TEXT,
		expires_at TEXT,
		PRIMARY KEY (room_id, player_id)
	);
	CREATE INDEX room_bans_player ON room_bans(player_id);
	CREATE TABLE room_ban_history (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		room_id     INTEGER NOT NULL,
		player_id   INTEGER NOT NULL,
		ban_mask    INTEGER NOT NULL DEFAULT 0,
		banned_by   INTEGER NOT NULL,
		created_at  TEXT NOT NULL,
		reason      TEXT,
		expires_at  TEXT,
		status      INTEGER NOT NULL,              -- 1 ran out, 2 lifted
		ended_at    TEXT,
		unbanned_by INTEGER
	);
	CREATE INDEX room_ban_history_player ON room_ban_history(room_id, player_id);
	-- What a room's creator changed on a subroom's permissions screen, per permission and role.
	CREATE TABLE subroom_permissions (
		sub_room_id INTEGER NOT NULL,
		permission  TEXT NOT NULL,
		role        INTEGER NOT NULL,
		type        INTEGER NOT NULL DEFAULT 0,
		value       TEXT NOT NULL,
		PRIMARY KEY (sub_room_id, permission, role)
	);
	`,
	`
	-- Weekly challenges (RecFlare's challenge_status and challenge_gift): each player's progress on a
	-- challenge (the client's rule tree with its running counts, and whether it's done), and the week's
	-- reward, handed out once.
	CREATE TABLE challenge_status (
		account_id       INTEGER NOT NULL,
		challenge_id     INTEGER NOT NULL,
		challenge_map_id INTEGER NOT NULL,
		complete         INTEGER NOT NULL DEFAULT 0,
		config           TEXT,
		updated_at       TEXT NOT NULL,
		PRIMARY KEY (account_id, challenge_id)
	);
	CREATE TABLE challenge_gift (
		account_id       INTEGER NOT NULL,
		challenge_map_id INTEGER NOT NULL,
		gift_id          INTEGER,
		granted_at       TEXT NOT NULL,
		PRIMARY KEY (account_id, challenge_map_id)
	);
	`,
	`
	-- Daily objectives: each player's progress on each objective, as the client last reported it.
	CREATE TABLE objective_progress (
		account_id      INTEGER NOT NULL,
		grp             INTEGER NOT NULL,
		idx             INTEGER NOT NULL,
		progress        INTEGER NOT NULL DEFAULT 0,
		visual_progress INTEGER NOT NULL DEFAULT 0,
		completed       INTEGER NOT NULL DEFAULT 0,
		claimed         INTEGER NOT NULL DEFAULT 0,
		updated_at      TEXT NOT NULL,
		PRIMARY KEY (account_id, grp, idx)
	);
	`,
	`
	-- Test case management: the build's QA to-do list, made on the panel and worked through in the game.
	-- A plan is a list of test cases; a pass is one run through a plan, with each case's result in it.
	CREATE TABLE test_plans (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		name        TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		created_at  TEXT NOT NULL
	);
	CREATE TABLE test_cases (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		plan_id     INTEGER NOT NULL REFERENCES test_plans(id) ON DELETE CASCADE,
		title       TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		room_name   TEXT NOT NULL DEFAULT '',
		tags        TEXT NOT NULL DEFAULT '[]',
		link        TEXT NOT NULL DEFAULT '',
		created_at  TEXT NOT NULL
	);
	CREATE TABLE test_passes (
		id          INTEGER PRIMARY KEY AUTOINCREMENT,
		plan_id     INTEGER NOT NULL REFERENCES test_plans(id) ON DELETE CASCADE,
		name        TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		tags        TEXT NOT NULL DEFAULT '[]',
		started_at  TEXT NOT NULL,
		ended_at    TEXT,
		closed      INTEGER NOT NULL DEFAULT 0
	);
	-- each case's state in a pass: status (0 untested, 1 claimed, 2 failed, 3 passed, 4 blocked), who has it, comments
	CREATE TABLE test_results (
		pass_id     INTEGER NOT NULL REFERENCES test_passes(id) ON DELETE CASCADE,
		case_id     INTEGER NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
		status      INTEGER NOT NULL DEFAULT 0,
		retest      INTEGER NOT NULL DEFAULT 0,
		assigned    TEXT NOT NULL DEFAULT '[]',
		comments    TEXT NOT NULL DEFAULT '[]',
		updated_at  TEXT NOT NULL,
		PRIMARY KEY (pass_id, case_id)
	);
	`,
	`
	-- Bug reports from the game's own "Send Bug Report" screen land as test cases: who sent it, and the
	-- screenshots and logs it attached (files under data/bugreports/<case id>/).
	ALTER TABLE test_cases ADD COLUMN reporter_id INTEGER;
	ALTER TABLE test_cases ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
	`,
	`
	-- No balance is ever below zero: spending checks first, so a negative one is left over from an older build.
	UPDATE balances SET amount = 0 WHERE amount < 0;
	UPDATE room_balances SET amount = 0 WHERE amount < 0;
	`,
	`
	-- Custom equipment skins (src/skins.js): made in the panel, drawn by the patch. guid is what the game calls
	-- a skin's ModificationGuid; base_guid is the built-in skin it takes its meshes and attachments from. The
	-- textures are files under data/skins/<guid>/.
	CREATE TABLE custom_skins (
		guid        TEXT PRIMARY KEY,
		name        TEXT NOT NULL,
		prefab_name TEXT NOT NULL,
		base_guid   TEXT NOT NULL,
		rarity      INTEGER NOT NULL DEFAULT 0,
		enabled     INTEGER NOT NULL DEFAULT 1,
		created_by  TEXT NOT NULL DEFAULT '',
		created_at  TEXT NOT NULL,
		updated_at  TEXT NOT NULL
	);
	`,
	`
	-- Custom clothing looks (src/looks.js): a new look for one of the game's avatar items, made in the panel and
	-- drawn by the patch. guid is the look's half of the item's id ("itemGuid,guid"); base_desc is the game's own
	-- look it copies (item + material). kind: recolor (colours only) or custom (its own textures too, files under
	-- data/looks/<guid>/). colors: {"_Red_Col":"#rrggbb",...}; options: {"decal":[sx,sy,ox,oy],"glow":n}.
	CREATE TABLE custom_looks (
		guid        TEXT PRIMARY KEY,
		name        TEXT NOT NULL,
		kind        TEXT NOT NULL DEFAULT 'recolor',
		base_desc   TEXT NOT NULL,
		colors      TEXT NOT NULL DEFAULT '{}',
		options     TEXT NOT NULL DEFAULT '{}',
		item_type   INTEGER NOT NULL DEFAULT 0,
		rarity      INTEGER NOT NULL DEFAULT 0,
		enabled     INTEGER NOT NULL DEFAULT 1,
		created_by  TEXT NOT NULL DEFAULT '',
		created_at  TEXT NOT NULL,
		updated_at  TEXT NOT NULL
	);
	`,
	`
	-- Custom gift box types (src/giftboxes.js). context is the number a gift carries (its GiftContext) that the
	-- patch teaches the game to draw as this box; label is the line of text on it; shape is '' for the wrapped
	-- gift box (its wrap texture is data/giftboxes/<context>.png) or the name of one of the game's chests.
	CREATE TABLE custom_gift_boxes (
		context     INTEGER PRIMARY KEY,
		name        TEXT NOT NULL,
		label       TEXT NOT NULL DEFAULT '',
		shape       TEXT NOT NULL DEFAULT '',
		enabled     INTEGER NOT NULL DEFAULT 1,
		created_by  TEXT NOT NULL DEFAULT '',
		created_at  TEXT NOT NULL,
		updated_at  TEXT NOT NULL
	);
	`,
	`
	-- A custom skin's scene (src/skins.js). attachments: the skin's own extra models, placed anywhere on the tool:
	-- [{"id","name","position":[x,y,z],"rotation":[x,y,z],"scale":[x,y,z],"look":"skin|own|color","color":"#rrggbb",
	-- "visible":true}] (each one's model is data/skins/<guid>/att-<id>.obj, its picture att-<id>.png).
	-- objects: the tool's own attachment sets switched by this skin: {"SteampunkGears":"on"|"off"}.
	ALTER TABLE custom_skins ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
	ALTER TABLE custom_skins ADD COLUMN objects TEXT NOT NULL DEFAULT '{}';
	`,
	`
	-- Each player's own watch style (src/watchstyle.js): the colours and layout they chose for their menus, as JSON.
	-- No row: the server's default preset.
	CREATE TABLE watch_styles (
		account_id INTEGER PRIMARY KEY,
		style      TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);
	`,
	`
	-- Items taken out of the game in the panel (Items page): kind is avatar, equipment or consumable, key the item's
	-- id (AvatarItemDesc, ModificationGuid, ConsumableItemDesc), data the catalogue entry as it was, to put it back.
	CREATE TABLE removed_items (
		kind       TEXT NOT NULL,
		key        TEXT NOT NULL,
		name       TEXT NOT NULL,
		data       TEXT NOT NULL,
		removed_by TEXT NOT NULL DEFAULT '',
		removed_at TEXT NOT NULL,
		PRIMARY KEY (kind, key)
	);
	`,
	`
	-- Custom cheer badges (src/badges.js): category is the badge's number (from 9100), png its square picture, everyone
	-- 1 if anyone may wear it (else only the players in badge_grants).
	CREATE TABLE custom_badges (
		category   INTEGER PRIMARY KEY,
		name       TEXT NOT NULL,
		png        BLOB NOT NULL,
		everyone   INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL
	);
	CREATE TABLE badge_grants (
		category   INTEGER NOT NULL,
		account_id INTEGER NOT NULL,
		PRIMARY KEY (category, account_id)
	);
	`,
	`
	-- Custom cheer badges: the account roles (Player, Moderator, Developer) whose players may all wear it, as a JSON list.
	ALTER TABLE custom_badges ADD COLUMN roles TEXT NOT NULL DEFAULT '[]';
	`,
	`
	-- Custom cheer badges: colored 1 keeps the badge's own colours on name tags (no Rec Room Plus or party tint); 0 lets
	-- the name tag tint it like the game's own badges.
	ALTER TABLE custom_badges ADD COLUMN colored INTEGER NOT NULL DEFAULT 1;
	`,
	`
	-- Rec Room's own cheer badges kept in their own colours on name tags (no Rec Room Plus or party tint), by number
	-- (0 General, 10 Helpful, 20 Sportsmanship, 30 Great Host, 40 Creative, 9000 Developer). No row: tinted as usual.
	CREATE TABLE builtin_badge_colors (
		category INTEGER PRIMARY KEY,
		colored  INTEGER NOT NULL
	);
	`,
	`
	-- Costumes (src/costumes.js): the costume each player wears, a clothing type of its own. game is the costume's
	-- game ("tf2"), costume its character ("soldier", "scout", "heavy", "spy"), options its per-costume settings as
	-- JSON (team colour, ubercharge). No row: their own Rec Room player.
	CREATE TABLE costumes (
		account_id INTEGER PRIMARY KEY,
		game       TEXT NOT NULL,
		costume    TEXT NOT NULL,
		options    TEXT NOT NULL DEFAULT '{}',
		updated_at TEXT NOT NULL
	);
	`,
]

db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
const applied = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_version').get().v
for (let i = applied; i < MIGRATIONS.length; i++) {
	db.exec('BEGIN')
	try {
		db.exec(MIGRATIONS[i])
		db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(i + 1)
		db.exec('COMMIT')
	} catch (err) {
		db.exec('ROLLBACK')
		throw new Error(`database migration ${i + 1} failed: ${err.message}`)
	}
}

export const now = () => new Date().toISOString()

/** Run several statements as one unit: all of them land, or none do. */
// A transaction started inside another one joins it: the outer one commits or rolls back the lot.
let depth = 0
export function transaction(fn) {
	if (depth > 0) {
		depth++
		try {
			return fn()
		} finally {
			depth--
		}
	}
	db.exec('BEGIN IMMEDIATE')
	depth = 1
	try {
		const result = fn()
		db.exec('COMMIT')
		return result
	} catch (err) {
		db.exec('ROLLBACK')
		throw err
	} finally {
		depth = 0
	}
}

// ---- settings: small server-wide switches the admin panel can flip ----

const DEFAULTS = {
	// The watch style (src/watchstyle.js) a player who never chose one gets: one of its presets.
	watchStylePreset: 'blueprint',
	// Off: any Steam account that reaches the server gets a game account made for it on the spot.
	// On: only the Steam accounts on the whitelist do.
	whitelistOn: false,
	// Steam proves who is logging in. With this off, a login whose Steam ticket cannot be checked is
	// still let in on the Steam id the game claims, and marked "unverified" in the audit log.
	requireSteamTicket: false,
	// The Steam account whose game account is made a Developer. Empty = whoever gets account 2, the
	// first player account ever created.
	ownerSteamId: '',
	// Tokens a player has the first time their balance is read.
	startingTokens: 10000,
	// Scheduled maintenance: when it starts (ISO time, or '' for none), what players are told, and
	// whether it is on now (logins refused, except for developers and moderators).
	maintenanceAt: '',
	maintenanceMessage: '',
	maintenanceActive: false,
	// The dorm's community board, as the panel's Board page sets it (null: the built-in one).
	communityBoard: null,
	// The weekly challenge, as the panel's Weekly challenge page sets it: the reward (null: a random
	// equipment skin each week) and how many of the week's challenges earn it.
	weeklyChallenge: { reward: null, required: 3, challenges: null },
	// The loading screen's tips, as the panel's Loading screen page sets them (null: the default set).
	loadingTips: null,
	// The colour ids a black avatar (panel switch) is drawn in; empty: the last skin / hair colour in the game's lists.
	blackAvatarSkinColor: '',
	blackAvatarHairColor: '',
	// The "Owner of Blueprint" role: accounts that may show that tag over their head (the patch adds it to the game's
	// Developer Display slider for them, and draws it only for accounts in this list). Coach (1) and lunar (2).
	ownerAccounts: [1, 2],
}

export function getSetting(key) {
	const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
	if (!row) return DEFAULTS[key]
	try {
		return JSON.parse(row.value)
	} catch {
		return DEFAULTS[key]
	}
}

export function setSetting(key, value) {
	if (!(key in DEFAULTS)) throw new Error(`unknown setting ${key}`)
	db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
		.run(key, JSON.stringify(value))
}

// ---- per-account blobs ----

export function getBlob(accountId, kind) {
	const row = db.prepare('SELECT data FROM account_blobs WHERE account_id = ? AND kind = ?').get(accountId, kind)
	if (!row) return null
	try {
		return JSON.parse(row.data)
	} catch {
		return null
	}
}

export function setBlob(accountId, kind, value) {
	db.prepare(
		'INSERT INTO account_blobs (account_id, kind, data, updated_at) VALUES (?, ?, ?, ?) ' +
			'ON CONFLICT(account_id, kind) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
	).run(accountId, kind, JSON.stringify(value), now())
}

export const allSettings = () => Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, getSetting(key)]))
