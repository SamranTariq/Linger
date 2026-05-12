"use strict";

const fs = require("fs");
const path = require("path");

const SCHEMA_VERSION = 2;

class NotesStore {
  constructor() {
    this.cache = new Map();
  }

  async load(repoContext) {
    const storagePath = repoContext.storagePath;
    const cached = this.cache.get(storagePath);
    if (cached) {
      return cached;
    }

    let data = createEmptyData();
    try {
      const raw = await fs.promises.readFile(storagePath, "utf8");
      data = normalizeData(JSON.parse(raw));
    } catch (error) {
      if (error.code !== "ENOENT") {
        await backupCorruptFile(storagePath);
        data = createEmptyData();
      }
    }

    this.cache.set(storagePath, data);
    return data;
  }

  async list(repoContext, options = {}) {
    const data = await this.load(repoContext);
    const branchScoped = options.branchScoped !== false;
    return data.notes
      .filter((note) => !note.deleted)
      .filter((note) => !branchScoped || note.branch === repoContext.branch)
      .sort((a, b) => {
        if (a.filePath !== b.filePath) {
          return a.filePath.localeCompare(b.filePath);
        }

        const aLine = Number.isInteger(a.line) ? a.line : -1;
        const bLine = Number.isInteger(b.line) ? b.line : -1;
        return aLine - bLine || b.updatedAt - a.updatedAt;
      });
  }

  async add(repoContext, input) {
    const data = await this.load(repoContext);
    const now = Date.now();
    const note = {
      id: createId(),
      branch: repoContext.branch,
      scope: input.scope === "file" ? "file" : "line",
      filePath: input.filePath || "",
      line: input.scope === "file" ? null : toInteger(input.line, 0),
      column: input.scope === "file" ? null : toInteger(input.column, 0),
      text: String(input.text || ""),
      required: Boolean(input.required),
      done: false,
      createdAt: now,
      updatedAt: now
    };

    data.notes.push(note);
    await this.save(repoContext);
    return note;
  }

  async update(repoContext, noteId, patch) {
    const data = await this.load(repoContext);
    const note = data.notes.find((candidate) => candidate.id === noteId);
    if (!note || note.deleted) {
      return null;
    }

    Object.assign(note, patch, { updatedAt: Date.now() });
    await this.save(repoContext);
    return note;
  }

  async delete(repoContext, noteId) {
    const data = await this.load(repoContext);
    const note = data.notes.find((candidate) => candidate.id === noteId);
    if (!note) {
      return false;
    }

    note.deleted = true;
    note.updatedAt = Date.now();
    await this.save(repoContext);
    return true;
  }

  async save(repoContext) {
    const data = this.cache.get(repoContext.storagePath) || createEmptyData();
    await fs.promises.mkdir(repoContext.storageDir, { recursive: true });
    const tempPath = `${repoContext.storagePath}.${process.pid}.tmp`;
    await fs.promises.writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await fs.promises.rename(tempPath, repoContext.storagePath);
  }

  forget(storagePath) {
    this.cache.delete(storagePath);
  }
}

function normalizeData(value) {
  const data = value && typeof value === "object" ? value : createEmptyData();
  const notes = Array.isArray(data.notes) ? data.notes : [];

  return {
    version: SCHEMA_VERSION,
    notes: notes
      .filter((note) => note && typeof note === "object" && note.id)
      .map((note) => ({
        id: String(note.id),
        branch: String(note.branch || "UNKNOWN"),
        scope: note.scope === "file" ? "file" : "line",
        filePath: String(note.filePath || ""),
        line: note.scope === "file" ? null : toInteger(note.line, 0),
        column: note.scope === "file" ? null : toInteger(note.column, 0),
        text: String(note.text || ""),
        required: Boolean(note.required),
        done: Boolean(note.done),
        deleted: Boolean(note.deleted),
        createdAt: Number(note.createdAt) || Date.now(),
        updatedAt: Number(note.updatedAt) || Date.now()
      }))
  };
}

function createEmptyData() {
  return {
    version: SCHEMA_VERSION,
    notes: []
  };
}

function toInteger(value, fallback) {
  if (Number.isInteger(value)) {
    return value;
  }

  const numeric = Number(value);
  return Number.isInteger(numeric) ? numeric : fallback;
}

async function backupCorruptFile(storagePath) {
  try {
    const backupPath = `${storagePath}.corrupt.${Date.now()}`;
    await fs.promises.mkdir(path.dirname(storagePath), { recursive: true });
    await fs.promises.rename(storagePath, backupPath);
  } catch (_error) {
    // If the corrupt file cannot be moved, continue with an empty in-memory store.
  }
}

function createId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  return `note-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

module.exports = {
  NotesStore
};
