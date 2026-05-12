"use strict";

const cp = require("child_process");
const path = require("path");
const vscode = require("vscode");

function execGit(args, cwd, options = {}) {
  return new Promise((resolve, reject) => {
    cp.execFile(
      "git",
      args,
      {
        cwd,
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        ...options
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stderr = stderr;
          reject(error);
          return;
        }

        resolve(String(stdout).trim());
      }
    );
  });
}

async function getRepositoryContext(resourceUri) {
  const cwd = getCwd(resourceUri);
  if (!cwd) {
    return null;
  }

  let root;
  try {
    root = await execGit(["rev-parse", "--show-toplevel"], cwd);
  } catch (_error) {
    return null;
  }

  const gitDir = await getAbsoluteGitDir(root);
  const branch = await getBranchKey(root);
  const hooksPath = await getHooksPath(root);
  const managedHooksDir = path.join(gitDir, "linger", "hooks");

  return {
    root,
    gitDir,
    branch,
    storagePath: path.join(gitDir, "linger", "notes.json"),
    storageDir: path.join(gitDir, "linger"),
    hooksDir: hooksPath ? path.resolve(root, hooksPath) : null,
    configuredHooksPath: hooksPath,
    managedHooksDir,
    hooksStatePath: path.join(gitDir, "linger", "hooks-state.json")
  };
}

function getCwd(resourceUri) {
  if (resourceUri && resourceUri.scheme === "file") {
    const folder = vscode.workspace.getWorkspaceFolder(resourceUri);
    if (folder) {
      return folder.uri.fsPath;
    }

    return path.dirname(resourceUri.fsPath);
  }

  const editor = vscode.window.activeTextEditor;
  if (editor && editor.document.uri.scheme === "file") {
    const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    if (folder) {
      return folder.uri.fsPath;
    }
  }

  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  return folder ? folder.uri.fsPath : null;
}

async function getAbsoluteGitDir(root) {
  try {
    return await execGit(["rev-parse", "--absolute-git-dir"], root);
  } catch (_error) {
    const gitDir = await execGit(["rev-parse", "--git-dir"], root);
    return path.isAbsolute(gitDir) ? gitDir : path.resolve(root, gitDir);
  }
}

async function getBranchKey(root) {
  let branch = "";
  try {
    branch = await execGit(["branch", "--show-current"], root);
  } catch (_error) {
    branch = "";
  }

  if (branch && branch !== "HEAD") {
    return branch;
  }

  try {
    const shortHead = await execGit(["rev-parse", "--short", "HEAD"], root);
    return `DETACHED@${shortHead}`;
  } catch (_error) {
    return "UNKNOWN";
  }
}

async function getHooksPath(root) {
  try {
    const hooksPath = await execGit(["config", "--get", "core.hooksPath"], root);
    return hooksPath || null;
  } catch (_error) {
    return null;
  }
}

async function getHookPath(repoContext, hookName) {
  if (repoContext.hooksDir) {
    return path.join(repoContext.hooksDir, hookName);
  }

  try {
    const hookPath = await execGit(
      ["rev-parse", "--path-format=absolute", "--git-path", `hooks/${hookName}`],
      repoContext.root
    );
    if (hookPath) {
      return hookPath;
    }
  } catch (_error) {
    // Older git versions may not support --path-format.
  }

  const fallback = await execGit(["rev-parse", "--git-path", `hooks/${hookName}`], repoContext.root);
  return path.isAbsolute(fallback) ? fallback : path.resolve(repoContext.root, fallback);
}

module.exports = {
  execGit,
  getRepositoryContext,
  getHookPath
};
