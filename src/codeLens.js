"use strict";

const path = require("path");
const vscode = require("vscode");

class FileNoteCodeLensProvider {
  constructor() {
    this._onDidChangeCodeLenses = new vscode.EventEmitter();
    this.onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;
    this.repoContext = null;
    this.notes = [];
  }

  setState(repoContext, notes) {
    this.repoContext = repoContext;
    this.notes = notes || [];
    this._onDidChangeCodeLenses.fire();
  }

  provideCodeLenses(document) {
    if (!this.repoContext || document.uri.scheme !== "file") {
      return [];
    }

    const filePath = path.relative(this.repoContext.root, document.uri.fsPath);
    const fileNotes = this.notes.filter((note) => {
      return !note.done && note.scope === "file" && note.filePath === filePath;
    });

    if (fileNotes.length === 0) {
      return [];
    }

    const requiredCount = fileNotes.filter((note) => note.required).length;
    const title = requiredCount > 0
      ? `$(shield) Linger: RLN ${requiredCount}/${fileNotes.length} file notes`
      : `$(note) Linger: LN ${fileNotes.length} file note${fileNotes.length === 1 ? "" : "s"}`;

    return [
      new vscode.CodeLens(
        new vscode.Range(0, 0, 0, 0),
        {
          title,
          command: "linger.showActiveFileNotes"
        }
      )
    ];
  }

  dispose() {
    this._onDidChangeCodeLenses.dispose();
  }
}

module.exports = {
  FileNoteCodeLensProvider
};
