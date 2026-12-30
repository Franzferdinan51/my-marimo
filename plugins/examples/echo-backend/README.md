# Echo Backend (example plugin)

The reference example for My Marimo backend plugins (see `PLUGINS.md` at the
repo root). It implements just the text-turn subset of the backend plugin
interface and talks to a tiny echo server that replies to every message by
echoing it back. Useless as an assistant — perfect for proving the plugin
path works and for copying when you write a real backend.

## Files

- `plugin.json` — the manifest the loader reads (`marimoApi: 1`).
- `index.mjs` — the plugin itself: capabilities (text turns only), URL
  resolution, and turn_based session-init payloads.
- `echo-server.mjs` — the echo upstream. Exports `createEchoServer()` for
  tests and runs standalone.

## Try it

1. Start the echo server:

   ```bash
   node plugins/examples/echo-backend/echo-server.mjs
   # [echo-backend] listening on ws://127.0.0.1:19097
   ```

2. Install the plugin: copy this folder into your data directory as
   `data/plugins/echo-backend/` (the folder name must match the manifest id).

3. Restart My Marimo, open **Settings → Runtime**, and pick **Echo Backend
   (example)** in the Backend Plugin picker.

4. Send a typed chat message — Marimo replies with your own words. Live voice
   sessions will refuse video (the plugin declares `visionDuplex: false`),
   which is the capability gating working as designed.

## Settings

Under `settings.plugins.echo-backend` in `data/settings.json`:

| Key   | Meaning                              | Default              |
| ----- | ------------------------------------ | -------------------- |
| `url` | WebSocket URL of the echo server     | `ws://127.0.0.1:19097` |

The automated smoke test in `server/src/plugins.test.ts` loads this plugin
through the external loader and runs a real text turn through the bridge
against an ephemeral echo server.
