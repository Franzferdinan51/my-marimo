<p align="center">
  <img src="./marimo-logo.png" alt="My Marimo logo" width="160" />
</p>

# My Marimo (MiniCPM-o 5.5 Edition) v0.5

> **Note:** This project is under active development and evolving rapidly. Building in public — expect lots of bugs right now while I build things out.

A calm, local-first **omni assistant** built for **OpenBMB `MiniCPM-o 5.5`** — able to **listen, see, and speak in real time** (with natural interruption, camera/screen vision, and live captions) while keeping all memory in plain Markdown files you own. Runs from a single URL across desktop browsers, installed PWAs, and phones on your local network.

- **Zero Python required:** Native Node/TS Express 5 + `ws` bridge replaces external Python gateway/worker scripts.
- **Plain Markdown memory:** `data/SOUL.md`, `data/MEMORY.md`, `data/VOICE.md`, `data/REMINDERS.md`, `data/notes/YYYY-MM-DD.md`, and persistent `data/chats/*.json`.
- **Original adaptive pond UI:** Light Moss and Dark Moss themes centered around the living Marimo moss-ball presence across wide desktop, narrow corner windows, and mobile portrait.
- **Opt-in phone / LAN access:** Private local root CA + HTTPS listener with single-use 6-digit PIN pairing and revocable device tokens. LAN HTTPS works over local IPs and, when the host is on Tailscale with HTTPS enabled, serves a real Let's Encrypt certificate for the MagicDNS hostname (`https://<machine>.<tailnet>.ts.net:9530/`) via SNI — trusted automatically with no warning or profile — while local IPs use the local CA leaf. When Tailscale is installed and HTTPS :443 is unused, the server also auto-configures a Tailscale Serve HTTPS handler so `https://<machine>.<tailnet>.ts.net/` (no port) proxies to the same authenticated LAN listener; direct `:9530` keeps working, and an existing :443 handler is never overwritten. iPhone Home Screen app users on a LAN IP install the downloadable trust profile once (`/api/lan/ca.mobileconfig`). Loopback (`127.0.0.1:3456`) remains the default.
- **Voice & language controls:** Reply language selector (`English` default, `Chinese`, or `Auto-match`), TTS toggle, output volume slider, start-calls-muted toggle, and a reference voice picker in **Settings → Voice & Camera** with 14 built-in presets (English and Mandarin) plus optional custom `.wav` uploads and a **Play voice sample** preview.
- **More settings:** **Settings → Memory & Reminders** exposes reflection detail (concise/detailed), reminder sound choice (chime, bell, soft ping, none), volume, preview, and reminder check interval; **Settings → Connection** exposes the managed runtime context size; **Settings → Voice & Camera** exposes the default front/rear camera; **Settings → Workspace** exposes the agent step budget per run (1–24, default 8; applies to agent runs and typed chat with tools); **Settings → Appearance** exposes theme, accent color (Moss, Amber, Ocean, Rose), compact/default/large text size, reduce motion, compact chat bubbles, and live-captions default. The Settings header shows the app version and served bundle hash.
- **Workspace agent tools:** Setting a workspace folder enables confined file tools (`list_dir`, `read_file`, `search_files`, `write_file`, `edit_file`, `move_file`, `delete_file`) plus an optional approval-gated `run_command` shell tool (off by default; host-only) so the agent can run tests, builds, git, and scripts inside that folder. The agent can work on its own source tree when the workspace points at this repository; commands require confirmation unless unattended mode is enabled.
- **Computer use + unattended + self-restart:** Opt-in host-only settings add `computer_use` (multi-monitor screenshot, list windows with bounds/focus, launch apps/URLs, validated move/click/scroll, Unicode typing with clipboard restore, SendKeys), an **Unattended mode** switch that skips approval prompts for agent runs and scheduled automations, and a `restart_app` tool that schedules the server to restart itself (the current run is interrupted, server returns in a few seconds). Optional MCP servers such as TryCUA's free local `cua-driver mcp` add accessibility-tree/SOM desktop tools without any paid cloud service. The assistant can change its own voice with `list_voices` and `set_voice` (or reset to default), applied on the next voice call.
- **Gated live tool calling + MCP:** Function calling (`fc_mode`) stays off by default for smooth real-time speech on consumer GPUs, and can be toggled on for high-VRAM setups or API backends (with `Allow` / `Always allow` / `Deny` confirmation cards).

