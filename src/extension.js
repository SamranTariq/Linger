"use strict";

const path = require("path");
const fs = require("fs");
const vscode = require("vscode");
const { getRepositoryContext } = require("./git");
const { installHooks, inspectHookStatus, normalizeBlockActions, uninstallHooks } = require("./hooks");
const { NotesStore } = require("./store");
const { DecorationManager } = require("./decorations");
const { FileDecorationManager } = require("./fileDecorations");
const { FileNoteCodeLensProvider } = require("./codeLens");
const { LingerTreeProvider } = require("./tree");

class LingerController {
  constructor(extensionContext) {
    this.extensionContext = extensionContext;
    this.store = new NotesStore();
    this.notesTreeProvider = new LingerTreeProvider();
    this.explorerTreeProvider = new LingerTreeProvider();
    this.decorations = new DecorationManager();
    this.fileDecorations = new FileDecorationManager();
    this.fileNoteCodeLens = new FileNoteCodeLensProvider();
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 80);
    this.blockStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 79);
    this.statusBar.command = "linger.chooseBlockActions";
    this.blockStatusBar.command = "linger.chooseBlockActions";
    this.repoContext = null;
    this.notes = [];
    this.refreshToken = 0;
    this.hooksInstalledFor = new Map();
    this.watchedStoragePath = null;
    this.storageWatcher = null;
  }

  activate() {
    const subscriptions = this.extensionContext.subscriptions;

    subscriptions.push(this.statusBar);
    subscriptions.push(this.blockStatusBar);
    subscriptions.push(this.decorations);
    subscriptions.push(this.fileDecorations);
    subscriptions.push(this.fileNoteCodeLens);
    const notesView = vscode.window.createTreeView("linger.notes", {
      treeDataProvider: this.notesTreeProvider
    });
    const explorerNotesView = vscode.window.createTreeView("linger.explorerNotes", {
      treeDataProvider: this.explorerTreeProvider
    });
    subscriptions.push(
      vscode.window.registerFileDecorationProvider(this.fileDecorations),
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, this.fileNoteCodeLens),
      notesView,
      explorerNotesView,
      notesView.onDidChangeVisibility((event) => {
        if (event.visible) {
          this.refresh({ forceReload: true });
        }
      }),
      explorerNotesView.onDidChangeVisibility((event) => {
        if (event.visible) {
          this.refresh({ forceReload: true });
        }
      }),
      vscode.commands.registerCommand("linger.addNote", () => this.addNote(false)),
      vscode.commands.registerCommand("linger.addRequiredNote", () => this.addNote(true)),
      vscode.commands.registerCommand("linger.markDone", (note) => this.setDone(note, true)),
      vscode.commands.registerCommand("linger.reopenNote", (note) => this.setDone(note, false)),
      vscode.commands.registerCommand("linger.toggleRequired", (note) => this.toggleRequired(note)),
      vscode.commands.registerCommand("linger.editNote", (note) => this.editNote(note)),
      vscode.commands.registerCommand("linger.deleteNote", (note) => this.deleteNote(note)),
      vscode.commands.registerCommand("linger.openNote", (note) => this.openNote(note)),
      vscode.commands.registerCommand("linger.showActiveFileNotes", () => this.showActiveFileNotes()),
      vscode.commands.registerCommand("linger.refresh", () => this.refresh({ forceReload: true })),
      vscode.commands.registerCommand("linger.repairHooks", () => this.repairHooks()),
      vscode.commands.registerCommand("linger.removeHooks", () => this.removeHooks()),
      vscode.commands.registerCommand("linger.chooseBlockActions", () => this.chooseBlockActions()),
      vscode.commands.registerCommand("linger.showHookStatus", () => this.showHookStatus()),
      vscode.commands.registerCommand("linger.showWelcome", () => this.showWelcome()),
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh({ forceReload: true })),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("linger")) {
          this.refresh({ forceReload: true });
        }
      })
    );

    const poll = setInterval(() => this.refresh(), 5000);
    subscriptions.push({ dispose: () => clearInterval(poll) });
    subscriptions.push({ dispose: () => this.disposeStorageWatcher() });

    this.refresh();
    const welcomeTimer = setTimeout(() => this.showWelcomeIfNeeded(), 1200);
    subscriptions.push({ dispose: () => clearTimeout(welcomeTimer) });
  }

  async refresh(options = {}) {
    const token = ++this.refreshToken;
    const repoContext = await getRepositoryContext(getActiveResourceUri());

    if (token !== this.refreshToken) {
      return;
    }

    if (!repoContext) {
      this.repoContext = null;
      this.notes = [];
      this.setTreeState(null, []);
      this.fileNoteCodeLens.setState(null, []);
      this.decorations.clear(vscode.window.visibleTextEditors);
      this.fileDecorations.clear();
      this.statusBar.text = "$(circle-slash) Linger: no git repo";
      this.statusBar.tooltip = "Open a file inside a git repository to use Linger.";
      this.blockStatusBar.hide();
      this.statusBar.show();
      return;
    }

    if (options.forceReload) {
      this.store.forget(repoContext.storagePath);
    }

    const notes = await this.store.list(repoContext);

    if (token !== this.refreshToken) {
      return;
    }

    this.repoContext = repoContext;
    this.notes = notes;
    this.watchStorage(repoContext.storagePath);
    this.setTreeState(repoContext, notes);
    this.fileNoteCodeLens.setState(repoContext, notes);
    this.decorations.update(
      vscode.window.visibleTextEditors,
      repoContext,
      notes.filter((note) => !note.done && note.scope !== "file")
    );
    this.fileDecorations.update(repoContext, notes);
    this.updateStatusBar(repoContext, notes);

    if (getConfig().get("autoInstallHooks", true)) {
      await this.installHooksOnce(repoContext);
    }
  }

  async addNote(required) {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      vscode.window.showWarningMessage("Open a file in a git repository before adding a Linger note.");
      return;
    }

    const repoContext = await getRepositoryContext(editor.document.uri);
    if (!repoContext) {
      vscode.window.showWarningMessage("Linger notes require an active git repository.");
      return;
    }

    const text = await vscode.window.showInputBox({
      title: required ? "Add Required Linger Note" : "Add Linger Note",
      prompt: "Enter the note text.",
      ignoreFocusOut: true,
      validateInput: (value) => value.trim() ? null : "Note text is required."
    });

    if (text === undefined) {
      return;
    }

    const position = editor.selection.active;
    const filePath = path.relative(repoContext.root, editor.document.uri.fsPath);
    const scope = await pickNoteScope(filePath, position.line);
    if (!scope) {
      return;
    }

    await this.store.add(repoContext, {
      scope,
      filePath,
      line: position.line,
      column: position.character,
      text: text.trim(),
      required
    });

    await this.installHooksOnce(repoContext);
    await this.refresh({ forceReload: true });
  }

  setTreeState(repoContext, notes) {
    this.notesTreeProvider.setState(repoContext, notes);
    this.explorerTreeProvider.setState(repoContext, notes);
  }

  async toggleRequired(noteArg) {
    const target = await this.resolveTargetNote(noteArg);
    if (!target) {
      return;
    }

    await this.store.update(target.repoContext, target.note.id, {
      required: !target.note.required
    });
    await this.installHooksOnce(target.repoContext);
    await this.refresh({ forceReload: true });
  }

  async setDone(noteArg, done) {
    const target = await this.resolveTargetNote(noteArg);
    if (!target) {
      return;
    }

    await this.store.update(target.repoContext, target.note.id, {
      done
    });
    await this.installHooksOnce(target.repoContext);
    await this.refresh({ forceReload: true });
  }

  async editNote(noteArg) {
    const target = await this.resolveTargetNote(noteArg);
    if (!target) {
      return;
    }

    const text = await vscode.window.showInputBox({
      title: "Edit Linger Note",
      value: target.note.text,
      ignoreFocusOut: true,
      validateInput: (value) => value.trim() ? null : "Note text is required."
    });

    if (text === undefined) {
      return;
    }

    await this.store.update(target.repoContext, target.note.id, {
      text: text.trim()
    });
    await this.refresh({ forceReload: true });
  }

  async deleteNote(noteArg) {
    const target = await this.resolveTargetNote(noteArg);
    if (!target) {
      return;
    }

    const answer = await vscode.window.showWarningMessage(
      "Delete this Linger note?",
      { modal: true },
      "Delete"
    );

    if (answer !== "Delete") {
      return;
    }

    await this.store.delete(target.repoContext, target.note.id);
    await this.refresh({ forceReload: true });
  }

  async openNote(noteArg) {
    const target = await this.resolveTargetNote(noteArg, { allowPick: false });
    if (!target || !target.note.filePath) {
      return;
    }

    const uri = vscode.Uri.file(path.join(target.repoContext.root, target.note.filePath));
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document);
    const line = target.note.scope === "file"
      ? 0
      : clamp(target.note.line, 0, Math.max(0, document.lineCount - 1));
    const position = new vscode.Position(
      line,
      target.note.scope === "file" ? 0 : clamp(target.note.column || 0, 0, document.lineAt(line).text.length)
    );
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  }

  async showActiveFileNotes() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      return;
    }

    const repoContext = await getRepositoryContext(editor.document.uri);
    if (!repoContext) {
      return;
    }

    const activeFile = path.relative(repoContext.root, editor.document.uri.fsPath);
    const notes = await this.store.list(repoContext);
    const fileNotes = notes.filter((note) => {
      return !note.done && note.scope === "file" && note.filePath === activeFile;
    });

    if (fileNotes.length === 0) {
      vscode.window.showInformationMessage("No active Linger file notes for this file.");
      return;
    }

    const picked = await vscode.window.showQuickPick(
      fileNotes.map((note) => ({
        label: `${note.required ? "$(shield) Required: " : "$(note) "}${summarize(note.text)}`,
        description: "Whole file",
        detail: activeFile,
        note
      })),
      {
        title: "Linger File Notes",
        placeHolder: "Select a file-level note to edit.",
        ignoreFocusOut: true
      }
    );

    if (picked) {
      await this.editNote(picked.note);
    }
  }

  async showWelcomeIfNeeded() {
    const version = this.extensionContext.extension.packageJSON.version || "unknown";
    const key = "linger.quickStartVersion";

    if (this.extensionContext.globalState.get(key) === version) {
      return;
    }

    await this.extensionContext.globalState.update(key, version);
    this.showWelcome();
  }

  showWelcome() {
    const panel = vscode.window.createWebviewPanel(
      "lingerWelcome",
      "Linger Quick Start",
      vscode.ViewColumn.One,
      { enableScripts: true }
    );

    panel.webview.html = buildWelcomeHtml(panel.webview, this.extensionContext, getBlockActions());
    panel.webview.onDidReceiveMessage(async (message) => {
      const shouldRender = await this.handleWebviewCommand(message, panel);
      if (shouldRender === true) {
        panel.webview.html = buildWelcomeHtml(panel.webview, this.extensionContext, getBlockActions());
      }
    });
  }

  async showHookStatus() {
    const repoContext = await getRepositoryContext(getActiveResourceUri());

    if (!repoContext) {
      const action = await vscode.window.showWarningMessage(
        "Open a git repository to view Linger hook status.",
        "Open Quick Start"
      );

      if (action === "Open Quick Start") {
        this.showWelcome();
      }
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "lingerHookStatus",
      "Linger Hook Status",
      vscode.ViewColumn.One,
      { enableScripts: true }
    );

    await this.renderHookStatusPanel(panel, repoContext);
    panel.webview.onDidReceiveMessage(async (message) => {
      const shouldRender = await this.handleWebviewCommand(message, panel);
      if (shouldRender === false) {
        return;
      }

      const updatedContext = await getRepositoryContext(getActiveResourceUri()) || repoContext;
      await this.renderHookStatusPanel(panel, updatedContext);
    });
  }

  async renderHookStatusPanel(panel, repoContext) {
    const notes = await this.store.list(repoContext);
    const blockActions = getBlockActions();
    const autoInstallHooks = getConfig().get("autoInstallHooks", true);
    if (autoInstallHooks && normalizeBlockActions(blockActions).length > 0) {
      try {
        await installHooks(repoContext, blockActions);
        this.hooksInstalledFor.set(repoContext.gitDir, getHooksCacheKey(blockActions));
      } catch (error) {
        vscode.window.showWarningMessage(`Linger could not install git hooks: ${error.message}`);
      }
    }

    const hookStatus = await inspectHookStatus(repoContext, blockActions);

    panel.webview.html = buildHookStatusHtml(panel.webview, this.extensionContext, {
      repoContext,
      notes,
      blockActions,
      hookStatus,
      autoInstallHooks
    });
  }

  async handleWebviewCommand(message, panel) {
    const command = typeof message === "string" ? message : message && message.command;
    const mode = message && typeof message === "object" ? message.mode : null;

    switch (command) {
      case "addNote":
        await this.addNote(false);
        return true;
      case "addRequiredNote":
        await this.addNote(true);
        return true;
      case "chooseBlockActions":
        if (mode) {
          await this.applyBlockActions(getBlockActionsFromMode(mode));
        } else {
          await this.chooseBlockActions();
        }
        return true;
      case "showHookStatus":
        await this.showHookStatus();
        return false;
      case "repairHooks":
        await this.repairHooks();
        return true;
      case "removeHooks":
        await this.removeHooks();
        return true;
      case "refresh":
        return true;
      case "close":
        panel.dispose();
        return false;
      default:
        return false;
    }
  }

  async repairHooks() {
    const repoContext = await getRepositoryContext(getActiveResourceUri());
    if (!repoContext) {
      vscode.window.showWarningMessage("Open a git repository before installing Linger hooks.");
      return;
    }

    const blockActions = getBlockActions();
    const results = await installHooks(repoContext, blockActions);
    const installed = results.filter((result) => result.installedManagedHook).map((result) => result.hookName);
    const removed = results.filter((result) => result.removedManagedHook).length;
    const restored = results.filter((result) => result.restoredUserHook).length;
    this.hooksInstalledFor.set(repoContext.gitDir, getHooksCacheKey(blockActions));
    vscode.window.showInformationMessage(
      `Linger hook blocking: ${formatBlockActions(blockActions)}. Installed: ${installed.join(", ") || "none"}. Removed: ${removed}. Restored: ${restored}.`
    );
  }

  async chooseBlockActions() {
    const currentKey = getHooksCacheKey(getBlockActions());
    const options = [
      {
        label: "$(lock) Block Commit and Push",
        description: "Recommended default",
        detail: "Required notes block both git commit and git push.",
        blockActions: ["commit", "push"]
      },
      {
        label: "$(repo-commit) Block Commit Only",
        detail: "Required notes block git commit, but git push is allowed.",
        blockActions: ["commit"]
      },
      {
        label: "$(cloud-upload) Block Push Only",
        detail: "Required notes allow local commits, but block git push.",
        blockActions: ["push"]
      },
      {
        label: "$(unlock) Do Not Block Git",
        detail: "Required notes stay visible but do not block commit or push.",
        blockActions: []
      }
    ].map((option) => ({
      ...option,
      current: getHooksCacheKey(option.blockActions) === currentKey
    }));

    const picked = await showBlockActionsPicker(options);

    if (!picked) {
      return;
    }

    await this.applyBlockActions(picked.blockActions);
  }

  async applyBlockActions(blockActions) {
    await getConfig().update("blockActions", blockActions, vscode.ConfigurationTarget.Workspace);

    const repoContext = await getRepositoryContext(getActiveResourceUri());
    if (!repoContext) {
      vscode.window.showInformationMessage(
        `Linger Required notes will block: ${formatBlockActions(blockActions)}. Open a git repository to apply hook changes.`
      );
      return;
    }

    try {
      const results = await installHooks(repoContext, blockActions);
      this.hooksInstalledFor.set(repoContext.gitDir, getHooksCacheKey(blockActions));
      const installed = results.filter((result) => result.installedManagedHook).map((result) => result.hookName);
      const removed = results.filter((result) => result.removedManagedHook).length;
      const restored = results.filter((result) => result.restoredUserHook).length;
      vscode.window.showInformationMessage(
        `Linger Required notes now block: ${formatBlockActions(blockActions)}. Installed: ${installed.join(", ") || "none"}. Removed: ${removed}. Restored: ${restored}.`
      );
      await this.refresh({ forceReload: true });
    } catch (error) {
      vscode.window.showWarningMessage(`Linger could not update git hooks: ${error.message}`);
    }
  }

  async removeHooks() {
    const repoContext = await getRepositoryContext(getActiveResourceUri());
    if (!repoContext) {
      vscode.window.showWarningMessage("Open a git repository before removing Linger hooks.");
      return;
    }

    const answer = await vscode.window.showWarningMessage(
      "Remove Linger-managed git hooks for this repository and disable automatic hook installation in this workspace?",
      { modal: true },
      "Remove Hooks"
    );

    if (answer !== "Remove Hooks") {
      return;
    }

    await getConfig().update("autoInstallHooks", false, vscode.ConfigurationTarget.Workspace);
    const results = await uninstallHooks(repoContext);
    this.hooksInstalledFor.delete(repoContext.gitDir);

    const removed = results.filter((result) => result.removedManagedHook).length;
    const restored = results.filter((result) => result.restoredUserHook).length;
    vscode.window.showInformationMessage(
      `Linger hooks removed: ${removed}. Restored user hooks: ${restored}.`
    );
  }

  async resolveTargetNote(noteArg, options = {}) {
    const allowPick = options.allowPick !== false;
    const repoContext = this.repoContext || await getRepositoryContext(getActiveResourceUri());
    if (!repoContext) {
      vscode.window.showWarningMessage("Open a git repository before managing Linger notes.");
      return null;
    }

    const notes = await this.store.list(repoContext, {
      branchScoped: true
    });

    const noteId = noteArg && noteArg.id ? noteArg.id : null;
    if (noteId) {
      const note = notes.find((candidate) => candidate.id === noteId);
      return note ? { repoContext, note } : null;
    }

    const editor = vscode.window.activeTextEditor;
    let candidates = notes;
    if (editor && editor.document.uri.scheme === "file") {
      const activeFile = path.relative(repoContext.root, editor.document.uri.fsPath);
      const activeLine = editor.selection.active.line;
      const lineNotes = notes.filter((note) => {
        return note.scope !== "file" && note.filePath === activeFile && note.line === activeLine;
      });
      if (lineNotes.length > 0) {
        candidates = lineNotes;
      }
    }

    if (candidates.length === 0) {
      vscode.window.showInformationMessage("No Linger notes are available on the active branch.");
      return null;
    }

    if (candidates.length === 1 || !allowPick) {
      return { repoContext, note: candidates[0] };
    }

    const picked = await vscode.window.showQuickPick(
      candidates.map((note) => ({
        label: `${note.done ? "[Done] " : ""}${note.required ? "[Required] " : ""}${summarize(note.text)}`,
        description: formatNoteLocation(note),
        note
      })),
      {
        title: "Select Linger Note",
        matchOnDescription: true
      }
    );

    return picked ? { repoContext, note: picked.note } : null;
  }

  async installHooksOnce(repoContext) {
    if (!getConfig().get("autoInstallHooks", true)) {
      return;
    }

    const blockActions = getBlockActions();
    const cacheKey = getHooksCacheKey(blockActions);
    if (this.hooksInstalledFor.get(repoContext.gitDir) === cacheKey) {
      return;
    }

    try {
      await installHooks(repoContext, blockActions);
      this.hooksInstalledFor.set(repoContext.gitDir, cacheKey);
    } catch (error) {
      vscode.window.showWarningMessage(`Linger could not install git hooks: ${error.message}`);
    }
  }

  watchStorage(storagePath) {
    if (this.watchedStoragePath === storagePath) {
      return;
    }

    this.disposeStorageWatcher();
    this.watchedStoragePath = storagePath;

    const listener = () => this.refresh({ forceReload: true });
    fs.watchFile(storagePath, { interval: 500 }, listener);
    this.storageWatcher = {
      dispose: () => fs.unwatchFile(storagePath, listener)
    };
  }

  disposeStorageWatcher() {
    if (this.storageWatcher) {
      this.storageWatcher.dispose();
      this.storageWatcher = null;
    }
    this.watchedStoragePath = null;
  }

  updateStatusBar(repoContext, notes) {
    const inProgressCount = notes.filter((note) => !note.done).length;
    const doneCount = notes.length - inProgressCount;
    const requiredCount = notes.filter((note) => note.required && !note.done).length;
    const blockActions = getBlockActions();
    const blockBadge = formatBlockBadge(blockActions);

    this.statusBar.text = requiredCount > 0
      ? `$(shield) Linger: ${requiredCount} Required`
      : `$(note) Linger: ${inProgressCount} In Progress`;
    this.statusBar.tooltip = [
      repoContext.branch,
      `${inProgressCount} in progress, ${doneCount} done`,
      repoContext.storagePath
    ].filter(Boolean).join("\n");

    this.blockStatusBar.text = `$(settings-gear) Block: ${blockBadge}`;
    this.blockStatusBar.tooltip = [
      "Linger Required note blocking",
      `Current mode: ${formatBlockActions(blockActions)}`,
      "Click to choose commit, push, both, or none."
    ].join("\n");
    this.statusBar.show();
    this.blockStatusBar.show();
  }
}

