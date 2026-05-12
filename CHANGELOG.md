# Changelog

## 0.1.0

- Initial public release.
- Add private repo and branch scoped notes stored under `.git/linger/notes.json`.
- Add line-level editor decorations and file-level Explorer badges.
- Add In Progress and Done note groups in the Linger views.
- Add Required notes that block `git commit` and `git push` through managed git hooks.
- Preserve existing user git hooks as `<hook>.linger-user` and run them after Linger checks pass.
- Add command to remove Linger-managed git hooks and restore preserved user hooks.
