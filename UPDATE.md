# Updating PlatOpypus

This file is the contract between a running box and a newer version of this repo. Read it before changing
anything under `server/lib` that reads or writes state, and before changing `install.sh`.

## How an update runs

1. The box checks `https://raw.githubusercontent.com/<repo>/master/server/package.json` and the commit list once
   a day (and on demand). A higher `version`, or a different commit when the install was made from git, shows
   **Update available** under More.
2. **Update** starts `bin/porthole-update` detached from the service (a transient systemd unit, or `setsid`):
   - fetch the repo into `$PORTHOLE_SRC` (default `/opt/porthole-src`; a bundle install is converted to a clone)
   - snapshot `/opt/porthole` â†’ `/opt/porthole.prev`
   - run `install.sh` from the new source (idempotent: rsync the app, `npm install --omit=dev`, write `VERSION`,
     restart the `porthole` systemd service)
   - health check for up to 45 s: the API answers, the home page is served with version-stamped assets, `app.js` and
     `styles.css` come back with a plausible size and `app.js` parses (`node --check`); otherwise restore the snapshot
     and restart (the reason is written to `update.log`)
   - write `~/.porthole/update-result.json` and append to `~/.porthole/update.log`
3. The web app shows a full-screen "shutting down for approximately 5 minutes" notice, polls until the API
   answers, and reloads.

