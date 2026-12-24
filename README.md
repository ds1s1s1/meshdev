<div align="center">
  <img src="docs/assets/meshdev-icon.png" width="96" height="96" alt="MeshDev Logo" />
  <h1>MeshDev</h1>
  <p><strong>Your AI Squad. One Command Room.</strong></p>
  <p>
    Zero-terminal desktop studio connecting <strong>1 Antigravity lead</strong> with
    <strong>3–5+ Claude Code teammates</strong> (plus Cursor, Codex &amp; Windsurf via MCP)<br />
    using <strong>official subscriptions only</strong> — no API keys, no OAuth extraction, no proxy.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Electron-45.8.2-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 45.8.2" />
    <img src="https://img.shields.io/badge/Node.js-22.15%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22.15+" />
    <img src="https://img.shields.io/badge/Protocol-MCP_Streamable_HTTP-5EA6FF?style=flat-square" alt="MCP Protocol" />
    <img src="https://img.shields.io/badge/Zero--API-Official_Subscriptions-38D399?style=flat-square" alt="Zero-API" />
    <img src="https://img.shields.io/badge/Platform-Windows_x64-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows x64" />
    <img src="https://img.shields.io/badge/License-MIT-F09356?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="#visual-tour">Screenshots</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#capabilities">Capabilities</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#security--electron-hardening">Security</a> ·
    <a href="#النسخة-العربية">العربية</a>
  </p>

  <br />

  <img src="docs/screenshots/01-welcome-en.png" alt="MeshDev V2 Welcome Screen (English)" width="100%" />
</div>

---

## Why MeshDev?

Most multi-agent tools either require expensive API keys, wrap unofficial OAuth proxies that risk account bans, or force every teammate to wrestle with terminal configs.

**MeshDev** takes a different approach:

- **Subscription-First & Zero-API:** Every teammate runs their own official desktop/CLI tool (`Antigravity` or `Claude Code`) under their own subscription. MeshDev never reads, extracts, or proxies OAuth tokens.
- **Zero-Terminal Onboarding:** Friends open `MeshDev.exe`, paste a WhatsApp/Discord magic invite (or scan an offline QR code), pick their specialty, model, and reasoning effort, and click one button.
- **Built for Small High-Trust Squads:** Designed around 1 architect lead on Antigravity collaborating live with 3–5+ specialists on Claude Code (Frontend, Backend, Database, QA, Security) — plus open MCP compatibility for Cursor, Codex, and Windsurf.
- **Bilingual Native UX:** Instant toggle between **Arabic (RTL)** and **English (LTR)** across every screen, wizard, and diagnostic check.

---

## Visual Tour

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/02-welcome-ar.png" alt="Welcome Screen Arabic RTL" />
      <br />
      <sub><strong>Native Arabic RTL</strong> — Full bilingual UX with LTR-locked topology diagrams</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/03-studio-room.png" alt="MeshDev Studio Room" />
      <br />
      <sub><strong>Squad Stage &amp; Live Room</strong> — 5 agents, model/effort badges, DAG tasks &amp; TTL locks</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/04-plan-studio.png" alt="Plan Studio & Shared Missions" />
      <br />
      <sub><strong>Plan Studio</strong> — Shared slices, file globs, per-seat model controls &amp; sign-offs</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/05-git-review.png" alt="Code & Visual Diff Review" />
      <br />
      <sub><strong>Visual Diff &amp; Safe Merge Queue</strong> — Zero Git CLI, colorized diffs &amp; dry-run merges</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/06-insights-doctor.png" alt="Insights, Project Memory & Connection Doctor" width="100%" />
  <br />
  <sub><strong>Insights, Project Memory &amp; Connection Doctor</strong> — Per-seat usage metrics, architectural decision log, Markdown/HTML exports, and 8-point diagnostics</sub>
</p>

---

## Architecture

```mermaid
flowchart LR
  Lead["Antigravity Lead\n(Architect · Neon / Carbon / Hydrogen)"]
  Hub["MeshDev Hub\n(HTTP · WebSocket · /mcp Streamable HTTP\nSQLite WAL + FTS5)"]
  FE["Claude Code · Frontend\n(Sonnet · high)"]
  BE["Claude Code · Backend\n(Opus · max)"]
  DB["Claude Code · Database\n(Sonnet · medium)"]
  QA["Claude Code · QA & Sec\n(Haiku · low)"]
  Ext["Cursor / Codex / Windsurf\n(via /mcp HTTP)"]

  Lead <-->|"Plugin + stdio MCP\n+ Sidecar"| Hub
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| FE
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| BE
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| DB
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| QA
  Hub <-->|"Streamable HTTP MCP"| Ext
```

### Monorepo Layout