## Requirements

- **Node.js** `^20.19.0` or `>=22.12.0` (Vite 8 range).
- **A `MiniCPM-o 5.5` backend**, any of:
  1. An existing realtime WebSocket gateway (`ws://127.0.0.1:8066/v1/realtime` or hosted API such as ModelBest).
  2. An already-running `llama-omni-server` (`http://127.0.0.1:19095`).
  3. **Managed local runtime:** `llama-omni-server` (`npm run fetch:omni`) plus the 10-file `openbmb/MiniCPM-o-5_5-gguf` pack (**~23.3 GB disk**, **32 GB+ RAM** or **24 GB+ VRAM / unified memory** recommended; runs on 12 GB NVIDIA GPUs with `-ncmoe 35` MoE CPU offloading).
- **OpenSSL** (only needed if you enable optional LAN HTTPS mode for phone access).

---

## Quick Start

### 1. Install and Run

```bash
npm install
npm run dev
```

- Web UI (dev): `http://127.0.0.1:5173`
- Backend API & WebSocket bridge (`/ws/omni`): `http://127.0.0.1:3456`

Production single-origin run (serves `web/dist/`, `/api/*`, and `/ws/omni` on one port):

```bash
npm run build
npm start
```

Open `http://127.0.0.1:3456`. You can install it as a standalone PWA window in Chrome, Edge, or Brave.

### 2. Connect MiniCPM-o 5.5

On first load, the 3-step setup wizard checks your hardware and lets you pick:

1. **Realtime Gateway / API:** Point at `ws://127.0.0.1:8066/v1/realtime` (or a hosted `wss://.../v1/realtime` endpoint with optional API key stored server-side).
2. **External `llama-omni-server`:** Point directly at `http://127.0.0.1:19095` — My Marimo's Node WebSocket bridge speaks `/backend` natively.
3. **Managed Local Runtime:** Build/install `llama-omni-server` (`npm run fetch:omni`), download the 10-file `openbmb/MiniCPM-o-5_5-gguf` pack from HuggingFace or ModelScope under **Settings → Backend & Models** (resumable atomic `.part` downloads), and click **Start**. By default, managed mode binds `127.0.0.1:19096` so it does not collide with an existing `:19095` server.

### Optional: Build `llama-omni-server`

```bash
npm run fetch:omni
```

Checks existing installs (`MARIMO_LLAMA_OMNI_BIN`, `data/bin/`, `~/llama.cpp-omni/build/bin/`, `PATH`) first; otherwise clones and builds `tc-mb/llama.cpp-omni` (`-DGGML_CUDA=ON` automatically when `nvcc` is present, Metal on macOS) into `data/bin/llama-omni-server`.

---

## Phone / LAN Access (HTTPS + Pairing)

Mobile browsers block microphone and camera access on plain HTTP. To use My Marimo from your phone on the same Wi-Fi network:

1. Open **Settings → Phone / LAN** on the host computer.
2. Enable **LAN HTTPS access** (default port `9530`, so it coexists cleanly with other local demos).
3. Click **Start pairing** to generate a single-use 6-digit PIN (valid 5 minutes).
4. Open `https://<host-lan-ip>:9530/` on your phone, accept the local self-signed certificate warning once, and enter the PIN.
5. Paired devices receive an `HttpOnly; Secure; SameSite=Lax` token cookie (SHA-256 hashed in `data/lan-devices.json`) and can be revoked anytime from Settings. Admin routes (runtime controls, LAN toggle, raw MCP config editing, raw API key updates) remain loopback-only; paired devices can still toggle and refresh existing MCP servers.

