# The phone app API (contract v0.5: connecting, functions, surfaces, stream)

The PlatOpypus iOS app talks to the box through `/api/app/v1/*` and one WebSocket, `/ws/app/v1`. Code:
`server/lib/devices.js`, `server/lib/functions.js`, `server/lib/surfaces.js`, routes in `server/server.js` (`appApi`, `appSocket`), the Allow page
in `web/connect.*`.

## Rules

- `/api/app/v1/*` and `/ws/app/v1` take **device tokens only** (`Authorization: Plato <token>`, or the socket's first
  frame). A request carrying the session cookie is refused (400). Every other route refuses a device token (401).
- Tokens last 10 minutes and live in memory: after a box restart or update the app gets 401 and signs in again
  (challenge, then session).
- `hello`, `pair/redeem`, `challenge` and `session` need no token. nginx throttles them like `/api/login`, and failures
  count towards the sign-in lockout (5 from one address: 15 minutes).
- Connecting a device needs a browser sign-in verified in the last 10 minutes (`stepUpAt` on the session): passkey or
  password, plus the two-step code when it is on.
- Every step is in the audit log (`credential`: device-allowed, device-paired, device-session, device-refused,
  device-revoked); connecting sends a sign-in alert.
- Removing a device (More, Security, Signed-in devices) deletes it, drops its tokens and nonces, and closes its sockets.
- `plato reset-auth` forgets all devices and keeps `box.key`; `plato reset-auth --rotate-box-key` also makes new box keys.

## Encodings

Binary values are base64url without padding. Device keys are P-256, X9.63 uncompressed (65 bytes), three Secure Enclave
keys: `sigPub` (no flags: sessions only), `confirmPub` (user presence: act.confirm) and optional `approvePub` (biometry:
approvals). Device signatures are ECDSA P-256 / SHA-256, raw `r‖s` (64 bytes).
`kxPub` is X25519 (32 bytes). The box has Ed25519 `boxSig` and X25519 `boxKx` (32 bytes each), made once in
`<state>/devices/box.key`. Fingerprint: the first 8 bytes of SHA-256(boxSig), upper-case hex, as `4F2A91C0-77D1E3A9`.
`dk` = b64url(SHA-256(sigPub‖kxPub)), raw bytes. PKCE is S256. Times are milliseconds. Signed replies are
`{"payload":"<json string>","sig":"<Ed25519 over the UTF-8 payload>"}`. Canonical inputs are RFC 8785 (JCS); integers
only, no fractions.

## Endpoints

| | |
|---|---|
| `GET /api/app/v1/hello` | `{app:"platopypus", api:1, name, version, signIn:{passkey,password,totp}, boxSig, boxKx, fingerprint}` |
| `GET /app/connect?state&challenge&dk&name&model` | The Allow page (browser), showing the box key and the phone key (the first 8 bytes of dk, `XXXXXXXX-XXXXXXXX`) to compare with the app. Allow → `plato://connected?code&state`; Cancel → `plato://connected?error=cancelled&state`. The code works once, for 60 s, with this challenge and dk only. |
| `POST /api/app/v1/pair/redeem` | `{code, verifier, sigPub, confirmPub, approvePub?, kxPub, name, model, os, appVersion}` → signed `{deviceId, scopes, approveRoot, box:{name, fingerprint, boxSig, boxKx}, ts}`. Scopes: read, act, act.confirm, and approve when approvePub is given. Root approval only if the user turned it on when allowing. |
| `POST /api/app/v1/challenge` | `{deviceId, purpose:"session"\|"fn", fn?, inputs?}` → `{nonce, ts, key?}`: 32 bytes, 60 s, once. An fn nonce is bound to the function and sha256hex(JCS(inputs)); `key` says which key signs the call: `none`, `confirm` or `approve`. |
| `GET /api/app/v1/job/<id>?wait=25` | A long-running call's `{id, state, text?, result?}`, now or as soon as it changes (at most 25 s). |
| `POST /api/app/v1/session` | `{deviceId, nonce, ts, sig}`, sig over `plato-session-v1|<deviceId>|<nonce>|<ts>` → `{token, expires}`. `ts` within ±120 s of the box clock. |
| `GET /api/app/v1/me` | The device and the box (token check). |
| `POST /api/app/v1/signout` | Drops this token. |
| `WS /ws/app/v1` | First frame `{"t":"auth","token"}` within 5 s, else closed (4401). Box: `{"t":"hello"}`, then `{"t":"hb"}` every 30 s. App: `{"t":"hb","fg":true}` every 60 s. Closed with 4001 when the device is removed. |

