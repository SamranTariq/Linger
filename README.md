# Linger

Private sticky notes for Cursor and VS Code that live with your repo and stop important follow-ups from being forgotten.

Linger is for the small but expensive things that disappear between coding sessions: "fix this before committing", "check this edge case", "refactor this later", "do not push until this is resolved". Add a note on a line or a whole file, mark it Required when it matters, and Linger keeps it visible until you handle it.

## Why Linger Exists

Most TODOs either get committed by accident, buried in comments, lost in chat, or scattered across a personal notes app that has no idea what branch you are on.

Linger keeps those reminders where they matter:

- in the editor
- in the file explorer
- in a dedicated Linger notes view
- scoped to the active git repository and branch
- private to your machine

When a note is marked **Required**, Linger can block `git commit` and `git push` until the note is resolved, marked done, unmarked Required, or deleted.

## What You Can Do

- Add notes to the current line or the whole file.
- Mark notes as **Required** when they must block commit/push.
- See line notes directly in the editor.
- See file notes as Explorer badges.
- Use blue `LN` badges for normal file notes and red `R!` badges for Required file notes.
- Review all notes from the Linger activity bar view.
- See notes grouped into **In Progress** and **Done**.
- Mark notes done, reopen them, edit them, delete them, or jump to their location.
- Keep notes private under `.git/linger/notes.json`.
- Install or remove Linger-managed git hooks from the command palette.

## Quick Start

1. Open a git repository in Cursor or VS Code.
2. Put your cursor on the line you want to remember.
3. Run **Linger: Add Note at Cursor**.
4. Choose **Current Line** or **Whole File**.
5. Use **Linger: Add Required Note at Cursor** for blockers that must stop commit/push.

Open the Linger activity bar view to review everything that is still in progress.

## Required Notes

Required notes are the Gatekeeper feature.

If an active Required note exists on the current branch, Linger blocks:

```bash
git commit
git push
```

The hook output lists the first few blocking notes so you can jump back into Cursor and resolve them.

Done notes do not block git operations.

## Local-First Privacy

Linger is intentionally local and private.

- No telemetry.
- No cloud sync.
- No account.
- No external service.
- Notes are stored in `.git/linger/notes.json`.
- Notes are not committed to your repository.
- Notes are scoped to the active git branch.

Because notes live inside `.git`, they stay on your machine and do not show up in normal source control changes.

## Git Hook Safety

Linger installs managed `pre-commit` and `pre-push` hooks when hook installation is enabled.

If your repository already has a hook, Linger preserves it as:

```text
<hook>.linger-user
```

After Linger checks pass, the preserved hook is still called.

Use **Linger: Remove Git Hooks** to remove Linger-managed hooks for the active repository. If Linger preserved a user hook, the command restores it.

You can disable automatic hook installation with:

```json
{
  "linger.autoInstallHooks": false
}
```

## Commands

- **Linger: Add Note at Cursor**
- **Linger: Add Required Note at Cursor**
- **Linger: Mark Done**
- **Linger: Move to In Progress**
- **Linger: Toggle Required**
- **Linger: Edit Note**
- **Linger: Delete Note**
- **Linger: Open Note Location**
- **Linger: Show File Notes**
- **Linger: Refresh**
- **Linger: Install or Repair Git Hooks**
- **Linger: Remove Git Hooks**

## Install from VSIX

1. Download the latest `linger-*.vsix` package.
2. In Cursor or VS Code, open the command palette.
3. Run **Extensions: Install from VSIX...**.
4. Select the downloaded `.vsix` file.
5. Open a git repository and start using Linger.

## Development

```bash
npm install
npm run check
npm run package
```

`npm run package` creates a `linger-0.1.0.vsix` package.

## Publish to Open VSX

Cursor uses Open VSX for its extension marketplace.

```bash
npx ovsx create-namespace lingerdev -p <token>
OVSX_PAT=<token> npm run publish:openvsx
```

Create the Open VSX token from your open-vsx.org account settings after signing the Eclipse Foundation publisher agreement.

## License

MIT
