# Release Checklist

## 1. Install Packaging Tools

```bash
npm install
```

This installs `@vscode/vsce` and `ovsx` from `devDependencies`.

## 2. Validate

```bash
npm run check
```

Confirm package metadata points to the public source repo:

```text
https://github.com/SamranTariq/Linger
```

## 3. Package VSIX

```bash
npm run package
```

Expected output:

```text
linger-0.2.0.vsix
```

## 4. Smoke Test in Cursor

1. Open Cursor.
2. Run **Extensions: Install from VSIX...**.
3. Select the generated VSIX, for example `linger-0.2.0.vsix`.
4. Open a git repository.
5. Test:
   - add line note
   - add file note
   - mark note Required
   - verify `git commit` is blocked when `linger.blockActions` includes `commit`
   - verify `git push` is blocked when `linger.blockActions` includes `push`
   - run **Linger: Choose Blocked Git Actions**, choose **Block Push Only**, and verify commit blocking is removed while push blocking remains
   - mark note Done
   - verify git operations are unblocked
   - run **Linger: Remove Git Hooks** and verify preserved user hooks are restored

## 5. Publish to Open VSX

One-time setup:

1. Create an Eclipse account.
2. Log in to open-vsx.org with GitHub.
3. Connect the Eclipse account in Open VSX settings.
4. Sign the Eclipse Foundation publisher agreement.
5. Generate an Open VSX access token.
6. Create the `lingerdev` namespace:

```bash
npx ovsx create-namespace lingerdev -p <token>
```

Publish:

```bash
OVSX_PAT=<token> npm run publish:openvsx
```

Verify:

```text
https://open-vsx.org/extension/lingerdev/linger
```

## 6. Optional VS Code Marketplace

Open VSX is the primary release target for Cursor. Publish to the VS Code Marketplace later if you want broader VS Code discovery.