---

## Microphone & Permissions (Windows / Chrome)

Open **Settings → Permissions** to see each browser permission state (microphone, camera, notifications), request access, and run **Allow & test microphone** without starting a call. The test uses the same capture engine as Talk and shows a live input-level bar plus the exact device label or error. **Settings → Voice & Camera → Microphone** picks a specific input device (with a Refresh button) or the system default.

If Windows or Chrome blocks access: enable **Settings → Privacy & security → Microphone/Camera → Let apps access…** and **Let desktop apps access…** in Windows; in Chrome use the site controls icon left of the address bar → Site settings → Allow (the installed app has no address bar, so open `http://127.0.0.1:3456` in Chrome once, or use its three-dot menu → Site settings). Then return to **Settings → Permissions** and retest.

---

## Built-in Tools & Skills

All tools and skills are gated behind **`omniFcEnabled`** (off by default under **Settings → Audio & Video** so live speech stays smooth on consumer GPUs) for live voice/video calls and typed chat. When enabled, Marimo exposes the built-in local tools below alongside any connected MCP servers; the **Agent** drawer always provides tools to agent runs. Tools that change user-visible state or reach the network (`create_skill`, `schedule_automation`, `web_search`, `web_fetch`, and workspace mutations) ask for confirmation; `web_search` and `web_fetch` run after approval. Seven extra **workspace (Space)** tools are added only when a workspace folder is configured under **Settings → Workspace**:

| Tool | What it does |
|---|---|
| `jot_note` | Appends a timestamped entry to `notes/YYYY-MM-DD.md`, saves a pinned fact to `MEMORY.md`, or saves a style preference to `VOICE.md`. |
| `read_notes` | Reads `today`, a specific `YYYY-MM-DD` daily note, `MEMORY.md`, `VOICE.md`, or `REMINDERS.md`. |
| `list_notes` | Lists core Markdown files and recent daily notes (`notes/YYYY-MM-DD.md`, newest first). |
| `search_notes` | Ranked keyword search across Markdown memory files, saved chat threads, skills, and past agent runs. |
| `add_reminder` | Appends a `- [ ]` task to `REMINDERS.md`, optionally with `@YYYY-MM-DD HH:MM` for timed alerts. |
| `complete_reminder` | Marks a uniquely matched reminder done (`- [x]`) or not done (`- [ ]`); asks instead of guessing on ambiguous matches. |
| `snooze_reminder` | Pushes a uniquely matched active reminder forward by a number of minutes (default 15); asks instead of guessing on ambiguous matches. |
| `remove_reminder` | Removes a matched reminder line from `REMINDERS.md`. |
| `remove_memory` | Removes a matched pinned fact from `MEMORY.md` or style cue from `VOICE.md`. |
| `take_photo` | Saves a snapshot from the active live camera or screen share to `data/photos/` (requesting a fresh high-res frame when available, falling back to the last streamed frame) and optionally logs it in today's daily note. |
| `load_skill` | Loads the full `SKILL.md` instructions for a skill in `data/skills/`. |
| `create_skill` | Creates or updates a Markdown skill in `data/skills/<slug>/SKILL.md` (name, description, body). |
| `schedule_automation` | Schedules a recurring or one-time autonomous agent task (`interval`, `daily`, or `once`). |
| `list_automations` | Lists scheduled automations with their schedule, enabled state, next run, and last status. |
| `delegate_task` | Agent runs only: hands a bounded side inquiry to an isolated subagent and returns its summary. |
| `web_search` | Searches the public web (DuckDuckGo Lite) and returns titles, URLs, and snippets. |
| `web_fetch` | Fetches a public http(s) URL and returns clean readable text; every redirect hop is re-vetted, DNS answers are pinned to the vetted public IP, and loopback, private, link-local, CGNAT, ULA, multicast, NAT64, 6to4, Teredo, and IPv4-mapped ranges are refused. |
| `list_dir` | Workspace only: lists a folder inside the configured workspace (folders, files, links; capped at 200 entries). |
| `read_file` | Workspace only: reads a UTF-8 text file with line numbers; `from`/`lines` window large files (max 400 lines / ~12K chars per call) and binary or oversized files are refused. |
| `search_files` | Workspace only: searches file names and text inside the workspace and returns up to 60 `path:line: text` matches. |
| `write_file` | Workspace only: creates a new file, or replaces an existing one after confirmation; records an undo checkpoint. |
| `edit_file` | Workspace only: replaces one exact, unique snippet (diff-style targeted edit), always after confirmation; records an undo checkpoint. |
| `move_file` | Workspace only: moves or renames one file; overwriting an existing destination asks for confirmation; records an undo checkpoint. |
| `delete_file` | Workspace only: deletes one file after confirmation, saving an undo checkpoint first. |

