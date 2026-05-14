# Changelog

## 0.2.0

- Add first-run onboarding with a reusable **Linger: Show Quick Start** command.
- Add **Linger: Show Hook Status** to explain active repo, branch, blocking mode, hook paths, managed hook files, wrappers, and diagnostics.
- Add hook status actions for repairing hooks, choosing blocked git actions, removing hooks, refreshing, and opening settings.

## 0.1.1

- Store Linger-managed git hooks under `.git/linger/hooks` so generated hooks never appear as repository changes.
- Preserve existing repo hook setups by recording the previous `core.hooksPath` and chaining back to existing hooks after Linger checks pass.
- Create only selected Linger hooks and wrappers for hooks that already existed in the previous hook path.
- Clean up legacy Linger-managed `pre-commit` and `pre-push` files from worktree hook folders such as `.githooks`.

## 0.1.0

- Initial public release.
- Add repo and branch scoped notes stored locally under `.git/linger/notes.json`.
- Add line-level editor decorations and file-level Explorer badges.
- Add In Progress and Done note groups in the Linger views.
- Add Required notes that block `git commit` and `git push` through managed git hooks.
- Add `linger.blockActions` so users can choose whether Required notes block commits, pushes, both, or neither.
- Add **Linger: Choose Blocked Git Actions** to configure Required note blocking without editing settings JSON.
- Show the active blocking mode as a dedicated status bar item: `Block: C+P`, `Block: C`, `Block: P`, or `Block: Off`.
- Preserve existing user git hooks and run them after Linger checks pass.
- Add command to remove Linger-managed git hooks and restore the previous hook path.