**An update must never touch:** `~/.porthole` (except by the running server's own normal reads/writes), user
files, tmux sessions (shells, tunnels, code-server), Docker containers/volumes, nginx config and certificates,
`/etc/porthole.env`. If a change needs any of those to move, it is a *migration* and follows the rules below.

## Channels

Boxes follow the **`stable`** branch by default (`PORTHOLE_UPDATE_BRANCH`, set in `/etc/porthole.env`). Every release
lands on `master`; `stable` is moved to it with `scripts/release.ps1 -Promote` only after the release has run on a
real box for a while without surprises. Tapping Update therefore never installs something newer than the last
promoted version. Set `PORTHOLE_UPDATE_BRANCH=master` to follow every release immediately.

## Versioning

- `server/package.json` â†’ `version` is the product version (`MAJOR.MINOR.PATCH`). Bump it in every release.
  *PATCH* = no state format change. *MINOR* = additive state change (new fields/files, old ones still read).
  *MAJOR* = a migration is required (see below).
- `/opt/porthole/VERSION` holds `<short-sha> <unix-time>` of the installed source (`bundle` if installed from
  the deploy bundle rather than git).

## 2.0: the rename on disk

2.0.0 renames what 1.x called `porthole` on the box, keeping every old name usable (the table in
`docs/MIGRATION-2.0.md` is the full list). The rules that make an update to 2.0 safe and a rollback possible:

- **Old paths stay valid.** `~/.porthole` → `~/.platopypus` and `/opt/porthole` → `/opt/platopypus` are renames with a
  symlink left at the old path, done before anything reads them (`config.js` for the state folder at server start,
  `install.sh` for the app folder). Running processes keep their open files; a rolled-back 1.x release finds its
  state and code through the links.
- **Old names are read.** `PORTHOLE_*` settings are mirrored to `PLATO_*` (and back) at startup; every shell and
  service gets both spellings for all of 2.x. `X-Porthole` and the `porthole_session` cookie are accepted until 3.0;
  responses carry both version headers. `.portholerun` and `PORTHOLE.md` are read for good.
- **The 1.x unit file is left in place (disabled).** `platopypus.service` is the unit; a rollback to 1.x re-enables
  `porthole.service` (the updater checks the major version of the code it is putting back).
- **The tmux socket moves only by hand.** New code keeps talking to the `porthole` socket while it has sessions; the
  "Finish the rename" step on More stops live services, ends the old server, switches to `plato` and starts them again.
- **Accounts and groups are not renamed in 2.0** (`porthole-dev`, `porthole-svcs`, `porthole-svc`, `ps-<project>`):
  that is 2.1, with a reverse step for rollback.

## State on disk (owned by the server)

2.0: the folder is `~/.platopypus` (`~/.porthole` is a link to it).

All under `PORTHOLE_STATE` (default `~/.porthole`, mode 0700). Every file is written atomically (tmp + rename)
with mode 0600. Formats as of version 1.0:

| File | Writer | Shape |
|---|---|---|
| `token` | config.js | one line: 32-char base64url setup/CLI token |
| `tmux.conf` | config.js | regenerated at every start; not user-editable |
| `auth-sessions.json` | auth.js | `{ "<sid>": { created, lastSeen, ua, how } }` |
| `security.json` | credentials.js, totp.js | `{ passkeys: [{ id, publicKey(base64url), counter, transports, deviceType, backedUp, name, created, lastUsed }], password: { salt, hash, set }, totp: { enabled, secret(base32), enabledAt, lastCounter }, pending: {...} }` â€” any key may be absent |
| `shells.json` | shells.js | `{ "<name>": { kind: shell\|agent\|remote-control, cwd, created, agent?, yolo?, resume?, profile?, scratch? } }` â€” legacy `kind: "claude"` is read as `agent` + `agent: "claude"`; `scratch: true` (1.1.0) marks a shell whose `cwd` under `~/scratch/` is deleted when the shell is ended |
| `shared-creds.json` | sharedcreds.js | `{ items: [ { id, title, fields: [{ label, value(enc), secret }], url, note, shell, project?, port, at } ] }` â€” credentials handed over by `credshare`; values encrypted with `vault.key`; dropped after 7 days (1.0.4, documented 1.1.0) |
| `tunnels/tunnels.json`, `tunnels/<port>.log` | tunnels.js | `{ "<port>": { name, created, expires, origin, owner, misses, publicUrl? } }`; logs are cloudflared output; `publicUrl` (1.3.0) overrides the trycloudflare address for tunnels on the user's own domain |
| `vault.key` | vault.js | 32-byte key, base64 |
| `vault.json` | vault.js | `{ items: [ v2 ] }` where v2 = `{ id, provider, title, style, name, prefix, scope, notes, fields: { <field>: <enc> }, secretFields: [..], labels: {..}, envMap: {..}, oauth: { authUrl, tokenUrl, scopes, clientAuth, pkce, authParams, scopeSeparator, expiresAt, tokenType, obtainedAt, grantedScopes }\|null, created, updated, lastUsed }`. **v1 items** (`{ envName, value, kind }`) are still read via `normalise()` and must keep working. `<enc>` = `iv.tag.ciphertext` base64, AES-256-GCM. |
| `zoned.json`, `zoned/<slug>.log` | zoned.js | `{ items: { "<slug>": { slug, hostname, port, name, mode: direct\|tunnel, zoneId, zoneName, accountId, tunnelId, dnsRecordId, via, origin, created, token(enc) } } }` â€” hostnames on the user's domain (1.5.0); `token` is the cloudflared run token encrypted with `vault.key` |
| `projects.json` | projects.js | `{ repos: { "<abs folder>": { flag: private\|public, set } } }` â€” publishing flags (1.4.0); a folder absent from the map is local only |
| `services.json` | services.js | `{ items: { "<slug>": { slug, name, port, cwd, cmd[]\|null, pid, session\|null, project, created, stoppedAt, log, external, cmdline?, owner?, live?: { project, key, title }, runAs?: agent\|service\|root } } }` â€” registered servers (1.3.0); logs in `services/<slug>.log`, or `/home/agent/.porthole/services/<slug>.log` for agent-started servers (1.14.0); missing `runAs` = root |
| `live-approvals.json` | live.js | `{ "<live slug>": "<sha256 of start, cwd, patch and action commands>" }` â€” services allowed to run as root (1.14.0); a changed manifest no longer matches, so it asks again |
| `schema.json` | migrate.js | `{ version, applied: [{ id, version, at, ms, result? }], updatedAt, lastBackup, lastRun: { from, to, at, ids } }` â€” upgrade migrations (1.15.0); absent = none applied yet |
| `migrate/pre-<version>-<stamp>.tar.gz` | migrate.js | state archive taken before migrations (5 kept); also login-move backups (1.12.0) |
| `project-links.json` | upgrade.js | `{ links: [{ from, to, at, level, commit }] }` â€” "Upgrade repo" relationships between project folders (1.16.0) |
| `portholerun.json` | portholerun.js | `{ "<run-slug>": { file, hash, at } }` â€” what each .portholerun server was started from, for restarts (1.18.4) |
| `quick.json` | quick.js | `{ pins: [{ id, kind, project, key, action, group, item, itemLabel, at }], recents: [â€¦ , code] }` â€” Home shortcuts to live-service commands; matched by label (1.19.0) |
| `audit/YYYY-MM-DD.jsonl` | audit.js | one JSON line per escalation, credential use or activity (names and commands, never values or output); one file per UTC day, kept 90 days, 200 MB cap; `count`/`lastAt` on merged repeats (1.21.0; `audit.jsonl`/`audit.1.jsonl` from 1.20.0 read until they age out) |
| `alerts.json` | alerts.js | `{ itemId, chatId, on: { root, signin, link, crash, egress, credential, commit }, pausedUntil, origin, lastSent, lastError }` â€” Telegram alerts; the bot is a general Vault entry referenced by id, its token is never copied here (1.22.0) |
| `limit.json` | limit.js | `{ on, load, last: { at, reason, load, stopped, links } }` — the overload guard (1.25.0) |
| `backups.json`, `backup-tmp/` | backup.js | backup settings and per-project last run; archives in flight (1.26.0) |
| `egress/YYYY-MM-DD.json`, `egress/seen.json` | egress.js | new outbound connections by the agent user and service accounts, one row per (who, project, host, port) with count/first/last/procs, kept 90 days; `seen.json` = first time each project reached each host:port (1.22.0) |
| `logos/` | logos.js | cached Docker Hub image logos (`<hash>.png`, `<hash>.none` = none, retried after a week) (1.16.0) |
| `update-plan.json` | bin/porthole-update | `{ from, to, pending: [manifest entries] }` written before each install (1.15.0) |
| `code-server.json` | codeserver.js | `{ password, folder, startedAt, projects: { "code-<slug>": { password, folder } } }` |
| `update.json`, `update-result.json`, `update.log`, `update.lock` | update.js, bin/porthole-update | check status, last result, log, lock (pid) |
| `trash/` | files.js | deleted files/folders, `<ISO-stamp>__<name>` |

nginx: zoned shares add `/etc/nginx/sites-{available,enabled}/porthole-zoned-<slug>` (owned and removed by PlatOpypus);
`install.sh` renders `/etc/nginx/sites-available/porthole` from `deploy/nginx-platopypus.conf` (no certificate yet)
or `deploy/nginx-platopypus-ssl.conf` (certificate present) on **every** run; certbot runs in `certonly` mode and
never edits nginx config. Do not hand-edit the site file on a box; change the template and release.

Other locations the app relies on but does not own: `~/.claude`, `~/.agent-profiles/claude/<name>` (Claude
profiles = `CLAUDE_CONFIG_DIR`), `~/.codex`, `~/.antigravity`/`~/.gemini`, the agent instruction files
`~/.porthole/githooks/pre-push` and `~/.porthole/gitignore_global` (installed by `install.sh`, referenced from the service
user's global git config), `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md` and each profile's `CLAUDE.md` (only the block
between `<!-- porthole:begin -->` and `<!-- porthole:end -->` is PlatOpypus's; it is rewritten by `install.sh` on every update), `~/.config/gh`, `~/.ssh/id_ed25519`,
`~/apps/<app>/` (volumes for catalogue apps), `~/scratch/<date>-<shell>/` (scratch shells; deleted by the server when
that shell is ended, never by an update), `<project>/.pasted/` (attachments), `/etc/porthole.env`.

### Session rules (1.1.0)

Sessions expire after 7 idle days (`PORTHOLE_SESSION_DAYS`) **and** 30 days after sign-in regardless of use
(`PORTHOLE_SESSION_ABSOLUTE_DAYS`). Every credential change (password set/cleared, passkey added/removed, two-step
enabled/disabled) revokes all other sessions. `X-Real-IP` is honoured only when the TCP peer is loopback (nginx).
Older `auth-sessions.json` records already carry `created`, so no migration.

## Rules for compatible changes

0. **An update never ends a session.** Shells, servers, live services and tunnels are tmux sessions that must survive
   `systemctl restart platopypus` (`KillMode=process`); check it on the box: `tmux -L plato ls` (or `-L porthole` before the rename is finished) before and after.
1. **Additive by default.** New fields get defaults when read; missing files mean "first run" for that feature.
   Never require a field that older versions did not write.
2. **Read old, write new.** When a shape changes, keep a `normalise()` step that upgrades records on read (see
   `vault.js`), and write the new shape only when the record is next saved. Do not rewrite whole files at
   startup just to migrate; a crash mid-way must leave the old file readable.
3. **Never rename an environment variable** that the vault already exports (`<PREFIX>_<FIELD>`), nor a
   catalogue `env` prefix or auth-style field `env` suffix â€” projects on the box depend on them. Add a new
   field instead; mark the old one deprecated in `catalog.js` comments.
4. **tmux is the source of truth for shells and tunnels.** Metadata files may lag; code must tolerate a session
   that exists without metadata and vice versa (as `shells.list()` and `tunnels.list()` do today).
5. **Crypto parameters are frozen per record.** `vault.key` length, AES-GCM layout, scrypt parameters for the
   password, and passkey storage must keep decrypting/verifying old records. To change them, add a version
   marker to new records and keep the old path for old ones.
6. **install.sh must stay idempotent and offline-tolerant.** It is re-run on every update; each step checks
   before it acts; network installers are wrapped so a failure logs and continues.
7. **API routes are append-only within a MAJOR.** Clients may be a cached older `app.js` for a few seconds
   after an update; do not change the meaning of an existing route/response field, add new ones.
8. **Docker and code-server containers are user data.** Never remove or recreate them in an update; name
   schemes (`app-<key>`, `code-<slug>`) are stable.

## Upgrade plan: migrations (every release, 1.15.0+)

Every release must upgrade any box on the previous stable release with its data intact, by itself, from the
phone's Update button. Mechanism:

- **Migrations** live in `server/migrations/`: one entry per step in `manifest.json` (`id` = `<version>-<what>`,
  `version`, `title`, `detail` shown on the phone, `touches`) and `<id>.js` exporting `async up({ state, from, to, log })`.
  Write one whenever a release changes anything on disk outside the app folder: a state file's shape, accounts,
  permissions, system config, project folders. Purely additive changes (new optional fields, new files) need none.
- **Rules for a step:** idempotent (it may run on any older box, including one that never recorded a schema); keeps
  the user's data (transform, never drop; if something must go, move it under `~/.porthole/migrate/`); never needs
  the network; fast (seconds), or it is not a migration but a job.
- **Running:** `server/lib/migrate.js` runs every pending step at server start, before any route. It archives the
  whole state folder to `~/.porthole/migrate/pre-<version>-<stamp>.tar.gz` first (5 kept), records applied steps in
  `~/.porthole/schema.json`, and on any failure restores the archive and exits, so the old code comes back on the old
  data. `node server/lib/migrate.js plan|apply|status|restore` does the same by hand.
- **Updater:** after fetching, the installed updater hands over to the new release's `bin/porthole-update` (once),
  which writes the plan to `~/.porthole/update-plan.json` and the log, installs, and health-checks (including that the
  migrations were recorded). On failure it restores the state archive from this update along with the previous code.
  The phone's update check reads the new release's `manifest.json` and lists the steps before you confirm.
- **Proof:** CI's `upgrade` job installs the current `stable`, fills it with data (password, Vault entries, project
  files, a shell with scrollback, a running server), updates it to the candidate with that box's own updater, checks
  every item survived and every migration ran, then runs the full smoke suite on the upgraded box. Promotion to
  stable requires it.
- **MAJOR** releases are the ones where old code cannot read the migrated state; CI refuses a `x.0.0` without a
  migration for `x`. Their rollback is the state archive.

## Change log of state and API additions

- **1.1.0** â€” `shells.json` gains optional `scratch`; `shared-creds.json` documented; new routes `POST /api/creds/share`
  (box CLIs register a credential), `DELETE /api/shells/<name>?keep=1` (end a scratch shell but keep its folder);
  `POST /api/docker/inspect` adds `existing`, `POST /api/docker/run` may answer **409** when a container from the same
  image is already running (one quick-run container per image) or `{ reused: true }` when it restarted a stopped one;
  shell WebSocket gains text frame `{ type: "cred", id, title, port }`; tmux option `allow-passthrough on` is in
  the generated `tmux.conf` and also set live on the running tmux server (existing sessions are untouched).

- **1.1.1** â€” every API response carries `X-Porthole-Version` and `/api/me` returns `version` (client offers a reload
  when the page predates the running server); updater step lines are appended to `update.log` with the token masked;
  tmux mouse option targets fixed (`name:` instead of `=name`). No state changes.

- **1.2.0** â€” **fixes a blank page in 1.1.0/1.1.1** (`app.js` referenced the composer before it was declared, so the
  module failed to load; boxes on those versions show nothing until updated). `shared-creds.json` items gain optional `project` (cwd of the sharing process); `GET /api/creds` and
  `/api/creds/:id/values` add `project`, `openUrl` (tunnel URL, with the path of a local URL, or the explicit public URL)
  and `localOnly`; `service.local` added. credshare accepts `--for` (alias of `--note`) and sends `cwd`.

- **1.2.1** â€” shared credentials move out of the Vault page into their own More â†’ Shared credentials page (grouped by
  project). No API or state change.

- **1.2.2** â€” index.html is served with version-stamped asset URLs (`/app.js?v=â€¦`, `/styles.css?v=â€¦`, `/sprite.svg?v=â€¦#`)
  and a `porthole-version` meta tag. Reason: Cloudflare (and most proxies) cache `.js`/`.css` for hours regardless of the
  origin's `Cache-Control`, so after an update phones were getting a new page with the previous script. No state change.

- **1.2.3** â€” the agent instructions (`deploy/AGENT.global.md`, formerly `CLAUDE.global.md`) are installed for all three
  agents: `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, plus every Claude profile. The block is
  wrapped in `porthole:begin/end` markers and refreshed on each update (a legacy unmarked block is replaced from its
  heading to the end of the file). No state change.

- **1.3.0** â€” update channel defaults to `stable` (promote with `release.ps1 -Promote`); post-update health check also
  verifies the page, the stamped assets and that `app.js` parses, rolling back otherwise. Registered servers: `services.json` (new), routes `GET/POST /api/servers`, `POST /api/servers/run`,
  `POST /api/servers/<slug>/stop|start`, `GET /api/servers/<slug>/logs`, `DELETE /api/servers/<slug>`; `svc` CLI; tmux
  session prefixes `svc-` and `zoned-` are reserved like `tunnel-`. `/api/services` adds `servers` and `system` (ports
  owned by PlatOpypus, agents and box daemons, never shareable) and excludes both from `devservers`; links carry
  `kind: quick|zoned`. No migration.

- **1.4.0** â€” publishing flag per project: `projects.json` (new), routes `GET/PUT /api/projects/repo`, `GET /api/projects/repo/all`;
  `git/status` adds `publish`; `git/publish` ignores the request's `private` and uses the flag (409 when local only);
  `git/push` is gated the same way. install.sh sets the service user's `core.hooksPath` to `~/.porthole/githooks`
  (pre-push asks `project allow-push`) and `core.excludesFile` to `~/.porthole/gitignore_global` (`.pasted/`). New CLI
  `project`. No migration; existing folders become local only until flagged.

- **1.5.0** â€” share on your own domain: `zoned.json` (new), routes `GET /api/zoned`, `GET /api/zoned/prereq`, `POST /api/zoned`,
  `DELETE /api/zoned/<slug>`; `tunnels.list()` (and therefore `/api/tunnels`, `/api/services.links`, shared-credential
  `openUrl`) includes zoned entries with `kind: zoned`, `hostname`, `slug`, `connected`; `DELETE /api/tunnels/<port>` on a
  zoned port removes the hostname. PlatOpypus writes `/etc/nginx/sites-{available,enabled}/porthole-zoned-<slug>` on boxes
  with nginx and removes them again; nothing else under /etc/nginx is touched. tmux prefix `zoned-`. No migration.

- **1.6.0** â€” Vault: required fields may be left empty on save (item reported with `incomplete: [labels]`, and `fields[]`
  includes the missing definitions with `missing: true`); `POST /api/vault/derive` (Telegram getMe / chat lookup; values
  are used for the one call, never stored). No state change: an item simply lacks some `fields` keys.

- **1.7.0** â€” "Share on your domain" gains **direct** mode (default on a box with a public address, nginx and a Let's Encrypt
  certificate for the PlatOpypus hostname): A record â†’ box (proxied like the PlatOpypus record), nginx :80/:443 blocks,
  `certbot certonly --webroot` for the hostname (renewed by certbot's timer), no tunnel process. Items without `mode`
  (1.5.0) are treated as tunnel mode. `/api/zoned/prereq` adds `mode`; entries add `mode`. Remove deletes the
  certificate too (`certbot delete`). Only `/etc/nginx/sites-{available,enabled}/porthole-zoned-*` and
  `/etc/letsencrypt/live|archive|renewal/<hostname>` for shared hostnames are touched.

- **1.7.1** â€” install.sh waits up to 10 minutes for the dpkg lock (`-o DPkg::Lock::Timeout=600`) instead of failing when
  unattended-upgrades is running; an update on the box had rolled back for exactly that reason.

- **1.8.0** â€” live services from `PORTHOLE.md` (see docs/LIVE.md): routes `GET /api/live`, `GET /api/live/check`,
  `POST /api/live/<project>/<service>/start|stop|hostname`, `POST â€¦/actions/<n>`, `POST â€¦/credentials/<n>`, `GET â€¦/logs`;
  `/api/services` adds `live` and its `servers` no longer include `live-*` registrations. Live services run through the
  servers registry as `live-<project>-<key>`. Hostnames on your domain now show a coming-up page
  (`/var/www/porthole/coming-up.html`) when the service is not answering; stopping a server no longer removes a
  domain hostname. **Behaviour change:** project-scoped Vault entries are no longer exported into shells; `vault get`
  returns them only from the project's main folder (general entries are unchanged). New CLI `live`; dependency `yaml`.

- **1.9.0** â€” agents without root, stage 1 of docs/AGENT-USER.md (additive; root stays the default). install.sh creates
  the `agent` user and `porthole-dev` group and installs Claude Code / Antigravity and the agent instructions for it.
  `shells.json` entries gain `runAs` (missing = root) and `tokenHash`. `POST /api/shells` accepts `runAs: agent`. Shell
  tokens sign in through `/api/login/token` to a restricted session (AGENT_ROUTES in server.js; WebSocket refused).
  New: `POST /api/agent/vault`, `POST /api/agent/elevate`, `GET /api/agent/elevate/<id>`, `GET /api/elevate/pending`,
  `POST /api/elevate/<id>/allow|deny`, `POST /api/shells/<name>/elevation`, `GET /api/agent-user`; CLI `elevate`.
  `services.json` items may carry `owner` (agent-user shell). Agent-user folders get group `porthole-dev` + setgid.

- **1.9.1** â€” one projects folder: clone and New shell default to `<files root>/Projects` (was `~/Projects`, which on a
  root-at-/ box made a second folder); install.sh links `~/Projects` â†’ `/Projects` when it is missing or empty. Red Stop button beside Send in the terminal sends Ctrl+C; live service page shows the running dot in green. UI only.

- **1.10.0** â€” session type and security level for agent sessions. New per-project files `<project>/.porthole/project.json`
  (`{ level: throwaway|personal|professional, audience?, tier?, set, lastCveCheck? }`) and `.porthole/security.md` (copied from
  `deploy/security/<key>.md`); both travel with the repo. `POST /api/shells` accepts `session: control|project` (428 with
  `needProfile` when a project has no level yet); shells get `PORTHOLE_SESSION`, `PORTHOLE_SECURITY_LEVEL`,
  `PORTHOLE_SECURITY_FILE`; `shells.json` entries may carry `session` and `security`. Routes `GET/PUT /api/projects/profile`,
  `POST /api/projects/profile/cve-checked`. `project security`, `project cve-checked`. Shells created without `session` behave
  as before.

- **1.11.0** â€” agents start trusted in the folder picked in PlatOpypus (Claude `.claude.json` projects[dir].hasTrustDialogAccepted,
  Codex `config.toml` [projects."dir"] trust_level, Antigravity/Gemini `trustedFolders.json`), written for the user the agent
  runs as; `POST /api/shells` accepts `firstPrompt` (Claude/Codex as an argument via `PORTHOLE_FIRST_PROMPT`, Antigravity typed
  in). Home gains "I wish for:". No state change.

- **1.11.1** â€” New shell always defaults to Run as root (the agent-user choice is no longer remembered, it had switched
  Claude to an unsigned-in user); the dialog warns when the agent has no login for the agent user; agent-user scratch folders
  live in the agent's home; `GET /api/agent-user` adds `signedIn`.

- **1.12.0** â€” stage 2 of docs/AGENT-USER.md: AI agents â†’ Move logins moves (not copies) root's `.claude`, `.claude.json`,
  `.agent-profiles`, `.codex`, `.gemini`, `.antigravity` to the agent user after a tar backup in `~/.porthole/migrate/`; marker
  `~/.porthole/logins-moved.json`; Undo moves them back. Once moved, agent and Remote Control shells default to the agent user
  (plain shells stay root), profiles resolve under the agent's home, and `/api/agents` reports sign-in from there. New
  routes `POST /api/agent-user/move-logins|undo-move`; `/api/agent-user` adds `loginsMoved`, `rootLogins`. New shell defaults to
  the agent user for AI agents. Home "I wish for:" gains Temp (scratch folder, agent user, throwaway brief, first message, no
  questions).

- **1.13.0** â€” one-shot runs: `POST /api/shells` accepts `oneshot: true` (Claude `-p` / `codex exec`, auto-approved, scratch
  folder); when the session ends PlatOpypus stores `{ name, agent, prompt, started, finished, output }` in `~/.porthole/oneshot/<name>.json`
  (30 kept) and deletes the folder. `GET /api/oneshot`. Home Temp gains a â–¾ menu: Temp session / One-shot / results.

- **1.14.0** â€” live services run as **porthole-svc** (no shell, no logins, group porthole-dev; created by `install.sh` or on
  first use), and so do their actions; PlatOpypus keeps the log and the stop. `run_as: root` in PORTHOLE.md needs approval on
  the phone, pinned to a hash of the commands (`POST|DELETE /api/live/<p>/<k>/root`). Starting a live service takes over its
  port from a plain server in the same project folder and refuses other holders; servers that die straight after starting
  report their log. `svc restart` and `POST /api/servers/<slug>/restart` (live slugs restart through live.js; names resolve
  to live services by title or key). `POST /api/live/<p>/<k>/restart`. Actions gain `restart`, `stop_first` and typed
  `inputs` (string, integer, number, boolean, choice; min, max, pattern, default, required) delivered as `INPUT_<NAME>`
  environment variables, never pasted into the command; the action body is `{ inputs: {...} }` (absent = none). Files gains
  **Make agent-ready** (`GET|POST /api/agent-ready`). Agent-started servers log under the agent's home (they could not
  write to `/root/.porthole`).

- **1.14.1** â€” `porthole.service` gains `KillMode=process`: restarting PlatOpypus (every update) no longer ends the tmux
  server, so shells, servers, live services and tunnels survive updates as `tmux.js` always intended. Before this, each
  update ended every session on the box. No state change.

- **1.15.0** â€” live services run as one account **per project**, `ps-<project>` (primary group `porthole-svcs`,
  home `/var/lib/porthole-svc/<project>`), with a POSIX ACL on that project only (plus default ACLs, and `o::---`;
  marker `<project>/.porthole/acl.json`); top-level project folders lose all "other" permissions; agent shells use
  `umask 007`. The 1.14.0 shared `porthole-svc` account is removed from `porthole-dev`. iptables/ip6tables `OUTPUT`
  rules (re-applied at every start) reject `porthole-svcs` traffic to the EC2 metadata service and PlatOpypus's port; the
  live list reports `firewall: { ok, detail }`, `account`, `vaultNames`. **Behaviour change:** a service now receives
  only the Vault names in its `needs:` (before: every general and project value). Root approvals also pin the
  project's code, so 1.14.0 approvals ask once more. `install.sh` adds `acl` and `iptables`. CI (`.github/workflows`):
  contract + syntax + lint, smoke suite and headless browser probe on every push; **Promote to stable** gates on CI,
  then tags `v<version>` and publishes a GitHub release from this changelog. Upgrade migrations (`server/migrations/`, `server/lib/migrate.js`, `~/.porthole/schema.json`,
  `~/.porthole/migrate/pre-*.tar.gz`, `~/.porthole/update-plan.json`); the updater hands over to the new release's
  updater and restores the state archive on rollback; `/api/update` status gains `plan`. First migration:
  `1.15.0-isolate-services`. CI gains the upgrade-from-stable job.

- **1.15.1** â€” `install.sh` makes `/etc/porthole.env` readable by root only (it was world-readable; found by the isolation
  check on the live box: no secrets in it, but service accounts should not see box settings). No state change.
- **1.15.2** â€” Open buttons for a site (shared link, registered server, live service hostname) use a shared
  credential's link when it is the same site with a path or query, e.g. a `?k=` login key; Copy still copies the bare
  address. Promote workflow: when a promotion changes `.github/workflows` (which the workflow token may not push), it
  stops after CI with a notice and `scripts/promote.ps1 -Wait` pushes the tested commit; a `PROMOTE_TOKEN` secret lets
  the workflow do it. No state change.

- **1.16.0** â€” *Upgrade repo* (Files â†’ a project's â‹¯ â†’ Upgrade): a new project at a chosen level that rebuilds a
  prototype instead of hardening it in place; the original is not touched, the new project gets a root-owned read-only
  copy (`.porthole/prototype/`, no dependencies, history or .env files), `.porthole/UPGRADE.md` with the
  reverse-engineer â†’ threat model â†’ architecture â†’ rebuild â†’ verify workflow, and a first agent prompt that asks for
  `PROPOSAL.md` (with a prototype-vs-new comparison table) before any code. The link shows on both folders.
  **Groups** for live services (`groups:` in PORTHOLE.md): dropdowns of items from a list command, each item with its
  own commands, plus "All". **Icons:** project folders and live services show the project's favicon; containers show
  their Docker Hub image logo with a Docker badge. **One card per thing:** with All shown, a container's or server's
  shared link sits on its card instead of a second card under Shared links. Selected options in list-style choices
  (session type, security level) are now highlighted. New state: `project-links.json`, `logos/` (additive, no
  migration).

- **1.17.0** â€” **Desktop layout.** At 720 px and wider the bottom tabs become a left rail; a hamburger opens it as a
  drawer with labels on tablets. From 1024 px it is a full sidebar (collapsible to the rail, remembered) with the
  More pages and the open shells for one-click switching; terminal and editor sit beside it, Home has two columns,
  shells are a grid with longer previews, dialogs open as a side panel (confirmations stay centred), Escape closes
  them, rows show hover states, and the terminal's on-screen keys sit behind a Keys toggle for real keyboards.
  The phone layout is unchanged except that the "I wish for" buttons now wrap under the text on narrow screens.
  **`.portholerun`:** a small YAML file in a project folder (`run`, `port`, `before`, `cwd`, `env`, `needs`,
  `share`, `hostname`, `open`, `run_as`). Files shows a Run card for that folder; tapping shows every command, the
  account (the project's own by default), what gets shared and which Vault names, and runs it only with the hash of
  what was shown. It runs as a registered server (`run-<name>`), opens its link, and PlatOpypus adds it to the
  project's .gitignore. No state change.

- **1.17.1** â€” **Drag and drop in Files** (mouse): drop files or whole folders from the computer onto the list
  (this folder), a folder row or a breadcrumb to upload there, keeping the folder structure (offers to skip
  node_modules/.git, asks above 200 files); drag a row onto a folder, the ".." row or a breadcrumb to move it
  (`POST /api/files/move`, refuses a folder into itself and name clashes); drag a file out to the desktop to
  download it (Chrome/Edge). No state change.

- **1.17.2** â€” New update screen: the version change, the four stages (download, install, restart, health check)
  read from the update log, a ring that turns green when done or red with the reason, Show log and Reload. The Run
  card for a `.portholerun` folder now sits right under the git card, and folders with one show a Run button in the
  Projects listing. No state change.

- **1.17.3** â€” Projects show what runs in them: Home's project list and the Files listing say "â— <name> running Â·
  :port" (running projects first on Home); a project with a running `.portholerun` shows Running (restart/stop) and
  Open instead of Run, and its Run card says it is running with Open and Manage. `/api/files` adds `running` for the
  folder and each folder listed; `/api/home` adds `running` per project. No state change.

- **1.17.4** â€” Projects keep `.porthole/` and `.claude/` out of git: added to `.gitignore` when a project is created
  in /Projects, gets its security level, is made a git repository, is upgraded, runs a `.portholerun`, or starts an
  agent session (so existing projects pick it up too). Override per project with a negation (`!.claude/`) or a
  `# porthole: track .claude` line. Files already committed stay tracked. No state change.

- **1.18.0** â€” **Services by project.** The default view is one card per project folder with everything that runs
  for it: live services, `.portholerun` runs and registered servers (by their folder), containers (by the folder Docker
  Compose started them in), project editors (by the folder they mount) and stray ports (by the shell that opened
  them); a link sits on what it shares. A card shows the project's favicon and opens its folder; containers show
  their image logo, and a compose project's containers fold into one row. One-part projects are a single row.
  Things outside /Projects (Box editor, stray links, system ports, leftovers whose folder is gone) are under Box;
  idle projects are in a collapsed "Not running" list. Views: Projects, Links, Docker, Everything (the old list).
  The app catalog moved to + â†’ Start an app. **Home** has "Running now" (its Projects list shows the rest).
  `/api/services` adds `projects` and `box`; containers carry `workdir`. No state change.

- **1.18.1** â€” The SSH port (22, also when systemd holds the socket) counts as a system port, so it no longer shows up
  as a stray port inside a project. No state change.

- **1.18.2** â€” VS Code on project cards keeps every control: Share (password-protected, timed), Open and Unshare
  with the time left, Start/Stop for the Box editor, and the editor menu; a project without an editor offers "Open
  in VS Code" from its menu. An editor's share link is never the project's Open button. No state change.

- **1.18.3** â€” The Open buttons added in 1.18.0 (Services cards and parts, Home's Running now, the Files Running pill
  and Run card, the .portholerun result) use a shared credential's keyed link for the same site, as the older Open
  buttons do; a site that answers 404 without its key (BusTracker's `?k=`) no longer looks offline. Copy still
  copies the bare address. No state change.

- **1.18.4** â€” Starting or restarting a `.portholerun` server from Services or `svc restart` repeats the run with its
  settings, Vault values and account (it used to rerun the bare command, so BusTracker came back without its API
  keys or `PORT`); if the file changed since it last ran, it asks you to review it in Files first. Live services take
  their own start path the same way. New state: `portholerun.json` (slug â†’ file and the hash that was run; additive).

- **1.19.0** â€” Quick access to live-service commands. Pin an action, a group (Rooms) or one item (a room) to Home
  and the desktop sidebar; Home also lists the last commands run (Recent), which reopen their sheet without running.
  Running cards show their service's groups and first actions as chips. The open action, group or item sheet comes
  back after a reload for 10 minutes, and each has a Copy link (`/#do=â€¦`, opens the sheet, never runs). Group lists
  put this device's recently used items first and get a filter past 8 items. Pins point by label and are checked when
  opened; confirmations, inputs and list checks are unchanged. New state: `quick.json` (pins and recents; additive).
  New API: `GET /api/quick`, `POST /api/quick/pins`, `DELETE /api/quick/pins/:id`, `DELETE /api/quick/recents`.

- **1.20.0** â€” Audit log (More â†’ Audit log, and the desktop sidebar). Every root request (with how it ended and who
  decided), standing root grants, services allowed or started as root; every credential use (an agent's `vault get`,
  Vault values put into a new shell, given to a live service or a `.portholerun`, revealed on the phone, shared with
  `credshare`); and activity (quick links, hostnames, servers, live services and their actions, `.portholerun`, git
  from the phone), each with who asked (agent shell, box CLI, phone) and the project. Commits come from each project's
  git history, marked as an agent's by author or `Co-Authored-By`. Filters by kind and project, with a per-project
  summary. Never stores secret values or command output; agents cannot read it. New state: `audit.jsonl` (+ one
  rotated `audit.1.jsonl`, 4 MB each; additive). New API: `GET /api/audit?type=&project=&days=`.

- **1.21.0** â€” Secrets are fetched per use. New shells no longer get general Vault values in their environment unless
  that value's **Put into new shells** switch is on (off for every existing value: this is a behaviour change).
  Agents use `vault run NAME[,NAME] -- command` (just those values, for one command) or `vault get NAME`; each use is
  logged with the command it was for, including root shells' `vault get`/`run`/`env` (as a record: root can read
  the key). Audit retention is by time: one file per UTC day under `audit/`, kept 90 days (`PORTHOLE_AUDIT_DAYS`),
  a 200 MB cap (`PORTHOLE_AUDIT_MB`) that drops activity before root and credential lines; repeated identical events
  within 2 minutes become one line with a count. The 1.20.0 files are still read until they age out. Vault items
  gain `inShells` (additive; absent = off).
- **1.22.0** â€” **Alerts** (More â†’ Alerts): Telegram messages through a bot you pick from the Vault (general "Telegram
  bot + chat" entries; add one from the page), to its saved chat or one picked from the chats the bot has seen. On by
  default once set up: root requests waiting, sign-ins and lockouts, agents opening public links, servers stopping by
  themselves. Off by default: new connections, agent Vault use, agent commits. Pause 1 h / 8 h. Messages link back to
  PlatOpypus; nothing can be approved from Telegram. At most 20 per 10 minutes, the rest summarised. **Network egress
  log** (Audit log â†’ Network): an iptables chain `PORTHOLE-EGRESS` (jumped to from OUTPUT, IPv4 and IPv6) logs new
  connections from the agent user, `porthole-svc` and the `porthole-svcs` group to the kernel log; PlatOpypus follows
  `journalctl -k` and `resolvectl monitor` to name them. Root processes are not logged. The first connection from a
  project to a host is an audit line of the new type `network`. `PORTHOLE_EGRESS=0` turns it off; without journald
  it reports itself off. New state: `alerts.json`, `egress/` (additive). PlatOpypus now exits cleanly on SIGTERM.
- **1.23.0** â€” **Container services.** A `PORTHOLE.md` service may give `image:` instead of `start:` (with
  `container_port`, `volumes: [<folder in the project>:<path in the container>[:ro]]`, `command`, `memory`, `user:
  service|image`). It runs through the service registry as `docker run --rm` attached in the pane (registry `runAs:
  container`, `account` set); the app inside runs as the project's account (`--user`, `--cap-drop ALL`,
  `no-new-privileges`, `--init`, loopback port). Vault values pass by name (`-e NAME`) from the pane environment.
  Stop sends `docker stop -t 15` first. New route `POST /api/live/:project/:key/pull` (audit `image-pull`) and an
  **Update image** button. Live services that were running at shutdown (`stoppedAt` null, session gone) are started
  again 15 s after boot. Egress: `DOCKER-USER` gets a LOG rule for new connections off `docker0` (rows say
  `container "<name>"`) and a REJECT for 169.254.169.254. Root volume default 50 GB in Terraform. No new state.
- **1.23.1** — Container services: settings under `env:` reach the container by value (`-e K=V`), Vault values and PlatOpypus's own names by name only; `PATH` is never passed. Needed so an image can be given `HOME` or its own settings.
- **1.24.0** — **Stat bubbles.** Every shell, live service, server and container shows its memory (resident plus
  swapped, over the whole process tree; containers from `docker stats`) and CPU (% of one core): amber past 400 MB or
  60 %, red past 900 MB. The Shells tab opens with a box line (memory, swap, load) that turns amber when the box is
  short. New route `GET /api/usage` (lib/usage.js, sampled from /proc at most every 3 s). No new state.
- **1.25.0** — **Limit reached** (More → Alerts): when the 1-minute load stays over the limit (10, `PORTHOLE_LIMIT_LOAD`
  or the page) for two 30 s checks, PlatOpypus closes every public quick link, then stops what is not a live service,
  worst first (CPU + memory incl. swap, newest first on a tie): registered servers, `.portholerun` runs, containers.
  It stops one, waits 30 s, and goes on only while the load is still over 70 % of the limit; 10-minute cooldown.
  Live services, hostnames on your domain and shells are never touched; nothing is deleted. Alert kind `limit` (on
  by default), audit `limit-reached` / `limit-changed`, routes `GET/PUT /api/limit`, `POST /api/limit/run` (`dry`
  for a preview). New state `limit.json` (`{ on, load, last }`). **Device priority:** the systemd unit gets
  `Nice=-10 CPUWeight=1000 IOWeight=1000 MemoryLow=256M OOMScoreAdjust=-900` (plus `system.slice` `MemoryLow=384M` and an
  nginx drop-in), PlatOpypus raises its own nice at start in Docker mode, and the tmux server is started through
  `systemd-run --scope` (CPUWeight 100, OOMScoreAdjust 500) at nice 0, so shells, servers and tunnels live outside
  PlatOpypus's cgroup at normal priority and survive its restarts as before. Existing tmux servers are untouched until
  they next exit (end every shell once, or reboot, for the new scope).
- **1.25.1** — Shell scope: `systemd-run --scope` was given `OOMScoreAdjust`, which scopes refuse, so on a systemd box no
  new shell or service could start under 1.25.0. Scopes now carry `CPUWeight`/`IOWeight` only, and any scope failure
  falls back to plain tmux (logged) instead of failing the start.
- **1.26.0** — **Backups to S3** (More → Backups; Back up now / Backups… on a service page). Storage is the new Vault
  service *Backup storage (S3)* (style `s3Bucket`: key, secret, bucket, region, optional prefix and endpoint). One
  `tar.zst` per run of `backup.paths` plus container volumes (rw), owners/ACLs kept, service frozen (SIGSTOP / docker
  pause) while read; keys `<prefix>/<project>/<ISO time>.tar.zst`; retention keeps the last N (14); optional daily
  hour with per-project switches. Restore stops the service, moves the current folders to
  `.porthole/restore-undo-<ts>`, extracts, starts again. Own SigV4 client (lib/s3.js, no SDK; single PUT ≤ 5 GB).
  Routes `GET/PUT /api/backups`, `POST /api/backups/check`, `GET/POST /api/backups/:project`,
  `POST /api/backups/:project/restore`. Audit `backup` / `backup-failed` / `restore`; alert kind `backup` (failures).
  New state `backups.json` (`{ keep, daily, projects: { name: { daily, last, lastError } } }`) and a scratch folder
  `backup-tmp/`. install.sh now installs `zstd` (backups need it; a box updated from an older release gets it on
  update). A spawn failure in a backup fails that backup, never the server.
- **1.27.0** — **Renamed: Agent PlatOpypus** (PlatOpypus in the app and the docs). Brand only: the UI, README, docs,
  agent instructions and repository (`github.com/sebasouthwell/platopypus`; the old URL redirects, and the updater's
  default repo follows). A project may call its manifest `PLATOPYPUS.md`; `PORTHOLE.md` keeps working. The box gets a
  `plato` command beside `porthole`. Nothing on disk moves: `~/.porthole`, the `porthole` service and accounts, the
  `PORTHOLE_*` variables, the `X-Porthole` header, `.portholerun` and your hostnames are unchanged (that is a 2.0).
- **1.28.0** — **The mascot.** A grey platypus in dark glasses with an earpiece (own drawing, brass bill, no hat), as
  `web/mascot.svg`: the sign-in screen, the Home and sidebar brand marks, the SVG favicon, and the PWA icons
  (rendered from it by `scripts/render-mascot.mjs`; `make-icons.mjs` is retired). Brand text on Home and in the
  sidebar now reads PlatOpypus.
- **1.28.1** — The mascot redrawn by its owner (same brief: grey platypus, dark glasses, earpiece, brass bill, no hat);
  icons re-rendered from it.
- **2.0.0** — **The rename on disk** (MAJOR; see "2.0: the rename on disk" above and `docs/MIGRATION-2.0.md`). State
  `~/.platopypus`, app `/opt/platopypus`, source `/opt/platopypus-src` (links at the old paths); `/etc/platopypus.env`
  written from `/etc/porthole.env`; unit `platopypus.service` (1.x unit kept, disabled); drop-ins and nginx files
  renamed (`platopypus`, `platopypus-snippets.conf`, `platopypus-proxy.inc`, `platopypus-zoned-<slug>`, zones
  `plato_login`/`plato_api`); settings `PLATO_*` with `PORTHOLE_*` mirrored; `X-Plato` / `plato_session` with the old
  ones accepted; tmux socket `plato` after "Finish the rename" (`GET /api/rename`, `POST /api/rename/finish`, audit
  `rename-finished`); firewall chain `PLATO-EGRESS`; `bin/plato-update` (`porthole-update` is a shim for 1.x hand-off);
  `.platorun` (`.portholerun` read); agent-file markers `platopypus:begin/end`. Migration `2.0.0-rename` (idempotent:
  links, env file, old chain). No route changed or removed. Also fixes 1.28.x: `install.sh` no longer regenerates the
  old icons over the mascot.
- **2.0.1** — **Other names for the app.** `PLATO_ALIAS_DOMAINS` (comma separated, in `/etc/platopypus.env`) makes
  `install.sh` serve the app on more names, each with its own Let's Encrypt certificate and an nginx file
  `platopypus-alias-<name>`; `PLATO_REDIRECT_DOMAINS` makes the listed names answer with a 301 to `PLATO_DOMAIN`
  (`platopypus-redirect-<name>`). Files for names removed from the lists are removed. This is how to move to a new
  address: add it as an alias, check it, make it `PLATO_DOMAIN`, list the old one as a redirect. A passkey belongs to
  one address (its WebAuthn relying party is the host name), so the new address needs its own; see
  `docs/MIGRATION-2.0.md`, phase 3.
- **2.0.2** — Alias names with no certificate yet answer only the certificate check on port 80 (404 for anything else),
  instead of the app over plain http, which also made the check fail (the app answered 404 for the challenge file);
  two certificate attempts per update instead of six, to stay inside Let's Encrypt's 5-failures-per-hour limit.
- **2.1.0** — **Keep-alive and the 2-day auto-stop.** More shows *Keep the box on*: until a date you choose the
  schedule leaves the box alone (for a live service that has to stay up). `GET/PUT/DELETE /api/keepalive`, state
  `keepalive.json` (`{ until, reason, set }`, max 60 days, ignored once past). `GET /api/activity` says which agent
  shells are WORKING (terminal changing in the last 90 s, session transcript written in the last 2 min, or CPU under
  them), never counting waiting-for-input prompts, live services, plain shells or servers. `POST /api/autostop/check`
  (`{ dry }`) returns what the schedule would do (`stop`, `why`: idle | working | keep-alive) and, unless dry, writes
  the audit entry (`autostop` / `autostop-skipped`) and sends the Telegram alert (new kind `autostop`, awaited so it
  goes out before a stop). `plato autostop-check [--dry]` and `plato activity` on the box. Terraform: a control-Lambda
  schedule every 2 days (`autostop.tf`) asks the box through one fixed SSM document and stops the instance only when
  the box says so; an agent working, a keep-alive, a box that does not answer, or one started under 12 h ago all skip
  the round (next try in 2 days, nothing is ever forced).
- **2.1.1** — `plato reset-auth` ended early (a `tr | head` pipe under `pipefail`) after writing the new setup token but
  before restarting the server, so the running server still held the old token and rejected the new one. The token is now
  made with node, in the server's own format, and the restart runs.
- **2.2.0** — **Research**: a tab of its own. A topic is a folder `/Research/<Topic>` (`paper/`, `sources/<id>/`, `notes/`,
  `.platopypus/`); nothing existing moves, so there is no migration. New on disk, all inside a topic: `research.json`
  (title, brief, `lang`), `asks/`, `questions/`, `seen.json`, `words.txt`, `cost.json`, `notes/decisions.md`, and two git
  repositories (the topic, and `paper/` on its own). `install.sh` links `bin/research` to `/usr/local/bin/research` and
  creates `/Research`. The heavy tools (LaTeX, ffmpeg, tesseract, poppler, yt-dlp, faster-whisper, aspell) are **not**
  installed by an update: `research setup` installs them when wanted, and every feature says what is missing.
  New session type `research` (`PLATO_SESSION=research`, brief at `<topic>/.platopypus/research.md`); a one-shot run with
  that session works in the topic instead of a throwaway folder and is refused as root. Phone routes under
  `/api/research` (topics, build, pages, sources, exports, asks, questions, notes, files, upload, commit, history,
  links, language, spell); agent routes `POST /api/agent/research/ask`, `GET /api/agent/research/ask/:id`.
  `/editor.html?topic=<slug>` edits the paper (same sign-in, same CSP).
  **Publishing rule**: anything under `/Research` can never be flagged private or public, except `<topic>/paper`, which
  may be flagged private only (`projects.setRepoFlag`, checked again in `projects.allowPush`).
  **Power status**: `GET /api/power` (read-only: `canPowerOff`, `why`, `message`) and `plato power` (exit 0 = may be
  powered off, 3 = no) for any scheduler; `POST /api/power/check` is the recorded form. `/api/autostop/check` and
  `plato autostop-check` keep working, so the control Lambda needs no change. Alert kinds `research` added; `autostop`
  retitled "Automatic power-off". The web manifest is renamed (re-add the Home Screen icon to see the new name).
  A topic may hold `template/` (an uploaded LaTeX zip or example PDF, with `structure.md` for the agent) and
  `.platopypus/template.json`. Files gains Home / Projects / Research shortcuts. On screens 720px and wider every
  direct child of a tab or page is held in the content column (`.tab > *` margins are now `!important`).
  `plato reset-auth`: the 2.1.1 fix had a line break inside the token command and crashed after clearing the logins;
  fixed here (2.1.1 was never released).
- **2.2.1** — the paper editor gets an Agent pane: ask for a change to the paper (the open file and any selected text
  go with it), with a saved version recommended first. New routes `GET /api/research/:slug/versions` (uncommitted
  files, last version), `POST …/revert` (paper back to the last version), `POST …/edits` (one agent run; one at a time).
  Edit requests are stored with the topic's questions (`kind: "edit"`). No state change outside a topic.
- **2.2.2** — paper editor: a Changes pane (`GET /api/research/:slug/diff[?version=<id>]`: the paper against its last
  version, or what one saved version changed; shown after an agent run, with the changed words marked); PDF sources
  open as one scroll of all pages, at the cited page, and a citation without a page says what the source was cited
  for (`claims` in the source view, from `notes/claims.md`, with the page its quote was found on); text size and
  preview/source zoom; the files and references panel can be hidden. No state change.
- **2.2.3** — paper editor: LaTeX and BibTeX colouring (coloured text under a transparent text box; no new
  dependency); selectable text over PDF source pages (`GET /api/research/:slug/source/:id/lines/:n`, cached beside the
  page images). CI builds its images on the host network. No state change.
- **2.2.4** — editor: citation check (`GET/POST /api/research/:slug/citecheck`: a mechanical scan of every cited
  paragraph, then one agent run that reads each cited passage and writes `.platopypus/citereport.json`; the app lists
  what needs a look first and folds the supported ones away); a notice when any agent task in the topic finishes;
  selectable PDF text placed word by word, on a page box of the page's real shape (`…/lines/:n` now returns words;
  cache `p<n>.words.json`). Research agent and model: `GET/PUT /api/research-settings` (`state/research-settings.json`:
  `agent`, `models`), used by Ask, editor changes, citation checks and new research sessions; `shells.create` and
  `agents.command` take an optional `model` passed to `--model` (Claude Code, Codex; checked as a plain name).
  `research setup`: pip no longer fails on Debian's `typing_extensions`. No migration.
- **2.2.5** — editor: the citation check's findings are marked on the text (partly / not supported / could not
  check, and statements that need a citation), found by searching the text so they follow edits; the strip under the
  editor explains the mark at the cursor and switches the marks off (`editor.marks` in the browser). Each problem in
  the report has "Edit this sentence", which opens the file with those words selected. No server or state change.