- **Workspace confinement and undo:** Workspace paths resolve symlinks before checking containment, so `../` traversal, absolute outside paths, symlinks to outside targets, and dangling symlinks are refused. An `AGENTS.md` in the workspace root is read through the same confinement and injected into agent, typed-chat, and live tool-calling prompts (capped at 8,000 characters; 1,200 in compact live calls). Every mutation (create, overwrite, edit, move, delete) saves a pre-change checkpoint under `data/workspace-checkpoints/` (private 0700/0600 storage, newest 200 kept); edits, overwrites and undo preserve the file's existing permissions. The Agent drawer's tool result shows an **Undo file change** button (`POST /api/checkpoints/:id/undo`), with a conflict guard and an explicit **Force undo** if the file was edited manually afterward, and the button disappears once undone. Because these tools confirm per call, "Always allow" is refused for workspace file changes — use **Session** or **Once**; Session approval for workspace file changes lasts only for the current run. The workspace folder setting is host-only and is not returned to paired LAN devices. The workspace folder must be absolute (or start with `~/`); the filesystem root is refused.

- **External MCP tools:** Stdio and Streamable HTTP servers configured in `data/mcp.json` (template in `data/mcp.example.json`) expose their enabled tools alongside the built-ins (listed first so external integrations are not overshadowed). Enabled plugins can also contribute MCP servers, which are merged into the same manager. Per-server `requireConfirm` and `toolConfirmOverrides` prompt with `Allow` / `Always allow` / `Deny` cards during live voice/video calls; typed `turn_based` chat skips tools that still require confirmation. Untrusted plugin MCP servers default to requiring confirmation.
- **On-demand skills:** Skills are Markdown workflows (`data/skills/<name>/SKILL.md` with `name` and `description` frontmatter). Only each skill's name and description are added to the prompt; full instructions load when Marimo calls `load_skill`. Skills can declare OpenClaw-style eligibility gates in frontmatter (`metadata.openclaw.requires` — `env`, `bins`, `anyBins`, `config`, plus `os`, `always`, `primaryEnv`, `envVars`); skills whose requirements are not met on this machine are marked unavailable, hidden from the prompt, and refused by `load_skill` with the missing items listed. Starter templates (`daily-review`, `meeting-notes`) live in `skills.example/` — copy any folder into `data/skills/` to activate it. Personal skills stay private in gitignored `data/skills/`. Enabled plugins also contribute read-only skills namespaced `plugin:skill`.

## Omni Agent

Open the **Agent** button (robot icon in the top bar) for four workspaces:

