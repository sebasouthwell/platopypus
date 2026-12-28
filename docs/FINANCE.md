# Finance

An app (Apps → Finance) that keeps a person's money in one place on their own box. It only reads: no key it is given
can move money, trade or withdraw, and Plato never pays anything.

## Principles
- **Sources are the deployer's own.** Each one is optional and set up with that person's keys, kept encrypted with
  the box's Vault key and used only by the server (never in a shell's environment).
  Nothing depends on anyone's personal Claude connectors; a feature that needs a missing connection says so and
  points to where to connect it.
- **Isolated from the web.** The ledger (`/Finance/ledger.sqlite`, Node's built-in SQLite) is opened only by the
  server and read through fixed queries behind signed-in `/api/finance` routes. It is mode 0600, never under `web/`,
  and refused by every file route, zips and the app bridge, like uploaded statements in `/Finance/imports`.
- **Income is the pay cheque only.** Refunds, friends paying back and transfers are "money in" and never count
  towards income, spending, limits or forecasts.
- **Saving first.** The monthly saving objective is taken out before "left to spend".
- **Heavy once, light daily.** Each source does one resumable backfill, then only deltas.
- **Information, not advice.** Strategy features show rules of thumb, your own numbers and what-ifs.

## Phases
| Phase | What |
|---|---|
| 0 (2.37) | Statement import (CSV with saved column mapping, OFX, QIF), manual accounts, categories, merchant learning, rules, #tags, transfer pairing, pay-only income, payday rules, Overview and Spending |
| 1 (2.38) | Starling (personal token, signed V2 webhooks, Spaces), foreign-currency accounts with daily rates, limits and the saving objective as a limit with a forecast, bills predicted from repeat payments, "account will be short" warnings, Finance alerts |
| 2 (2.39) | Patterns (nights out, trips abroad and per-day spend, repeats, day × hour), Plans (budgets, savings goals, pay-later agreements, records), a Google Sheet source for bank-feed services, alerts for unusual spending, price rises, night-out pace and a daily summary |
| 3 (2.40) | Chat with plan cards, check-ins, agent categorising, email (order emails linked to card lines, bill notices, pay-later agreements) through the agent's mail connector; resumable agent jobs |
| 4 (2.41) | Apple Pay taps through Shortcuts (More → Shortcuts), taps folded into the bank's line when it arrives, the phone app's `finance` and `finance/tonight` surfaces for a lock-screen Live Activity |
| 5 (2.42) | Investments (Trading 212, Kraken, by hand), value over time, strategy checks and a what-if. Monzo and Coinbase added in 2.43. Not built: Plaid, Enable Banking and TrueLayer sources |

## Files
`/Finance/.platopypus/finance.json` (settings), `/Finance/.platopypus/agent/` (agent jobs' saved state, so a job
stopped by a usage limit resumes), `/Finance/ledger.sqlite`, `/Finance/imports/`, `/Finance/log.jsonl`.
Code: `server/lib/finance/` (store, parse, categorise, payday, index), `web/finance.js`, `bin/finance`.

## Starling setup
1. Developer Portal → Personal Access: link your account, create a token with `account:read`, `balance:read`,
   `transaction:read` and `space:read` only. Finance → Accounts → Connect Starling.
2. Same page → Personal Access V2 Webhooks → Create: payload URL `https://<your box>/hooks/finance/starling`, event
   "feed item". Paste the public key it shows into Finance → Accounts → Add webhook key.
Personal tokens allow 1000 calls a day; Finance uses at most 600.

## Google Sheet setup (bank-feed services)
1. Google Cloud: a project, the Google Sheets API on, a service account with a JSON key.
2. Share the sheet with the service account's address as Viewer.
3. Finance → Accounts → Connect a sheet: the sheet's link and the key. Map each tab to an account (or skip it).

## Monzo setup
1. developers.monzo.com → Clients → New OAuth client, **confidential**, redirect URL `https://<your box>/oauth/finance-monzo`.
2. Finance → Accounts → Connect Monzo: paste its ID and secret, sign in at Monzo (an email link), then approve in the Monzo app.