- **2.2.6** — editor look: one meaning per colour (brass for the main action and where you are; green, amber,
  red and grey only for verdicts; a separate muted set for LaTeX, with citation keys in rose throughout), quieter
  citation marks, the citation report as a status bar plus a list with Source / Edit on each row, tabs on one row
  ("Source + preview" is now "Split"). No server or state change.
- **2.2.7** — editor is calmer: the header keeps the title, save state, a "more" menu (text size, language, build
  on save, save now, save a version) and Build; Spelling and Citations share one Checks tab; Split is an icon; references
  are one line with actions on hover; under the text a single status line with the build result as a chip. No server
  or state change.
- **2.3.0** — research references have one master: each source's `meta.json` record (title, authors, year, journal,
  volume, issue, pages as `pageRange`, publisher, DOI, link, entry type, with `from` saying where each came from:
  DOI, PDF, web page, YouTube, refs.bib, the agent, you). `refs.bib` is written from the records of cited sources
  (`citeKey` is fixed once cited, so keys never change); editing a linked entry in refs.bib writes back into its record.
  First sync of an older topic copies details found only in refs.bib into the records (`bibAbsorbed`); entries without
  a source are untouched. New: `POST …/source/:id/record`, `GET …/export/csv`, uploads of Word, images (OCR), text,
  Markdown, CSV, HTML, LaTeX and `.bib` (one record per entry), uploads no longer cite automatically; a blank topic
  (`blank` on create); template style notes (`template/style.md`, `POST …/template/notes`) and pictures from a template
  or example PDF offered for the paper (`POST …/template/use-image` → `paper/figures/`); resizable editor columns;
  thin scrollbars; the Research agent card sits first on the Research tab.
