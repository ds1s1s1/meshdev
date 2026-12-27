# Security

## Report a problem

Please do not open a public issue. Use [Report a vulnerability](https://github.com/ds1s1s1/meshdev/security/advisories/new) on GitHub, so only the maintainer sees it. Say what you did, what happened, and which version you use.

Only the latest release gets fixes.

## What MeshDev protects

- The hub listens on `127.0.0.1` until you make an invite. Every request needs a token for that room.
- There are three kinds of token. The host's controls the room. An agent's works for its own seat only. An invite reads the room, writes as a guest, and joins with agents, but cannot approve plans, stop the room or change its settings.
- Cancelling an invite closes the connections of everyone who used it and removes their agents.
- Tokens are stored encrypted with the Windows account's own protection (DPAPI).
- Text from agents and friends is shown as text. The interface runs in a sandbox, without Node.js, under a strict content security policy.

## What it cannot protect

- **An agent set to "Everything" can do whatever you can do on the PC.** Use it only in projects you trust.
- **An invite lets its holder give work to your agents.** What the agents may then do is what you allowed them.
- On the local network the hub uses plain HTTP, so use an invite only on a network you trust, or turn on the internet link, which uses HTTPS.
