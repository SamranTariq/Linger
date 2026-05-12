"use strict";

const path = require("path");
const fs = require("fs");
const vscode = require("vscode");
const { getRepositoryContext } = require("./git");
const { installHooks, uninstallHooks } = require("./hooks");
const { NotesStore } = require("./store");
const { DecorationManager } = require("./decorations");
const { FileDecorationManager } = require("./fileDecorations");
const { FileNoteCodeLensProvider } = require("./codeLens");
const { LingerTreeProvider } = require("./tree");

class LingerController {
  constructor(extensionContext) {
    this.extensionContext = extensionContext;
    this.store = new NotesStore();
    this.treeProvider = new LingerTreeProvider();
    this.decorations = new DecorationManager();
    this.fileDecorations = new FileDecorationManager();
    this.fileNoteCodeLens = new FileNoteCodeLensProvider();
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 80);
    this.statusBar.command = "linger.refresh";
    this.repoContext = null;
    this.notes = [];
    this.refreshToken = 0;
    this.hooksInstalledFor = new Set();
    this.watchedStoragePath = null;
    this.storageWatcher = null;
  }

  activate() {
    const subscriptions = this.extensionContext.subscriptions;

    subscriptions.push(this.statusBar);
    subscriptions.push(this.decorations);
    subscriptions.push(this.fileDecorations);
    subscriptions.push(this.fileNoteCodeLens);
    subscriptions.push(
      vscode.window.registerFileDecorationProvider(this.fileDecorations),
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, this.fileNoteCodeLens),
      vscode.window.registerTreeDataProvider("linger.notes", this.treeProvider),
      vscode.window.registerTreeDataProvider("linger.explorerNotes", this.treeProvider),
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
      this.treeProvider.setState(null, []);
      this.fileNoteCodeLens.setState(null, []);
      this.decorations.clear(vscode.window.visibleTextEditors);
      this.fileDecorations.clear();
      this.statusBar.text = "$(circle-slash) Linger: no git repo";
      this.statusBar.tooltip = "Open a file inside a git repository to use Linger.";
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
    this.treeProvider.setState(repoContext, notes);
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

  async repairHooks() {
    const repoContext = await getRepositoryContext(getActiveResourceUri());
    if (!repoContext) {
      vscode.window.showWarningMessage("Open a git repository before installing Linger hooks.");
      return;
    }

    const results = await installHooks(repoContext);
    this.hooksInstalledFor.add(repoContext.gitDir);
    const hookNames = results.map((result) => result.hookName).join(", ");
    vscode.window.showInformationMessage(`Linger hooks installed: ${hookNames}.`);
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
    if (this.hooksInstalledFor.has(repoContext.gitDir)) {
      return;
    }

    try {
      await installHooks(repoContext);
      this.hooksInstalledFor.add(repoContext.gitDir);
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

    this.statusBar.text = requiredCount > 0
      ? `$(shield) Linger: ${requiredCount} Required`
      : `$(note) Linger: ${inProgressCount} In Progress`;
    this.statusBar.tooltip = [
      repoContext.branch,
      `${inProgressCount} in progress, ${doneCount} done`,
      repoContext.storagePath
    ].filter(Boolean).join("\n");
    this.statusBar.show();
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