- **2.3.1** — delete with confirmation: a topic (type its title; it moves to `state/trash` with its history,
  `POST …/delete`), a source (says where the paper cites it; it moves to the topic's `.platopypus/trash` and leaves
  refs.bib, `GET …/source/:id/uses`, `POST …/source/:id/delete`); removing a template or a question asks first. An example
  PDF's structure skips its contents and list pages, reads "Chapter N" headings, and notes page size and fonts. Buttons
  get depth, a lit edge and a press. No migration.
- **2.3.2** — an offline page for when the box is off: a small service worker (`/sw.js`) keeps `/offline.html`
  on the device and shows it when the box does not answer (or Cloudflare reports the origin down); it reads the
  control Lambda's URL and key from that device's storage (set in More → "Start the box when it is off") and offers
  Start, then reloads into the app once it answers. Nothing else is cached. CSP `connect-src` allows the Function URL
  host in the box's region. The control Lambda needs its CORS setting (infra) for the browser to call it.
- **2.4.0** — an Apps tab replaces the Research tab. Apps are optional parts with their own tools, added on request:
  `server/lib/addons.js` (catalog, `state/apps.json`, install log in `state/apps/<id>.log`), `GET /api/addons`,
  `POST /api/addons/:id/add|remove`, `GET /api/addons/:id/log`. Research is the first: adding it runs `research setup`
  (apt + pip) in the background; removing hides it and keeps its topics and packages. `/api/research*` answers 409
  until it is added. A box that already has the research tools or a topic counts as added (recorded on first look), so
  nothing changes for it. `install.sh` no longer creates `/Research`. The Docker app catalog (`/api/docker/apps`) is
  unchanged.
- **2.5.0** — Security Lab, the second app (Apps tab; installed only when added: `bin/lab setup`, about 600 MB of
  Ubuntu packages plus sqlite-web; the scanners are then root-only, so agents reach them through `lab run`).
  Engagements in `/Lab/<name>/` (scope, runs with command, full output and summary, findings, evidence). Scope: a
  domain verified by a DNS TXT record (`platopypus-verify=…`) or declared authorised, covering its subdomains and the
  addresses it resolves to; IPs and ranges (no wider than /16) declared. Every run, from the app or an agent, is checked:
  known tool, every host argument in scope, no file paths, in its own folder, time-limited, three at a time, audited.
  New routes `/api/lab…` (needs the app), agent routes `/api/agent/lab/status|run|run/:id`, session type `lab`;
  Claude as a lab agent needs the user's confirmation (`ackClaude`, 428 otherwise). No migration.
- **2.6.0** — Cline, the fourth agent (`npm install -g cline` in install.sh), running on an Ollama server you choose:
  `server/lib/cline.js`, `state/cline.json` (address, model, optional key encrypted with the Vault key), routes
  `GET/PUT /api/agents/cline`, `GET /api/agents/cline/models` (Ollama `/api/tags`, else `/v1/models`). Before a Cline
  shell starts, its provider settings are written to `<home>/.cline/data/settings/providers.json` (0600, for the user who
  runs it) as Cline's `openai-compatible` provider at `<address>/v1`. Normal sessions run `cline -i --auto-approve false`;
  auto-approve sessions leave Cline's default; one-shot runs `cline --auto-approve true "<prompt>"`. Cline is offered
  for research runs and in the Research agent setting; global instructions also go to `~/.agents/AGENTS.md`.
- **2.7.0** — agents can ask each other: `bin/consult` (`consult list`, `consult <claude|codex|antigravity|cline>
  "question"`) → agent routes `GET/POST /api/agent/consult` → `server/lib/consult.js` runs the asked agent once as the
  agent user in the caller's folder, read-only (Claude `-p`; Codex `exec --sandbox read-only`; Cline
  `--auto-approve false`; Antigravity `-p --mode plan` inside `script` for a pseudo-terminal), 5-minute limit, one at a
  time per shell, 30 an hour, audited (`agent-consult`). Allowed per session type in `state/consult.json`
  (`GET/PUT /api/agents/consult`): Security Lab and Research on by default, project and control off. Signed-out agents
  are refused up front.
- **2.8.0** — zero-trust consulting in Security Lab: the asked agent gets the question word for word and nothing
  else (a fresh empty folder under the agent home, removed after; no PlatOpypus framing), once. Claude runs with
  `--tools ""` (or `WebSearch,WebFetch` pre-approved with `--allowedTools` when the asker passes `--web`),
  `--strict-mcp-config` with no servers (no connectors), `--setting-sources ""`, `--no-session-persistence` and a
  one-line system prompt; Claude Code still adds the account email and basic environment (folder, OS, date). Cline runs
  with its own temporary home holding only the Ollama connection. Codex and Antigravity cannot be confined that way and
  are refused there. `POST /api/agent/consult` takes `web`. The Cline key field is labelled as the Ollama API key.
- **2.8.1** — the Cline model is a text field: type any model name (a tag the list does not show, or one not pulled
  yet); "Load models" fills it with the Ollama server's models as suggestions. No state changes.
- **2.9.0** — Schedules, power off from the phone, and Cline reads its session brief.
  - **Schedules** (More → Schedules, `server/lib/schedules.js`): routines are bash scripts in `/Scheduled/<id>.sh` run
    by the server's own minute timer (five-part cron in box time, plus @hourly/@daily/@weekly/@monthly/@yearly), as
    the agent user (default) or root, from `/Scheduled/.work/<id>`, with a time limit (default 30 min) and one run at
    a time. Runs are logged in `/Scheduled/.runs/<id>/` (newest 20; folder 0711, logs 0640) and in the audit log.
    State: `state/schedules.json` (new; created on first use, no migration). Each routine keeps the SHA-256 of the script
    you saved or approved; a different file pauses it ("changed") and the run uses an exact copy of the approved text.
  - **Agents propose, you approve:** `schedule add <name> "<cron>" <script|-> --why …` (`bin/schedule`, linked in
    `/usr/local/bin`) → `POST /api/agent/schedules`; it is saved switched off, always as the agent user, until you
    approve exactly the fingerprint you were shown (`POST /api/schedules/:id/approve {hash}`). At most 10 waiting.
    Agents can list (`GET /api/agent/schedules`) but not create, change, approve, run or delete. New alert kind
    `schedule` (proposals, failures, time limits, changed scripts; on by default).
  - **Power off now** (More, under the Start button card): only offered on a device that has the Start button set up,
    so it can be started again. `POST /api/power/off` records it, sends the power-off alert and runs `systemctl
    poweroff` after 2.5 s (EC2 stops the instance; its shutdown behaviour is stop). Refused for agent shells and
    the local token; `{dry:true}` only reports.
  - **Cline session brief:** Cline puts `$CLINE_DIR/rules/*` into its system prompt but never reads files named in
    environment variables, so each Cline shell now gets `CLINE_DIR=~/.cline/shells/<shell>` with
    `rules/platopypus-session.md` (session type, level, root and the brief from `$PORTHOLE_SECURITY_FILE` word for word)
    and `CLINE_DATA_DIR=~/.cline/data` (settings, providers and history stay shared). Folders older than 14 days are
    removed. The global `~/.agents/AGENTS.md` is still loaded.
  - Icons: clock and power added to the sprite.
- **2.10.0**: Conspiracy, a third app for rabbit-hole investigations (research and journalism).
  - **Cases** (`server/lib/cases.js`, `/Cases/<name>/`): `.platopypus/case.json` holds the question, kind, depth (default 3)
    and probe budget (default 40). `board.json` holds cards (person in a public role, org, gov, asset, wallet, money, deal,
    document, event, address, claim), strings (label, strength documented|reported|alleged, sources, date, amount and
    currency), sources (with reliability primary|reputable|other and a quote), open questions, and theories (each source or
    string weighed as supports, contradicts or neutral). The case folder also holds `notes.md`, `probes/pN.json` and
    `files/`. A documented or reported string needs a source. Writes are serialised per case.
  - **Probes:** zero-trust sub-agents (`consult.zeroTrust`, factored out of the Security Lab consult). Each probe gets only
    "Subject: … Question: …" with web search, in a fresh empty folder, once, plus a system prompt that asks for citable
    sources and forbids private personal details. Up to 4 run at once per case and 120 per hour; the case budget is
    enforced. Cline probes run without thinking output.
  - **Addresses:** only from public records. `residential` defaults to true: the board masks it (tap to show) and the
    Markdown export replaces it with "[residential address]".
  - **Agents:** session type `case` (brief from `deploy/cases/brief.md` with the case facts appended). The command is
    `bin/sleuth` (status, source, pin, link, ask, answer, theory, weigh, path, probe, probes, probe-show), served by
    `/api/agent/case*`; the case is the one the shell works in. Consulting is on by default for case sessions (zero trust).
  - **Phone API:** `/api/cases*` covers cases, cards, strings, sources, questions, theories, paths, probes, notes, the
    Markdown export and deletion to trash.
  - **Screens** (`web/cases.js`, loaded on demand): Briefing (the question, new since your last look, probes out, theories
    with for and against meters, open questions, all probes with "add its links as sources", the report as Markdown or
    printable). Board (paper cards on a dark board with red strings: solid documented, dashed reported, dotted alleged;
    drag, pan and pinch zoom, focus on 1 or 2 links, the follow-the-money and documented-only lenses, a type filter, a
    path finder, tidy, and a card drawer with ready Dig questions per type). Timeline (gaps highlighted under 60 days).
    Evidence. Theories (a grid of evidence against each theory). Notes. Agent.
  - **App:** `cases` in the Apps catalog installs jq, curl, whois, poppler-utils and python3-requests, and links
    `sleuth` in install.sh. `/Cases` is an agent folder.
- **2.10.1** — shares on your domain follow the box's address. Every 5 minutes (and `POST /api/zoned/repoint`), each
  direct share's A record (ids in `state/zoned.json`; nothing else in the zone) is set to the address the PlatOpypus
  hostname's own A record points at, so a new Elastic IP needs no manual DNS work. No state changes.
- **2.11.0**: Conspiracy gains Ask, a Money view and a board snapshot in the report.
  - **Ask** (`cases.ask`, `POST /api/cases/:slug/asks`, stored in `asks/aN.json`): a question about the case goes to one
    agent (Claude if signed in, else Cline) with no tools. It gets the case file only: cards, strings, sources, theories,
    questions and notes, with residential addresses replaced. It must cite the ids it relies on, say when the board
    cannot answer, and suggest narrow probes, never ones that seek private individuals' details. Two at a time per case.
  - **Money:** strings with amounts, by currency, ranked and shown as bars styled by strength, with in and out per card
    and money-like strings that have no amount.
  - **Board:** strings joining the same two cards fan out, with labels staggered along them. The layout pulls each pair
    once and pushes overlapping cards apart.
  - **Printable report:** after the title, a static SVG of the board (homes masked, strings dashed by strength).
- **2.12.0**: Save a folder as a zip, and a setting for hidden items in Files.
  - **Save zip:** a folder's options in Files have Save zip. `GET /api/files/zip/plan?path=` counts files, folders, size,
    skipped names and links. `GET /api/files/zip?path=[&all=1]` streams the zip (`server/lib/zipstream.js`: deflate,
    UTF-8 names, data descriptors, no temporary file; no zip64, so at most 65 535 entries and 4 GB, refused with 413).
    `node_modules`, `.git`, `.platopypus`, `__pycache__`, `.venv` and `.terraform` are skipped unless you include
    everything. Symlinks are never followed. Each zip is recorded in the audit log (`files-zip`). Not available to agent
    shells.
  - **Hidden items:** `state/prefs.json` (new, created on first save) is served by `GET` and `PUT /api/prefs`. The
    `files.hidden` mode is hide (dot names hidden, the default), some (shown, except the `files.clutter` names) or all.
    It is set from the gear on the Files page or the path bar's hidden-items link, and every device follows it. The old
    per-device dotfiles switch is carried over once.
- **2.13.0**: Transfer links. In Files, a file's or folder's Transfer option makes a link that another machine can fetch
  without signing in: `/dl/<token>/<name>`, with a 192-bit token kept in memory only. It expires 2 minutes after creation
  (a download already running finishes) and allows one download unless unticked. A folder comes as a zip with the same
  skip rules as Save zip. Wrong tokens count towards the sign-in lockout. `/dl/` is excluded from static file serving and
  is answered before the session check. Making a link takes a phone session (`POST /api/files/transfer`, list
  `GET /api/files/transfers`, revoke `DELETE /api/files/transfers/:id`). The dialog shows ready commands for curl, wget,
  PowerShell (`Invoke-WebRequest`), Windows `curl.exe` and unzip, with a countdown. Audit kinds `transfer-created`,
  `transfer-used` (with address and user agent) and `transfer-revoked`.