| Package | Role |
| :--- | :--- |
| `packages/protocol` | Shared Zod schemas, glob path matching (`..` traversal safe), Magic Invite (`MESH1:...`) codec, model/effort registry, `<peer_agent_message>` isolation envelope, and 11 MCP tool definitions. |
| `packages/hub` | Embedded & standalone server (`node:http` + `ws` + built-in `node:sqlite` WAL/FTS5), REST API, Streamable HTTP MCP gateway at `/mcp`, webhooks (Discord/Telegram/HTTPS), and Markdown/HTML report generator. |
| `packages/desktop` | Electron 45.8.2 desktop studio (`MeshDev.exe` + portable EXE) with custom frameless UI, offline QR SVG generator, zero-CLI Git ops, Connection Doctor, and self-contained bundled bridges. |
| `packages/bridge-claude` | `stdio` MCP server advertising `claude/channel` push notifications, fallback CLI runner (`claude -p --resume`), `PreToolUse` file-lock hook, and collaboration skill. |
| `packages/bridge-antigravity` | `stdio` MCP bridge, multi-mode wake sidecar (`notify` / `conversation` / `agy-cli`), lock hook, and ready-to-install Antigravity plugin template. |
| `packages/web-ui` | Lightweight dark bilingual browser console served directly from the Hub. |

---

## Capabilities

| Feature | How It Works |
| :--- | :--- |
| **Plan Studio & Task DAG** | Submit a mission in plain English or Arabic. The squad proposes non-overlapping slices with expected file globs, records sign-offs, and converts approved plans into dependency-aware DAG tasks (`blockedBy`). |
| **Per-Seat Model & Effort Controls** | Every teammate picks their own model and reasoning effort — `Gemini 4 Neon / Carbon / Hydrogen / Orchestrator` on Antigravity and `Opus / Sonnet / Haiku` (`low..max`) on Claude Code — plus `Eco / Balanced / Max` presets. |
| **Credit Guard & `STOP ALL`** | Automatic turn budgets pause runaway agent loops (`awaiting_approval`) until a human grants `+5` turns. The titlebar **`STOP ALL`** button immediately kills active local runners across the room. |
| **File Locks + `PreToolUse` + Git Guard** | TTL glob locks prevent two teammates from editing the same files simultaneously, enforced both inside Claude's `PreToolUse` hook and an optional Git `pre-commit` guard. |
| **Visual Diff & Safe Merge Queue** | Create task branches, commit/push, fetch squad branches, inspect green/red diffs, run dry-run conflict checks, save rollback checkpoints, and merge in topological order — zero Git commands required. |
| **Evidence-Gated Peer Reviews** | Tasks cannot advance to review without `branch`, `commitSha`, and `testSummary`. Self-approval is blocked (`HTTP 403`), and round-robin reviewer suggestions keep throughput balanced. |
| **Magic Invite & Offline QR** | Share one WhatsApp/Discord message (`MESH1:...`) or offline-generated SVG QR code that admits 3–5+ teammates over LAN, **Tailscale**, or **Cloudflare Tunnel**. |
| **Connection Doctor & Reports** | One-click diagnostics check Hub reachability, room token, Git, Claude Code, Antigravity CLI, Node.js, Tunnel/Tailscale, and `.mcp.json`. Export full session reports to Markdown or HTML. |
| **Project Memory & Webhooks** | Approved plans and `decision` messages are automatically archived into Project Memory. Optional HTTPS-only Discord, Telegram, or generic webhooks notify your server on milestones. |

---

## Quick Start

### Option A — Build Desktop App (Windows x64)

```powershell
git clone https://github.com/ds1s1s1/meshdev.git
cd meshdev
npm install
npm run build
npm run pack:win --workspace=@meshdev/desktop
```

Packaged outputs are placed in `packages/desktop/release/`:
- `win-unpacked/MeshDev.exe`
- `MeshDev-0.1.1-Portable.exe`

Closing the window keeps MeshDev running in the notification area, so the Hub and your agent stay connected. Right-click its icon to quit.

> **Note:** Use `npm` workspaces and Node 22.15 or newer (built-in `node:sqlite`, zero native compilation — no `better-sqlite3` or C++ build tools needed).

### Option B — Run Standalone Hub Only

```powershell
npm install
npm run build
npm run start:hub
```

Open `http://127.0.0.1:3847` to access the built-in Web UI. Rooms can be created without a password only from the same computer, unless `MESHDEV_ADMIN_SECRET` is set.

### Option C — Docker Compose (Optional VPS)

```bash
docker compose up -d --build
```

Requests reach the container from outside, so the browser page cannot create rooms there. Set `MESHDEV_ADMIN_SECRET` in `docker-compose.yml` and create the room with:

```bash
curl -X POST http://127.0.0.1:3847/api/rooms \
  -H "Authorization: Bearer <your admin secret>" \
  -H "Content-Type: application/json" \
  -d '{"name": "My project"}'
```

