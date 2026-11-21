/**
 * Tests for the local preferences store.
 *
 * The contract has two halves that need different instruments. Everything about
 * bytes on disk -- the missing file, the corruption copy, the read-only newer
 * file, the round trip that preserves unknown keys -- runs against a real
 * `mkdtemp` directory and the real `createNodeLayoutFs`, because "the file is
 * exactly as it was" is a claim about a real file. Everything about cadence and
 * failure -- one write per settled burst, `flush`, the timer `close` releases, a
 * write that fails and is retried -- runs against an in-memory `LayoutFs` that
 * counts writes and can be told to fail; a real filesystem cannot be made to fail
 * on demand, and this is why `LayoutFs` is injectable.
 *
 * Timers are faked wherever the debounce decides the outcome, and advanced
 * explicitly: a real 500 ms sleep would make the suite slow and the assertion a
 * race.
 */

import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNodeLayoutFs } from "./layout-fs";
import type { LayoutFs } from "./layout-fs";
import { formatTimestamp, prefsPath } from "./layout-paths";
import {
  PREFS_CORRUPT,
  PREFS_DEBOUNCE_MS,
  PREFS_INVALID_VALUE,
  PREFS_IO_ERROR,
  PREFS_READ_ONLY,
  PREFS_REFUSED,
  PREFS_VERSION_ASSUMED,
  createPrefsStore,
} from "./prefs-store";
import type { PrefsStore, PrefsStoreOptions } from "./prefs-store";

const USER_DATA = "engine-home";
const ISO_FIXED = "2026-01-02T03:04:05.006Z";

let root: string;
let prefsFile: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "haruyuki-prefs-"));
  prefsFile = prefsPath(join(root, USER_DATA), "desktop");
});

afterEach(async () => {
  // A failed assertion must not leave faked timers installed for the next file.
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

interface LogEntry {
  code: string;
  detail: Record<string, unknown> | undefined;
}

/** Capture what the store logs so a test can assert the reason code, not prose. */
function createLog(): {
  entries: LogEntry[];
  log: (code: string, detail?: Record<string, unknown>) => void;
} {
  const entries: LogEntry[] = [];
  return {
    entries,
    log(code, detail) {
      entries.push({ code, detail });
    },
  };
}

function open(
  overrides: Partial<
    Pick<PrefsStoreOptions, "clock" | "log" | "fs" | "prefsPath" | "debounceMs">
  > = {},
): PrefsStore {
  return createPrefsStore({
    fs: overrides.fs ?? createNodeLayoutFs(),
    prefsPath: overrides.prefsPath ?? prefsFile,
    ...(overrides.clock === undefined ? {} : { clock: overrides.clock }),
    ...(overrides.log === undefined ? {} : { log: overrides.log }),
    ...(overrides.debounceMs === undefined ? {} : { debounceMs: overrides.debounceMs }),
  });
}

/** Write a seed file as the previous version of the store would have. */
async function seed(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value), "utf8");
}

async function seedText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

function valuesOf(raw: Record<string, unknown>): Record<string, unknown> {
  return raw.values as Record<string, unknown>;
}