- **2.14.0**: Any agent and any model for Conspiracy; agents that drive cases well; a case log; editable AI prompts.
  - **Any agent, zero trust:** `consult.zeroTrust` confines Claude, Cline, Codex and Gemini (Antigravity) alike. Each
    runs from an empty home holding copies of only its sign-in files (Codex `auth.json`; Antigravity's oauth files), so
    no instruction files, settings or MCP servers come along. Codex runs `exec --sandbox read-only --ephemeral`; web
    search for Claude, Codex (`--search`) and Gemini. A model can be chosen for each (`model`); `consult --model`.
    Security Lab's brief is updated: all four can be asked.
  - **Codex on your Ollama server:** a model written `oss:<name>` runs Codex with `--oss --local-provider ollama -c
    model_provider=ollama` against the Cline server (`CODEX_OSS_BASE_URL`). It needs no OpenAI sign-in.
  - **Case settings:** `probeAgent`, `probeModel`, `askAgent` and `askModel` in case.json, set from "Edit question and
    limits". `sleuth probe --agent … --model …` overrides them per probe.
  - **Cline isolation fix:** Cline runs commands through a background hub it starts once. With a shared data folder and
    the fixed default port (25463), a second Cline shell ran its commands inside the first shell's hub, with that
    shell's environment (token, session type), and the hub outlived its shell. Each Cline shell now gets its own data
    folder (provider settings copied in) and its own hub port (26000–29999, `hub.port`). A sweep every 10 s stops the
    hub and any Cline process still carrying an ended shell's name. Zero-trust Cline runs get their own port and their
    hub is stopped afterwards.
  - **Conspiracy one-shots** run in the case folder (as the agent user only).
  - **sleuth for local models:**
    - The brief starts with an eight-step Quick start, and the starting prompt is step by step.
    - `sleuth adopt <p>` turns a probe's links into sources. Reliability is guessed from the website: official
      registers, filings, courts, regulators, exchanges, chain data and investor pages are primary; major news is
      reputable.
    - `sleuth note` appends to notes.md.
    - Card types accept everyday words (company, stock, contract…).
    - Card names match loosely (suffixes and brackets ignored), so near-duplicates merge.
    - Every command prints a next step, and `status` starts with a To-do list (`cases.todo`).
    - Strength rules are strict: documented needs a primary source, reported a reputable or primary one.
    - `link` echoes the sentence it made, so a backwards string is visible.
  - **Case log** (`/Cases/<name>/log.jsonl`, the Log tab, `GET /api/cases/:slug/log`): agents started and finished
    (with time), probes started, finished or failed (with time and agent/model), Ask, and every card, string, source,
    theory, question and note, with who did it. Totals, live timers, filters. For the user; agents do not read it.
  - **AI prompts** (More → AI prompts, `server/lib/prompts.js`, `/api/prompts`): the agent instructions, the control and
    six security-level briefs, the Research, Security Lab and Conspiracy briefs, and the probe and Ask instructions.
    Your version is kept in `state/prompts/<id>.json` with the default it was based on. When an update changes that
    default, it is marked for review: compare (side by side, word-level, unchanged lines folded), switch to the new
    default (yours kept as deprecated, last five), migrate, or keep yours. Briefs read from a path get a readable copy
    in `/usr/local/share/platopypus/prompts`. Your agent instructions replace the platopypus block in every agent's
    instruction file, and are re-applied at start.
- **2.15.0**: The Conspiracy, Research and Security Lab tools as MCP servers. `bin/sleuth-mcp` (linked in /usr/local/bin) speaks MCP over stdio,
  with 14 typed tools: case_status, send_probe, list_probes, show_probe, adopt_probe_sources, add_source, pin_card,
  connect_cards, add_note, add_question, answer_question, add_theory, weigh_evidence and find_paths. They call the same
  `/api/agent/case*` routes as `sleuth`, with the same checks: the shell's token, a process of that shell, and the case
  the shell works in. Case sessions register it automatically:
  - Codex: `-c mcp_servers.sleuth.command=…` with the shell token passed through `env_vars`.
  - Claude: `--mcp-config` with the tools pre-allowed.
  - Cline: `cline_mcp_settings.json` in the shell's own data folder, with the tools auto-approved.

  It works with any MCP-capable agent (OpenCode and Qwen Code were tested with it on the test box). The case
  brief now says to prefer the tools.
  - **Research tools too:** `bin/research-mcp` wraps the `research` command as 14 typed tools: research_status,
    add_source, find, read, transcript, frames, see_frames, source_meta, cite, build_paper, ask_user, wait_answer,
    user_answers and reply_question. Each runs `research` with separate arguments in the topic folder (from the working
    folder or `PORTHOLE_PROJECT_ROOT`). Research sessions register it the same way (Codex tool timeout 900 s, Cline 900 s)
    and the research brief says to prefer the tools. `agents.mcpArgs(agent, session)` picks the server by session type.
  - **Security Lab too:** `bin/lab-mcp` offers lab_status, lab_tools, run_tool (waits and returns the summary) and
    show_run over the same `/api/agent/lab/*` routes, so every target is still checked against the scope. Lab sessions
    register it; the lab brief says to prefer it.
  - **Strength errors** no longer name the command's flags. They list the case's primary and reputable sources, so an
    agent using the tools can cite a better source or lower the strength (in tests, agents gave up on strings without this).

- **2.16.0**: Job Hunt, a new app (Apps tab), and a shared kit so apps stop repeating each other's plumbing.
  - **Job Hunt** keeps everything in `/Jobs`: `.platopypus/jobs.json` (search, agent, money assumptions), `me.json` (Me
    items and open gaps), `board.json`, `wishes.json`, `cvs/` (uploaded CVs and `cvs.json`), `cv/` (the LaTeX template
    in `cv/paper/main.tex`, `cv.json` with section variants and saved versions under `cv/versions/<id>/`),
    `applications/NNN-<company>/` (CV & Cover Letter, Application, Notes) with `applications.json`, `advice/<job>/probes/`
    and `log.jsonl`. Nothing existing is touched; `jobhunt setup` (run by Apps → Job Hunt) creates the folder.
  - Board: a wish ("a junior security job in Leeds or remote") starts a one-shot agent (agent user, session `jobs`)
    that sets the search, runs the hunt (Remotive and Arbeitnow without keys; Adzuna, Reed and Jooble with keys saved
    into the Vault from Setup), adds jobs from the web, and scores the best: per requirement meets/partly/gap with Me
    evidence ids, the level they would come in at, and a money line (take-home, living costs, left over, assumptions).
    `ukEstimate` gives a rough UK take-home as a starting point. Gaps become questions on the Me tab.
  - Ask for advice on a job: company and values, the role and what to say, visa and sponsorship, pay and cost of living.
    Each topic is a zero-trust probe (it sees the job and the question, never Me) and they run at once.
  - Me: a radial map (and list) of projects, roles, skills, education, qualifications, achievements and interests,
    with levels, evidence and links; "Talk to an agent about me" opens an interview shell that fills it in.
  - CV: a LaTeX template whose sections are marked `% @section{Name}` … `% @end`. Each section keeps variants
    (the original, yours, and agent suggestions tagged with a job); pick one per section or leave it out, preview the
    PDF, save versions with categories, or put the current CV into an application folder. Sections may not use
    `\input`, `\include` or `\write18`; builds run as the agent user without shell escape. Uploaded CV files are kept
    by category with a default per category.
  - Applications: one folder and tracker row per application (stage history, next step and date, notes, files);
    the totals are Applied, In progress and To apply.
  - **Kit** (`server/lib/kit/`):
    - `tools.js`: an app declares its agent tools once (name, description, JSON schema, handler, and which shells may
      use them). `GET/POST /api/agent/tools/<app>[/<tool>]` serve them with the usual agent checks (token, a process of
      that shell). `bin/plato-mcp <app>` relays them as an MCP server and `bin/plato-tool <app> <tool> --field value`
      runs one from a shell; `jobhunt` is `plato-tool jobs`. `MCP_FOR` entries can now carry `args`.
    - `workspaces.js`: the LaTeX editor (`editor.html?ws=<id>`) on any registered folder holding `paper/main.tex`:
      files, read and write (with the agent-changed check), build (`bin/paper-build` as the agent user), page images,
      PDF and spelling under `/api/ws/<id>/…`. Research-only panes are hidden in workspace mode. Job Hunt registers
      `jobs-cv`.
    - `probes.js`: zero-trust probes kept as `<folder>/probes/pN.json` for any app (Job Hunt advice uses it).
  - **Each job as a project:** five stages (Research, Tailor, Apply, Interview, Follow up) with a checklist each, kept on
    the job as `plan` in board.json. Research fans out probes; Tailor, Interview and Follow up start a one-shot agent
    that writes CV section suggestions and drafts (cover letter, application answers, interview prep with STAR stories,
    thank-you, offer checklist) to `/Jobs/drafts/<job>/*.md`, copied into the job's application folder when there is one.
    The agents follow a new editable prompt, `jobs-playbook` (what to research about an employer, CV and UK cover-letter
    tailoring, STAR preparation, assessment centres, sponsorship checks on the Register of Licensed Sponsors, follow-up
    and offers); `/Jobs/.platopypus/jobs.md` is the brief plus the playbook, rewritten before each agent starts.
  - New links in /usr/local/bin: `plato-mcp`, `plato-tool`, `jobhunt`, `paper-build`. New AI prompts `jobs-brief` and
    `jobs-playbook`.
  - **Other countries:** Setup takes Adzuna countries (`countries`, e.g. "gb, de, nl"; one search per country) and the
    passports held (`nationality`, sent only to the visa probe). Money lines carry a `currency`; agents work out tax,
    social security and living costs under the rules where the job is (`uk_estimate` is UK-only), and the visa probe
    covers EU free movement, the EU Blue Card and national permits as well as UK sponsorship. The hunt keeps only jobs
    whose title or category contains a search word. A wish whose agent ends without `finish_wish` shows as ended.
  - **Fix:** Claude agents started with a first message and MCP tools (Conspiracy, Research and Lab one-shots, and
    interactive sessions) lost the message: `--allowedTools` takes several values and swallowed it. The prompt now
    follows `--`.

- **2.17.0**: Job Hunt builds Me from your own material, with sources you confirm.
  - Me items can be **proposed**: `status: "proposed"`, `confidence` (high, medium, low), `why`, and `sources`
    ({url, title, note}). Proposed items are shown under "To confirm" on the Me tab (and hollow on the map), and are
    left out of matching until confirmed (`POST /api/jobs/me/<id>/confirm|reject`). Re-proposing an item that is already
    confirmed only adds evidence and sources; it never rewrites the summary or level.
  - **Build from my CV:** an agent reads an uploaded CV (`read_cv`: pdftotext, or unzip for Word/ODT) and proposes each
    item, and can create the LaTeX template from it (`set_cv_template`, only when there is none; no `\input`).
  - **My documents:** reports, papers, theses and slides (PDF, Word, ODT, PowerPoint, LaTeX, Markdown, text) kept in
    `/Jobs/docs` (`docs.json`). "Read into Me" breaks one into the project, the skills it demonstrates (with a level
    and evidence) and results, each citing the document and page or section, linked with `link_me`.
  - **Find me online:** the person gives their name, links and hints; an agent searches only for their public work and
    proposes items with URLs and how sure it is that they are the person's. Private details are never collected; the brief
    allows searching for the person only in this run.
  - **Search the web** on the Board: an agent looks beyond the job-site APIs (career pages, sector boards) using the
    search settings, adds real open adverts and scores the best.
  - New jobs tools: propose_me, link_me, doc_files, read_doc, mark_doc_read, cv_files, read_cv, set_cv_template.

- **2.18.0**: Job Hunt assesses you the way employers do, and keeps everything about each application.
  - **Frameworks** (`server/lib/frameworks.js`): Civil Service Success Profiles, SFIA, DDaT, e-CF, ECSF, NICE, CIISec,
    NHS KSF, and the advert's own competencies. Each has its scale, levels, elements (or how to find them), detection
    patterns and assessor notes in our own words; official descriptions are read from the owner's site at assessment time
    (SFIA's text is licensed and is not copied). A job's detected frameworks are shown on it.
  - **Assess me like they will:** an agent assesses the job's elements (required level, the level the confirmed evidence
    supports, Me ids, rationale) and saves it on the job (`assess`). A **blind second assessor** then rates the same
    elements: a zero-trust probe that sees the rubric, the required levels and all confirmed evidence, but not the job,
    the employer or the first levels; its levels sit beside the first and elements 2+ apart are flagged. Probes are kept
    under `/Jobs/assess/<job>/probes/`. Tailoring writes to the framework (e.g. Success Profiles behaviour statements).
  - **Levels are per job, never stored as facts about you:** each employer, grade and advert reads a framework its own
    way. Me gets free **notes** instead (`me.json` `notes`; e.g. which example best shows a behaviour) that assessors read.
    Each assessment records the `meVersion` (a hash of confirmed Me items and notes); when Me changes it is shown as
    stale. **New jobs that use a named framework are assessed on arrival** (added by you, an agent or the hunt): copied
    from another job when Me is unchanged, the framework and grade match and every element it names was covered
    (marked "reused"); otherwise by a one-shot agent, one at a time, up to `autoAssessPerDay` (default 6; Setup has the
    switch). Agents get add_me_note and previous_assessments (for consistency across jobs).
  - **Application timeline:** dated entries (note, test, interview, deadline, email, call, offer) with text, a done tick
    and attached files; screenshots can be pasted into the dialog and land in `Stages/<stage>/` in the application folder.
    Any file type up to 50 MB, any safe sub-folder (up to 4 levels); images preview inline. **Coming up** (Board and
    Applications) lists dated entries, next steps and closing dates of shortlisted jobs. Agents get list_applications
    and add_event.
  - **Cover-letter editor** (`web/letter.html?job=<id>`): Markdown with autosave, a check for changes made elsewhere,
    preview, and versions (every save keeps the previous text in `/Jobs/drafts/<job>/.history/`; agents' drafts too).
    **Generate** has an agent adapt your most similar past letters (other jobs' drafts and letter files in application
    folders, ranked by how alike the jobs are, with letters from applications that reached interview ranked higher), or
    write a new one. The side pane: **Fit review** (each requirement and assessed framework element, covered, partly or
    missing by shared words, with the Me evidence for each and an insert button), **AI review** (a zero-trust agent
    reads the requirements, advert and letter, not Me, and returns per requirement a verdict, the quote and a fix, plus
    length, tone, specificity, clichés and top fixes; kept as `<name>.review.json`), and **Based on** (the past letters).
  - **CPD log** (a CPD tab; `/Jobs/cpd.json`): dated entries with type, project (linked to a Me item when it matches),
    hours and tags; streak and hours totals; CSV export for professional bodies. **Update Me from my log** has an agent
    turn new entries into proposals (new skills, new evidence for ongoing projects, notes), and it runs by itself once
    5 or more entries are new, at most once a day (`autoCpd`, in Setup). Agents get cpd_entries and mark_cpd_processed.
  - Blind reviews that answer with a Markdown table instead of JSON are read from the table.
  - New jobs tools: list_frameworks, framework_info, detect_framework, save_assessment, add_me_note,
    previous_assessments, list_applications, add_event.

- **2.18.1**: Antigravity can do the work, not only answer questions. One-shot runs (Job Hunt wishes, letters,
  assessments, CPD updates, Research questions and edits, Conspiracy runs) accept `antigravity`: `agy -p … 
  --dangerously-skip-permissions`, with `--model` when one is set. Its sessions get their app's MCP server through
  `~/.gemini/config/mcp_config.json` (agy has no per-run MCP flag; the entry is merged in and each server checks the calling
  shell). Job Hunt's and Research's agent pickers include it. A wish whose agent ends without a summary now shows the
  agent's last words, and says plainly when the agent is not signed in.

- **2.18.2**: Job Hunt, designed for the phone first.
  - Five equal tabs that fit a phone (Jobs, Applied, Me, CV, CPD); Activity and Setup are icons in the header. The tab
    bar sticks while you scroll.
  - Jobs: a one-line wish box that grows as you type (Enter sends), running agents as one line with Watch, the latest
    result folded away, a dismissible one-line keys hint, Coming up as a swipeable row, filter chips that carry the counts
    (the stat boxes are gone from this tab), and a compact toolbar (sort, job sites, web, add). Cards no longer overflow.
  - The job and the application open as a full-screen sheet on phones (a tall card on tablets, the side panel on
    desktop) with a sticky header (back, title, fit ring), section pills that follow your scrolling, and the actions
    (Shortlist, Apply, Hide) in a bar at the bottom. Openers pass `size: 'sheet'` to openDialog (class `tall`); sheets
    don't steal focus on open.
  - Me: actions in a compact grid, list view by default on narrow screens. Touch targets of 40–48 px, 16 px inputs on
    phones (no zoom on focus), and date, URL and untyped inputs now get the app's input style everywhere.

- **2.18.3**: Job Hunt never ingests the same job twice. Each job carries fingerprints (`keys` in board.json): a hash
  of its canonical URL (host without www, no fragment, tracking parameters such as utm_*, ref, gclid removed, sorted
  query), of company + title + city (company suffixes like Ltd, Limited, PLC, Group dropped; "(Remote)", "Hybrid",
  "Permanent" and similar dropped from titles; Jr/Sr expanded), and of the advert text with the company. A job matching
  any key is merged: your board copy keeps its fields, only missing ones are filled, the longer advert text wins, and
  the extra source is listed in `sources`. Hunts report how many were already on the board. On first use after
  updating, duplicates already on the board are merged once (`dedupeBoard`): the copy with an application, a further
  status, a score or notes is kept, and the others' applications, drafts, advice, assessments and reviews move to it.

- **2.19.0**: Job Hunt checks where you stand before it searches, and keeps a plan.
  - **Reality check:** a wish now starts by comparing what you ask for with Me (confirmed items, notes, the plan):
    in-field, adjacent or a career change, and the level you could enter at now (`set_wish_plan`, kept on the wish as
    `plan`: standing, level, summary, routes, gaps, steps). The search follows that: your level and one above in your
    field, sideways steps when adjacent, and entry routes (trainee, apprentice, junior, schemes, courses) for a career
    change, with a few goal jobs for reference. Jobs carry a `route` (realistic, stretch, entry, goal) shown on the card,
    with "Apply now" and "Ways in" filters. The board shows "Where you stand" for running and finished wishes.
  - **My plan** (`/Jobs/plan.json`, top of the CPD tab): goal, standing, level, gaps and milestones (skill, experience,
    qualification, applications, people, other; to do, doing, done; optional month; notes). Start it from a wish ("Make
    this my plan") or by writing a goal; tap a milestone to move it on. CPD entries can be linked to a milestone. **Update
    my plan** has an agent tick off milestones that Me or the log evidence (never without evidence), refine the next
    steps and re-assess where you stand; CPD updates also tick milestones they evidence. Agents get show_plan, save_plan,
    set_wish_plan and set_route.
  - **What matters to me** (`plan.json` `wants`): money, travel, remote, a place, hours, stability, growth, purpose,
    people, other; each must, important or nice, with a detail. A plan can be just this, with no career goal. Scoring adds
    `match.wants` (score and note) shown as ♥ on cards and in the job sheet; wishes search for jobs that give these when
    there is no goal.
  - **Documents are read into Me by themselves** (`autoRead`, default on): one at a time, up to 20 a day, resumed 30 s
    after the server starts.

- **2.19.1**: Delete jobs, one at a time (the job sheet) or many (Select on the board). Jobs with nothing of yours go at
  once; jobs with your data (an application, notes, a score, an assessment, project progress, money figures, drafts,
  research, a status past "new") need a confirmation that lists it. Applications are never deleted (folder and tracker
  stay). Deleted jobs' fingerprints are kept in `board.dismissed`, so hunts and agents skip them (hunts report how many);
  adding one yourself brings it back. A document read interrupted by a restart is retried after 30 minutes.

- **2.20.0**: Job Hunt reads your code.
  - **My code** (Me tab): a zip (streamed, up to 400 MB; node_modules, venvs, build folders skipped) or an https Git link,
    plus your git names and emails (`gitIdentities` in settings). Unpacked to `/Jobs/code/<id>/src` (owned by the agent
    user); every `.git/config` is replaced with a minimal one and hooks are removed before anything reads it, and git
    runs with pager, fsmonitor and hooks disabled. The box writes `summary.json`: files, languages, manifests, README,
    per-author commits and lines, and the commits matching your identities (group work flagged). An agent then reads
    the code (never running it), judges the project and, for group work, only your part (citing commit ids), proposes
    the project and the skills your commits show, and `mark_code_read` deletes the code copy. Read automatically like
    documents (`autoRead`). Tools: code_summary, mark_code_read.
  - **Find me online** now opens and reads the PDFs and documents linked from your own sites.
  - **Requests from the box** (root only): `jobhunt request findme --name "…" --links "…" --hints "…"`, `wish --text`,
    `code --url --identities`, `cpd`, `plan`, `docs`. Files in `<state>/jobs-requests/`, picked up every 20 s.

- **2.20.1**: Dates and notebooks.
  - Every agent that proposes Me items must date them (from/to as YYYY-MM or YYYY, "now"), from git history, document
    dates, the academic year or file dates, and say how. Matching weighs evidence by how recent it is (`recency`: 1 for
    current, down to 0.4 for ten years old) and shows each candidate's dates; the brief says to count years of
    experience from dated roles only and to treat university work as academic experience. Me lists newest first, marks
    undated items, and offers **Date my items** (an agent dates them from their sources; `datingPrompt`).
  - Jupyter notebooks in uploaded code become `<name>.ipynb.md` (markdown and code cells; outputs and images dropped)
    and the original is deleted; checkpoints are removed.
  - Requests from the box gain `codezip` (a zip already on the box, deleted after unpacking; optional `period`),
    `dates`, and `docnote` (set document notes).

- **2.20.2**: The code reader checks authorship: AI co-author trailers and agent files mark work as AI-assisted
  (credited as design, direction, integration and operations rather than hand-written code), and third-party projects
  with none of the person's commits add nothing. The brief says the same.

- **2.21.0**: Me, reorganised.
  - Sub-tabs: **Board**, **Items**, **To confirm**, **Sources** (CV import, find me online, documents, code) and
    **Notes** (notes and gaps), each with its own actions.
  - **The Board** is a pinboard like Conspiracy's: paper cards on a dark board in timeline columns (only years with
    something in them; long gaps collapse to "…"; busy years wrap into a grid; undated items at the end), with lanes for
    education, roles, projects, achievements, qualifications and interests. Skills are pins below, strung in red to the
    cards they are linked to (the most-linked 48, or all). Drag to pan, scroll or pinch to zoom, fit and zoom buttons;
    hovering or focusing a card lights up its strings. Proposed items are dashed; "Confirmed only" hides them.
  - **Find me online spirals**: from the links given, it follows what each confirmed page links to (GitHub and
    repositories, portfolio pages, PDFs, hackathon and society pages), about 3 hops, and records the trail in `why`.
  - The brief gives academic and extracurricular work (modules, coursework, dissertations, group projects,
    hackathons, society roles) full weight as evidence of skill, while not counting it as years in a job.

- **2.21.1**: Bulk approval at the top of To confirm: a sticky bar with Confirm high-confidence, High + medium,
  Confirm all (asks first), and confirm or reject everything from one source. One call (`POST /api/jobs/me/verify` with
  `ids`, `confidence` or `source`, and `action`).

- **2.21.2**: Job Hunt switches panels instantly.
  - `web/appcache.js`: a per-app response cache (in memory and IndexedDB). Answers show at once and are refreshed in
    the background (re-rendering only when something changed, never while you type or have a dialog open). Identical
    requests in flight share one fetch; writes in the app mark its entries stale, and reads right after a write go to the
    server. IndexedDB entries are AES-GCM encrypted under a non-extractable browser key, expire after 12 hours, and the
    whole store is deleted on sign-out, on the login screen and on any 401. Apps opt in per route; the Vault and
    credentials are never cached.
  - The server sends an ETag on Job Hunt GETs and answers 304 when unchanged (`private, no-cache`); other routes keep
    `no-store`.
  - The board list no longer carries advert text, fingerprints or source lists (239 KB to 41 KB in testing); the job
    sheet still loads them.
  - The Me tab builds only the open sub-tab's board and item list.

- **2.21.3**: The same fast caching for Conspiracy, Research, Security Lab, AI prompts, Schedules and Apps. `api(path,
  { cache: '<app>', reload })` in app.js opts a screen's page-load read into `web/appcache.js` (shown at once,
  refreshed in the background, reload() re-run only when something changed); polls and progress checks don't opt in,
  so they always reach the server. Writes to an app refresh its cache, and reads for 4 s after a write go to the server.
  The server sends ETags (304 when unchanged) on those apps' JSON reads.

- **2.22.0**: A catalogue of CV templates.
  - Each template lives in `/Jobs/cv/templates/<id>/` (`paper/main.tex`, `cv.json` with its sections, variants and
    saved versions, `meta.json` with name, style and the contexts it suits) and opens in the LaTeX editor as workspace
    `jobs-cv-<id>`. The single template of earlier versions moves into the catalogue on first use (variants and saved
    PDFs kept).
  - Built-in starters, plain article-class LaTeX with standard packages only: Classic, ATS plain, Two-column modern,
    Academic and Project-led. Upload your own `.tex`, duplicate, rename, set the contexts, choose a default, delete.
  - **Design one with AI**: an agent writes a new template for a style and context, fills it from confirmed Me items
    (or placeholders), builds it to check it compiles, and fixes errors (`create_cv_template`, `update_cv_template`,
    `build_cv_template`, `list_cv_templates`). Agent-written LaTeX may not use `\input`, `\include`, `\write18` or
    file reads.
  - Section suggestions, previews, versions and application CVs take a template (`?t=<id>` or `template` in the body);
    agents use the default unless told otherwise.

- **2.22.1**: Templates fill themselves from Me. Adding a starter ("Fill starters with my real content", on by default) or
  pressing "Fill from my Me" on any template queues an agent that rewrites it with confirmed Me content in the
  template's own style, builds it and fixes errors (`fillPrompt`, one fill at a time; the card shows "filling from
  Me…"). Box requests: `cvstarters` (add starters, filled) and `cvfill`.
  Templates can be deleted one at a time (Details) or many at once (Manage on the template row, with "Select unused").
  Unused templates go at once; a template that is the default, has saved PDFs or made an application's CV needs a
  confirmation that says so (`templateUse`). Applications record the template that made their CV (`cvTemplate`).

- **2.22.2**: Saved CV versions can be deleted (bin on each row in Saved versions). Saved PDFs no longer make a
  template count as "in use" (they belong to the template), so "Select unused" picks it; deleting it still lists them.

- **2.23.0**: Job Hunt fits a computer screen: a wider page (1240px, 1400px on big screens), jobs and applications in
  columns, two-column CV sections and confirm list, a template grid instead of a scrolling row, a taller map and a
  broader job sheet. The Me map saves as a PDF (PDF on the board bar): readable A3 tiles or the whole map on one page,
  then a list of every item by kind. "Fill from Me" sits with the template's actions.

- **2.24.0**: Tidy up Me. "Tidy up" (Me, Items) starts an agent that finds duplicates (`me_duplicates` groups by
  kind, title words, organisation and year) and items to fix, and suggests merges, fixes and removals
  (`suggest_merge`, `suggest_fix`, `suggest_remove`). They wait at the top of "To confirm"; apply one by one or all.
  A merge keeps one item and folds in the others' sources, evidence, tags and links (links to dropped items move).
  Every applied change can be undone under "Recently tidied" (`tidyLog`, last 15). Box request: `tidy`.

- **2.25.0**: Self-check (More → Self-check, `server/lib/selfcheck.js`). A scan lists every target: PlatOpypus itself
  (installed node_modules against OSV, plus direct dependencies with newer releases), the box (nginx, certbot and
  certificate expiry, OpenSSL, OpenSSH, sudo, git, tmux, Python, Docker, runc, Node.js against nodejs.org security
  releases, npm, cloudflared, Tailscale, code-server, the agent CLIs, MCP servers agents start, Ubuntu security
  updates with their CVEs, reboot-required) and each project with a live service or registered server (its
  lockfiles: npm, yarn, pip, Pipfile, poetry, uv, Cargo, Bundler, Go). Tick targets and Fix: one auto-approved agent
  per target, as the agent user, with the `selfcheck` MCP tools (`selfcheck_findings`, `selfcheck_log`,
  `selfcheck_report`). Projects: new branch `plato/remediate-<time>`, commits, tests, running services restarted on
  it (reverted with git revert if one does not come back); Merge and Roll back from the page. PlatOpypus: a staged copy
  in the agent's home, a drift limit (dependencies plus at most 6 files / 150 lines of code; never auth, vault,
  elevation, users, firewall, install, update, migrations), then `bin/plato-selffix` applies it with a snapshot,
  a 45 s health check and automatic rollback; each run keeps a copyable note with the patch for the developers, and
  local fixes are listed until an update replaces them. Box: an elevation grant for the run, /etc/nginx snapshotted
  first, packages before/after recorded, never starts stopped services. Schedule (cron, default 06:00 daily): scan,
  alert (new `selfcheck` alert kind) and optionally fix pre-ticked targets. State: `<state>/selfcheck/`
  (settings.json, scan.json, drift.json, apt.json, osv-cache.json, runs/<id>.json, snapshots/, apply/).
  New shell session type `selfcheck` (one-shot only, agent user only).
  Nothing bypasses elevate unless you say so per run: box agents' root commands wait for approval on the phone one by
  one unless "run root commands without asking" is ticked (then an elevation grant for that run only), and a
  PlatOpypus fix stops at "Waiting for your approval" (Apply / Discard, after "What changed") unless "apply without
  asking" is ticked. Scheduled auto-fixes follow `autoRoot` and `autoApply` in settings (both off by default).

