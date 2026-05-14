"use strict";

const fs = require("fs");
const path = require("path");
const { execGit } = require("./git");

const MANAGED_MARKER = "LINGER MANAGED HOOK";
const STATE_VERSION = 1;
const LINGER_HOOKS = [
  { hookName: "pre-commit", action: "commit" },
  { hookName: "pre-push", action: "push" }
];
const LINGER_ACTION_BY_HOOK = new Map(
  LINGER_HOOKS.map(({ hookName, action }) => [hookName, action])
);
const STANDARD_HOOKS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "post-receive",
  "post-update",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
  "post-index-change"
];

async function installHooks(repoContext, blockActions = ["commit", "push"]) {
  const desiredActions = new Set(normalizeBlockActions(blockActions));

  if (desiredActions.size === 0) {
    return uninstallHooks(repoContext);
  }

  const state = await loadOrCreateHookState(repoContext);
  const previousHooksDir = getPreviousHooksDir(repoContext, state);
  const managedHookNames = await getManagedHookNames(previousHooksDir, desiredActions);
  await cleanupLegacyManagedHooks(previousHooksDir);
  await fs.promises.mkdir(repoContext.managedHooksDir, { recursive: true });
  await removeStaleManagedHooks(repoContext, managedHookNames);

  for (const hookName of managedHookNames) {
    const action = LINGER_ACTION_BY_HOOK.get(hookName);
    const shouldCheckLinger = action ? desiredActions.has(action) : false;
    const hookPath = path.join(repoContext.managedHooksDir, hookName);
    const userHookPath = previousHooksDir ? path.join(previousHooksDir, hookName) : null;
    await writeManagedHook(hookPath, hookName, {
      shouldCheckLinger,
      userHookPath
    });
  }

  await setManagedHooksPath(repoContext);

  return LINGER_HOOKS.map(({ hookName, action }) => ({
    hookName,
    action,
    installedManagedHook: desiredActions.has(action),
    removedManagedHook: false,
    restoredUserHook: false,
    leftExistingHook: false,
    hookPath: path.join(repoContext.managedHooksDir, hookName),
    userHookPath: previousHooksDir ? path.join(previousHooksDir, hookName) : null
  }));
}

async function uninstallHooks(repoContext) {
  const state = await loadHookState(repoContext);
  const removedHooks = await removeManagedHooks(repoContext);
  const restoredHooksPath = await restorePreviousHooksPath(repoContext, state);

  if (state) {
    await fs.promises.rm(repoContext.hooksStatePath, { force: true });
  }

  return LINGER_HOOKS.map(({ hookName, action }, index) => ({
    hookName,
    action,
    installedManagedHook: false,
    hookPath: path.join(repoContext.managedHooksDir, hookName),
    removedManagedHook: removedHooks.has(hookName),
    restoredUserHook: restoredHooksPath && index === 0,
    leftExistingHook: false
  }));
}

