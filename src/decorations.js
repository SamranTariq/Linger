"use strict";

const path = require("path");
const vscode = require("vscode");

class DecorationManager {
  constructor() {
    this.normalDecoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      overviewRulerColor: new vscode.ThemeColor("editorInfo.foreground"),
      after: {
        margin: "0 0 0 1.5em",
        color: new vscode.ThemeColor("editorCodeLens.foreground"),
        contentText: "Linger"
      }
    });

    this.requiredDecoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      overviewRulerColor: new vscode.ThemeColor("editorError.foreground"),
      after: {
        margin: "0 0 0 1.5em",
        color: new vscode.ThemeColor("editorError.foreground"),
        fontWeight: "700",
        contentText: "Linger Required"
      }
    });
  }

  update(editors, repoContext, notes) {
    for (const editor of editors) {
      this.updateEditor(editor, repoContext, notes);
    }
  }

  clear(editors) {
    for (const editor of editors) {
      editor.setDecorations(this.normalDecoration, []);
      editor.setDecorations(this.requiredDecoration, []);
    }
  }

  dispose() {
    this.normalDecoration.dispose();
    this.requiredDecoration.dispose();
  }

  updateEditor(editor, repoContext, notes) {
    if (!repoContext || editor.document.uri.scheme !== "file") {
      editor.setDecorations(this.normalDecoration, []);
      editor.setDecorations(this.requiredDecoration, []);
      return;
    }

    const filePath = path.relative(repoContext.root, editor.document.uri.fsPath);
    const normal = [];
    const required = [];

    for (const note of notes) {
      if (note.filePath !== filePath) {
        continue;
      }

      const line = clamp(note.line, 0, Math.max(0, editor.document.lineCount - 1));
      const range = new vscode.Range(line, 0, line, 0);
      const hoverMessage = new vscode.MarkdownString();
      hoverMessage.appendMarkdown(note.required ? "**Linger Required**\n\n" : "**Linger**\n\n");
      hoverMessage.appendText(note.text || "(empty note)");
      hoverMessage.isTrusted = false;

      const option = {
        range,
        hoverMessage
      };

      if (note.required) {
        required.push(option);
      } else {
        normal.push(option);
      }
    }

    editor.setDecorations(this.normalDecoration, normal);
    editor.setDecorations(this.requiredDecoration, required);
  }
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

module.exports = {
  DecorationManager
};