- **2.25.1**: Self-check settings has a "Root without asking" section: box fixes may bypass elevate approval
  (`autoRoot`) and PlatOpypus fixes may be applied without asking (`autoApply`). Both off by default; scheduled
  fixes use them, and the Fix dialog starts with its checkboxes set from them.

- **2.26.0**: Self-check covers everything on the box. Every running systemd service and listening process is traced to
  its executable and Ubuntu package, and with the base PlatOpypus runs on (nginx, OpenSSL, OpenSSH, sudo, systemd,
  glibc, the running kernel, Node.js, Docker/containerd/runc, tmux, git, iptables, certbot, curl, zlib…) the
  installed versions are checked against OSV's Ubuntu data whether or not a fix exists yet (fresh disclosures such as
  nginx HTTP/2 flaws show at once; HTTP/2 being on in nginx is pointed out). Also inventoried and checked: global npm,
  pip/pipx outside apt, gems, cargo installs, Go binaries' modules, Java jars (Maven coordinates), and standalone
  binaries (Terraform, kubectl, helm, AWS CLI, gh, …) against their latest releases; unknown binaries are listed.
  CISA's Known Exploited Vulnerabilities list marks findings "exploited now" (critical). The box agent may apply an
  advisory's documented configuration workaround when no fixed package exists (backed up, tested, reported), update
  global npm/pip/gem/cargo packages, and replace standalone binaries with checksum-verified vendor releases.
  Fixes: nginx's version (`nginx/1.24.0`) was not read, so nginx was skipped; wildcard pins in requirements files.
  State adds `<state>/selfcheck/kev.json`.

- **2.26.1**: Self-check lists recent serious CVEs (last 45 days, high or exploited) in the base packages that the
  installed version already fixes, so a headline CVE can be seen to have been checked. Fix: running services were
  matched to the wrong executables (systemctl show prints MainPID before Id).

- **2.26.2**: Self-check fixes: a fixed version is taken only from the package's own ecosystem (Ubuntu advisories list
  every release, so 24.04 was shown 26.04's version); processes are tracked one by one, not per executable (two
  python processes were merged).

- **2.26.3**: From the first self-check box fix on the live box. `engines.node` is now `>=22` (@simplewebauthn/server
  14.1, from the first PlatOpypus self-fix, needs it; install.sh already installs Node 22). Self-check reports
  processes still running code an upgrade replaced ("restart needed", with PlatOpypus and Docker left to the user),
  states the npm rule for box fixes (npm may move to a newer major that supports the installed Node; "bundled; update
  X" findings wait on X upstream if X is already latest), and keeps longer agent reports (they were cut off).

- **2.26.4**: From the second live box fix. Findings only an upstream release can fix (bundled in a tool already at
  its latest version) are marked by the agent with `selfcheck_waiting` and kept out of fixing and auto-fixing until
  that tool publishes a newer version (npm is re-checked each scan; others come back after 30 days); shown as "waiting
  on X upstream". A run that fixed everything else reads "Fixed · N waiting upstream". The box agent may restart
  services in "restart needed" except PlatOpypus, docker, containerd, dbus, systemd-*, ssh and the SSM agent.
  Projects' own copies of agent CLIs (Claude Agent SDK, Claude Code, Codex, Gemini CLI in their lockfiles) are
  version-checked like the box's. State adds `<state>/selfcheck/upstream.json`.

- **2.26.5**: Self-check scans again 15 s after a fix run finishes (once no other run is queued), so what it fixed
  leaves the list at once. "Resolved in the last 30 days" lists findings that were in one scan and gone from the next,
  with what resolved them: the fix run that had them, or "outside self-check" (an update, your own change). Targets
  that failed to scan are not counted. State adds `<state>/selfcheck/resolved.json`.

- **2.26.6**: From the third live box fix. Agent CLIs (Claude Code, Codex, Antigravity) are checked per copy: root's
  and the agent user's native installs are separate, and the scan only saw the one on root's PATH. Each copy found is
  its own finding, named "(root)", "(agent user)" or "(system)", and the box agent updates the copy named.

- **2.27.0**: Hand-offs between apps (`server/lib/handoff.js`, `web/handoff.js`, `bin/handoff`). An agent in any shell
  proposes work for Research (a new topic, or a question into an existing one), Conspiracy (a case), Job Hunt (a
  search) or Security Lab (an engagement with targets): `handoff propose --app … --title … --brief … [--files …]`
  (kit tools `handoff.propose` and `handoff.status`). Attached files must be inside the asking project and are
  copied at proposal time (8 files, 20 MB). The proposal shows as a card at the top of that app; Approve & start (or
  Edit, Decline) creates it, copies the files in and starts the app's own unattended agent as the agent user, with
  the app's chosen agent. A Security Lab hand-off makes the engagement with its domains to verify; the agent starts
  only from the card after at least one target is verified or declared (IP targets are added by the user). When the
  run ends, its handoff-result file (or the end of its output) is written back to
  `<project>/.platopypus/handoffs/<id>.md`, and a new `handoff` alert kind reports proposals and results. Approving
  and starting are user routes; agents can only propose and read their own project's hand-offs. Running hand-offs
  are picked up again after a restart. State: `<state>/handoffs.json`, files in `<state>/handoffs/<id>/`.

- **2.27.1**: Hand-offs send files back as well as the summary: whatever the app's agent puts in `handoff-out/`, plus
  each app's own output (Research's built paper as paper.pdf, Conspiracy's notes, Security Lab's findings), copied
  into `<project>/.platopypus/handoffs/<id>/` (8 files, 20 MB), listed in the summary, in `handoff status` and on the card.

- **2.28.0**: Research fetches real papers. `research papers "<words>"` searches arXiv, OpenAlex, Semantic Scholar and
  Europe PMC at once (CORE and IEEE Xplore too with keys), merges one paper's records and marks those with an open copy.
  `research get` takes r-numbers, arXiv ids, DOIs, PMCIDs, paper links or titles, tries every open copy until one is a
  real PDF (publisher, repository, PubMed Central open data, bioRxiv, arXiv), else the full text, else the abstract,
  and fills in the record (the publisher's BibTeX when there is a DOI). `research refs` follows what a paper cites and
  what cites it; `research requests` logs every fetch; `research add` and the app's Add source treat arXiv and DOI links
  as papers. Optional Vault keys (`research keys`): Semantic Scholar, OpenAlex, CORE, Unpaywall, Springer Nature,
  Elsevier (with an institution token), Wiley TDM, IEEE. Agents get search_papers, get_paper, paper_refs and
  paper_requests.

- **2.29.0**: Connecting the PlatOpypus phone app (docs/APP-API.md, phase A). `/app/connect` signs you in (again, if
  the last sign-in is over 10 minutes old) and asks to Allow the device, showing the box key to compare; the app redeems
  a one-time code bound to its PKCE challenge and keys, then signs in with its device key for 10-minute tokens. Device
  tokens work only on `/api/app/v1` and `/ws/app/v1`, cookies never there. More, Security lists Signed-in devices with
  Remove (cuts the device off at once, socket included). Alerts and audit lines for every step; nginx throttles the
  app's sign-in routes; `plato reset-auth` forgets devices (`--rotate-box-key` changes the box key).

- **2.30.0**: The phone app's functions and screens (docs/APP-API.md, contract v0.2). Functions: the box's own
  (status, keep on, power off, services, shells, tunnels, root requests, hand-offs), each PORTHOLE.md service's start,
  stop, actions and groups, and .platorun servers, with typed inputs the box checks and signed calls for anything that
  needs confirming or approving. Screens generated on the box (home, approvals, each live project, service logs) with
  versions, 304s and live patches over the socket, plus a manifest. The box stays up for 15 minutes after the app was
  used and warns 5 minutes before an automatic power-off. A box name for the app (More, Security). One error shape
  for the whole app API.

- **2.30.1**: App contract v0.3: a confirm key (user presence) signs confirmed actions and the session key only signs
  sign-ins (apps paired on 2.29 or 2.30.0 connect again); the challenge says which key signs a call and binds the nonce
  to its inputs; `job/<id>?wait=` long-polls a long-running call; the manifest lists tabs.

- **2.30.2** (security): the app could start a root shell and type into it with an ordinary token. Now nothing the
  app does runs as root without the approval key on a device allowed to approve root: `shell.new` needs confirming and
  always starts as the agent user; `shell.send` needs confirming, or approve + root for a root shell; starting a server
  or `.platorun` app that runs as root needs approve + root; `tunnel.open` needs confirming. The Allow page shows the
  phone's key next to the box key. PORTHOLE.md input patterns that could take exponential time are refused. Device keys
  are compared as bytes.

- **2.30.3**: After an out-of-memory outage. The phone app's screens update only when something changes (they were
  rebuilt every 3 s per connected phone, reading whole log files); one shared snapshot per update; logs tail new bytes
  only, and the web page's log views read just the end of the file. Measured: an idle connected phone 3.4% CPU before,
  0.1% now (the same as none). Shells, agents and their servers no longer inherit PlatOpypus's OOM protection: they are
  what the kernel kills first. `PLATO_PROTECT` (/etc/platopypus.env; default `amazon-ssm-agent,ssh`) lists what must
  survive, with `PLATO_PROTECT_SCORE` (-800) and `PLATO_SHELL_OOM` (300); install.sh writes systemd drop-ins and
  PlatOpypus applies the scores to running processes every 5 minutes. Contract v0.5: a tunnel to a port root holds
  needs approve + root; `challenge: false` on functions that can never need a signature.