async function inspectHookStatus(repoContext, blockActions = ["commit", "push"]) {
  const desiredActions = new Set(normalizeBlockActions(blockActions));
  const currentHooksPath = await getCurrentHooksPath(repoContext);
  const currentHooksPathResolved = currentHooksPath
    ? resolveHooksPath(repoContext, currentHooksPath)
    : path.join(repoContext.gitDir, "hooks");
  const state = await loadHookState(repoContext);
  const managedHookNames = await readHookNames(repoContext.managedHooksDir);
  const lingerHooks = await Promise.all(
    LINGER_HOOKS.map(async ({ hookName, action }) => {
      const hookPath = path.join(repoContext.managedHooksDir, hookName);
      const content = await readFileIfExists(hookPath);
      return {
        hookName,
        action,
        desired: desiredActions.has(action),
        path: hookPath,
        exists: content !== null,
        managed: content ? content.includes(MANAGED_MARKER) : false,
        checksLinger: content ? content.includes(`LINGER_ACTION="${action}"`) : false
      };
    })
  );
  const wrapperHooks = [];

  for (const hookName of managedHookNames) {
    if (LINGER_ACTION_BY_HOOK.has(hookName)) {
      continue;
    }

    const hookPath = path.join(repoContext.managedHooksDir, hookName);
    const content = await readFileIfExists(hookPath);
    wrapperHooks.push({
      hookName,
      path: hookPath,
      managed: content ? content.includes(MANAGED_MARKER) : false
    });
  }

  const isUsingManagedHooks = currentHooksPath
    ? isManagedHooksPath(repoContext, currentHooksPath)
    : false;
  const missingDesiredHooks = lingerHooks.filter((hook) => {
    return hook.desired && (!hook.exists || !hook.managed || !hook.checksLinger);
  });
  const staleBlockingHooks = lingerHooks.filter((hook) => {
    return !hook.desired && hook.exists && hook.managed && hook.checksLinger;
  });
  let health = "healthy";
  let summary = "Linger hooks are installed and aligned with the current blocking mode.";

  if (desiredActions.size === 0) {
    health = "disabled";
    summary = "Required notes are visible, but git blocking is turned off.";
  } else if (!isUsingManagedHooks) {
    health = "not-installed";
    summary = "Git is not currently using Linger's managed hook path.";
  } else if (missingDesiredHooks.length > 0 || staleBlockingHooks.length > 0) {
    health = "needs-repair";
    summary = "Linger hook files do not match the current blocking mode.";
  }

  return {
    health,
    summary,
    currentHooksPath,
    currentHooksPathResolved,
    isUsingManagedHooks,
    managedHooksDir: repoContext.managedHooksDir,
    hooksStatePath: repoContext.hooksStatePath,
    previousHooksPath: state ? state.previousHooksPath : null,
    previousHooksPathResolved: state && state.previousHooksPath
      ? resolveHooksPath(repoContext, state.previousHooksPath)
      : path.join(repoContext.gitDir, "hooks"),
    stateExists: Boolean(state),
    managedHookNames,
    lingerHooks,
    wrapperHooks,
    missingDesiredHooks,
    staleBlockingHooks
  };
}

