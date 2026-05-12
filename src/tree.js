"use strict";

const vscode = require("vscode");

class LingerTreeProvider {
  constructor() {
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    this.repoContext = null;
    this.notes = [];
  }

  setState(repoContext, notes) {
    this.repoContext = repoContext;
    this.notes = notes || [];
    this._onDidChangeTreeData.fire();
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(item) {
    return item;
  }

  getChildren(item) {
    if (!this.repoContext) {
      return [
        new MessageItem("Open a git repository to use Linger.")
      ];
    }

    if (!item && this.notes.length === 0) {
      return [
        new MessageItem(`No notes on branch ${this.repoContext.branch}.`)
      ];
    }

    if (!item) {
      const inProgress = this.notes.filter((note) => !note.done);
      const done = this.notes.filter((note) => note.done);

      return [
        new CategoryItem("In Progress", "inProgress", inProgress.length, "issues"),
        new CategoryItem("Done", "done", done.length, "pass")
      ];
    }

    if (item instanceof CategoryItem) {
      const groupNotes = this.notes.filter((note) => {
        return item.group === "done" ? note.done : !note.done;
      });

      if (groupNotes.length === 0) {
        return [
          new MessageItem(item.group === "done" ? "No done notes." : "No in-progress notes.")
        ];
      }

      return groupNotes.map((note) => new NoteItem(note, this.repoContext));
    }

    return [];
  }
}

class CategoryItem extends vscode.TreeItem {
  constructor(label, group, count, icon) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.group = group;
    this.id = `category:${group}`;
    this.description = String(count);
    this.contextValue = `lingerCategory ${group}`;
    this.iconPath = new vscode.ThemeIcon(icon);
  }
}

class NoteItem extends vscode.TreeItem {
  constructor(note, repoContext) {
    const summary = summarize(note.text);
    super(`${note.required ? "[Required] " : ""}${summary}`, vscode.TreeItemCollapsibleState.None);

    this.note = note;
    this.id = note.id;
    this.description = formatLocation(note);
    this.tooltip = `${note.done ? "Done" : "In Progress"} on ${repoContext.branch}\n${formatLocation(note)}\n\n${note.text || "(empty note)"}`;
    this.contextValue = [
      "lingerNote",
      note.done ? "done" : "inProgress",
      note.required ? "required" : ""
    ].filter(Boolean).join(" ");
    this.iconPath = new vscode.ThemeIcon(note.done ? "pass" : note.required ? "shield" : note.scope === "file" ? "file" : "note");
    this.command = {
      command: "linger.openNote",
      title: "Open Note Location",
      arguments: [note]
    };
  }
}

class MessageItem extends vscode.TreeItem {
  constructor(message) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.contextValue = "lingerMessage";
    this.iconPath = new vscode.ThemeIcon("info");
  }
}

function summarize(text) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  return compact ? truncate(compact, 64) : "(empty note)";
}

function formatLocation(note) {
  if (note.scope === "file") {
    return `${note.filePath || "(repo)"} (file)`;
  }

  return `${note.filePath || "(repo)"}:${note.line + 1}`;
}

function truncate(value, maxLength) {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, maxLength - 1)}...`;
}

module.exports = {
  LingerTreeProvider
};