## Errors

Every error on `/api/app/v1` is `{ok:false, error:{code, message, field?, retry?}}`: 400 `bad_input` (+field) or
`code_invalid`; 401 `token` (sign in again, retry once) or `device_unknown` (connect again); 403 `scope`,
`approve_root_off`, `sig`, `nonce` (new nonce, retry once); 404 `fn_unknown` (refetch functions) or `surface_unknown`;
409 `state`/`busy`; 429 `rate` (+Retry-After); 502 `failed` (message = the last error line).

## Functions

`GET /api/app/v1/functions` → `{hash, functions:[{id, title, subtitle?, icon, source, scope, confirm?, destructive?,
inputs, result, longRunning?, root?}]}`, only what this device's scopes allow (root functions only with approveRoot).
Inputs: `{name, label, type: string|integer|boolean|enum|text|secret, required, default?, options?:[{value,label}],
dynamic?, min?, max?, maxLength?, pattern?}`. `challenge: false` marks a function whose key can only be `none`
(the app may skip the challenge); without it, challenge first. `GET /api/app/v1/options/<dynamic>` → `{options, ttl}`.

`POST /api/app/v1/fn/<id>` `{inputs}`; when the challenge says `confirm` or `approve`, add `{nonce, ts, sig}`, nonce
from `challenge` with `purpose:"fn", fn:<id>, inputs`, sig over
`plato-fn-v1|<deviceId>|<id>|<sha256 hex of JCS(inputs)>|<nonce>|<ts>` with confirmPub or approvePub (a deny or decline
takes the confirm key). The box checks every input against the descriptor:
unknown names, types, choices, ranges, and dynamic values against what the list says now. Result:
`{ok:true, toast?, surface?, open?, data?}`; a long-running one answers `{ok:true, job:{id,title}}` at once and reports
on the socket (`event` kind `job`). Every call that changes something is in the audit log.

**Rule: nothing the app does runs as root without approve + root** (the approval key, on a device allowed to approve
root). A call aimed at something that runs as root escalates: the challenge then answers `approve`.

