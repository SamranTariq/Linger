"use strict";

const path = require("path");
const vscode = require("vscode");

class FileDecorationManager {
  constructor() {
    this._onDidChangeFileDecorations = new vscode.EventEmitter();
    this.onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;
    this.decorations = new Map();
  }

  update(repoContext, notes) {
    const previous = new Set(this.decorations.keys());
    this.decorations = new Map();

    if (repoContext) {
      for (const note of notes) {
        if (note.done || note.deleted || note.scope !== "file" || !note.filePath) {
          continue;
        }

        const filePath = path.resolve(repoContext.root, note.filePath);
        const existing = this.decorations.get(filePath) || {
          count: 0,
          requiredCount: 0
        };

        existing.count += 1;
        if (note.required) {
          existing.requiredCount += 1;
        }

        this.decorations.set(filePath, existing);
      }
    }

    const affected = new Set([...previous, ...this.decorations.keys()]);
    this._onDidChangeFileDecorations.fire(
      Array.from(affected).map((filePath) => vscode.Uri.file(filePath))
    );
  }

  clear() {
    const affected = Array.from(this.decorations.keys()).map((filePath) => vscode.Uri.file(filePath));
    this.decorations.clear();
    this._onDidChangeFileDecorations.fire(affected);
  }

  provideFileDecoration(uri) {
    if (!uri || uri.scheme !== "file") {
      return undefined;
    }

    const decoration = this.decorations.get(path.resolve(uri.fsPath));
    if (!decoration) {
      return undefined;
    }

    const hasRequired = decoration.requiredCount > 0;
    const badge = hasRequired ? "R!" : "LN";
    const tooltip = hasRequired
      ? `${decoration.requiredCount} Required Linger file note(s), ${decoration.count} active file note(s)`
      : `${decoration.count} active Linger file note(s)`;

    // Explorer file decoration badges are intentionally tiny; Cursor can drop
    // longer labels like "RLN", so required notes use a red "R!" badge here.
    return {
      badge,
      color: new vscode.ThemeColor(
        hasRequired ? "problemsErrorIcon.foreground" : "problemsInfoIcon.foreground"
      ),
      tooltip
    };
  }

  dispose() {
    this._onDidChangeFileDecorations.dispose();
  }
}

module.exports = {
  FileDecorationManager
};