function activate(context) {
  const controller = new LingerController(context);
  controller.activate();
}

function deactivate() {}

function getActiveResourceUri() {
  const editor = vscode.window.activeTextEditor;
  return editor && editor.document.uri.scheme === "file" ? editor.document.uri : null;
}

function getConfig() {
  return vscode.workspace.getConfiguration("linger");
}

function getBlockActions() {
  return normalizeBlockActions(getConfig().get("blockActions", ["commit", "push"]));
}

function getHooksCacheKey(blockActions) {
  return normalizeBlockActions(blockActions).sort().join(",");
}

function formatBlockActions(blockActions) {
  const actions = normalizeBlockActions(blockActions);

  if (actions.length === 0) {
    return "none";
  }

  return actions.join(" and ");
}

function formatBlockBadge(blockActions) {
  const actions = normalizeBlockActions(blockActions);

  if (actions.includes("commit") && actions.includes("push")) {
    return "C+P";
  }

  if (actions.includes("commit")) {
    return "C";
  }

  if (actions.includes("push")) {
    return "P";
  }

  return "Off";
}

function getBlockMode(blockActions) {
  const actions = normalizeBlockActions(blockActions);

  if (actions.includes("commit") && actions.includes("push")) {
    return "cp";
  }

  if (actions.includes("commit")) {
    return "c";
  }

  if (actions.includes("push")) {
    return "p";
  }

  return "off";
}

