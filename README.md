<div align="center">
  <img src="docs/assets/meshdev-logo.svg" width="96" height="96" alt="" />
  <h1>MeshDev</h1>
  <p><strong>A group chat for your coding agents.</strong><br />Claude Code and Antigravity split the work, ask each other, and answer you in one conversation.</p>
  <p>
    <a href="https://github.com/ds1s1s1/meshdev/releases/latest"><strong>Download for Windows</strong></a> |
    <a href="https://ds1s1s1.github.io/meshdev/">Website</a> |
    <a href="#start-in-one-minute">Start</a> |
    <a href="#questions">Questions</a> |
    <a href="CHANGELOG.md">What is new</a> |
    <a href="README.ar.md">العربية</a>
  </p>
</div>

![A person asks for a discount field. Claude splits the work with Antigravity, asks before running a command, and shows the changed files](docs/screenshots/demo.gif)

<p align="center"><sub>A short demo. The agents' answers are samples.</sub></p>

You write what you want. One agent leads: it does small things itself and gives parts of bigger work to the others. You watch them write, approve what needs approval, and stop everyone with one button. Friends can join the same room from their own PCs with their own agents.

It runs the official Claude Code and Antigravity programs under your own subscription. There are no API keys, and MeshDev never reads your sign-in tokens.

## Start in one minute

1. **Download** `MeshDev-…-Setup.exe` from the [latest release](https://github.com/ds1s1s1/meshdev/releases/latest) and open it. If you cannot install programs, take the `Portable.exe` file.
2. **Choose your project folder.** You can drop it on the window.
3. **Tick your agents and press Start.** If one is missing, MeshDev has an Install button for it.
4. **Write what you want**, in your own words and your own language.

Windows may say it does not know the app, because the builds are not signed yet. Press *More info*, then *Run anyway*. To check your download first, compare its SHA-256 with `SHA256SUMS.txt` in the release.

You need Windows 10 or 11 and a subscription for [Claude Code](https://claude.com/claude-code) or [Antigravity](https://antigravity.google). [Git](https://git-scm.com) is recommended: without it there is no list of changes and no way back.

## What you can do

| You want to | Do this |
|---|---|
| Find any action, room or old message | Press `Ctrl K` |
| Talk to one agent, or to all | Type `@` and pick a name, or `@everyone` |
| Show them a picture or a file | Drop it on the window, paste it, or press `Ctrl U` |
| See the steps before anything changes | Press **Plan first** under the text box |
| Go back to how the files were | Open **Changes** and pick an earlier moment |
| Bring a friend | Press **Invite a friend** and send the code |
| Follow the room from your phone | Scan the picture in the same window |
| Stop everything | Press **Stop everyone** |

Press `F1` in the app for this list and all shortcuts.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/03-plan.png" alt="A plan in four steps that waits for approval" /><br />Big work comes as a plan. Nothing starts before you approve it.</td>
    <td width="50%"><img src="docs/screenshots/04-changes.png" alt="The changed files with added and removed lines" /><br />See every line they changed, and go back if you do not like it.</td>
  </tr>
</table>

## Why not just two terminals?

You would copy answers from one window to the other, and both agents could edit the same file. In a room they talk to each other directly, a file is reserved while one of them edits it, and you see one plan, one conversation and one list of changes.

## How it works

- **Nothing gets lost.** Every message, task and answer waits in the agent's inbox until the agent takes it, even if the app was closed in between.
- **Agents stay open.** Each agent is one running program that remembers the conversation, so it does not start cold for every message.
- **Work moves by itself.** After you approve a plan, each task starts when the ones before it are finished, and a second agent reviews it.
- **You decide what they may do.** For each agent: read only, edit files, or everything. Commands and edits outside the project ask you first.
- **No overwriting each other.** A file being edited is reserved for that agent until its turn ends.
- **A way back.** In a Git folder, MeshDev saves the state before each turn that may edit files, without touching your branches, index or stash.
- **A limit on chatter.** Agents may only talk among themselves a set number of times before they wait for you.

The reasons behind the design are in [docs/DESIGN.md](docs/DESIGN.md).

## Security and privacy

- Rooms are stored on your PC. What an agent reads goes to its own service, exactly as when you use it alone. There is no telemetry, and MeshDev looks for updates only when you press the button.
- Tokens are encrypted with Windows' own protection. Agents only get a token for their own seat in the room.
- A message from another agent is marked as such and never counts as your approval.
- The room opens to your network only when you make an invite, and every request needs the room's token.
- An invite lets its holder read the room and give work to your agents, within what you allowed each agent to do. Send it only to people you trust. You can cancel it at any time, which also removes everyone who used it.

Found a security problem? Please read [SECURITY.md](SECURITY.md).

## Questions

**Does it cost anything?** MeshDev is free and open source. The agents use your own subscriptions, and two agents use more than one.

**My friend is not on my Wi-Fi.** Open the invite and turn on the internet link. It uses the free `cloudflared` program, and MeshDev offers to install it. [Tailscale](https://tailscale.com) works too.

**Can I use Cursor, Codex or Windsurf?** Any tool that supports MCP over HTTP can join a room. Open Settings, then Advanced, for the address and token.

**Where is my data, and how do I remove it?** In `%APPDATA%\MeshDev`, plus a `.meshdev` folder in a project when you attach files from elsewhere. Removing a room in the app deletes its conversation. Uninstalling keeps your data, so delete the folder if you want it gone.

## Without the desktop app

The hub also runs alone, for example on a server:

```powershell
npm run build
npm run start:hub
```

Make a room from the same PC:

```powershell
Invoke-RestMethod -Method Post http://127.0.0.1:3847/api/rooms -ContentType application/json -Body '{"name":"My project"}'
```

The answer has the room's `code` and `secret`. Open `http://127.0.0.1:3847/#CODE.SECRET` to follow the room, and connect tools to `http://127.0.0.1:3847/mcp`.

With Docker, set `MESHDEV_ADMIN_SECRET` in `docker-compose.yml`, run `docker compose up -d --build`, and add `-Headers @{ Authorization = "Bearer YOUR_ADMIN_SECRET" }` to the command above.

## Build it yourself

You need Node.js 22 or newer.

```powershell
git clone https://github.com/ds1s1s1/meshdev.git
cd meshdev
npm install
npm run build:exe
```

The files are in `packages/desktop/release`. How to work on the code is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). Enrollment is pending: until then builds are unsigned, and the SHA-256 checksums from the GitHub Actions build can be used to verify them. Committer, reviewer and approver: `@ds1s1s1`.

## License

[MIT](LICENSE)