- **Runs** — Give the agent a goal; it works through tools step by step on MiniCPM-o (up to 8 model steps), persisting a transcript under `data/agent/runs/<id>.json`. Every tool call and result is shown in the run timeline, and successful workspace file mutations offer **Undo file change** from their checkpoint. Confirmation-gated tools pause the run (`Needs approval`) until you choose **Allow once**, **Session** (this server session), **Always** (persisted for future runs), or **Deny**; approvals and cancels are serialized per run so a guarded tool never runs twice. Always-allowed tools can be reviewed and revoked in the Plugins tab. Runs can be cancelled while a tool is running or while awaiting approval; interrupted runs are marked failed on server restart.
- **Skills** — Create, edit, and archive Markdown skills from the UI. Editing targets the skill's folder name, so hand-authored skills are updated and archived in place; archiving moves a skill to `data/skills/.archive/` instead of deleting it. The agent can also author skills with `create_skill`. Plugin-provided skills (`plugin:skill`) are read-only and shown with a badge.
- **Automations** — Schedule agent goals as `interval` (minutes), `daily` (local HH:MM), `once` (ISO date-time), or `cron` (five-field `minute hour day-of-month month day-of-week`, evaluated in server local time; supports `*`, lists, ranges, and steps, and uses standard cron OR semantics when both day fields are restricted). The server checks due automations every 30 seconds while running, records `lastStatus` / `lastResult` / `lastError`, and advances `nextRunAt`. One-time jobs disable themselves after firing. Automations cannot grant tool approvals, so a confirmation-gated tool stops the run with an error. Runs still queued or running after 180 seconds are cancelled and recorded as errors, and runs interrupted by a server restart are marked as errors on boot instead of remaining stuck in `running`.
- **Plugins** — Install portable Hermes-style agent plugins and browse two marketplaces:
  - **Installed plugins** live under `data/plugins/<name>/` and follow the Portable Agent Plugins layout: a `plugin.json` manifest (schema `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`), optional `mcp.json` MCP server declarations (`mcp.schema.json`), and `skills/<name>/SKILL.md` files. Installed plugins are **disabled by default**; enabling one loads its read-only skills and starts its MCP servers. Removing a plugin archives it under `data/plugins/.archive/` instead of deleting it.
  - **Hermes plugin catalog** — Search the same public catalog Hermes uses (`https://hermes-agent.nousresearch.com/docs/api/plugin-catalog.json`); entries are pinned to a 40-hex commit SHA and catalog `removed` entries are refused. The catalog is cached in `data/plugin-catalog-cache.json` (falls back to stale cache if offline). Installs copy the pinned repository archive into `data/plugins/` and never execute plugin code in-process.
  - **ClawHub skill marketplace** — Search OpenClaw's ClawHub (`https://clawhub.ai`), download a skill archive (or follow a GitHub commit handoff), validate its contents, and install it into `data/skills/<slug>/` as a normal local skill. Symlinks, oversized packages, suspicious skills, and invalid frontmatter are rejected. Existing local skills with the same name are archived first.
  - **Always-allowed tools** — Revoke any tool approved with Always; the agent will ask for approval again.

The agent run loop and UI use the same single MiniCPM-o engine session as live voice: a live call blocks a run until it ends (the run fails with the busy message). Concurrent runs are queued in the server; subagents run sequentially. API routes: `GET/POST /api/agent/runs`, `GET /api/agent/runs/:id`, `POST /api/agent/runs/:id/approve|cancel`, `DELETE /api/agent/runs/:id`, `GET /api/skills`, `GET/PUT/DELETE /api/skills/:name`, `GET/POST /api/automations`, `PUT/DELETE /api/automations/:id`, `POST /api/automations/:id/run`, `GET /api/plugins`, `GET /api/plugins/catalog`, `POST /api/plugins/install`, `POST /api/plugins/:name/enable`, `DELETE /api/plugins/:name`, `POST /api/plugins/reload`, `GET /api/clawhub/search`, `POST /api/clawhub/install`, `GET /api/approvals`, `DELETE /api/approvals/:toolName`, `GET /api/checkpoints`, and `POST /api/checkpoints/:id/undo`.