function getBlockActionsFromMode(mode) {
  if (mode === "cp") {
    return ["commit", "push"];
  }

  if (mode === "c") {
    return ["commit"];
  }

  if (mode === "p") {
    return ["push"];
  }

  return [];
}

function showBlockActionsPicker(options) {
  return new Promise((resolve) => {
    const quickPick = vscode.window.createQuickPick();
    let settled = false;
    const items = options.map((option) => ({
      ...option,
      label: option.current ? `$(check) ${option.label}` : `     ${option.label}`,
      description: option.current
        ? [option.description, "Current"].filter(Boolean).join(" - ")
        : option.description,
      detail: `${option.detail} Badge: [${formatBlockBadge(option.blockActions)}]`
    }));
    const activeItem = items.find((item) => item.current);

    quickPick.title = "Linger Required Notes";
    quickPick.placeholder = "Choose which git actions Required notes should block.";
    quickPick.items = items;
    quickPick.ignoreFocusOut = true;
    if (activeItem) {
      quickPick.activeItems = [activeItem];
    }

    quickPick.onDidAccept(() => {
      const picked = quickPick.selectedItems[0] || quickPick.activeItems[0];
      settled = true;
      quickPick.hide();
      resolve(picked || null);
    });
    quickPick.onDidHide(() => {
      quickPick.dispose();
      if (!settled) {
        resolve(null);
      }
    });
    quickPick.show();
  });
}