Built-ins: `box.status`, `box.keepAlive` (hours 1–24), `box.keepAliveClear`, `box.powerOff` (act.confirm),
`svc.start|stop|restart` (stop, and any live service, need act.confirm; starting or restarting a server that runs as
root needs approve + root), `svc.logs` (→ surface `logs/<name>`), `shell.new` (act.confirm; always the agent user, plain
shells too; → open `shell/<name>`; an agent when memory is low answers 409 `low_memory` with field `force`: send
`force: true` to start anyway), `shell.send` (act.confirm to an agent-user shell, approve + root to a root shell),
`tunnel.open` (act.confirm; approve + root when root holds the port; never PlatOpypus's own port), `tunnel.close`, `elevate.decide` (approve, root; deny takes
the confirm key), `handoff.approve` (approve; decline takes the confirm key). Projects: `live.<project>.<service>.start|stop|restart|logs|action.<n>|group.<g>.<n>` from
PORTHOLE.md (act, or act.confirm when the action confirms, restarts or stops first; approve when the service runs as
root; a group action's `item` comes from the dynamic list `live.<project>.<service>.group.<g>`, `__all` where allowed).
`.platorun` servers: `run.<name>.start|stop` (act.confirm, the confirm text names the command; approve + root when it
runs as root). PORTHOLE.md input patterns must be safe: at most 200 characters, no backreferences or lookbehind, no
repeated group that repeats inside (`live check` reports others).

## Surfaces, manifest and stream

`GET /api/app/v1/surface/<name>` for `home`, `approvals`, `live/<project>`, `logs/<service>`:
`{surface, version, title, back?, data?, body:[Node]}`. `version` = the first 12 hex of SHA-256(JCS(document without
version)), sent as the ETag; `If-None-Match` gives 304. Every node has an id unique in its surface; nodes whose function
the device cannot call are left out. `GET /api/app/v1/manifest` → `{box, seq, functions, surfaces:{name: version}, tabs:[{surface, title, icon}]}`. No floats
anywhere: chart points are integers, progress is an integer percent or null.

On `/ws/app/v1`, box frames carry `seq` (per process): `hello` (always with the manifest), `patch` (`from` and `to`
are versions; RFC 6902 ops into the document at `from`), `surface` (the whole document when smaller), `functions` (new
hash), `event` (`job`, `toast`, `log`), `hb`. The box follows the surfaces this device fetched (the last 12) and sends
something only when one really changed.

**Updates are change-driven, never polled** (2.30.3). A surface is rebuilt only when something it shows changed: a
request that changed something (from the app, the web page or an agent's CLI), a long-running call finishing, agents
starting or stopping work, or a once-a-minute check of a cheap signature (servers alive, tmux sessions, approvals
waiting, keep-alive) for what nobody announces. One snapshot of the box is shared by every surface and device built in
the same moment. A connected phone costs nothing while nothing changes. Surfaces hold no relative times ("3 min ago"):
times are clock times, so versions change only with content.

Logs: `{"t":"sub","logs":["svc.<slug>"]}` (at most 10) and `unsub`. The box checks the file size every 2 s and sends
only new lines as `event` kind `log` (at most 200 per frame); the log node's `initial` holds the last lines at build
time, read from the end of the file.

The app should GET a surface on first open, on pull to refresh, or when a patch does not apply (at most one in flight
per surface, one stale refetch per surface per 10 s); the manifest on a seq gap; functions when the hash changes;
options when a picker opens (honour ttl); reconnect with backoff 1 s … 60 s.

Owner activity: `{"t":"hb","fg":true}` and any call mark the owner as present. The box answers "do not power off" for
15 minutes after that; idle within 30 minutes of it, it first sends a toast (with `box.keepAlive`) and waits 5 more
minutes before saying yes.

## Terminals

`shell.attach {shell}` (act.confirm; approve + root for a root shell, like `shell.send`) returns
`{open:"shell/<name>", data:{ticket, expires, socket:"/ws/app/v1/shell/<name>"}}`. The ticket works once, for 30 s, for
this device and shell. On the socket, the first frame is `{"t":"auth","token","ticket","cols","rows"}` (within 5 s), then
`{"type":"ready"}`; after that it is the web terminal's protocol: binary output, input as binary or
`{"type":"input","data"}`, `{"type":"resize","cols","rows"}`, `{"type":"ping"}` → pong, `{"type":"exit","code"}`.
Closed with 4401 (bad token or ticket) or 4001 (device removed).

## Push

`POST /api/app/v1/push/register {apnsToken, env: sandbox|production, mode: "direct"}`, `push/unregister`, and
`push/test` (sends a test notification; always returns the sealed payload). A notification is the JCS of
`{title, body, thread?, category?, actions?:[{fn,title,inputs?}], open?, source}` padded with spaces to 256-byte buckets,
sealed with ChaCha20-Poly1305 under HKDF-SHA256(X25519(B_kx, D_kx), salt SHA-256(transcript), "plato push v1"), associated
data `deviceId|id|ts`, and signed by the box key over `id|ts|sha256hex(ct)`: `p = {v:1, id, ts, ct, sig}`. Apple sees
"New notification" only (mutable-content: the app's extension decrypts). Sent for each alert kind that is on: root
requests (Deny/Allow actions), hand-offs (Decline/Approve), the auto-stop warning (Keep on 1 h). APNs key in the Vault,
general scope: `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC` (the app's bundle id).

## Tasks

`task.run {prompt, want: url|text|file|any, agent?, minutes? (5–180, default 30), keep?: 1h|24h|72h, force?}` starts an
agent in a throwaway folder (agent user) and answers `{job, open:"task/<id>", data:{id}}`; the job ends with the task,
its result `{kind:"task", id, status, outputs, primary}` (so `job/<id>?wait=25` gives the final answer). The agent
reports only through `task output --url|--text|--code|--file [--label]`, `task ask "…"` and `task done` (refused while
the goal is missing); a URL must answer 200 over https within 10 s and be the task's own link or on the owner's domain.
An idle agent without its goal is nudged 3 times, then the task is stuck; so is one past its budget. Status: working |
asking | stuck | done | stopped. `GET /api/app/v1/task/<id>` (with `files[]`: url `/api/app/v1/file/<task>.<id>`, for
this device, 24 h), surface `task/<id>`, `task.reply {id, text}` (act.confirm), `task.extend {id, minutes}`,
`task.stop {id}`, `task.delete {id}` (act.confirm). Asking, stuck and done send notifications (alert kind `task`). The
web page uses `/api/tasks` (same engine).

## Agent chat

`GET /api/app/v1/chat/<shell>?before=<cursor>` → `{shell, agent, runAs, source: claude|codex|screen, state:
working|waiting|idle, prompt?, items, cursor}`, read from the agent's own session log (Claude Code's transcript, Codex's
rollout log; other agents: the screen as one `terminal` item), incrementally by file size. Items: `user`, `assistant`
(markdown), `tool` `{name, summary, status: ok|error|running, added?, removed?, detail?}`, `prompt` `{text, options:[{key,
label}]}` (a permission or choice on screen), `status`, `terminal`. `GET …/chat/<shell>/tool/<id>` gives a tool call's
detail and result. Fetching a chat follows it: the socket gets `{t:"event", kind:"chat", shell, items}` with new items
and prompt changes (checked every 2 s, while followed). Surface `chat/<shell>`. `chat.send {shell, text}` and
`chat.key {shell, key: 1–9|esc|ctrl-c|enter}`: act.confirm for an agent-user shell, approve + root for a root one.
Home's shell rows carry each agent's status line and open `chat/<shell>`. When an agent starts waiting on the owner, the
alert kind `agent` notifies ("Claude in parle needs you", deep link `shell/<name>`). `shell.new` takes `firstPrompt`.

## The web bridge

`/api/app/v1/web/<path>` runs the web app's own API (`/api/...`) with the device token, so every screen behaves as on the
website. Default deny: only the rows in `server/lib/appweb.js` pass, each with a scope checked before the handler runs:
read and act need no signature; confirm and approve need headers `X-Plato-Nonce`, `X-Plato-Ts`, `X-Plato-Sig` from
`challenge {purpose:"web", fn:"web:<METHOD>:<path>", inputs: <JSON body, or the query for a GET>}`, which answers the
key (none, confirm, approve). Secrets (shell credentials, values) need `vault.reveal`. Never bridged: sign-in, setup,
passkeys, password, two-step codes, sessions, /app/connect, OAuth starts, `/api/agent/*`. Files: the state folder, /etc,
keys and agent logins are refused at any scope; reads outside Projects, Research, Lab, Cases, Jobs and the agent user's
scratch need confirm. `POST /api/shells` needs approve + root when the shell would run as root (the web's default for a
plain shell). Rows so far: shells, terminal extras, the new-shell sheet, file listing/read/download/mkdir/upload, home,
quick actions, one-shots, services, credentials (names), root requests waiting. Responses pass through, with
X-Plato-Version.

The box name the app shows is set in More, Security (else `PLATO_BOX_NAME`, else the host name); it is display only.

## Testing

`node /opt/test/app-pair.mjs` in the test box plays the phone: pairing, sign-in, the boundaries, functions, signed calls,
surfaces, the stream. `node test/connect-browser.mjs` on the dev machine runs the Allow page's passkey re-check in
headless Chrome with a virtual authenticator.
