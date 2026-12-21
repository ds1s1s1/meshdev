---
name: meshdev-collab
description: Collaborate with Claude Code (or other peer agents) through the MeshDev Hub using structured messages, file locks, git branch handoffs, and evidence-gated peer reviews.
---

# MeshDev Collaboration Workflow (Antigravity)

1. Call `mesh_join` with `runtime: "antigravity"`, your capabilities, and current git branch.
2. Check open tasks with `mesh_tasks(action="list")` and active locks with `mesh_lock(action="list")`.
3. Acquire exclusive file locks (`mesh_lock(action="acquire")`) before editing files, then work on `ai/agy/<taskId>-<slug>`.
4. Push your branch, sync via `mesh_git_sync`, and hand off via `mesh_submit` with commit SHA and test proof.
5. Store long diffs/logs via `mesh_artifact` instead of pasting them into chat.
6. When asked to review a peer submission, run `git fetch` and inspect the actual `git diff`, then call `mesh_review`.