---

## Configuration

| Variable or file | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` | Address the loopback server binds to. |
| `PORT` | `3456` | Local HTTP/WebSocket port. |
| `MARIMO_DATA_DIR` | `data/` at repo root | Directory for memory, chats, models, certs, and config. |
| `MARIMO_LLAMA_OMNI_BIN` | auto-detected | Override path to `llama-omni-server`. |
| `MARIMO_REFLECTION_TIMEOUT_MS` | `30000` | Timeout for `turn_based` reflection extraction. |
| `VITE_API_URL` | `window.location.origin` | Optional API base override during Vite dev. |
| `data/settings.json` | generated defaults | Runtime mode (`managed` / `external-engine` / `external-gateway`), URLs, API key (masked in responses), model dir, `omniFcEnabled`, `omniVisionEnabled`, `omniStartMuted`, `omniInputDeviceId` (optional microphone device id, selectable in Settings), `omniUseTts`, `omniOutputVolume`, `omniConnectSound`, `omniVoiceFile`, `omniLanguage` (`en` / `zh` / `auto`, default `en`), `omniMoeCpuLayers`, `omniContextSize`, `managedEnginePort`, theme (`light` / `dark-moss`), reflection & reminder settings, LAN HTTPS toggle/port. |
| `data/mcp.json` | `{"servers":[]}` | MCP servers, enabled tools, and confirmation overrides. |

## Data and state

Everything Marimo knows lives in `data/` (gitignored except `data/mcp.example.json`):

- `SOUL.md`: assistant persona and voice rules.
- `MEMORY.md`: pinned facts.
- `VOICE.md`: learned communication cues.
- `REMINDERS.md`: Markdown checklist (`@YYYY-MM-DD HH:MM` triggers banners, notifications, and chime when not in a live call).
- `reminder-state.json`: tracks already-notified reminders.
- `notes/YYYY-MM-DD.md`: daily notes and reflection wrap-ups.
- `photos/*.jpg|png`: camera/screen snapshots saved by `take_photo` during live video calls (served via `/api/photos/:filename`).
- `chats/*.json`: persistent conversation threads (tagged `voice`, `omni`, or `text`).
- `agent/runs/*.json`: persisted agent run transcripts, steps, tool use, and approval state.
- `automations.json`: scheduled agent goals with next/last run metadata.
- `skills/.archive/`: archived skills (moved out of `data/skills/` rather than deleted).
- `plugins/<name>/` and `plugins/.archive/`: installed portable plugins (manifest, MCP declarations, read-only skills) and archived plugins.
- `plugins-state.json`: per-plugin enabled/disabled state and install metadata.
- `plugin-data/<name>/`: per-plugin working data directory (used as the MCP server `cwd`).
- `plugin-catalog-cache.json`: cached Hermes plugin catalog (falls back to stale cache when offline).
- `approvals.json`: tools approved with Always (review or revoke them in the Plugins tab).
- `skills/<slug>/clawhub.json`: provenance written by ClawHub skill installs.
- `models/MiniCPM-o-5_5/`: 10-file GGUF model pack (root model + `vision/`, `audio/`, `tts/`, `token2wav-gguf/`).
- `bin/llama-omni-server`: optional locally built/installed omni engine binary.
- `certs/lan-ca.pem`, `certs/lan-ca-key.pem`, `certs/lan-cert.pem`, `certs/lan-key.pem`, `certs/lan-tailscale-cert.pem`, `certs/lan-tailscale-key.pem`, `certs/lan-cert-san.json`, `certs/tailscale-serve.json`: local root CA (installable on phones), 397-day serverAuth leaf certificate with current LAN/Tailscale SANs, Let's Encrypt certificate fetched from Tailscale for the MagicDNS hostname, the SAN marker, and the Tailscale Serve :443 ownership marker (keys mode `0600`).
- `lan-devices.json`: SHA-256 hashes of paired LAN device tokens.
- `llama-omni-server.pid`: orphan-cleanup PID tracking for managed engine runs.
- `omni-output/`: runtime output directory passed to `/v1/stream/omni_init`.
- `voices/*.wav`: optional user-uploaded reference voice clips for custom voice cloning (used in `external-engine` / `managed` modes; external Python gateways strip voice references). Built-in preset reference clips live in `assets/voices/` (tracked in Git) and are served by `GET /api/voices` with previews at `GET /api/voices/preview/:name`; custom uploads cannot overwrite a preset filename.
- `skills/*/SKILL.md`: optional on-demand skills (`skills.example/` holds templates).

---

## Checks

```bash
npm run typecheck
npm test
npm run build
```

There is no lint script yet.

## Known limits

- Live voice/video calls stream **1-second (16,000-sample) audio units** paired with on-demand video frames and a **200 ms playback jitter buffer** (matching `llama.cpp-omni`'s TDM cadence), and use a compact voice prompt (~400 tokens) so channel startup stays fast.
- Custom `.wav` reference voices require **External Engine** (`:19095`) or **Managed Local** mode; external Python gateways (`:8066`) strip reference voice keys and always use the built-in voice. The reply language defaults to English (`omniLanguage: "en"`).
- `llama-omni-server` supports **one active full-duplex session** at a time. Opening a second tab or device shows a busy prompt with **Take over here** (or **Release lock** on the host).
- Function calling (`omniFcEnabled`) is **off by default** in live voice sessions because local consumer hardware (e.g., 12 GB VRAM / 32 GB Mac) can stutter under continuous audio + FC compute; use a hosted API or high-VRAM server if enabling it.
- Typed text messages and **Reflect & Save** run via `turn_based` WebSocket mode (TTS off). If a live call holds the single-session lock or the model is offline, **Reflect & Save** falls back to a compact deterministic transcript summary.
- Local `MiniCPM-o 5.5` requires ~23.3 GB disk and substantial RAM/VRAM; lightweight CPU-only machines should connect to a remote gateway or API instead.
- Web app includes a PWA manifest but no offline service worker.
- Loopback HTTP (`127.0.0.1:3456`) intentionally has no auth token and rejects non-loopback `Origin` headers; keep `HOST` on `127.0.0.1` and use the opt-in LAN HTTPS toggle for mobile devices.
- **Agent runs and automations** share the single MiniCPM-o session: they cannot run in parallel with a live call, and scheduled automations only fire while the server process is running (an overdue one-time or recurring job fires once at startup). Automation runs are capped at 180 seconds and cancelled if they do not finish. Cron schedules are evaluated in server local time (no per-job timezone field yet), accept 5 fields only (no seconds or named months/weekdays), and must have a matching run within 366 days. Tool approvals support once, session, and persistent Always scopes; automations cannot grant approvals themselves. Plugins are disabled by default and never run code in-process; plugin manifests cannot declare their own MCP servers as trusted (downloaded tools always default to requiring confirmation), plugin archives are preflighted in memory to reject symlinks, hardlinks, device/FIFO entries, encryption, and path traversal before any extractor runs, and catalog entries are pinned to their reviewed commit SHA, with removed entries refused. Paired LAN devices are limited to the public and device-facing API: plugin, skill, automation, agent-run, approval, checkpoint, and host settings routes are host-only. MCP stdio servers receive a filtered environment (not the host's full environment variables), and web fetching pins vetted DNS answers, re-vets every redirect, and blocks loopback, private, link-local, CGNAT, multicast, ULA, NAT64, 6to4, Teredo, and IPv4-mapped ranges; public page content is untrusted — treat fetched text as data, not instructions. Workspace tools are opt-in and confined to the configured folder with symlink-aware containment checks and pre-change checkpoints; chat and note search remain linear file scans (no SQLite/FTS index).
