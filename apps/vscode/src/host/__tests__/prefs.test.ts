/**
 * The panel shell's preference file: where a display choice lands, and what a
 * restart, a damaged file and a teardown each answer.
 *
 * Every case runs against a real temporary directory, because the facts under
 * test are about bytes: a value that survives the settle window, a second store
 * that reads it back after a "restart", and a corrupt file that is copied aside
 * rather than becoming an exception. The only injected collaborator is the
 * write window, shortened so a case does not wait half a second per assertion.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PREFS_CORRUPT, prefsPath } from "@haruyuki/core";
import { afterEach, describe, expect, it } from "vitest";

import { PANEL_PREFS_SHELL, createPanelPrefsStore } from "../prefs.js";

/** The temporary storage roots this suite made, removed afterwards. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * @returns a fresh `globalStorageUri.fsPath` stand-in this suite owns
 */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-prefs-"));

  roots.push(root);

  return root;
}

/**
 * Wait for the store's debounced write to reach the disk.
 *
 * The window is real time, so the only honest way to wait for it is to watch
 * for the file; a fixed sleep would either be slow or flaky.
 *
 * @param done the condition that means the write has landed
 */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

/** The on-disk shape, as these cases read it. */
type PrefsFileShape = {
  version: number;
  values: Record<string, unknown>;
};

/**
 * @param file the preference file to parse
 * @returns its parsed contents
 */
function readPrefsFile(file: string): PrefsFileShape {
  return JSON.parse(readFileSync(file, "utf8")) as PrefsFileShape;
}

describe("the panel preferences store", () => {
  it("keeps its file under the storage root and writes a value after the window", async () => {
    const root = makeRoot();
    const store = createPanelPrefsStore({ globalStorage: root, debounceMs: 5 });

    await store.ready;

    expect(store.path).toBe(prefsPath(root, PANEL_PREFS_SHELL));

    store.set("ui.fontScale", 1.25);

    // Memory first: a read is synchronous, so the value is visible before any
    // byte moves. That is what lets a caller render it without awaiting.
    expect(store.get<number>("ui.fontScale")).toBe(1.25);

    await until(() => existsSync(store.path));

    expect(readPrefsFile(store.path)).toEqual({
      version: 1,
      values: { "ui.fontScale": 1.25 },
    });

    await store.close();
  });

  it("reads a value back from a new store over the same file", async () => {
    const root = makeRoot();
    const first = createPanelPrefsStore({ globalStorage: root, debounceMs: 5 });

    await first.ready;
    first.set("rail.leftHidden", true);
    await until(() => existsSync(first.path));
    await first.close();

    // The "restart": a fresh store, the same storage root, nothing shared with
    // the first one but the bytes it left behind.
    const second = createPanelPrefsStore({ globalStorage: root, debounceMs: 5 });

    // Before the load lands the value is not known, which is why `ready` is
    // exposed: a consumer reads a persisted choice after this resolves.
    expect(second.get<boolean>("rail.leftHidden")).toBeUndefined();

    await second.ready;

    expect(second.get<boolean>("rail.leftHidden")).toBe(true);

    await second.close();
  });

  it("flushes a pending value when it is closed before the window elapses", async () => {
    const root = makeRoot();
    // A window long enough that only `close` can make this value durable.
    const store = createPanelPrefsStore({ globalStorage: root, debounceMs: 60_000 });

    await store.ready;
    store.set("ui.density", "compact");

    expect(existsSync(store.path)).toBe(false);

    await store.close();

    expect(readPrefsFile(store.path).values["ui.density"]).toBe("compact");
  });

  it("starts from empty values when the file is damaged, keeping a copy of it", async () => {
    const root = makeRoot();
    const damaged = prefsPath(root, PANEL_PREFS_SHELL);

    mkdirSync(join(root, "layout"), { recursive: true });
    // Not JSON at all: the shape a truncated write or a hand edit produces.
    writeFileSync(damaged, "{ not json", "utf8");

    const errors: string[] = [];
    const store = createPanelPrefsStore({
      globalStorage: root,
      debounceMs: 5,
      log: (code) => errors.push(code),
    });

    // The load never rejects: a damaged file is the store's own state, so the
    // extension keeps starting and the panel keeps opening.
    await expect(store.ready).resolves.toBeUndefined();

    expect(store.get("ui.density")).toBeUndefined();

    store.set("ui.density", "comfortable");

    // The damaged bytes are still at `store.path` until the rewrite lands, so
    // the wait is for the new content, not for the file to exist.
    await until(() => {
      try {
        return readPrefsFile(store.path).values["ui.density"] === "comfortable";
      } catch {
        return false;
      }
    });

    expect(readPrefsFile(store.path).values["ui.density"]).toBe("comfortable");

    // The bytes that could not be parsed are still somewhere: the load copied
    // them aside under the name the other two stores use, rather than replacing
    // the only copy with defaults.
    expect(errors).toContain(PREFS_CORRUPT);

    const backups = readdirSync(join(root, "layout")).filter((name) => name.includes(".corrupt-"));

    expect(backups).toHaveLength(1);
    expect(readFileSync(join(root, "layout", backups[0] ?? ""), "utf8")).toBe("{ not json");

    await store.close();
  });

  it("writes no layout document beside the preference file", async () => {
    const root = makeRoot();
    const store = createPanelPrefsStore({ globalStorage: root, debounceMs: 5 });

    await store.ready;
    store.set("ui.density", "compact");
    await until(() => existsSync(store.path));
    await store.close();

    // One file, and only the two keys the preference shape documents: this shell
    // keeps no layout, so a choice cannot be riding in a document here.
    expect(readdirSync(join(root, "layout"))).toEqual(["prefs-vscode.json"]);
    expect(Object.keys(readPrefsFile(store.path)).sort()).toEqual(["values", "version"]);
  });
});
