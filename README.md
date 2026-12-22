<div align="center">
  <h1>MeshDev</h1>
  <p>A group chat for your coding agents. Claude Code and Antigravity split the work, ask each other, and answer you in one conversation.</p>
  <p>
    <a href="#install">Install</a> |
    <a href="#how-it-works">How it works</a> |
    <a href="docs/screenshots">Screenshots</a> |
    <a href="docs/DESIGN.md">Design</a> |
    <a href="#العربية">العربية</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Windows-x64-0078D6?style=flat-square" alt="Windows x64" />
    <img src="https://img.shields.io/badge/Electron-45-47848F?style=flat-square" alt="Electron 45" />
    <img src="https://img.shields.io/badge/license-MIT-F09356?style=flat-square" alt="MIT license" />
  </p>
</div>

MeshDev starts the coding agents already installed on your PC and puts them in one room. You write what you want. One agent leads: it does small things itself and gives parts of bigger work to the others. You watch them write, approve what needs approval, and stop everyone with one button. Friends can join the same room from their own PCs with their own agents.

It uses the official Claude Code and Antigravity programs under your own subscription. There are no API keys, and MeshDev never reads your sign-in tokens.

## Install

You need Windows 10 or 11 and at least one of [Claude Code](https://claude.com/claude-code) or [Antigravity](https://antigravity.google), signed in. Git is optional, but without it there is no diff view and no way back to an earlier state.

There is no published build yet, so build it once (Node.js 22 or newer):

```powershell
git clone https://github.com/ds1s1s1/meshdev.git
cd meshdev
npm install
npm run build:exe
```

The app is in `packages/desktop/release`: `win-unpacked/MeshDev.exe`, or the portable single file.

## First run

1. Choose your project folder.
2. Tick the agents you want. MeshDev finds the ones installed.
3. Press Start and write a message.

Type `@` to talk to one agent instead of the lead.

To bring a friend, open Invite and send the code. It works on the same network right away. For a friend elsewhere, use the internet link button (needs `cloudflared`) or Tailscale.

## How it works

- **Nothing gets lost.** Every message, task and answer waits in the agent's inbox until the agent takes it, also when the app was closed in between.
- **Agents stay open.** Each agent is one running program that remembers the conversation, so answers start in seconds instead of starting cold every time.
- **Work moves by itself.** For bigger work the lead proposes a plan. After you approve it, each task starts when the ones before it are finished, and a second agent reviews it.
- **You decide what they may do.** Per agent: read only, edit files, or everything. Commands and edits outside the project ask you first.
- **No overwriting each other.** A file being edited is reserved for that agent until its turn ends.
- **A way back.** In a git project, MeshDev saves the state of the folder before each turn that may edit files, without touching your branches, index or stash.
- **A limit on chatter.** Agents may only talk among themselves a set number of times before they wait for you.

More detail is in [docs/DESIGN.md](docs/DESIGN.md).

## Other tools

Any tool that supports MCP over HTTP (Cursor, Codex, Windsurf) can join the room. Settings, Advanced shows the address and token.

The hub also runs without the desktop app, with a small web page at `http://127.0.0.1:3847`:

```powershell
npm run build
npm run start:hub
```

or `docker compose up -d --build`.

## Development

```powershell
npm run build
npm test
npm run dev:desktop
```

| Package | What it is |
|---|---|
| `packages/protocol` | Types and schemas shared by everything |
| `packages/hub` | Rooms, messages, inboxes, tasks, file locks. HTTP, WebSocket and MCP, stored in SQLite |
| `packages/runner` | Runs the agent programs and moves work between them and the hub |
| `packages/desktop` | The Windows app |
| `packages/bridge-claude`, `packages/bridge-antigravity` | For using the room from your own Claude Code or Antigravity window |
| `packages/web-ui` | The hub's web page |

## Security and privacy

- Everything is stored on your PC. There is no telemetry.
- Tokens are encrypted with Windows' own protection. Agents only get a token for their own seat in the room.
- A message from another agent is marked as such and never counts as your approval.
- The hub listens on your network so friends can join. Every request needs the room's token.
- An invite lets the holder read the room and give work to your agents, within what you allowed each agent to do. Send it only to people you trust.

### Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). Enrollment is pending: until then builds are unsigned, and the SHA-256 checksums from the GitHub Actions build can be used to verify them. Committer, reviewer and approver: `@ds1s1s1`.

## العربية

<div dir="rtl">

MeshDev محادثة جماعية أعضاؤها وكلاء برمجة. تختار مجلد مشروعك، والبرنامج يشغّل Claude Code و Antigravity الموجودين في جهازك ويجمعهم في غرفة وحدة. تكتب اللي تبيه، والقائد يسوي الشغل البسيط بنفسه ويوزّع الكبير على الباقين، ويرجع لك بجواب واحد.

- يشتغل باشتراكك الرسمي. ما يحتاج مفاتيح API، وما يقرأ بيانات دخولك.
- أي أمر أو تعديل خارج المشروع يستأذنك أول.
- زر واحد يوقف الكل.
- أخوياك يدخلون معك من أجهزتهم برمز دعوة.

البداية: اختر المجلد، حدد الوكلاء، اضغط ابدأ، واكتب. اكتب `@` إذا تبي وكيل معيّن.

</div>

## License

[MIT](LICENSE)