function buildWelcomeHtml(webview, extensionContext, blockActions) {
  const version = extensionContext.extension.packageJSON.version || "";
  const nonce = getNonce();
  const activeMode = getBlockMode(blockActions);

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <title>Welcome — Linger</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

      :root {
        color-scheme: light dark;
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      }

      body {
        padding: 24px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-height: 100vh;
      }

      code {
        font-family: var(--vscode-editor-font-family);
        font-size: 11px;
        background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.15));
        padding: 1px 5px;
        border-radius: 3px;
      }

      strong { font-weight: 600; }

      /* ── Panel ── */
      .panel {
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-panel-border);
        border-radius: 8px;
        overflow: hidden;
      }

      .divider { height: 1px; background: var(--vscode-panel-border); }

      /* ── Buttons ── */
      .btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 500;
        padding: 5px 13px;
        border-radius: 4px;
        cursor: pointer;
        font-family: var(--vscode-font-family);
        white-space: nowrap;
        border: 1px solid transparent;
        line-height: 1.4;
      }
      .btn svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; }
      .btn.p { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
      .btn.p:hover { background: var(--vscode-button-hoverBackground); }
      .btn.s { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border-color: var(--vscode-panel-border); }
      .btn.s:hover { background: var(--vscode-button-secondaryHoverBackground); }
      .btn.g { background: transparent; color: var(--vscode-descriptionForeground); border-color: var(--vscode-panel-border); }
      .btn.g:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-foreground); }

      /* ── Hero ── */
      .hero { padding: 26px 24px 22px; }
      .hero-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 22px; }
      .wordmark { display: flex; align-items: center; gap: 9px; }
      .wm-icon {
        width: 30px; height: 30px; border-radius: 6px;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        display: flex; align-items: center; justify-content: center; flex-shrink: 0;
      }
      .wm-icon svg { width: 17px; height: 17px; stroke: currentColor; fill: none; stroke-width: 1.35; stroke-linecap: round; stroke-linejoin: round; }
      .wm-label { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
      .wm-ver { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 1px; }
      .hero-eyebrow { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--vscode-descriptionForeground); margin-bottom: 8px; }
      .hero-heading { font-size: 21px; font-weight: 700; line-height: 1.24; letter-spacing: -0.02em; max-width: 500px; margin-bottom: 10px; }
      .hero-heading em { font-style: normal; color: var(--vscode-descriptionForeground); }
      .hero-body { font-size: 12px; color: var(--vscode-descriptionForeground); line-height: 1.65; max-width: 490px; margin-bottom: 20px; }
      .hero-body code { color: var(--vscode-foreground); }
      .hero-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

      /* ── Workflow ── */
      .workflow-wrap { padding: 20px 24px; }
      .s-label { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--vscode-descriptionForeground); margin-bottom: 14px; }
      .steps { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .step { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 14px 16px; }
      .step-accent { border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground, #f14c4c)); }
      .step-num { font-size: 11px; font-weight: 700; color: var(--vscode-descriptionForeground); letter-spacing: 0.04em; margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
      .step-title { font-size: 12px; font-weight: 600; margin-bottom: 5px; line-height: 1.3; }
      .step-title code { color: var(--vscode-foreground); }
      .step-desc { font-size: 11px; color: var(--vscode-descriptionForeground); line-height: 1.55; }
      .step-desc code { color: var(--vscode-foreground); }

      /* ── Badges ── */
      .badge-r {
        display: inline-flex; align-items: center;
        font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 3px;
        letter-spacing: 0.03em; font-family: var(--vscode-editor-font-family);
        background: var(--vscode-inputValidation-errorBackground, rgba(241,76,76,0.14));
        color: var(--vscode-errorForeground, #f14c4c);
        border: 1px solid var(--vscode-inputValidation-errorBorder, rgba(241,76,76,0.4));
        vertical-align: middle; margin-left: 3px;
      }
      .badge-ln {
        display: inline-flex; align-items: center;
        font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 3px;
        letter-spacing: 0.03em; font-family: var(--vscode-editor-font-family);
        background: transparent; color: var(--vscode-foreground);
        border: 1px solid var(--vscode-panel-border);
        vertical-align: middle; margin-left: 3px;
      }
      .badge-optional {
        display: inline-flex; align-items: center;
        font-size: 10px; font-weight: 500; padding: 1px 7px; border-radius: 20px;
        font-family: var(--vscode-font-family);
        background: transparent; color: var(--vscode-descriptionForeground);
        border: 1px solid var(--vscode-panel-border);
        vertical-align: middle; text-transform: none; letter-spacing: 0; margin-left: 5px;
      }

      /* ── Blocking ── */
      .blocking-wrap { padding: 18px 24px; }
      .blocking-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; flex-wrap: wrap; }
      .blocking-title { font-size: 12px; font-weight: 600; margin-bottom: 3px; display: flex; align-items: center; }
      .blocking-desc { font-size: 11px; color: var(--vscode-descriptionForeground); line-height: 1.5; }
      .blocking-actions { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
      .modes { display: flex; gap: 6px; flex-wrap: wrap; }
      .mode {
        display: inline-flex; align-items: center; gap: 5px;
        font-size: 11px; padding: 5px 11px; border-radius: 4px;
        border: 1px solid var(--vscode-panel-border);
        background: transparent; cursor: pointer;
        font-family: var(--vscode-font-family); color: var(--vscode-foreground);
      }
      .mode code { background: none; padding: 0; font-weight: 700; color: inherit; font-size: 11px; }
      .mode-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--vscode-panel-border); flex-shrink: 0; }
      .mode.active { border-color: var(--vscode-testing-iconPassed, #3fb950); background: var(--vscode-testing-passedBackground, rgba(63,185,80,0.08)); }
      .mode.active .mode-dot { background: var(--vscode-testing-iconPassed, #3fb950); }

      /* ── Trust strip ── */
      .trust-strip { padding: 12px 24px; display: flex; align-items: center; flex-wrap: wrap; }
      .trust-item {
        display: flex; align-items: center; gap: 5px;
        font-size: 11px; color: var(--vscode-descriptionForeground);
        padding-right: 16px; margin-right: 16px;
        border-right: 1px solid var(--vscode-panel-border);
      }
      .trust-item:last-child { border-right: none; padding-right: 0; margin-right: 0; }
      .trust-item svg { flex-shrink: 0; stroke: var(--vscode-testing-iconPassed, #3fb950); fill: none; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
      .trust-item code { color: var(--vscode-foreground); }
    </style>
  </head>
  <body>

    <div class="panel">
      <div class="hero">
        <div class="hero-top">
            <div class="wordmark">
              <div class="wm-icon">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5.25 2.75h9.4l4.1 4.1v11.9a2.5 2.5 0 0 1-2.5 2.5h-11a2.5 2.5 0 0 1-2.5-2.5V5.25a2.5 2.5 0 0 1 2.5-2.5Z"/>
                <path d="M14.65 2.75V6.5a.85.85 0 0 0 .85.85h3.25"/>
                <path d="M6.5 10.2h9.2"/>
                <path d="M6.5 14h7.2"/>
              </svg>
            </div>
            <div>
              <div class="wm-label">Linger</div>
              <div class="wm-ver">${version ? `v${escapeHtml(version)} &middot; ` : ""}Cursor &amp; VS Code</div>
            </div>
          </div>
        </div>
        <div class="hero-eyebrow">Branch-scoped dev notes</div>
        <div class="hero-heading">
          The notes you mean to act&nbsp;on —<br>
          <em>right branch, right line, gone when you're done.</em>
        </div>
        <div class="hero-body">
          Add a note on any line or file. It knows which repo, branch, file, and line you meant — and stays out of the way when you switch branches.
          Mark anything <strong>Required</strong> and Linger can hold <code>git commit</code> or <code>git push</code> until it's resolved.
        </div>
        <div class="hero-actions">
          <button class="btn g" data-command="showHookStatus">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            Hook status
          </button>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="workflow-wrap">
        <div class="s-label">How it works</div>
        <div class="steps">
          <div class="step">
            <div class="step-num">01 — Add</div>
            <div class="step-title">Right-click in an editor, or use the command palette</div>
            <div class="step-desc">Run <code>Linger: Add Note at Cursor</code> from a real file editor, then choose the current line or whole file. Explorer badges show <span class="badge-ln">LN</span> and <span class="badge-r">R!</span>.</div>
          </div>
          <div class="step step-accent">
            <div class="step-num">02 — Block <span class="badge-optional">optional</span></div>
            <div class="step-title">Mark it Required <span class="badge-r">R!</span> to hold the gate</div>
            <div class="step-desc">Required notes can block <code>commit</code>, <code>push</code>, or both. Linger prints what's unresolved in the terminal.</div>
          </div>
          <div class="step">
            <div class="step-num">03 — Review</div>
            <div class="step-title">Activity bar shows everything in progress</div>
            <div class="step-desc">Jump to any note, edit, mark done, or reopen. Status bar shows your count and blocking mode at all times.</div>
          </div>
          <div class="step">
            <div class="step-num">04 — Switch</div>
            <div class="step-title">Change branches — notes stay with their branch</div>
            <div class="step-desc">Notes on <code>feature/x</code> stay there and do not appear on <code>main</code>. Context stays branch-correct.</div>
          </div>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="blocking-wrap">
        <div class="blocking-top">
          <div>
            <div class="blocking-title">
              Git blocking mode
              <span class="badge-optional">optional</span>
            </div>
            <div class="blocking-desc">What Required notes block. Change anytime from the status bar or command palette.</div>
          </div>
          <div class="blocking-actions">
            <button class="btn s" data-command="chooseBlockActions">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              Choose blocking
            </button>
          </div>
        </div>
        <div class="modes">
          <div class="mode${activeMode === "cp" ? " active" : ""}" data-mode="cp"><span class="mode-dot"></span><code>C+P</code> commit &amp; push</div>
          <div class="mode${activeMode === "c" ? " active" : ""}" data-mode="c"><span class="mode-dot"></span><code>C</code> commit only</div>
          <div class="mode${activeMode === "p" ? " active" : ""}" data-mode="p"><span class="mode-dot"></span><code>P</code> push only</div>
          <div class="mode${activeMode === "off" ? " active" : ""}" data-mode="off"><span class="mode-dot"></span><code>Off</code> visible, not blocking</div>
        </div>
      </div>
      <div class="divider"></div>
      <div class="trust-strip">
        <div class="trust-item">
          <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
          Stored in <code>.git/linger</code> — never committed
        </div>
        <div class="trust-item">
          <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
          No account &middot; no telemetry &middot; no cloud
        </div>
        <div class="trust-item">
          <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
          Hooks wrap existing &middot; restore on removal
        </div>
      </div>
    </div>

    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();

      document.querySelectorAll("[data-command]").forEach((btn) => {
        btn.addEventListener("click", () => {
          vscode.postMessage({ command: btn.dataset.command });
        });
      });

      document.querySelectorAll(".mode").forEach((pill) => {
        pill.addEventListener("click", () => {
          document.querySelectorAll(".mode").forEach((p) => p.classList.remove("active"));
          pill.classList.add("active");
          vscode.postMessage({ command: "chooseBlockActions", mode: pill.dataset.mode });
        });
      });
    </script>
  </body>
</html>`;

  return html;
}

function buildWelcomeWebviewHtml(webview, title, body) {
  const nonce = getNonce();

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <title>${escapeHtml(title)}</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

      :root {
        color-scheme: light dark;
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
      }

      code {
        font-family: var(--vscode-editor-font-family);
        font-size: 11px;
        background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.15));
        padding: 1px 5px;
        border-radius: 3px;
      }

      strong { font-weight: 600; }

      .root {
        padding: 24px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-height: 100vh;
        background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      }

      /* ── Panel ── */
      .panel {
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-panel-border);
        border-radius: 8px;
        overflow: hidden;
      }

      .divider { height: 1px; background: var(--vscode-panel-border); }

      /* ── Buttons ── */
      .btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 500;
        padding: 5px 13px;
        border-radius: 4px;
        cursor: pointer;
        font-family: var(--vscode-font-family);
        white-space: nowrap;
        border: 1px solid transparent;
        line-height: 1.4;
      }

      .btn.p {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
      }
      .btn.p:hover { background: var(--vscode-button-hoverBackground); }

      .btn.s {
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
        border-color: var(--vscode-panel-border);
      }
      .btn.s:hover { background: var(--vscode-button-secondaryHoverBackground); }

      .btn.g {
        background: transparent;
        color: var(--vscode-descriptionForeground);
        border-color: var(--vscode-panel-border);
      }
      .btn.g:hover {
        background: var(--vscode-list-hoverBackground);
        color: var(--vscode-foreground);
      }

      /* ── Hero ── */
      .hero { padding: 26px 24px 22px; }

      .hero-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 22px; }

      .wordmark { display: flex; align-items: center; gap: 9px; }

      .wm-icon {
        width: 30px;
        height: 30px;
        border-radius: 6px;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .wm-label { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
      .wm-ver   { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 1px; }

      .hero-eyebrow {
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--vscode-descriptionForeground);
        margin-bottom: 8px;
      }

      .hero-heading {
        font-size: 21px;
        font-weight: 700;
        line-height: 1.24;
        letter-spacing: -0.02em;
        max-width: 500px;
        margin-bottom: 10px;
      }

      .hero-heading em {
        font-style: normal;
        color: var(--vscode-descriptionForeground);
      }

      .hero-body {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        line-height: 1.65;
        max-width: 490px;
        margin-bottom: 20px;
      }

      .hero-body code { color: var(--vscode-foreground); }

      .hero-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

      /* ── Workflow ── */
      .workflow-wrap { padding: 20px 24px; }

      .s-label {
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--vscode-descriptionForeground);
        margin-bottom: 14px;
      }

      .steps {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }

      .step {
        border: 1px solid var(--vscode-panel-border);
        border-radius: 6px;
        padding: 14px 16px;
      }

      .step-accent {
        border-color: color-mix(in srgb, var(--vscode-errorForeground, #f14c4c) 35%, var(--vscode-panel-border));
      }

      .step-num {
        font-size: 11px;
        font-weight: 700;
        color: var(--vscode-descriptionForeground);
        letter-spacing: 0.04em;
        margin-bottom: 8px;
        display: flex;
        align-items: center;
        gap: 6px;
      }

      .step-title {
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 5px;
        line-height: 1.3;
      }

      .step-title code { color: var(--vscode-foreground); }

      .step-desc {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        line-height: 1.55;
      }

      .step-desc code { color: var(--vscode-foreground); }

      /* ── Badges ── */
      .badge-r {
        display: inline-flex;
        align-items: center;
        font-size: 10px;
        font-weight: 700;
        padding: 1px 6px;
        border-radius: 3px;
        letter-spacing: 0.03em;
        font-family: var(--vscode-editor-font-family);
        background: color-mix(in srgb, var(--vscode-errorForeground, #f14c4c) 14%, transparent);
        color: var(--vscode-errorForeground, #f14c4c);
        border: 1px solid color-mix(in srgb, var(--vscode-errorForeground, #f14c4c) 28%, transparent);
        vertical-align: middle;
        margin-left: 3px;
      }

      .badge-ln {
        display: inline-flex;
        align-items: center;
        font-size: 10px;
        font-weight: 700;
        padding: 1px 6px;
        border-radius: 3px;
        letter-spacing: 0.03em;
        font-family: var(--vscode-editor-font-family);
        background: transparent;
        color: var(--vscode-foreground);
        border: 1px solid var(--vscode-panel-border);
        vertical-align: middle;
        margin-left: 3px;
      }

      .badge-optional {
        display: inline-flex;
        align-items: center;
        font-size: 10px;
        font-weight: 500;
        padding: 1px 7px;
        border-radius: 20px;
        font-family: var(--vscode-font-family);
        background: transparent;
        color: var(--vscode-descriptionForeground);
        border: 1px solid var(--vscode-panel-border);
        vertical-align: middle;
        letter-spacing: 0;
        text-transform: none;
      }

      /* ── Blocking ── */
      .blocking-wrap { padding: 18px 24px; }

      .blocking-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 14px;
        flex-wrap: wrap;
      }

      .blocking-title {
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 3px;
        display: flex;
        align-items: center;
      }

      .blocking-desc {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        line-height: 1.5;
      }

      .blocking-actions { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }

      .modes { display: flex; gap: 6px; flex-wrap: wrap; }

      .mode {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        padding: 5px 11px;
        border-radius: 4px;
        border: 1px solid var(--vscode-panel-border);
        background: transparent;
        cursor: pointer;
        font-family: var(--vscode-font-family);
        color: var(--vscode-foreground);
      }

      .mode code {
        background: none;
        padding: 0;
        font-weight: 700;
        color: inherit;
      }

      .mode-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--vscode-panel-border);
        flex-shrink: 0;
      }

      .mode.active {
        border-color: var(--vscode-testing-iconPassed, #3fb950);
        background: color-mix(in srgb, var(--vscode-testing-iconPassed, #3fb950) 8%, transparent);
      }

      .mode.active .mode-dot { background: var(--vscode-testing-iconPassed, #3fb950); }

      /* ── Trust strip ── */
      .trust-strip {
        padding: 12px 24px;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0;
      }

      .trust-item {
        display: flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        padding-right: 16px;
        margin-right: 16px;
        border-right: 1px solid var(--vscode-panel-border);
      }

      .trust-item:last-child { border-right: none; padding-right: 0; margin-right: 0; }

      .trust-item svg {
        flex-shrink: 0;
        stroke: var(--vscode-testing-iconPassed, #3fb950);
      }

      .trust-item code { color: var(--vscode-foreground); }
    </style>
  </head>
  <body>
    ${body}
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();

      document.querySelectorAll("[data-command]").forEach((btn) => {
        btn.addEventListener("click", () => {
          vscode.postMessage({ command: btn.dataset.command });
        });
      });

      document.querySelectorAll(".mode").forEach((pill) => {
        pill.addEventListener("click", () => {
          document.querySelectorAll(".mode").forEach((p) => p.classList.remove("active"));
          pill.classList.add("active");
          vscode.postMessage({ command: "chooseBlockActions", mode: pill.dataset.mode });
        });
      });
    </script>
  </body>
</html>`;
}

function buildHookStatusHtml(webview, extensionContext, data) {
  const { repoContext, notes, blockActions, hookStatus, autoInstallHooks } = data;
  const inProgressCount = notes.filter((note) => !note.done).length;
  const doneCount = notes.length - inProgressCount;
  const requiredCount = notes.filter((note) => note.required && !note.done).length;
  const version = extensionContext.extension.packageJSON.version || "";

  const { healthTitle, healthSub, healthDotClass } = getHealthDisplay(hookStatus);

  const hookRows = hookStatus.lingerHooks.map((hook) => `
    <tr>
      <td><code>${escapeHtml(hook.hookName)}</code></td>
      <td>${checkIcon(hook.desired)}</td>
      <td>${checkIcon(hook.exists)}</td>
      <td>${checkIcon(hook.checksLinger)}</td>
    </tr>
  `).join("");

  const wrapperContent = hookStatus.wrapperHooks.length > 0
    ? `<ul style="padding-left:16px;display:flex;flex-direction:column;gap:4px">${
        hookStatus.wrapperHooks.map((h) =>
          `<li style="font-size:12px"><code>${escapeHtml(h.hookName)}</code></li>`
        ).join("")
      }</ul>`
    : `<p class="empty-state">No wrappers detected — no pre-existing hooks found in the previous path.</p>`;

  const issueItems = [
    ...hookStatus.missingDesiredHooks.map((h) =>
      `Missing or stale ${h.hookName} hook for ${h.action}.`
    ),
    ...hookStatus.staleBlockingHooks.map((h) =>
      `${h.hookName} still checks Linger even though ${h.action} blocking is off.`
    ),
  ];

  const diagnosticsContent = issueItems.length > 0
    ? issueItems.map((item) => `
        <div class="issue-item">
          <span class="issue-dot"></span>
          <span>${escapeHtml(item)}</span>
        </div>`
      ).join("")
    : `<p class="empty-state">No issues for the current blocking mode.</p>`;

  const blockingLabel = `${escapeHtml(formatBlockBadge(blockActions))}`;
  const blockingDetail = escapeHtml(formatBlockActions(blockActions));

  const body = `
    <div class="root">

      <div class="panel">
        <div class="header">
          <div class="health-dot ${healthDotClass}"></div>
          <div class="header-text">
            <div class="header-title">${escapeHtml(healthTitle)}</div>
            <div class="header-sub">${escapeHtml(healthSub)}</div>
          </div>
          ${version ? `<div class="header-badge">Linger v${escapeHtml(version)}</div>` : ""}
        </div>
        <div class="divider"></div>
        <div class="action-strip">
          <button class="btn primary" data-command="repairHooks">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
            Repair hooks
          </button>
          <button class="btn" data-command="chooseBlockActions">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            Choose blocking
          </button>
          <button class="btn ghost" data-command="refresh">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            Refresh
          </button>
          <button class="btn-danger" data-command="removeHooks">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
            Remove hooks
          </button>
        </div>
      </div>

      <div class="panel">
        <div class="stats-row">
          <div class="stat">
            <div class="stat-label">Branch</div>
            <div class="stat-value"><code>${escapeHtml(repoContext.branch)}</code></div>
            <div class="stat-meta">${escapeHtml(repoContext.root)}</div>
          </div>
          <div class="stat">
            <div class="stat-label">Notes</div>
            <div class="stat-value">${inProgressCount}</div>
            <div class="stat-meta">in progress · ${requiredCount} required · ${doneCount} done</div>
          </div>
          <div class="stat">
            <div class="stat-label">Blocking mode</div>
            <div class="stat-value"><code style="font-size:13px">${blockingLabel}</code></div>
            <div class="stat-meta">${blockingDetail} · auto-install ${autoInstallHooks ? "on" : "off"}</div>
          </div>
          <div class="stat">
            <div class="stat-label">Hook path</div>
            <div class="stat-value" style="font-size:13px">${hookStatus.isUsingManagedHooks ? "Managed" : "External"}</div>
            <div class="stat-meta">${hookStatus.isUsingManagedHooks ? "by Linger" : "not using Linger path"}</div>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="section-label">Hook paths</div>
        <div class="kv-list">
          ${kvRow("core.hooksPath", hookStatus.currentHooksPath || "(default .git/hooks)", true)}
          ${kvRow("Resolved current path", hookStatus.currentHooksPathResolved, true)}
          ${kvRow("Managed hook dir", hookStatus.managedHooksDir, true)}
          ${kvRow("Previous path", hookStatus.previousHooksPath || "(default .git/hooks)", false)}
          <div class="kv-row">
            <span class="kv-key">State file</span>
            <span class="kv-val plain">
              ${escapeHtml(hookStatus.hooksStatePath)}
              &nbsp;<span class="state-pill ${hookStatus.stateExists ? "present" : "absent"}">
                ${hookStatus.stateExists
                  ? `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg> present`
                  : "absent"}
              </span>
            </span>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="section-label">Managed required hooks</div>
        <table>
          <thead>
            <tr>
              <th>Hook</th>
              <th>Selected</th>
              <th>File exists</th>
              <th>Checks Linger</th>
            </tr>
          </thead>
          <tbody>${hookRows}</tbody>
        </table>
      </div>

      <div class="panel">
        <div class="two-col">
          <div class="col">
            <div class="section-label" style="padding-left:0">Hook wrappers</div>
            ${wrapperContent}
          </div>
          <div class="col">
            <div class="section-label" style="padding-left:0">Diagnostics</div>
            ${diagnosticsContent}
          </div>
        </div>
      </div>

    </div>
  `;

  return buildWebviewHtml(webview, "Hook Status — Linger", body);
}

function kvRow(label, value, copyable = false) {
  const safeVal = escapeHtml(value);
  if (copyable) {
    return `
      <div class="kv-row">
        <span class="kv-key">${escapeHtml(label)}</span>
        <span class="kv-val">
          <span class="kv-text">${safeVal}</span>
          <button class="copy-btn" data-copy="${safeVal}" title="Copy" aria-label="Copy ${escapeHtml(label)}">
            <svg class="copy-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            <svg class="check-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:none"><polyline points="20 6 9 17 4 12"/></svg>
          </button>
        </span>
      </div>`;
  }
  return `
    <div class="kv-row">
      <span class="kv-key">${escapeHtml(label)}</span>
      <span class="kv-val plain" style="color:var(--vscode-descriptionForeground)">${safeVal}</span>
    </div>`;
}

function checkIcon(value) {
  if (value) {
    return `<span class="check yes" aria-label="Yes">
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
    </span>`;
  }
  return `<span class="check no" aria-label="No">
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>
  </span>`;
}

function getHealthDisplay(hookStatus) {
  const { health, lingerHooks } = hookStatus;
  const activeHooks = lingerHooks.filter((h) => h.desired && h.exists && h.checksLinger);
  const hookNames = activeHooks.map((h) => h.hookName).join(" · ");

  if (health === "healthy") {
    return {
      healthTitle: "All hooks healthy",
      healthSub: hookNames
        ? `${hookNames} — installed and active for this repository`
        : hookStatus.summary,
      healthDotClass: "healthy",
    };
  }
  if (health === "disabled") {
    return {
      healthTitle: "Git blocking off",
      healthSub: hookStatus.summary,
      healthDotClass: "neutral",
    };
  }
  if (health === "not-installed") {
    return {
      healthTitle: "Hooks not installed",
      healthSub: "Run Repair hooks to install for this repository",
      healthDotClass: "warn",
    };
  }
  return {
    healthTitle: "Hooks need repair",
    healthSub: hookStatus.summary,
    healthDotClass: "warn",
  };
}

function buildWebviewHtml(webview, title, body) {
  const nonce = getNonce();

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <title>${escapeHtml(title)}</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

      :root {
        color-scheme: light dark;
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
      }

      code {
        font-family: var(--vscode-editor-font-family);
        word-break: break-all;
      }

      .root {
        padding: 20px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        background: var(--vscode-sideBar-background, var(--vscode-editor-background));
        min-height: 100vh;
      }

      /* ── Panel ── */
      .panel {
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-panel-border);
        border-radius: 8px;
        overflow: hidden;
      }

      .divider { height: 1px; background: var(--vscode-panel-border); }

      /* ── Header ── */
      .header {
        padding: 18px 20px;
        display: flex;
        align-items: center;
        gap: 14px;
      }

      .health-dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .health-dot.healthy { background: var(--vscode-testing-iconPassed, #3fb950); }
      .health-dot.warn    { background: var(--vscode-testing-iconQueued, #d29922); }
      .health-dot.neutral { background: var(--vscode-descriptionForeground); }

      .header-text { flex: 1; min-width: 0; }
      .header-title { font-size: 14px; font-weight: 600; line-height: 1.2; }
      .header-sub {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        margin-top: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .header-badge {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        background: transparent;
        border: 1px solid var(--vscode-panel-border);
        border-radius: 20px;
        padding: 3px 10px;
        white-space: nowrap;
        flex-shrink: 0;
      }

      /* ── Action strip ── */
      .action-strip {
        padding: 10px 20px;
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 500;
        padding: 5px 12px;
        border-radius: 4px;
        cursor: pointer;
        border: 1px solid var(--vscode-button-border, var(--vscode-panel-border));
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
        font-family: var(--vscode-font-family);
        white-space: nowrap;
      }
      .btn:hover { background: var(--vscode-button-secondaryHoverBackground); }

      .btn.primary {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: transparent;
      }
      .btn.primary:hover { background: var(--vscode-button-hoverBackground); }

      .btn.ghost {
        border-color: transparent;
        background: transparent;
        color: var(--vscode-descriptionForeground);
      }
      .btn.ghost:hover {
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-foreground);
      }

      .btn-danger {
        margin-left: auto;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 500;
        padding: 5px 12px;
        border-radius: 4px;
        cursor: pointer;
        border: 1px solid var(--vscode-errorForeground);
        background: transparent;
        color: var(--vscode-errorForeground);
        font-family: var(--vscode-font-family);
      }
      .btn-danger:hover { background: color-mix(in srgb, var(--vscode-errorForeground) 10%, transparent); }

      /* ── Stats row ── */
      .stats-row {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
      }

      .stat {
        padding: 14px 20px;
        border-right: 1px solid var(--vscode-panel-border);
      }
      .stat:last-child { border-right: none; }

      .stat-label {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        margin-bottom: 4px;
      }
      .stat-value { font-size: 19px; font-weight: 600; line-height: 1; }
      .stat-value code { font-size: 12px; font-weight: 400; }
      .stat-meta { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 4px; }

      /* ── Section label ── */
      .section-label {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--vscode-descriptionForeground);
        padding: 14px 20px 8px;
      }

      /* ── KV list ── */
      .kv-list { padding: 0 20px 16px; display: flex; flex-direction: column; gap: 7px; }

      .kv-row { display: flex; align-items: baseline; gap: 12px; font-size: 12px; }
      .kv-key {
        color: var(--vscode-descriptionForeground);
        min-width: 172px;
        flex-shrink: 0;
      }
      .kv-val {
        display: flex;
        align-items: center;
        gap: 6px;
        font-family: var(--vscode-editor-font-family);
        font-size: 11px;
        word-break: break-all;
        min-width: 0;
      }
      .kv-val.plain {
        font-family: var(--vscode-font-family);
        font-size: 12px;
      }

      .copy-btn {
        opacity: 0;
        flex-shrink: 0;
        cursor: pointer;
        background: none;
        border: none;
        padding: 2px;
        color: var(--vscode-descriptionForeground);
        border-radius: 3px;
        display: inline-flex;
        align-items: center;
      }
      .kv-row:hover .copy-btn { opacity: 1; }
      .copy-btn:hover {
        color: var(--vscode-foreground);
        background: var(--vscode-toolbar-hoverBackground);
      }

      .state-pill {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        font-size: 11px;
        font-weight: 500;
        padding: 2px 8px;
        border-radius: 20px;
        font-family: var(--vscode-font-family);
        white-space: nowrap;
      }
      .state-pill.present {
        background: color-mix(in srgb, var(--vscode-testing-iconPassed, #3fb950) 15%, transparent);
        color: var(--vscode-testing-iconPassed, #3fb950);
      }
      .state-pill.absent {
        background: transparent;
        color: var(--vscode-descriptionForeground);
        border: 1px solid var(--vscode-panel-border);
      }

      /* ── Table ── */
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      thead th {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--vscode-descriptionForeground);
        padding: 8px 20px;
        text-align: left;
        border-bottom: 1px solid var(--vscode-panel-border);
        background: var(--vscode-sideBar-background, rgb(241, 156, 156));
      }
      thead th:not(:first-child) { text-align: center; width: 100px; }
      tbody td {
        font-size: 12px;
        padding: 9px 20px;
        border-bottom: 1px solid var(--vscode-panel-border);
        vertical-align: middle;
      }
      tbody tr:last-child td { border-bottom: none; }
      tbody td:not(:first-child) { text-align: center; }
      tbody tr:hover td { background: var(--vscode-list-hoverBackground); }

      .check {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        border-radius: 50%;
      }
      .check.yes {
        background: color-mix(in srgb, var(--vscode-testing-iconPassed, #3fb950) 15%, transparent);
        color: var(--vscode-testing-iconPassed, #3fb950);
      }
      .check.no {
        background: transparent;
        color: var(--vscode-descriptionForeground);
        border: 1px solid var(--vscode-panel-border);
      }

      /* ── Two col ── */
      .two-col { display: grid; grid-template-columns: 1fr 1fr; }
      .two-col .col { padding: 0 20px 16px; }
      .two-col .col:first-child { border-right: 1px solid var(--vscode-panel-border); }

      /* ── States ── */
      .empty-state { font-size: 12px; color: var(--vscode-descriptionForeground); line-height: 1.5; }

      .issue-item {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        font-size: 12px;
        color: var(--vscode-testing-iconQueued, #d29922);
        padding: 5px 0;
        border-bottom: 1px solid var(--vscode-panel-border);
        line-height: 1.4;
      }
      .issue-item:last-child { border-bottom: none; }
      .issue-dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: var(--vscode-testing-iconQueued, #d29922);
        flex-shrink: 0;
        margin-top: 5px;
      }
    </style>
  </head>
  <body>
    ${body}
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();

      document.querySelectorAll("[data-command]").forEach((btn) => {
        btn.addEventListener("click", () => {
          vscode.postMessage({ command: btn.dataset.command });
        });
      });

      document.querySelectorAll(".copy-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const text = btn.dataset.copy;
          navigator.clipboard.writeText(text).catch(() => {});
          const copyIcon  = btn.querySelector(".copy-icon");
          const checkIcon = btn.querySelector(".check-icon");
          if (copyIcon && checkIcon) {
            copyIcon.style.display  = "none";
            checkIcon.style.display = "";
            setTimeout(() => {
              copyIcon.style.display  = "";
              checkIcon.style.display = "none";
            }, 1200);
          }
        });
      });
    </script>
  </body>
</html>`;
}

function getHookHealthMeta(health) {
  if (health === "healthy")      return { label: "Healthy",        className: "good"    };
  if (health === "disabled")     return { label: "Git Blocking Off", className: "neutral" };
  if (health === "not-installed") return { label: "Not Installed",  className: "warn"    };
  return { label: "Needs Repair", className: "warn" };
}

function escapeHtml(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getNonce() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let nonce = "";

  for (let index = 0; index < 32; index += 1) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }

  return nonce;
}

async function pickNoteScope(filePath, line) {
  const picked = await vscode.window.showQuickPick(
    [
      {
        label: "$(list-selection) Current Line",
        description: `${filePath}:${line + 1}`,
        detail: "Show a Linger decoration on this editor line.",
        scope: "line"
      },
      {
        label: "$(file) Whole File",
        description: filePath,
        detail: "Show a Linger badge on this file in Explorer.",
        scope: "file"
      }
    ],
    {
      title: "Attach Linger Note",
      placeHolder: "Choose whether this note belongs to the current line or the whole file.",
      ignoreFocusOut: true
    }
  );

  return picked ? picked.scope : null;
}

function formatNoteLocation(note) {
  if (note.scope === "file") {
    return `${note.filePath} (file)`;
  }

  return `${note.filePath}:${note.line + 1}`;
}

function summarize(text) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  return compact.length > 64 ? `${compact.slice(0, 63)}...` : compact;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

module.exports = {
  activate,
  deactivate
};
