# Contributing

Bug reports and small fixes are welcome. For a new feature, open an issue first so we agree on it before you write it.

```powershell
npm install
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
| `packages/web-ui` | The page a phone opens from the invite |
| `packages/bridge-claude`, `packages/bridge-antigravity` | For using the room from your own Claude Code or Antigravity window |

## Rules

- Official agent programs under the user's own subscription only. No API keys, no reading of sign-in tokens, no proxy.
- A normal user never needs a terminal.
- npm only, and `node:sqlite` only, so nothing has to be compiled.
- Every sentence in the interface is in `renderer/js/strings.js`, in Arabic and in English.
- Tests never open a visible window.

## Check the interface

```powershell
cd packages/desktop
node scripts/capture-screenshots.mjs --check                      # uses the interface like a person and says what fails
node scripts/capture-screenshots.mjs out room:ar:dark plan:en:light:small   # saves pictures, and reports low contrast and cut text
node scripts/capture-screenshots.mjs                              # draws docs/screenshots again
npm run icon                                                      # draws the icons again from renderer/emblem.svg
```

## Release

1. Set the version in every `package.json`, `plugin.json` and the places a test names, and add it to `CHANGELOG.md`.
2. Push a tag such as `v0.3.0`. GitHub Actions builds, tests and makes a draft release with the files and their checksums.
3. Read the draft and publish it.
