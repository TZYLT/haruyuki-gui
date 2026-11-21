/**
 * The preferences subsystem end to end, over a real directory.
 *
 * The claim this file is here to make is the one the shell's startup makes: a
 * value written through the channel is still there on the next launch, and a
 * first launch that writes nothing leaves no file behind. The store's own tests
 * cover its debounce and corruption rules; these cover the two things only the
 * shell's assembly can get wrong -- which key is written, and which file the
 * value lands in.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { prefsPath } from "@haruyuki/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BAD_PAYLOAD, PREFS_SAVE, PREFS_STATE, type IpcMainLike } from "../../bridge/register.js";
import { createPrefsWiring } from "../wiring.js";

const dirs: string[] = [];

/** A `userData` directory that is removed after the test. */
function temporaryUserData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "haruyuki-prefs-"));
  dirs.push(dir);

  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A recording `ipcMain`. */
function createFakeIpc(): {
  ipc: IpcMainLike;
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
} {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

  return {
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    handlers,
  };
}

/** The `values` object of a written preferences file. */
function readValues(file: string): Record<string, unknown> {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { values?: Record<string, unknown> };

  return parsed.values ?? {};
}

/** Poll until the file reports the value, so the test never sleeps a fixed guess. */
async function waitForStored(file: string, expected: string): Promise<void> {
  const deadline = Date.now() + 5_000;

  while (Date.now() < deadline) {
    if (existsSync(file) && readValues(file)["ui.fontScale"] === expected) return;

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error("the preference was not written inside the test's budget");
}

describe("the preferences wiring", () => {
  it("creates no file on a launch that writes nothing", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    expect(wiring.fontScale()).toBeNull();
    expect(wiring.bootParams()).toEqual({});
    expect(existsSync(prefsPath(userData, "desktop"))).toBe(false);

    await wiring.close();
  });

  it("writes the density the save channel accepted, after the store's window", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc, debounceMs: 5 });
    const file = prefsPath(userData, "desktop");

    expect(handlers.get(PREFS_SAVE)?.(null, { fontScale: "l" })).toEqual({ ok: true });

    // The file is written by the store's window, not by the handler: that is the
    // contract the channel's `{ ok: true }` reply is honest about.
    await waitForStored(file, "l");
    expect(readValues(file)["ui.fontScale"]).toBe("l");

    await wiring.close();
  });

  it("serves the stored density to the next launch's boot URL", async () => {
    const userData = temporaryUserData();
    const first = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc, debounceMs: 5 });

    first.setFontScale("s");
    await first.close();

    // A second wiring over the same directory is the restart: the value has to
    // come from the file, not from anything the process still holds.
    const second = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    expect(second.fontScale()).toBe("s");
    expect(second.bootParams()).toEqual({ fontScale: "s" });

    await second.close();
  });

  it("reports the stored density on the read channel, and no field when none is stored", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({ ok: true });

    wiring.setFontScale("l");

    expect(handlers.get(PREFS_STATE)?.(null)).toEqual({ ok: true, fontScale: "l" });

    await wiring.close();
  });

  it("refuses a density that is not one of the three, and stores nothing", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    for (const payload of [null, {}, { fontScale: "xl" }, { fontScale: 3 }]) {
      expect(handlers.get(PREFS_SAVE)?.(null, payload)).toEqual({ ok: false, code: BAD_PAYLOAD });
    }

    expect(wiring.fontScale()).toBeNull();
    expect(existsSync(prefsPath(userData, "desktop"))).toBe(false);

    await wiring.close();
  });

  it("flushes a write the window has not reached yet when the shell quits", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    // A window long enough that only the quit path can land the write.
    const wiring = await createPrefsWiring({ userData, ipc, debounceMs: 60_000 });

    expect(handlers.get(PREFS_SAVE)?.(null, { fontScale: "l" })).toEqual({ ok: true });
    await wiring.close();

    expect(readValues(prefsPath(userData, "desktop"))["ui.fontScale"]).toBe("l");
  });

  it("removes its handlers when it closes, and closing twice is harmless", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    await wiring.close();
    await wiring.close();

    expect(handlers.size).toBe(0);
  });

  it("keeps the shell starting when the file cannot be parsed", async () => {
    const userData = temporaryUserData();
    const file = prefsPath(userData, "desktop");

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{ this is not json", "utf8");

    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    // The store copies the unusable bytes aside and continues from empty values,
    // so the shell loses its stored density and nothing else.
    expect(wiring.fontScale()).toBeNull();
    expect(wiring.bootParams()).toEqual({});
    expect(readdirSync(path.dirname(file)).some((name) => name.includes(".corrupt-"))).toBe(true);

    await wiring.close();
  });

  it("ignores a stored value that is not a density without overwriting it", async () => {
    const userData = temporaryUserData();
    const file = prefsPath(userData, "desktop");

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, values: { "ui.fontScale": "huge" } }), "utf8");

    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    expect(wiring.fontScale()).toBeNull();
    expect(wiring.bootParams()).toEqual({});

    await wiring.close();
    expect(readValues(file)["ui.fontScale"]).toBe("huge");
  });
});

describe("the preferences wiring's log", () => {
  it("reports a damaged file through the injected sink, never as a throw", async () => {
    const userData = temporaryUserData();
    const file = prefsPath(userData, "desktop");
    const log = vi.fn();

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "[]", "utf8");

    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc, log });

    expect(log).toHaveBeenCalledWith("PREFS_CORRUPT", expect.objectContaining({ phase: "load" }));

    await wiring.close();
  });
});