async function loadOrCreateHookState(repoContext) {
  const existing = await loadHookState(repoContext);
  if (existing) {
    return existing;
  }

  const currentHooksPath = await getCurrentHooksPath(repoContext);
  const previousHooksPath = isManagedHooksPath(repoContext, currentHooksPath)
    ? null
    : currentHooksPath;
  const state = {
    version: STATE_VERSION,
    previousHooksPath,
    createdAt: new Date().toISOString()
  };

  await fs.promises.mkdir(path.dirname(repoContext.hooksStatePath), { recursive: true });
  await fs.promises.writeFile(repoContext.hooksStatePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  return state;
}

async function loadHookState(repoContext) {
  try {
    const state = JSON.parse(await fs.promises.readFile(repoContext.hooksStatePath, "utf8"));
    if (state && state.version === STATE_VERSION) {
      return {
        version: state.version,
        previousHooksPath: typeof state.previousHooksPath === "string" ? state.previousHooksPath : null,
        createdAt: state.createdAt || null
      };
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  return null;
}

async function getCurrentHooksPath(repoContext) {
  try {
    const hooksPath = await execGit(["config", "--get", "core.hooksPath"], repoContext.root);
    return hooksPath || null;
  } catch (_error) {
    return null;
  }
}

async function setManagedHooksPath(repoContext) {
  await execGit(["config", "core.hooksPath", repoContext.managedHooksDir], repoContext.root);
}

async function restorePreviousHooksPath(repoContext, state) {
  const currentHooksPath = await getCurrentHooksPath(repoContext);

  if (!isManagedHooksPath(repoContext, currentHooksPath)) {
    return false;
  }

  if (state && state.previousHooksPath) {
    await execGit(["config", "core.hooksPath", state.previousHooksPath], repoContext.root);
  } else {
    try {
      await execGit(["config", "--unset", "core.hooksPath"], repoContext.root);
    } catch (_error) {
      // Nothing to unset.
    }
  }

  return true;
}

function getPreviousHooksDir(repoContext, state) {
  if (state && state.previousHooksPath) {
    return resolveHooksPath(repoContext, state.previousHooksPath);
  }

  return path.join(repoContext.gitDir, "hooks");
}

async function getManagedHookNames(previousHooksDir, desiredActions) {
  const hookNames = new Set(
    LINGER_HOOKS
      .filter(({ action }) => desiredActions.has(action))
      .map(({ hookName }) => hookName)
  );

  if (previousHooksDir) {
    for (const hookName of STANDARD_HOOKS) {
      if (await fileExists(path.join(previousHooksDir, hookName))) {
        hookNames.add(hookName);
      }
    }
  }

  return Array.from(hookNames);
}

function resolveHooksPath(repoContext, hooksPath) {
  if (path.isAbsolute(hooksPath)) {
    return path.normalize(hooksPath);
  }

  return path.resolve(repoContext.root, hooksPath);
}

function isManagedHooksPath(repoContext, hooksPath) {
  if (!hooksPath) {
    return false;
  }

  return pathsEqual(resolveHooksPath(repoContext, hooksPath), repoContext.managedHooksDir);
}

function pathsEqual(left, right) {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);

  if (process.platform === "win32") {
    return normalizedLeft.toLowerCase() === normalizedRight.toLowerCase();
  }

  return normalizedLeft === normalizedRight;
}

async function cleanupLegacyManagedHooks(hooksDir) {
  if (!hooksDir) {
    return;
  }

  for (const { hookName } of LINGER_HOOKS) {
    await restoreOrRemoveLegacyHook(path.join(hooksDir, hookName));
  }
}

async function restoreOrRemoveLegacyHook(hookPath) {
  const backupPath = `${hookPath}.linger-user`;
  let existing = "";
  let hasHook = true;

  try {
    existing = await fs.promises.readFile(hookPath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
    hasHook = false;
  }

  if (hasHook && !existing.includes(MANAGED_MARKER)) {
    return;
  }

  if (hasHook) {
    await fs.promises.rm(hookPath, { force: true });
  }

  if (await fileExists(backupPath)) {
    await fs.promises.mkdir(path.dirname(hookPath), { recursive: true });
    await fs.promises.rename(backupPath, hookPath);
    await fs.promises.chmod(hookPath, 0o755);
  }
}

async function removeStaleManagedHooks(repoContext, managedHookNames) {
  const keep = new Set(managedHookNames);

  for (const hookName of STANDARD_HOOKS) {
    if (keep.has(hookName)) {
      continue;
    }

    await fs.promises.rm(path.join(repoContext.managedHooksDir, hookName), { force: true });
  }
}

async function removeManagedHooks(repoContext) {
  const removedHooks = new Set();

  for (const hookName of STANDARD_HOOKS) {
    const hookPath = path.join(repoContext.managedHooksDir, hookName);
    if (await fileExists(hookPath)) {
      await fs.promises.rm(hookPath, { force: true });
      removedHooks.add(hookName);
    }
  }

  try {
    await fs.promises.rmdir(repoContext.managedHooksDir);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") {
      throw error;
    }
  }

  return removedHooks;
}

async function writeManagedHook(hookPath, hookName, options) {
  await fs.promises.mkdir(path.dirname(hookPath), { recursive: true });
  await fs.promises.writeFile(hookPath, buildHook(hookName, options), { mode: 0o755 });
  await fs.promises.chmod(hookPath, 0o755);
}

function buildHook(hookName, options) {
  const action = getHookAction(hookName);
  const shouldCheckLinger = options.shouldCheckLinger === true;
  const userHookPath = options.userHookPath || "";
  const userHookLiteral = shellQuote(userHookPath);
  const lingerCheck = shouldCheckLinger ? buildLingerCheck(action) : "";

  return `#!/bin/sh
# ${MANAGED_MARKER}
# Auto-generated by the Linger Cursor extension.
# Managed hooks live under .git/linger/hooks so they never appear as repository changes.

set -u

LINGER_USER_HOOK=${userHookLiteral}

run_linger_user_hook() {
  if [ -n "$LINGER_USER_HOOK" ] && [ -f "$LINGER_USER_HOOK" ]; then
    if [ -x "$LINGER_USER_HOOK" ]; then
      "$LINGER_USER_HOOK" "$@"
    else
      /bin/sh "$LINGER_USER_HOOK" "$@"
    fi
    return $?
  fi

  return 0
}

${lingerCheck}run_linger_user_hook "$@"
exit $?
`;
}

function buildLingerCheck(action) {
  return `LINGER_ACTION="${action}"
LINGER_GIT_DIR="$(git rev-parse --absolute-git-dir 2>/dev/null || git rev-parse --git-dir 2>/dev/null || true)"

if [ -n "$LINGER_GIT_DIR" ]; then
  case "$LINGER_GIT_DIR" in
    /*) ;;
    *) LINGER_GIT_DIR="$(pwd)/$LINGER_GIT_DIR" ;;
  esac

  LINGER_BRANCH="$(git branch --show-current 2>/dev/null || true)"
  if [ -z "$LINGER_BRANCH" ] || [ "$LINGER_BRANCH" = "HEAD" ]; then
    LINGER_HEAD="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
    LINGER_BRANCH="DETACHED@$LINGER_HEAD"
  fi

  export LINGER_ACTION
  export LINGER_GIT_DIR
  export LINGER_BRANCH

  if command -v node >/dev/null 2>&1; then
    node <<'LINGER_NODE'
const fs = require("fs");
const path = require("path");

const action = process.env.LINGER_ACTION || "git action";
const gitDir = process.env.LINGER_GIT_DIR;
const branch = process.env.LINGER_BRANCH || "UNKNOWN";
const file = path.join(gitDir, "linger", "notes.json");

let data = { notes: [] };
try {
  data = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (error) {
  if (error.code === "ENOENT") {
    process.exit(0);
  }

  console.error("Linger blocked " + action + ": could not read " + file);
  console.error(error.message);
  process.exit(1);
}

const notes = Array.isArray(data.notes) ? data.notes : [];
const required = notes.filter((note) => {
  return note &&
    note.required === true &&
    note.branch === branch &&
    note.done !== true &&
    note.deleted !== true;
});

if (required.length > 0) {
  console.error("Linger blocked " + action + ": " + required.length + " Required note(s) active on branch " + branch + ".");
  required.slice(0, 5).forEach((note) => {
    const location = [note.filePath || "(repo)", Number.isInteger(note.line) ? String(note.line + 1) : null]
      .filter(Boolean)
      .join(":");
    const text = String(note.text || "").replace(/\\s+/g, " ").slice(0, 120);
    console.error("- " + location + " " + text);
  });
  console.error("Resolve, mark done, uncheck Required, or delete the note in Cursor before retrying.");
  process.exit(1);
}
LINGER_NODE
    LINGER_STATUS=$?
    if [ "$LINGER_STATUS" -ne 0 ]; then
      exit "$LINGER_STATUS"
    fi
  else
    echo "Linger blocked $LINGER_ACTION: Node.js is required to check Required notes." >&2
    exit 1
  fi
fi

`;
}

function normalizeBlockActions(blockActions) {
  const actions = Array.isArray(blockActions) ? blockActions : ["commit", "push"];
  const normalized = [];

  for (const action of actions) {
    if ((action === "commit" || action === "push") && !normalized.includes(action)) {
      normalized.push(action);
    }
  }

  return normalized;
}

function getHookAction(hookName) {
  return hookName === "pre-push" ? "push" : "commit";
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

async function fileExists(filePath) {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch (_error) {
    return false;
  }
}

async function readFileIfExists(filePath) {
  try {
    return await fs.promises.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

async function readHookNames(hooksDir) {
  try {
    const entries = await fs.promises.readdir(hooksDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }

    throw error;
  }
}

module.exports = {
  installHooks,
  inspectHookStatus,
  uninstallHooks,
  normalizeBlockActions
};
