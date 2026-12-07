/**
 * The reminder switch through the shell's preferences: the channel, the store
 * and the file on disk.
 *
 * The claim this file exists for is the one a reader depends on: a toggle is
 * answered with the value the store reads back *after* it flushed, the value
 * that landed is the one a later launch reads, and a write the file refuses
 * leaves both the store and the file on the value they already had.
 *
 * The filesystem is real. The store's own tests cover its debounce and its
 * corruption rules; what can only be wrong here is which key is written, which
 * file it lands in, and whether the answer is a read-back or an echo.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { prefsPath } from "@haruyuki/core";
import { afterEach, describe, expect, it } from "vitest";

import { BAD_PAYLOAD, PREFS_SAVE, PREFS_STATE, type IpcMainLike } from "../../bridge/register.js";
import { createPrefsWiring } from "../wiring.js";

/** The key the switch is stored under. */
const KEY = "systemReminders.show";

/** Directories this file created, removed after each case. */
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** @returns a `userData` directory this file owns for one case */
function temporaryUserData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "haruyuki-prefs-reminders-"));
  dirs.push(dir);

  return dir;
}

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

describe("the reminder preference in the shell's store", () => {
  it("reports nothing stored on a first launch and writes no file", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    expect(wiring.systemReminders()).toBeNull();
    expect(existsSync(prefsPath(userData, "desktop"))).toBe(false);

    await wiring.close();
  });

  it("answers a write with the flushed value and lands it in the file", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    expect(await wiring.setSystemReminders(true)).toEqual({ show: true });
    expect(wiring.systemReminders()).toEqual({ show: true });

    const file = prefsPath(userData, "desktop");

    expect(readValues(file)[KEY]).toBe(true);

    // The same value through the channel, then again after a restart.
    await expect(
      handlers.get(PREFS_SAVE)?.({}, { systemReminders: { show: true } }),
    ).resolves.toEqual({
      ok: true,
      systemReminders: { show: true },
    });
    expect(handlers.get(PREFS_STATE)?.({})).toMatchObject({
      ok: true,
      systemReminders: { show: true },
    });

    await wiring.close();

    const reopened = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    expect(reopened.systemReminders()).toEqual({ show: true });

    await reopened.close();
  });

  it("stores an off choice as deliberately as an on one", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    await wiring.setSystemReminders(true);
    expect(await wiring.setSystemReminders(false)).toEqual({ show: false });
    expect(readValues(prefsPath(userData, "desktop"))[KEY]).toBe(false);

    await wiring.close();
  });

  it("keeps the previous value and reports the host sentence when the file refuses", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    await wiring.setSystemReminders(true);

    const file = prefsPath(userData, "desktop");

    // A directory where the file belongs makes the store's write fail without
    // pretending the store itself is broken: this is the shape a permission
    // failure takes on disk.
    rmSync(file);
    mkdirSync(file, { recursive: true });

    await expect(
      handlers.get(PREFS_SAVE)?.({}, { systemReminders: { show: false } }),
    ).resolves.toEqual({
      ok: false,
      code: "PREFS_WRITE_FAILED",
      message: "Your display preference could not be saved.",
    });
    expect(wiring.systemReminders()).toEqual({ show: true });
    expect(handlers.get(PREFS_STATE)?.({})).toMatchObject({
      ok: true,
      systemReminders: { show: true },
    });

    await wiring.close();
  });

  it("refuses a reminder body mixed with a display write", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });
    const save = handlers.get(PREFS_SAVE);

    await expect(
      Promise.resolve(save?.({}, { systemReminders: { show: true }, fontScale: "l" })),
    ).resolves.toEqual({ ok: false, code: BAD_PAYLOAD });
    await expect(
      Promise.resolve(save?.({}, { systemReminders: { show: "yes" } })),
    ).resolves.toEqual({
      ok: false,
      code: BAD_PAYLOAD,
    });
    expect(wiring.systemReminders()).toBeNull();

    await wiring.close();
  });
});