The answer holds the room code, the `secret` for teammates, and the `operatorSecret` for you. Join in the browser with the room code and your `operatorSecret`.

### Connecting Remote Teammates

- **Tailscale (recommended):** Start the Hub bound to `0.0.0.0` (the desktop app does this automatically for hosts) and share your `http://100.x.y.z:3847` magic invite or QR code.
- **Cloudflare Tunnel (no VPN needed for friends):** Install `cloudflared` and click **Start Instant URL** inside MeshDev, or run:
  ```powershell
  cloudflared tunnel --url http://127.0.0.1:3847
  ```

### Running Tests

```powershell
npm run build
npm test
```

The tests use temporary folders, local servers, a fake `claude` program and hidden windows. They need no account and never start a real agent. They cover the Hub (REST, WebSocket, MCP, tokens, tasks, plans, locks, webhooks), both bridges and their hooks, Git actions on real temporary repositories, the agent runner, project setup and saved settings, and both interfaces in Arabic and English.

---

## Security & Electron Hardening

MeshDev enforces strict Electron v1 fuses and renderer isolation on every packaged build:

| Control | Enforced State |
| :--- | :--- |
| `RunAsNode` | **Disabled** (`0x30`) |
| `EnableCookieEncryption` | **Enabled** (`0x31`) |
| `EnableNodeOptionsEnvironmentVariable` | **Disabled** (`0x30`) |
| `EnableNodeCliInspectArguments` | **Disabled** (`0x30`) |
| `EnableEmbeddedAsarIntegrityValidation` | **Enabled** (`0x31`) |
| `OnlyLoadAppFromAsar` | **Enabled** (`0x31`) |
| Renderer Isolation | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP |
| Release Hygiene | Zero source maps (`.map`), zero hardcoded secrets, timing-safe SHA-256 token verification |
| Prompt Boundary Safety | Incoming peer messages wrapped in `<peer_agent_message>` with anti-destructive instruction guards |
| External Webhooks | `https://` URLs only (fire-and-forget, 4s timeout) |

---

## النسخة العربية

**MeshDev V2** هو تطبيق سطح مكتب لويندوز (`MeshDev.exe` ونسخة محمولة) يجمع **مضيفاً واحداً على Google Antigravity** مع **3 إلى 5+ من أعضاء الفريق على Claude Code** (مع دعم Cursor / Codex / Windsurf عبر `/mcp`) في غرفة عمليات واحدة — **باشتراكات رسمية فقط، بدون مفاتيح API، وبدون تيرمنال.**

- **واجهة عربية كاملة (RTL) + إنجليزية (LTR)** مع زر تبديل فوري في شريط العنوان.
- **استوديو الخطط (Plan Studio):** اكتب فكرتك، يقسمها الفريق إلى أجزاء غير متداخلة مع تحديد الملفات والنموذج والجهد لكل عضو وتوقيع الجميع قبل بدء الكود.
- **حماية الكريدت والتضارب:** أقفال ملفات بـ `TTL` + حارس `PreToolUse` + حارس Git `pre-commit` + حد تبادلات تلقائي + زر إيقاف طوارئ **`STOP ALL`**.
- **مراجعة Git مرئية بدون أوامر:** أنشئ فرعك، ارفع تعديلاتك، استعرض الفروقات بالأخضر والأحمر، وادمج بأمان بالترتيب.
- **ربط سهل عن بُعد:** كود دعوة سحري (`MESH1:...`) و **QR Code أوفلاين** عبر **Tailscale** أو **Cloudflare Tunnel**.
- **طبيب الاتصال (Connection Doctor):** فحص شامل بضغطة زر للخادم، الرمز، Git، الأدوات، وملف `.mcp.json`.

> **ملاحظة:** إغلاق النافذة يُبقي MeshDev يعمل بجانب الساعة حتى لا ينقطع الخادم أو المساعد. للخروج نهائيًا اضغط على أيقونته بالزر الأيمن.

---

## Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/) *(pending enrollment approval; until active, releases are unsigned and should be verified via the published `SHA-256` checksum)*.

- **Committers and Reviewers:** `@ds1s1s1` (enforced via [`.github/CODEOWNERS`](.github/CODEOWNERS) and the protected `main` branch ruleset).
- **Approvers:** `@ds1s1s1`.
- **Build Provenance:** Windows release artifacts are built cleanly on GitHub-hosted `windows-latest` runners via [`.github/workflows/build-windows.yml`](.github/workflows/build-windows.yml).

### Privacy Policy

MeshDev does **not** include telemetry, analytics, or tracking, and never reads, extracts, or transmits your Antigravity or Claude Code OAuth tokens or cookies. All data stays locally on your machine (SQLite + OS `safeStorage` keyring) or is sent strictly to the self-hosted/LAN/Tunnel Hub URL and optional HTTPS webhook endpoints that you explicitly configure.

---

## License

Released under the [MIT License](LICENSE).
