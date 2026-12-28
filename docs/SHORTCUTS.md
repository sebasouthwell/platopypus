# Shortcuts

iPhone Shortcuts for anything on the box (More → Shortcuts). Code: `server/lib/kit/shortcuts.js`, `web/shortcuts.js`.

## Actions
An app registers what a Shortcut may call, once:

```js
import * as Shortcuts from '../kit/shortcuts.js';
Shortcuts.register('myapp', { id: 'thing', title: 'Do the thing', description: '…', method: 'POST', level: 'act',
    inputs: [{ name: 'text', title: 'Text', from: 'Ask for Input (Text)' }], output: 'text',
    available: async () => true, run: async (input, { token }) => ({ text: 'Done.', data: { … } }) });
```

Only actions safe behind a token belong here: reads, and small changes a person could make in a tap. Nothing that
needs root, an approval or a passkey.

## Tokens
Each Shortcut gets its own token (`sc_…`), shown once, kept as a SHA-256 hash in `state/shortcuts.json` (0600). It can
call only that Shortcut's actions, at `POST|GET /hooks/shortcut/<app>.<action>` with `Authorization: Bearer sc_…`
(JSON body for POST, the query for GET; plain text back, or JSON with `Accept: application/json`). 30 calls a minute
per token; refusals are audited. A new token replaces the old; deleting the Shortcut stops its token.

## Recipes
Apple installs a Shortcut file only if a Mac signed it, so the page writes out the steps: the trigger (Apple Pay,
a button / Siri / the Action button, a time, arriving, leaving), each action as **Get Contents of URL** with its
method, header and fields, and an ending (show, speak, notify). The steps are always rendered from the actions' own
templates.

## Designer
"Describe a Shortcut" starts a one-shot agent (agent user, scratch folder, session `shortcuts`) with three tools:
`list_actions`, `list_triggers`, `propose_shortcut`. It can only pick registered actions; you check the proposal and
create it. If nothing fits, it says what is missing.
