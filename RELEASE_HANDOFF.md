# Linger Release Handoff

Last updated: 2026-05-12

This file captures the public release context so a fresh agent/chat can resume without needing prior conversation history.

## Product

- Extension name: Linger
- Extension ID: `lingerdev.linger`
- Package name: `linger`
- Publisher / namespace: `lingerdev`
- Version: `0.2.0`
- Description: `Repo and branch scoped sticky notes for Cursor, with optional Required note commit/push blocking.`
- Source repository: https://github.com/SamranTariq/Linger
- Marketplace icon: `resources/linger-brand.png`
- Activity bar / Explorer icon: `resources/linger-activity.svg`

## What Linger Does

Linger is a local-first Cursor / VS Code extension for repo and branch scoped sticky notes.

Core behavior:

- Stores notes locally under `.git/linger/notes.json`.
- Scopes notes to the active git repository and branch.
- Supports line-level notes and file-level notes.
- Shows notes in the editor, Explorer badges, CodeLens, and sidebar tree.
- Supports Required notes that can block git actions until resolved.
- Stores managed git hooks under `.git/linger/hooks` so they do not appear as repository changes.
- Preserves user git hooks by chaining back to the previous hook path after Linger checks pass.
- Creates only the selected Linger hooks plus wrappers for existing user hooks, not every standard git hook.

Required note blocking modes:

- Block commit and push.
- Block commit only.
- Block push only.
- Do not block git.

The command for this is:

```text
Linger: Choose Blocked Git Actions
```

Status bar badges show the active mode:

- `Block: C+P`
- `Block: C`
- `Block: P`
- `Block: Off`

## Completed Work

- Built the initial extension phases.
- Added repo/branch scoped notes.
- Added Required notes.
- Added git hook install/remove/repair behavior.
- Added configurable commit/push blocking mode.
- Added UI command for switching blocked git actions.
- Added status bar block-mode badge.
- Updated README for public users and marketplace clarity.
- Added repository/homepage/bugs metadata to `package.json`.
- Updated tagline to avoid "private repo" confusion.
- Tuned the activity bar icon to a thin `currentColor` SVG so Cursor can theme it.
- Packaged VSIX successfully as `linger-0.1.0.vsix`.
- Prepared patch version `0.1.1` to move managed hooks out of worktree hook folders such as `.githooks`.
- Started v0.2.0 with first-run onboarding and **Linger: Show Hook Status**.
- User tested the extension locally and reported it is working.
- User reported the extension is published and available on the VS Code Marketplace.
- User reported the extension is now also published on Open VSX.

## Current Repo Metadata

Expected `package.json` identity:

```json
{
  "name": "linger",
  "displayName": "Linger",
  "publisher": "lingerdev",
  "version": "0.2.0"
}
```

Expected public links:

- VS Code Marketplace publisher: https://marketplace.visualstudio.com/publishers/lingerdev
- VS Code Marketplace extension: https://marketplace.visualstudio.com/items?itemName=lingerdev.linger
- Open VSX extension: https://open-vsx.org/extension/lingerdev/linger
- Source repository: https://github.com/SamranTariq/Linger
- Issues/support: https://github.com/SamranTariq/Linger/issues

## Publisher Profile Values

Recommended public profile values:

- Name: `Linger Dev`
- ID: `lingerdev`
- Verified domain: leave empty unless a real domain is owned.
- Description: `Linger Dev builds local-first developer tools for Cursor and VS Code. Linger helps developers keep repo and branch scoped notes visible, with optional Required note blocking for git commit and push.`
- Logo: `resources/linger-brand.png`
- Company website: https://github.com/SamranTariq/Linger
- Support: https://github.com/SamranTariq/Linger/issues
- Source code repository: https://github.com/SamranTariq/Linger
- LinkedIn/Twitter: leave empty unless real public profiles should be connected.

## Namespace Claim

Open VSX publishing and namespace ownership are separate. Creating/publishing under `lingerdev` does not automatically make the account the namespace owner. Claiming ownership makes the namespace verified and gives control over namespace members.

Open the issue here:

```text
https://github.com/EclipseFdn/open-vsx.org/issues/new/choose
```

Issue title:

```text
Claim ownership of namespace: lingerdev
```

Issue body to use:

```md
### Respond to these two items
- [x] The namespace is not currently owned on Open VSX (verify by a search on [open-vsx.org](https://open-vsx.org))
- [x] The GitHub ID making this request has at least 12 months of public history

### Chose one of the following four use cases and respond to the items
- [x] __1__ - The namespace is also a publisher account on the VS Code Marketplace (check by browsing https://marketplace.visualstudio.com/publishers/lingerdev) and has an extension published there.
	- [x] The extension repo is a GitHub repo and is specified and public
		- [x] The extension repo is owned by the GitHub ID making this request (same org)
		- [ ] If not, provide the URL of a commit in the extension repo by the GitHub ID making this request
			- N/A

VS Code Marketplace publisher:
https://marketplace.visualstudio.com/publishers/lingerdev

VS Code Marketplace extension:
https://marketplace.visualstudio.com/items?itemName=lingerdev.linger

Open VSX extension:
https://open-vsx.org/extension/lingerdev/linger

Source repository:
https://github.com/SamranTariq/Linger

Requested namespace:
lingerdev

GitHub ID making this request:
SamranTariq
```

Only keep the 12-month checkbox checked if the GitHub account making the request has at least 12 months of public history.

## Cursor Search Status

Important distinction:

- VS Code Marketplace availability means the extension is available in VS Code.
- Cursor uses Open VSX for extension search.
- Open VSX availability is required for Cursor search.
- Even after Open VSX publish, Cursor search can lag because of indexing/sync/security scanning.

If Open VSX direct URL works but Cursor search does not:

- Search exact ID in Cursor: `lingerdev.linger`.
- Restart Cursor and reload window.
- Wait for indexing.
- If still missing after a couple days, open a Cursor forum issue with:

```text
Extension ID: lingerdev.linger
Open VSX URL: https://open-vsx.org/extension/lingerdev/linger
Cursor version:
Issue: published on Open VSX but not searchable in Cursor
```

Temporary install path for Cursor users:

```text
Cmd+Shift+P -> Extensions: Install from VSIX... -> select the generated VSIX, for example linger-0.2.0.vsix
```

## Verification Commands

Run before any new package or release:

```bash
npm run check
npm run package
```

Check Open VSX metadata from a machine with network access:

```bash
npx ovsx get lingerdev.linger
```

Publish to Open VSX:

```bash
OVSX_PAT=<token> npm run publish:openvsx
```

Do not paste the Open VSX token into issues, docs, or chat.

## Next Steps

1. Submit the Open VSX namespace claim issue if it has not already been submitted.
2. Wait for Open VSX namespace approval/verification.
3. Confirm the Open VSX extension page shows verified state for `lingerdev`.
4. Confirm Cursor search finds `lingerdev.linger`.
5. If Cursor still does not show it after a couple days, open a Cursor forum/support issue.
6. Smoke test version `0.2.0` onboarding and hook status in Cursor.
7. Publish version `0.2.0` to VS Code Marketplace and Open VSX.
8. Clean up repo before final commit/release:
   - remove accidental `.DS_Store` files if present
   - remove accidental `Untitled` file if it is not intentional
   - review `git status --short`
9. Commit release changes with a focused message.

Suggested commit message:

```text
Add onboarding and hook health UI
```