- **2.30.4**: A warning before starting another agent when memory is low (below `PLATO_AGENT_MIN_MB` available, default
  500 MB): the page and the app say how much is free and how many agents run, and start it anyway if asked. Unattended
  runs (schedules, hand-offs, self-check) start and send an alert instead. App: `shell.new` answers 409 `low_memory`
  (field `force`); send `force: true` to start anyway.

- **2.31.0**: Terminals and push for the phone app. `shell.attach` (confirm, or approve + root for a root shell) gives
  a one-time ticket for `/ws/app/v1/shell/<name>`, the web terminal's protocol. Push: devices register their APNs token;
  alerts (with the same per-kind switches, Telegram or not), root requests and hand-offs (with their buttons) and the
  auto-stop warning reach the phone end-to-end encrypted, sent with the owner's APNs key from the Vault.

- **2.32.0**: Tasks (doc 11): "do this and give me the result" from the app (`task.run`) or the web page
  (`/api/tasks`). An agent in a throwaway folder reports through `task output/ask/done`; a watcher nudges it and marks it
  stuck past its budget; the owner replies from the app; files come back as copies, links are checked; the folder,
  servers and links are kept for 1 h to 3 days. Notifications on asking, stuck and done.

- **2.33.0**: Notifications without an Apple developer account: Web Push to the web app (More, Security,
  Notifications on this device; on iPhone after Add to Home Screen). Standard VAPID + aes128gcm, Declarative Web Push
  payloads (iOS 18.4+ shows them directly; the service worker shows them elsewhere). Every alert kind that is on goes out,
  kept short for lock screens (no commands, addresses or Vault names). A tap opens /#approvals, /#shell/<name> or
  /#task/<id> in the web app, with "Open in the PlatOpypus app". Per-device list with remove; mute per kind; gone
  subscriptions are dropped. The web page gets a task view.

- **2.34.0**: Talk to Claude Code, Codex and the other agents from the phone app: the conversation is read from the
  agent's own session log (incrementally), with tool calls summarised and permission prompts answered with a tap
  (`chat.send`, `chat.key`, same rules as `shell.send`). Home shows each agent's status line. "Claude in <folder> needs
  you" notifications when an agent waits for you. `shell.new` can start an agent with its first message.

- **2.35.0**: The web bridge for the phone app (`/api/app/v1/web/...`): the website's own API with the device token,
  default deny, a scope per route (appweb.js), signatures for anything that ends work or reaches root, secrets behind
  vault.reveal, protected paths refused. First rows: shells and the terminal extras, the new-shell sheet, files basics,
  home, quick actions, services. The request handler is now a named function (`handle`) so the bridge runs the same code.

- **2.35.1**: Web bridge rows for services: servers, live services, tunnels, hostnames, Docker, code-server and .platorun. Anything that runs as root (a given command, root servers or live services, docker run, compose up, app installs, tunnels to root-held ports) needs approve + root; stops, deletes and exposures need confirm; passwords and credentials need vault.reveal.

- **2.35.2**: Web bridge rows for files, git and projects (move, trash, public transfer links, git commit/push/pull/clone, repo and upgrade need confirm; folders holding protected files cannot be zipped, downloaded or shared). GET /api/shells gives each agent shell its status line. docs/app-fixtures: real bridged responses for the app's builders (test/fixtures.mjs regenerates them).

- **2.35.3**: App fixtures fixed: only secret-looking values are redacted (agent and action keys kept), a real 201 for POST /api/shells, a clean history sample.
- **2.36.0**: A Vault entry can go to several projects. Scope is General or **Projects**: a list of up to 20 project
  folders, each added with the folder browser; every listed project's main folder gets it (sub-folders still do not).
  State: entries gain `projects` (a list); `scope` stays "general" or the first project, so older clients and the
  phone app keep reading it. Entries saved before 2.36 have only `scope` and are read as a one-item list; nothing is
  rewritten on update. Two entries may not set the same variable in a project they both reach. `vault ls` and the
  "run it from the project's main folder" message name every project.
  Self-check runs: a run where every finding waits on an upstream release and nothing changed reports **Waiting on
  upstream** (not "fixed"), in the run list and the alert. A new finding bundled in a tool that already waits
  upstream at the installed version is marked waiting at scan time, with no agent run. Box runs wait (up to 30
  minutes) for Ubuntu's unattended-upgrades or another apt to finish before starting, and packages unattended-upgrades
  changed during a run are listed apart from the run's own (apt's history log). The default schedule moves from 06:00
  to 07:30, clear of Ubuntu's daily upgrade; a schedule you saved is kept.

- **2.37.0**: **Finance**, a new app (Apps tab): a money console that stays on the box and only reads. Phase one of
  the plan in `docs/FINANCE.md`: statement import (CSV with a column mapping that is guessed, shown, and saved per
  account; OFX; QIF), manual accounts, built-in categories, a learned merchant table ("place this merchant" covers
  every line, now and later), rules (text → category and/or #tags), free-form #tags on any line, transfers between
  your own accounts paired (money moved into a savings or investment account counts as saving), and the pay cheque as
  the only income (other credits are "money in" and never count). Overview: left to spend until payday after the
  monthly saving objective, the pay period's spending line, saving progress, accounts, spending by category. Payday
  is set at setup: last working day (England and Wales bank holidays from gov.uk, cached), a set date, or the last
  given weekday. Re-importing a statement never doubles lines; an import can be undone.
  State: everything lives in `/Finance` (`.platopypus/finance.json`, `ledger.sqlite`, `imports/`, `log.jsonl`),
  created when the app is added; nothing existing changes. The ledger uses Node's built-in SQLite (it prints an
  experimental warning once), is opened only by the server, and is mode 0600; `Finance/ledger.sqlite*` and
  `Finance/imports` are refused by every file route, zips and the app bridge. New `bin/finance` (linked as
  `finance`): `finance setup`, and `plato-tool finance` tools for agents (summary, search, to_check, place_merchant,
  tag). App bridge: Finance reads are `read`, imports and categorising `act`, removing an account, undoing an import
  or a rule `confirm`.

