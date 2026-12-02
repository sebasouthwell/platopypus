# The phone app API (contract v0.1, phase A: connecting)

The PlatOpypus iOS app talks to the box through `/api/app/v1/*` and one WebSocket, `/ws/app/v1`. Code:
`server/lib/devices.js`, routes in `server/server.js` (`appApi`, `appSocket`), the Allow page in `web/connect.*`.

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

Binary values are base64url without padding. Device keys are P-256, X9.63 uncompressed (65 bytes): `sigPub` (device
key) and optional `approvePub` (biometry-bound). Device signatures are ECDSA P-256 / SHA-256, raw `r‖s` (64 bytes).
`kxPub` is X25519 (32 bytes). The box has Ed25519 `boxSig` and X25519 `boxKx` (32 bytes each), made once in
`<state>/devices/box.key`. Fingerprint: the first 8 bytes of SHA-256(boxSig), upper-case hex, as `4F2A91C0-77D1E3A9`.
`dk` = b64url(SHA-256(sigPub‖kxPub)), raw bytes. PKCE is S256. Times are milliseconds. Signed replies are
`{"payload":"<json string>","sig":"<Ed25519 over the UTF-8 payload>"}`. Canonical inputs are RFC 8785 (JCS); integers
only, no fractions.

## Endpoints

| | |
|---|---|
| `GET /api/app/v1/hello` | `{app:"platopypus", api:1, name, version, signIn:{passkey,password,totp}, boxSig, boxKx, fingerprint}` |
| `GET /app/connect?state&challenge&dk&name&model` | The Allow page (browser). Allow → `plato://connected?code&state`; Cancel → `plato://connected?error=cancelled&state`. The code works once, for 60 s, with this challenge and dk only. |
| `POST /api/app/v1/pair/redeem` | `{code, verifier, sigPub, approvePub?, kxPub, name, model, os, appVersion}` → signed `{deviceId, scopes, approveRoot, box:{name, fingerprint, boxSig, boxKx}, ts}`. Scopes: read, act, act.confirm, and approve when approvePub is given. Root approval only if the user turned it on when allowing. |
| `POST /api/app/v1/challenge` | `{deviceId, purpose:"session"\|"fn", fn?}` → `{nonce, ts}`: 32 bytes, 60 s, once; an fn nonce is bound to that function. |
| `POST /api/app/v1/session` | `{deviceId, nonce, ts, sig}`, sig over `plato-session-v1|<deviceId>|<nonce>|<ts>` → `{token, expires}`. `ts` within ±120 s of the box clock. |
| `GET /api/app/v1/me` | The device and the box (token check). |
| `POST /api/app/v1/signout` | Drops this token. |
| `WS /ws/app/v1` | First frame `{"t":"auth","token"}` within 5 s, else closed (4401). Box: `{"t":"hello"}`, then `{"t":"hb"}` every 30 s. App: `{"t":"hb","fg":true}` every 60 s. Closed with 4001 when the device is removed. |

Signed calls (phase B, `POST /api/app/v1/fn/<id>`): `act.confirm` and `approve` add `{nonce, ts, sig}` with sig over
`plato-fn-v1|<deviceId>|<id>|<sha256 hex of canonical inputs>|<nonce>|<ts>` (approve: with the approvePub key).
`devices.verifyCall()` checks it.

## Testing

`node /opt/test/app-pair.mjs` in the test box plays the phone through the whole flow and checks the boundaries.