/** A `LayoutFs` in memory, with switches that make writes and copies fail. */
function createMemoryFs(initial: Record<string, string> = {}): {
  fs: LayoutFs;
  files: Map<string, string>;
  writes: () => number;
  failWrites(flag: boolean): void;
  failCopies(flag: boolean): void;
} {
  const files = new Map<string, string>(Object.entries(initial));
  let writeCount = 0;
  let failing = false;
  let copying = false;
  const fail = (): Error => Object.assign(new Error("injected write failure"), { code: "EIO" });

  const fs: LayoutFs = {
    async readFile(path) {
      return files.get(path) ?? null;
    },
    async writeFile(path, data) {
      if (failing) throw fail();
      // Counted after the failure check: a refused write is not a write.
      writeCount += 1;
      files.set(path, data);
    },
    async rename(from, to) {
      if (failing) throw fail();
      const data = files.get(from);
      if (data === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      files.delete(from);
      files.set(to, data);
    },
    async copyFile(from, to) {
      if (copying) throw Object.assign(new Error("injected copy failure"), { code: "EIO" });
      const data = files.get(from);
      if (data === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      files.set(to, data);
    },
    async mkdir() {
      // Paths are keys; directories have no separate existence in memory.
    },
    async unlink(path) {
      if (!files.delete(path)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    async readdir(path) {
      const names: string[] = [];
      for (const file of files.keys()) {
        if (dirname(file) === path) names.push(basename(file));
      }
      return names;
    },
    async stat(path) {
      const data = files.get(path);
      return data === undefined ? null : { size: Buffer.byteLength(data, "utf8") };
    },
  };

  return {
    fs,
    files,
    writes: () => writeCount,
    failWrites(flag) {
      failing = flag;
    },
    failCopies(flag) {
      copying = flag;
    },
  };
}

describe("load", () => {
  it("answers defaults for a missing file and creates nothing", async () => {
    const store = open();

    await store.load();

    // A first run must not leave a directory behind just because it looked.
    await expect(stat(dirname(prefsFile))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(prefsFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(store.get("rail.leftHidden")).toBeUndefined();
  });

  it("reads a file written by a previous build", async () => {
    await seed(prefsFile, { version: 1, values: { "ui.fontScale": "l", keep: true } });
    const store = open();

    await store.load();

    expect(store.get("ui.fontScale")).toBe("l");
    expect(store.get<boolean>("keep")).toBe(true);
  });

  it("treats a file with no version field as version 1", async () => {
    await seed(prefsFile, { values: { "ui.fontScale": "m" } });
    const { entries, log } = createLog();
    const store = open({ log });

    await store.load();

    expect(store.get("ui.fontScale")).toBe("m");
    expect(entries).toContainEqual({
      code: PREFS_VERSION_ASSUMED,
      detail: { phase: "load", assumed: 1 },
    });
  });
});

describe("memory first", () => {
  it("makes a value visible to get before any disk write", async () => {
    const memory = createMemoryFs();
    const store = open({ fs: memory.fs });
    await store.load();

    store.set("ui.fontScale", "s");

    expect(store.get("ui.fontScale")).toBe("s");
    expect(memory.writes()).toBe(0);
    expect(memory.files.has(prefsFile)).toBe(false);

    await store.flush();
    expect(memory.writes()).toBe(1);
  });

  it("stores an open namespace: a key this build never heard of is accepted", async () => {
    const memory = createMemoryFs();
    const store = open({ fs: memory.fs });
    await store.load();

    store.set("pin.agents", ["a1", "b2"]);
    store.set("ui.notify.turn", false);
    await store.flush();

    const raw = JSON.parse(memory.files.get(prefsFile) ?? "{}") as Record<string, unknown>;
    expect(valuesOf(raw)).toEqual({ "pin.agents": ["a1", "b2"], "ui.notify.turn": false });
  });
});

describe("write cadence", () => {
  it("writes once after the debounce, with the value and version 1", async () => {
    vi.useFakeTimers();
    const store = open();
    await store.load();
    store.set("ui.fontScale", "s");

    await vi.advanceTimersByTimeAsync(PREFS_DEBOUNCE_MS - 1);
    await expect(stat(prefsFile)).rejects.toMatchObject({ code: "ENOENT" });

    await vi.advanceTimersByTimeAsync(1);
    await store.flush();

    const raw = await readJson(prefsFile);
    expect(raw.version).toBe(1);
    expect(valuesOf(raw)).toEqual({ "ui.fontScale": "s" });
    await store.close();
  });

  it("coalesces two mutations inside one window into one disk write", async () => {
    vi.useFakeTimers();
    const memory = createMemoryFs();
    const store = open({ fs: memory.fs });
    await store.load();

    store.set("ui.fontScale", "l");
    await vi.advanceTimersByTimeAsync(200);
    store.set("rail.leftHidden", true);
    expect(memory.writes()).toBe(0);

    // The second mutation must have pushed the window: the first one's deadline
    // passes with nothing written.
    await vi.advanceTimersByTimeAsync(PREFS_DEBOUNCE_MS - 1);
    expect(memory.writes()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await store.flush();

    expect(memory.writes()).toBe(1);
    const raw = JSON.parse(memory.files.get(prefsFile) ?? "{}") as Record<string, unknown>;
    expect(valuesOf(raw)).toEqual({ "ui.fontScale": "l", "rail.leftHidden": true });
    await store.close();
  });

  it("flush lands a pending write immediately and releases the timer", async () => {
    vi.useFakeTimers();
    const memory = createMemoryFs();
    const store = open({ fs: memory.fs });
    await store.load();
    store.set("ui.fontScale", "l");

    await store.flush();

    expect(memory.writes()).toBe(1);
    // The window must be gone: advancing past it may not write a second time.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(PREFS_DEBOUNCE_MS * 4);
    expect(memory.writes()).toBe(1);
    await store.close();
  });

  it("names the configured file and no other", async () => {
    const desktop = prefsPath(join(root, USER_DATA), "desktop");
    const vscode = prefsPath(join(root, USER_DATA), "vscode");
    const memory = createMemoryFs();
    const first = open({ fs: memory.fs, prefsPath: desktop });
    const second = open({ fs: memory.fs, prefsPath: vscode });
    await first.load();
    await second.load();

    first.set("rail.leftHidden", true);
    await first.flush();
    await second.flush();

    expect(memory.files.has(desktop)).toBe(true);
    expect(memory.files.has(vscode)).toBe(false);
    expect(second.get("rail.leftHidden")).toBeUndefined();
    await first.close();
    await second.close();
  });
});

describe("close", () => {
  it("flushes, leaves no pending timer, and refuses later mutations", async () => {
    vi.useFakeTimers();
    const memory = createMemoryFs();
    const { entries, log } = createLog();
    const store = open({ fs: memory.fs, log });
    await store.load();
    store.set("rail.leftHidden", true);

    await store.close();

    expect(memory.writes()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    const written = memory.files.get(prefsFile);

    store.set("ui.fontScale", "l");
    store.delete("rail.leftHidden");
    await vi.advanceTimersByTimeAsync(PREFS_DEBOUNCE_MS * 2);

    // Refused means refused: neither memory nor the file moved.
    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(store.get("rail.leftHidden")).toBe(true);
    expect(memory.files.get(prefsFile)).toBe(written);
    expect(memory.writes()).toBe(1);
    expect(entries.filter((entry) => entry.code === PREFS_REFUSED)).toEqual([
      { code: PREFS_REFUSED, detail: { op: "set", reason: "closed" } },
      { code: PREFS_REFUSED, detail: { op: "delete", reason: "closed" } },
    ]);
  });

  it("is idempotent and flush after close still resolves", async () => {
    const memory = createMemoryFs();
    const store = open({ fs: memory.fs });
    await store.load();
    store.set("a", 1);

    await store.close();
    await store.close();
    await store.flush();

    const raw = JSON.parse(memory.files.get(prefsFile) ?? "{}") as Record<string, unknown>;
    expect(valuesOf(raw)).toEqual({ a: 1 });
  });

  it("refuses a mutation before load has read the file", async () => {
    const memory = createMemoryFs();
    const { entries, log } = createLog();
    const store = open({ fs: memory.fs, log });

    store.set("ui.fontScale", "l");

    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(entries).toContainEqual({
      code: PREFS_REFUSED,
      detail: { op: "set", reason: "before-load" },
    });

    await store.load();
    // The refused value is not replayed over what the file turned out to hold.
    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(memory.files.has(prefsFile)).toBe(false);
    await store.close();
  });
});

describe("corruption", () => {
  it("copies an unparseable file aside and starts from defaults", async () => {
    await seedText(prefsFile, "{");
    const { entries, log } = createLog();
    const store = open({ log, clock: () => new Date(ISO_FIXED) });

    await store.load();

    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(entries).toContainEqual({
      code: PREFS_CORRUPT,
      detail: { phase: "load", step: "parse", backup: true },
    });

    const names = await readdir(dirname(prefsFile));
    const backups = names.filter((name) => name.startsWith("prefs-desktop.corrupt-"));
    // The name comes from the shared helper, so the test asserts the rule, not a
    // second copy of the timestamp format.
    expect(backups).toEqual([`prefs-desktop.corrupt-${formatTimestamp(new Date(ISO_FIXED))}.json`]);
    // The copy is the bytes, not a re-serialisation of a failed parse.
    expect(await readFile(join(dirname(prefsFile), backups[0] ?? ""), "utf8")).toBe("{");

    // The copy made the bytes safe, so the store is usable again.
    store.set("rail.leftHidden", true);
    await store.flush();
    expect(valuesOf(await readJson(prefsFile))).toEqual({ "rail.leftHidden": true });
    await store.close();
  });

  it("treats a present but non-object values field as corruption", async () => {
    await seedText(prefsFile, '{"version":1,"values":[1,2]}');
    const { entries, log } = createLog();
    const store = open({ log, clock: () => new Date(ISO_FIXED) });

    await store.load();

    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(entries).toContainEqual({
      code: PREFS_CORRUPT,
      detail: { phase: "load", step: "shape", backup: true },
    });
    expect((await readdir(dirname(prefsFile))).some((name) => name.includes(".corrupt-"))).toBe(
      true,
    );
    await store.close();
  });

  it("stays read-only when the unusable file could not be copied", async () => {
    const memory = createMemoryFs({ [prefsFile]: "{" });
    const { entries, log } = createLog();
    const store = open({ fs: memory.fs, log });
    memory.failCopies(true);

    await store.load();
    expect(entries).toContainEqual({
      code: PREFS_CORRUPT,
      detail: { phase: "load", step: "parse", backup: false },
    });

    store.set("rail.leftHidden", true);
    await store.flush();

    // The only remaining bytes were never copied, so they are not replaced.
    expect(memory.files.get(prefsFile)).toBe("{");
    expect(store.get("rail.leftHidden")).toBeUndefined();
    await store.close();
  });

  it("refuses writes after a read error it cannot back up", async () => {
    const failingFs: LayoutFs = {
      ...createMemoryFs().fs,
      async readFile() {
        throw Object.assign(new Error("injected read failure"), { code: "EIO" });
      },
    };
    const { entries, log } = createLog();
    const store = open({ fs: failingFs, log });

    await store.load();
    expect(entries).toContainEqual({
      code: PREFS_IO_ERROR,
      detail: { phase: "load", step: "read" },
    });

    store.set("rail.leftHidden", true);
    expect(store.get("rail.leftHidden")).toBeUndefined();
    expect(entries).toContainEqual({
      code: PREFS_READ_ONLY,
      detail: { op: "set", step: "io" },
    });
  });
});

describe("unknown fields", () => {
  it("preserves unknown value keys and unknown top-level fields on rewrite", async () => {
    await seed(prefsFile, {
      version: 1,
      values: { "ui.fontScale": "s", "ui.notify.<event>": true, future: { nested: [1, 2] } },
      futureField: { nested: [1, 2] },
      "prefs.nextBuild": 7,
    });
    const store = open();
    await store.load();

    expect(store.get("ui.notify.<event>")).toBe(true);
    store.set("rail.leftHidden", true);
    await store.flush();

    const raw = await readJson(prefsFile);
    expect(Object.keys(valuesOf(raw)).sort()).toEqual([
      "future",
      "rail.leftHidden",
      "ui.fontScale",
      "ui.notify.<event>",
    ]);
    expect(valuesOf(raw)["future"]).toEqual({ nested: [1, 2] });
    expect(raw["futureField"]).toEqual({ nested: [1, 2] });
    expect(raw["prefs.nextBuild"]).toBe(7);
    await store.close();
  });

  it("keeps a __proto__ key a field instead of a prototype", async () => {
    await seedText(prefsFile, '{"version":1,"values":{"__proto__":{"x":1}},"__proto__":{"y":2}}');
    const store = open();
    await store.load();

    expect(store.get("__proto__")).toEqual({ x: 1 });

    store.set("rail.leftHidden", true);
    await store.flush();

    const written = await readFile(prefsFile, "utf8");
    const raw = JSON.parse(written) as Record<string, unknown>;
    expect(Object.hasOwn(raw, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(raw)).toBe(Object.prototype);
    expect(Object.hasOwn(valuesOf(raw), "__proto__")).toBe(true);
    await store.close();
  });
});

describe("a newer file", () => {
  it("is served read-only and its bytes never change", async () => {
    const text = '{"version":2,"values":{"ui.fontScale":"l","future":"kept"},"extra":1}';
    await seedText(prefsFile, text);
    const { entries, log } = createLog();
    const store = open({ log });

    await store.load();

    // Served as read, including a key this build does not know.
    expect(store.get("ui.fontScale")).toBe("l");
    expect(store.get("future")).toBe("kept");
    expect(entries).toContainEqual({
      code: PREFS_READ_ONLY,
      detail: { phase: "load", step: "version", version: 2 },
    });

    store.set("rail.leftHidden", true);
    store.delete("ui.fontScale");
    await store.flush();

    expect(await readFile(prefsFile, "utf8")).toBe(text);
    expect(store.get("rail.leftHidden")).toBeUndefined();
    expect(store.get("ui.fontScale")).toBe("l");
    expect(entries).toContainEqual({
      code: PREFS_READ_ONLY,
      detail: { op: "set", step: "version" },
    });
    expect(entries).toContainEqual({
      code: PREFS_READ_ONLY,
      detail: { op: "delete", step: "version" },
    });
    await store.close();
  });
});

describe("write failure", () => {
  it("logs, keeps the value in memory, and a later flush persists it", async () => {
    vi.useFakeTimers();
    const memory = createMemoryFs();
    const { entries, log } = createLog();
    const store = open({ fs: memory.fs, log });
    await store.load();
    memory.failWrites(true);

    store.set("ui.fontScale", "l");
    await vi.advanceTimersByTimeAsync(PREFS_DEBOUNCE_MS);
    await store.flush();

    // The user's choice is not reverted because the disk refused it once.
    expect(store.get("ui.fontScale")).toBe("l");
    expect(memory.files.has(prefsFile)).toBe(false);
    expect(entries).toContainEqual({
      code: PREFS_IO_ERROR,
      detail: { phase: "write", step: "write" },
    });

    memory.failWrites(false);
    await store.flush();

    const raw = JSON.parse(memory.files.get(prefsFile) ?? "{}") as Record<string, unknown>;
    expect(valuesOf(raw)).toEqual({ "ui.fontScale": "l" });
    await store.close();
  });

  it("does not put the failed value back when the retry also fails", async () => {
    vi.useFakeTimers();
    const memory = createMemoryFs({ [prefsFile]: '{"version":1,"values":{"a":1}}' });
    const store = open({ fs: memory.fs });
    await store.load();
    memory.failWrites(true);

    store.set("a", 2);
    await store.flush();
    expect(store.get("a")).toBe(2);

    await store.flush();
    // Still memory-first after two failures; the file is still the old one.
    expect(store.get("a")).toBe(2);
    expect(memory.files.get(prefsFile)).toBe('{"version":1,"values":{"a":1}}');
    await store.close();
  });
});

describe("delete", () => {
  it("removes one key and leaves the others", async () => {
    const store = open();
    await store.load();
    store.set("ui.fontScale", "l");
    store.set("rail.leftHidden", true);
    await store.flush();

    store.delete("ui.fontScale");

    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(store.get("rail.leftHidden")).toBe(true);

    await store.flush();
    expect(valuesOf(await readJson(prefsFile))).toEqual({ "rail.leftHidden": true });
    await store.close();
  });

  it("does not arm a write when the key is not there", async () => {
    vi.useFakeTimers();
    const memory = createMemoryFs();
    const store = open({ fs: memory.fs });
    await store.load();

    store.delete("absent");

    expect(vi.getTimerCount()).toBe(0);
    await store.flush();
    expect(memory.writes()).toBe(0);
    await store.close();
  });
});

describe("unstorable values", () => {
  it("refuses a value that a JSON round trip would drop", async () => {
    vi.useFakeTimers();
    const memory = createMemoryFs();
    const { entries, log } = createLog();
    const store = open({ fs: memory.fs, log });
    await store.load();

    store.set("ui.fontScale", undefined);
    store.set("rail.leftHidden", () => true);
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    store.set("pin.agents", circular);

    expect(store.get("ui.fontScale")).toBeUndefined();
    expect(store.get("rail.leftHidden")).toBeUndefined();
    expect(store.get("pin.agents")).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(entries.filter((entry) => entry.code === PREFS_INVALID_VALUE)).toHaveLength(3);
    await store.close();
  });
});