- **2.38.0**: Finance, phase two. **Starling Bank** as a live source: a personal access token (read scopes only;
  kept encrypted with the box's Vault key in `/Finance/.platopypus/sources.json`, mode 0600, used only by the server
  and never put in a shell's environment) lists the accounts (a euro account becomes its own account), Spaces show as
  accounts with their balance (a savings goal is savings), and history loads in one-year windows (Starling's limit)
  with a checkpoint after each. Personal tokens get 1000 calls a day: Finance spends at most 600, checks twice a day
  and when the page opens (at most every 15 minutes). **V2 webhooks** at `/hooks/finance/starling` (Starling posts to
  `…/feed-item`): each is verified with the webhook's public key (SHA512withRSA, header `X-Hook-Signature`) before
  anything is read; unsigned, wrongly signed, changed, repeated or stale events are refused and wrong signatures
  audited; bodies over 64 KB are refused. A pending line that settles is updated, a declined or reversed one removed.
  **Exchange rates** (ECB daily, through Frankfurter): foreign-currency lines convert at their day's rate; balances
  show in pounds too. **Bills** predicted from repeat payments (monthly, four-weekly, fortnightly, weekly, yearly),
  learning months a bill skips (council tax: none in February and March); everyday spending only counts when the amount
  barely changes; "Not a bill" hides one. **Limits** on a category, a #tag or the whole period, plus the saving
  objective; each has a forecast (spent so far, the usual spending from here to payday over the last three pay
  periods, and bills still due). "Left to spend" now also sets aside bills still due before payday, and an account
  that will be short for a bill is flagged. **Alerts**: a new alert kind, Finance (on by default): limits near or
  passed, an account short for a bill, a bank connection that stopped, and, if turned on in Finance, each live payment
  over an amount. Each fires once per limit, state and pay period.
  State: the ledger gains tables `fx`, `limits`, `bills`, `hook_events`, `sent` and an `ext` column on accounts
  (made on first open; nothing else changes). nginx: a `/hooks/` location (64 KB bodies, its own rate limit zone
  `plato_hook`), rendered by the installer on update. App bridge: reading bills, limits and sources is `read`;
  changing limits, bills and alerts is `act`; connecting or disconnecting Starling and removing a limit `confirm`.

- **2.39.0**: Finance, phase three. **Patterns**: nights out (evenings with bars or clubs plus late food and taxis that
  night, a payment after midnight counting for the night before; per night, per month, the usual night, and a running
  "tonight"), trips abroad (runs of foreign-currency or abroad spending, with a per-day figure in the local currency),
  repeats (subscriptions and other repeat payments, their monthly cost, new ones), and spending by weekday and hour.
  **Plans**: a budget for an evening or dates (payments in its window in the going-out categories are tagged to it),
  a savings goal (target, monthly amount, date, "at this rate" when it falls behind), and a pay-later agreement
  (instalments marked paid when a matching payment to the provider shows up; unpaid ones count as bills in "left to
  spend", the forecast and shortfalls); finished plans stay as records. Every plan has a #tag. **Google Sheet source**
  for bank-feed services that write into your own sheet (GetBankFeed and similar; one tab per account, Date /
  Description / Money Out / Money In / Balance): read-only through a Google service account you share the sheet with
  (key kept encrypted like other source keys), each tab mapped to an account or skipped, read every 3 hours and when
  Finance opens; re-reading never doubles lines. **Alerts** (kind Finance, each switchable): unusual spending (somewhere
  new over £50, or about three times the usual at a regular place; only lines from the last three days), a repeat
  payment going up, a night-out pace alert (more than £30 in an hour on a night out, live bank only), and an optional
  daily summary at a set hour. The Finance check now runs hourly (light): Starling at most every 12 hours, a sheet
  every 3 hours.
  State: the ledger gains a `plans` table and a `country` column on lines (made on first open).

- **2.40.0**: Finance, phase four: agents. **Chat**: ask about your money or say what you are planning ("bowling
  tonight", "a holiday in May"); a one-shot agent answers from your own figures (sizing a plan from your usual night
  out or your per-day spend on trips) and can offer a plan card, which is only saved when you confirm it. **Agent
  jobs**: sort the lines Finance could not place, and read email for order confirmations (matched to their card
  payments, so a line shows what was bought), bill notices (exact due dates and amounts, e.g. council tax's ten
  instalments) and pay-later agreements (with their instalments). Email is read only through the agent's own mail
  connector (Gmail or Outlook from the Claude app); without one, Finance asks you to connect it there. Jobs keep their
  place: one that stops before finishing (often a usage limit) is paused and carries on later by itself from where it
  got to. **Check-ins**: after a night well over your usual, or a recent order that may have been a present, one quick
  question (tap an answer or skip; never more than three open); answers become #tags on the lines and a record of the
  night. Finance agents run one-shot as the agent user in `/Finance` with the finance tools only (new session kind
  `finance`; MCP `plato-mcp finance`); they read `/Finance/.platopypus/finance.md` (editable: AI prompts → Finance
  brief) and cannot read the ledger, keys, chat, statements or log (all the service's own, 0600). The Finance folder can
  never be made agent-ready (group-writable) as a whole.
  State: the ledger gains a `receipts` table and a `dates` column on bills (made on first open); `/Finance/.platopypus`
  gains `chat.json`, `checkins.json` and `agent/*.json`.

- **2.41.0**: **Shortcuts** (More → Shortcuts): iPhone Shortcuts for anything on the box. Apps register Shortcut
  actions once (`server/lib/kit/shortcuts.js`, like agent tools): Finance "Log an Apple Pay payment" and "How much is
  left until payday", Box "What is running", Tasks "Start a task" and "Get a task result". Each Shortcut you create gets
  its own token (`sc_…`, shown once, kept as a hash in `state/shortcuts.json`, 0600) that can call only that
  Shortcut's actions, at `/hooks/shortcut/<app>.<action>` (Bearer; JSON in, text or JSON out; 30 calls a minute;
  refusals audited); a new token replaces the old one, deleting a Shortcut stops its token at once. Apple installs
  Shortcut files only when a Mac signed them, so the page writes out the exact steps (trigger: Apple Pay / a button,
  Siri or the Action button / a time / arriving / leaving; each action with its fields; copy on tap) and shows a QR
  code to open the box on the phone. **Designer**: describe a Shortcut and a one-shot agent (agent user, scratch
  folder, new session kind `shortcuts`, tools `list_actions`, `list_triggers`, `propose_shortcut` only) picks from the
  registered actions; you check the proposal and create it; the steps always come from the actions' own templates.
  **Finance, phase five**: Apple Pay taps land in Finance the moment you pay (an "Apple Pay taps" account, pending),
  so night-out pace alerts work for any card in Wallet; when the bank's own line arrives (webhook, sheet or import)
  the tap folds into it (tags, time and receipt carried over), so nothing counts twice; each Wallet card can be tied
  to an account (or "any" for card wrappers like Curve). Finance → Settings makes the two Shortcuts in a tap. The
  phone app gets two change-driven surfaces, `finance` (left to spend, per day, payday, saving, warnings) and
  `finance/tonight` (tonight's total, the last hour, the usual night, what is left of the nights-out limit), for a
  Live Activity.

- **2.42.0**: Finance, phase six: **Invest**. Holdings from read-only keys: Trading 212 (Invest and Stocks ISA; API key
  and secret, account and portfolio scopes; at most one call every 5 s) and Kraken ("Query Funds" only; balances valued
  at Kraken's pound prices), and holdings added by hand (a workplace pension, a savings app, a fund elsewhere). Keys are
  kept encrypted like the bank's and used only by the server; nothing can place an order, move or withdraw. Value now
  against what was paid in, the mix (funds, shares, crypto, cash, pension), each holding with its account type (ISA,
  Lifetime ISA, SIPP, general) and yearly fee, and a value-over-time line (one snapshot a day). **Strategy**: checks
  against your own numbers and common rules of thumb: emergency fund in months of essential spending, credit card
  balances, the ISA allowance used this tax year (payments you point it at, plus amounts added elsewhere), fees a
  year, and how much rides on a single holding or on crypto; plus a what-if (a monthly amount for some years at 2%, 5%
  and 7%). Information, not advice: it never says what to buy or sell, and says capital is at risk. Agents get
  `investments` and `what_if` tools. Investments are read every 6 hours.
  State: the ledger gains `holdings` and `inv_snap` tables (made on first open).

- **2.43.0**: Finance additions. **Monzo** (your own confidential OAuth client from developers.monzo.com): Finance
  sends you to Monzo's sign-in and back to `/oauth/finance-monzo` (signed in to PlatOpypus, state checked), waits for
  your approval in the Monzo app and then loads the full history at once (Monzo allows that only in the first minutes);
  pots become savings accounts and moves into them count as saving; a webhook per account at a secret address is only
  a nudge: the transaction is read back from Monzo with Finance's own token, never taken from the webhook. Tokens
  refresh by themselves; a catch-up runs every 6 hours. **Coinbase** as an investment source (a CDP key with view
  permission; ES256 or Ed25519 keys; valued at Coinbase's pound prices). **Plans in "left to spend"**: what is left of
  budgets you confirmed, and savings goals' monthly amounts beyond the saving objective, are set aside, and budgets
  count in the forecast. **Net total** on Overview (foreign money at today's rate), with investments alongside. **Live
  page**: the Finance page updates itself when a payment arrives (a small event stream, `/api/finance/events`, that
  only says "changed"). **Quiet hours** for Finance alerts: what comes up in them is sent as one message when they end
  (the night-out pace alert still comes through). **History loading backs off** when the box is short of memory
  (under 300 MB or 10% free) and carries on later. **Spending filters** by account and by where lines came from. The
  ledger keeps its prepared statements: a 12-month import for two accounts (about 3,300 lines) takes under 2 seconds
  on the test box and adds about 10 MB to the server. Also fixed: Finance changes now reach the phone app's `finance`
  surfaces (the hook called a name that did not exist). README lists Finance and Shortcuts.

- **2.44.0**: Finance agents locked down, keys for apps in the Vault, and Finance's Today, Investments and chat.
  **Finance agents** no longer start with permissions bypassed: built-in tools are switched off (`--tools ''`), only
  the job's own finance tools load (`--strict-mcp-config`), and in print mode anything not allowed is refused. The
  server also checks every finance tool call against the job (`JOB_TOOLS`): the email job can only save receipts, bill
  notices and pay-later plans (no search or summary) and may only read Gmail (its send, draft and delete tools are
  refused); each agent can only report on its own job. Finance shells can only be Finance's own one-shots. A new
  **price checker** (`fin-price`) has web search and fetch but is given only fund names and ISINs or tickers and can
  only save prices; a **write-up** agent (`fin-desc`) turns your few words on a line into a description, items,
  category and tags, for those lines only. **Root grants**: an agent-user shell holding a standing root grant now
  counts as root for every shell function from the phone app (typing, a terminal, messaging its agent), and a terminal
  opened before a grant is closed when the grant starts. **Vault ↔ apps**: a new scope, **App only** (used by
  PlatOpypus for an app, never in a shell, never revealed, only replaced); apps and box features register the keys
  they use (`server/lib/kit/keys.js`), so the Vault shows which use each key with Open and Check, lists apps waiting
  for a key, and opens a prefilled add form that returns to the app. Finance's bank and broker keys move from
  `sources.json` into the Vault as App only (once, automatically) and cannot be shared; Job Hunt's keys move to App
  only and can optionally also be shared with projects. **Finance Today** opens first: today's spending against a
  sensible day, the week next to a usual day, how far over the pay period is and from what, options that would free
  money up (each with its figure), what is due soon, and donuts of where the money went this week or pay period (with
  or without rent and bills; tap a slice for its amount, again for its lines). **Investments** has its own tab: hold
  a fund or shares by units (the value follows the price), enter a price or check prices, and a donut by account type
  or kind. **Chat** is a sheet opened from the chat button on any Finance tab. Also: statement imports now convert
  foreign currencies (before, they counted one to one until a live source ran), using the nearest known rate while the
  day's rate is not fetched; card repayments and top-ups to your own accounts (named in the description, in any
  currency) are transfers; better built-in matching (no-apostrophe shop names, accents, common words abroad); bills
  no longer include your own saving or pay-later instalments and show a price change as the new price; search finds
  lines by the items on their receipts; shop logos for well-known shops, fetched once from each shop's own site (no
  logo service; can be turned off). Ledger schema 6 (a prices table; unit price on holdings; a description and items
  on lines), added in place.
- **2.44.1**: Finance fixes from real statements. **Merchants** are keyed by who was paid, not by the bank's phrase:
  "DIRECT DEBIT PAYMENT TO…", "THIRD PARTY PAYMENT MADE TO…", "BILL PAYMENT VIA FASTER PAYMENT TO…", "BANK GIRO
  CREDIT REF…" are stripped, an incoming faster payment is keyed by its sender, and the amount and rate after a comma
  are dropped. Lines are keyed again once when the ledger opens, and the lines Finance placed itself are sorted again
  (never the ones a person placed). **"Myself"** lines (moves between their own accounts or Spaces) are transfers.
  **Write-ups**: 2.44.0 kept the queue of lines to write up in the same file as the write-up job's state, so the job
  replaced its own queue and its first tool call failed; the queue now has its own file, and lines with words and no
  write-up are queued again. **Your own categories** (Settings, or "New category…" on any line); removing one sends its
  lines back to "to check". **Shop lookup**: an agent that is given only the names of shops Finance could not place
  (no amounts, dates or people's names) looks them up with web search (no web fetch) and can only place those shops;
  it runs after sorting when shops are left, or from Spending. **Trips abroad** need signs of being there: lines in a
  local currency or in-person spending, not subscriptions or online shops registered abroad, booking sites, or shops
  also used at home; at least three such lines on two or more days at two or more places. Clearer Finance buttons
  (one main action per card; Disconnect as a quiet text button; a working state while they run), relative times on
  source cards, and the Sheet's "New account" tabs show as such before the first read.
- **2.44.2**: Finance **Bills as a full page** with three views: **Upcoming** (what is left before payday, this month
  and the next six as bars with a reason when a month is lower, a warning when the paying account may run short,
  filters by type, bills by week, paid and ended ones folded away), **Month** (a calendar with each day's bills, payday,
  and how the paying account runs through the month after bills and pay) and **Year** (each bill as a yearly figure,
  biggest first; subscriptions and price rises as filters). **Each bill has its own page**: next payment, how often,
  from which account, a year of it, the last 12 months as bars with a price change marked, its payments, the dates from
  a bill notice, and actions: an alert two days before (a message from 09:00), change the amount, ask Finance about it,
  "it has ended" (kept, not expected) and "not a bill". **Labelling by chat**: tell Finance about a day or a line
  ("Friday was Sam's birthday, the Uber was home") and it reads that day's lines (`day_lines`), follows how you
  labelled similar lines before, and records a description, items, category, tags and your reason (`label_line`);
  "Help me label my spending" has it ask about one day at a time. A chat button on each day in Spending and "Talk
  about it" on a line open the chat about them; the chat has a microphone where the browser offers speech to text.
  Lines shown to agents carry their label, items and note. Logos drawn in light colours get a dark tile.
- **2.44.3**: **Manage your bills.** Each bill's page has a Manage section with where to manage, change or cancel it:
  known pages for well-known services (checked by hand, e.g. Netflix's account and cancel pages, App Store and Google
  Play subscriptions, PayPal automatic payments), links you add, links the new link finder looks up, and links the
  email job takes from the services' own emails. A link found on the web or in an email is kept only when it is https,
  not a shortener or a bare address, and on the service's own site when that site is known; it is shown with its full
  address and marked "Found on the web" or "From your email", with a warning when its site could not be confirmed. Bills
  paid by direct debit say they can also be cancelled in the bank's app. The link finder (`fin-link`) is given only the
  bills' names and sites and has web search only. Bills with a link carry a small marker; the Year view can show only
  those ("Can manage online"). Ledger schema 7 (a `bill_links` table), added in place.
- **2.49.0**: **Finance: budgets and limits on the person's own hashtags, set from the chat; what they owe.**
  A limit per pay period can be on one tag or several together (stored as `coffee+lunch-out`; a line carrying two of
  them counts once); the Limits dialog takes several tags. A dated budget can count the person's own tagged lines in
  its dates (new `plans.tags`, a JSON list; schema 10, added in place, no data migration): it tags nothing itself and
  ignores the going-out auto-linking. The chat agent gets a read-only `tags` tool (each tag's line count, its cost
  over 90 days, and its last use) and can offer a `limit` card (tags or a category, an amount per pay period, alertAt)
  or a budget card with tags; tags it names must already be in use, or the card is refused. The person confirms
  either card, as before. The forecast's planned spending now reads each budget's own view.
  **What they owe:** `owed()` lists credit and pay-later account balances (in the net already) and what is left on
  active pay-later and payment plans (Plans, kind `paylater`), with the next payment, how many are paid and what falls
  due before payday. Plans are taken off the overview's `net` (and `netWorth`); `netBeforePlans` keeps the old figure.
  A plan whose provider has a `pay-later` account here is listed but not counted twice. Overview shows an Owed section;
  the chat's `summary` carries `owed`. The email reader also saves other payment plans (store, furniture, phone or
  laptop finance) with any provider name, not only Klarna, Clearpay, PayPal, Zilch and Laybuy.
  Today's Latest (and Tonight's) lines open the line's details, receipt included, as in Spending.
- **2.48.0**: **Finance: receipt photos on any line, read into items with prices, and lines split by category.**
  A line's panel (the phone dialog and the wide pane) has a Receipt section: take a photo or choose one (on a wide
  screen, drop it on the pane). The page shrinks it to 2000px at most and re-encodes it as a JPEG before sending, which
  drops its location and other photo data; the box takes only JPEG, PNG or WebP (checked by their bytes, 3.5 MB at
  most) and keeps it in `Finance/.platopypus/receipts/` (0600), one photo per line (a new one replaces the old).
  **The receipt reader** (job `receipts`, shells `fin-rcpt-*`) is a new locked-down agent: no web, no built-in tools,
  and only `receipts_to_read` (the waiting photos and their lines' shop, date and amount), `receipt_photo` (shows it
  the photo), `categories`, `save_receipt_items`, `job_progress` and `job_done`. It starts when a photo is added and
  checks for more before it stops; a stopped run carries on later like the other resumable jobs. Agent tools can now
  return a picture: `{ text, image: { data, mimeType } }` from `kit/tools.js`, relayed by `plato-mcp` as MCP image
  content (any other caller sees the text). Items are `{ name, qty, price, category }` (price in pence for the row,
  negative for a discount); order-email receipts keep plain names, and `receipt.items` now always comes back as
  objects with a `name`. The panel lists the items, checks the receipt's total against the line ("matches", or how
  much more or less than you paid), shows the items' categories as a bar, and lets you edit the items, read it again,
  replace or remove it. **Count each part in its own category** splits a line out of money by its items: each
  category's share of the items, scaled to what was paid (so a discount or tip is shared out), to the penny. Category
  totals (overview, breakdowns, limits and forecasts, the essentials figure) read the new `tx_cat` view, where a split
  line counts once per part; filtering Spending by a category lists split lines in it and counts only their part.
  Search finds lines by receipt items. The chat gets an `items` tool (item names or a category, dates: each item with
  its price, the totals, and how many lines at the same shops have no receipt). Lines with a receipt carry a small
  receipt mark. The "was it a present?" question is asked only of order emails. Ledger schema 9 (a `tx_parts` table, a
  `tx_cat` view, and `file`, `status`, `note` on receipts), added in place. Routes: `POST /api/finance/tx/:id/receipt`
  (`{ data }` base64), `POST /api/finance/tx/:id/split` (`{ on }`), `GET /api/finance/receipts/:id/photo`, `POST
  /api/finance/receipts/:id/read|delete|items`.
- **2.47.0**: **Finance: tags over time, saved views, and a tags dropdown.** The tag card (Patterns on a phone,
  above wide Spending) has Cloud / Over time. Over time draws spending (or number of lines) per month or week, the last
  12, as lines: "All tags" starts with every tag (untick to hide one; All / None), and **saved views** keep a named set
  of up to 8 lines, each one tag or a **combo** of several (a line with two of its tags counts once; money back comes
  off). Views are kept on the box (`tag-views.json`; `GET/POST /api/finance/tags/views`, `POST
  /api/finance/tags/views/:id/delete`; `GET /api/finance/tags/trend?by=month|week&view=`), 12 at most. The first eight
  lines get the validated categorical hues in a fixed order (a line keeps its colour when others are hidden), later
  ones are grey; coloured lines are named at their ends and the picked month's figures are listed under the graph.
  Picking tags for a view uses a dropdown of every tag, A to Z. Adding tags to a line opens a dropdown of their tags,
  **most used first**, narrowed as they type (↑/↓, Enter, or a tap; the last row adds a new tag), and "Add a tag" on
  ticked lines is now a dropdown too. Includes 2.46.1, which was not released on its own.
- **2.46.1**: **Finance chat fixes.** Long chats failed with "command too long": an agent's first prompt went to
  tmux twice (under both the `PLATO_` and `PORTHOLE_` names) and the chat history in it had no cap, so it passed tmux's
  command size limit. The first prompt now goes in once, and the history is cut (each message to 600 characters, 5000
  in all). Messages sent while an answer is on its way are queued (shown as waiting) and go to the next agent together
  when the answer lands, or when the agent stops. The chat can read mail when a Gmail connector is set up, with the
  same read-only tools as the email job (write tools refused, still no web). On a phone the Finance header stays at
  the top while the page scrolls, the chat scrolls only its own box (scrollIntoView moved the whole page on iPhone),
  and the page is put back when the keyboard closes. **Money that comes back:** money in placed under a spending
  category (a refund, a friend paying their share) now comes off that spending; placed under Saving or Investing (taken
  out of savings) it comes off what was saved, as does a line naming their own savings account ("FROM RAINY DAY").
  Money in and Income leave both alone; a built-in guess never turns money in into money back, and "Always put … here"
  starts unticked on money in. A line's panel says what money in will do. A pay period where more came out of savings
  than went in shows "took out £X more than you put in". Lines placed before this keep what they were until placed
  again. Adds the over-time mockup for tags
  (`web/design/finance-tagtrend-mockup.html`).
- **2.46.0**: **Finance: your tags as a cloud.** Each tag is sized by what its lines cost (or by how many lines have
  it), and tags that keep turning up on the same lines sit together in one group, so a trip's tags or a hobby's read
  as one. Two tags join when they share at least 2 lines and at least 40% of the smaller one's lines; the strongest
  pairs join first and a group stops at 6 tags. Colour only marks the first four groups (the rest stay grey). Span:
  this pay period, this year or all time. On a phone it's a card at the top of Patterns: pick a tag for its total, the
  tags it goes with, where it's mostly spent and a link to its lines. On wide Spending, "Show as a cloud" in the
  filter rail puts it above the table and picking a tag filters the table. New `GET /api/finance/tags/cloud?span=`.
  Also adds the missing tag icon to the sprite.
- **2.45.0**: **Finance on a wide screen.** The phone layout is unchanged; from about 760px of page width:
  Today is three columns (the numbers to decide with, where it has gone and the latest payments, then tag yesterday,
  coming up and check-ins). Spending is a table with a filter rail (categories with this pay period's totals, tags
  with counts, accounts), the open line in a pane beside it instead of a dialog ("Save and next"), and tick boxes to
  set a category or add a tag on several lines at once; keys ↓/↑ (j/k), x tick, c category, t tags, Enter save.
  The chat docks beside the page instead of covering it, and an answer about particular lines can show them
  ("Show these lines", and they are highlighted in the table): `chat_reply` takes optional line ids, and
  `GET /api/finance/tx?chat=<message id>` lists just those. Overview puts accounts (in a grid) and categories (two
  columns) beside what is left; Bills shows the month's calendar beside the upcoming list. Keys anywhere in Finance:
  / search, 1–9 and 0 the tabs, a the chat. A tab that finishes loading after another was opened no longer draws
  over it.
- **2.44.6**: Overview's "This pay period" list lays out again: Today's category rows had reused its style names, so
  the icons sat on top of the category names. Design mockup for Finance on a wide screen.
- **2.44.5**: "Tag yesterday?" leaves out pay-later instalments, saving, investing and fees (nothing to tag there).
  CI: the smoke suite's one-shot refusal check used Antigravity, which has run one-shots since 2.18.1, so it failed
  and left a shell behind that failed the next two checks; it now checks a plain shell.
- **2.44.4**: **Today is a quick check in the moment.** Three gauges: left today, this week (Monday to Sunday: a
  weekly budget set in Settings, or what is left to payday shared over the weeks) and until payday, each with a mark for
  where a usual day or week would be by now; when nothing is left to share out, today and the week show spending
  against a usual day and week instead. "Can I afford…" (quick amounts or any amount) shows the effect on today, the
  week and payday and changes nothing. Where it has gone today, this week or this pay period, each category against the
  usual for the same span. On a night out (after 18:00 once a night-out line shows up), tonight's total and pace by
  hour against a usual night, "left tonight" keeping back the usual taxi home, and "another round?". The day after, a
  "tag yesterday?" card tags that day's (or that night's) lines in one tap, with recent tags, or opens the chat about
  it. Moves between their own accounts fold into one line. Why a pay period went over, and the ways back, open from one
  line. New route `POST /api/finance/day/<date>/tag`; new setting `weekBudget`.
  **More shop logos.** The built-in list is much longer (more UK shops, food and drink, going out,
  travel, subscriptions, phone and broadband, energy and water, banks), and bank names that run words together or
  drop an apostrophe ("amazoncouk", "amznmktplace", "sainsbury's") are matched. Any line's dialog has a "Shop's
  website" field: give a shop's own site and every line from it shows its logo; clear it for no logo (also for a
  well-known shop). Settings → Shop logos → "Find logos for more shops" starts a new agent (`fin-logo`) that is given
  only shop names and has web search only; it can save only a host name for those shops, never a social media,
  review, map or short-link page, and never over a site you chose. Every logo fetch, listed or given, now goes only
  to public addresses: names resolving to private, loopback or link-local addresses are refused, and each redirect
  is checked the same way. The Spending tab's filters are tidier: the account and source menus sit side by side and
  the filter pills have room (and fade at the edge when there are more). Ledger schema 8 (a `merchant_sites` table),
  added in place. Fixes: an unchanged (304) answer now carries the version headers too, so the page no longer offers a
  reload to an older version it read from the browser cache; shop names drop a doubled name ("Corner Cafe Corner Cafe"), the "on" left from the bank's date, a card reader's name and a glued web address (the merchant key is
  unchanged); Finance agents get their rules in the prompt instead of being told to read a security file they cannot
  open; each agent in Settings says what it does instead of the to-check count.

## Release checklist

1. Bump `server/package.json` version; add the changelog entry here; add a migration if anything on disk changes.
2. Locally: `node scripts/ci-check.mjs`, `npm run lint` in `server/`, the smoke suite in a throwaway container, and
   `test/browser.mjs` against it (`CHANNEL=chrome` uses the installed Chrome).
3. `scripts/release.ps1 -Message "<version>: â€¦" -Push` (runs ci-check first; public tree only). GitHub CI then runs
   static checks, the smoke suite, the browser probe and the upgrade-from-stable test on the pushed commit.
4. Soak on the live box (`PORTHOLE_UPDATE_BRANCH=master porthole update`).
5. `scripts/promote.ps1` (or Actions â†’ Promote to stable): CI again on that exact commit, then stable moves, the
   commit is tagged `v<version>` and a GitHub release is published with these changelog entries. A version that is
   already tagged on another commit is refused.
