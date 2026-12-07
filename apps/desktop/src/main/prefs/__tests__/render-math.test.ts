/**
 * The render-math switch through the shell's preferences: the channel, the store
 * and the file on disk.
 *
 * The claim this file exists for is the one a reader depends on: a toggle is
 * answered with the value the store reads back *after* it flushed, the value that
 * landed is the one a later launch reads, a write the file refuses leaves both the
 * store and the file on the value they already had, and an unset switch is absent
 * from the boot URL rather than spelled as its default.
 *
 * The filesystem is real. The store's own tests cover its debounce and its
 * corruption rules; what can only be wrong here is which key is written, which
 * file it lands in, what the boot URL carries, and whether the answer is a
 * read-back or an echo.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { prefsPath } from "@haruyuki/core";
import { afterEach, describe, expect, it } from "vitest";

import { BAD_PAYLOAD, PREFS_SAVE, PREFS_STATE, type IpcMainLike } from "../../bridge/register.js";
import { createPrefsWiring } from "../wiring.js";

/** The key the switch is stored under. */
const KEY = "renderMath.enabled";

/** Directories this file created, removed after each case. */
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** @returns a `userData` directory this file owns for one case */
function temporaryUserData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "haruyuki-prefs-render-math-"));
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

describe("the render-math preference in the shell's store", () => {
  it("reports nothing stored on a first launch and writes no file", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    expect(wiring.renderMath()).toBeNull();
    expect(existsSync(prefsPath(userData, "desktop"))).toBe(false);

    await wiring.close();
  });

  it("leaves the boot URL without the parameter until something is stored", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    // Absent is a different fact from a stored `off`: the renderer's own default
    // is the answer until the file holds a choice, and a spelled `"0"` here would
    // report a setting nobody made.
    expect(wiring.bootParams()).toEqual({});

    await wiring.close();
  });

  it("answers a write with the flushed value and lands it in the file", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    expect(await wiring.setRenderMath(false)).toEqual({ render: false });
    expect(wiring.renderMath()).toEqual({ render: false });

    const file = prefsPath(userData, "desktop");

    expect(readValues(file)[KEY]).toBe(false);

    // The same value through the channel, then again after a restart.
    await expect(
      Promise.resolve(handlers.get(PREFS_SAVE)?.({}, { renderMath: { render: true } })),
    ).resolves.toEqual({
      ok: true,
      renderMath: { render: true },
    });
    expect(handlers.get(PREFS_STATE)?.({})).toMatchObject({
      ok: true,
      renderMath: { render: true },
    });

    await wiring.close();

    const reopened = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    expect(reopened.renderMath()).toEqual({ render: true });

    await reopened.close();
  });

  it("carries the stored switch to the next launch's boot URL", async () => {
    const userData = temporaryUserData();
    const first = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc, debounceMs: 5 });

    await first.setRenderMath(false);
    await first.close();

    const second = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    // `math` is the parameter name the renderer reads in `boot.ts`; the value is
    // the same two tokens the terminal's own switch uses, so one reader serves
    // both shells.
    expect(second.bootParams()).toEqual({ math: "0" });

    await second.close();
  });

  it("stores an on choice as deliberately as an off one", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    await wiring.setRenderMath(false);
    expect(await wiring.setRenderMath(true)).toEqual({ render: true });
    expect(readValues(prefsPath(userData, "desktop"))[KEY]).toBe(true);

    await wiring.close();
  });

  it("keeps the previous value and reports the host sentence when the file refuses", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    await wiring.setRenderMath(true);

    const file = prefsPath(userData, "desktop");

    // A directory where the file belongs makes the store's write fail without
    // pretending the store itself is broken: this is the shape a permission
    // failure takes on disk.
    rmSync(file);
    mkdirSync(file, { recursive: true });

    await expect(
      Promise.resolve(handlers.get(PREFS_SAVE)?.({}, { renderMath: { render: false } })),
    ).resolves.toEqual({
      ok: false,
      code: "PREFS_WRITE_FAILED",
      message: "Your display preference could not be saved.",
    });
    expect(wiring.renderMath()).toEqual({ render: true });
    expect(handlers.get(PREFS_STATE)?.({})).toMatchObject({
      ok: true,
      renderMath: { render: true },
    });

    await wiring.close();
  });

  it("refuses a switch the store cannot read back after accepting the shape", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    // A value that is not a boolean is not a setting this build can store; the
    // reply is the malformed-body refusal, and nothing is written.
    await expect(
      Promise.resolve(handlers.get(PREFS_SAVE)?.({}, { renderMath: { render: "off" } })),
    ).resolves.toEqual({ ok: false, code: BAD_PAYLOAD });
    expect(wiring.renderMath()).toBeNull();

    await wiring.close();
  });

  it("refuses a formula body mixed with a display write", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });
    const save = handlers.get(PREFS_SAVE);

    for (const body of [
      { renderMath: { render: true }, fontScale: "l" },
      { renderMath: { render: true }, theme: { mode: "dark", contrast: "high" } },
      { renderMath: { render: true }, systemReminders: { show: true } },
    ]) {
      await expect(Promise.resolve(save?.({}, body))).resolves.toEqual({
        ok: false,
        code: BAD_PAYLOAD,
      });
    }

    expect(wiring.renderMath()).toBeNull();

    await wiring.close();
  });

  it("refuses a write after the shell closed", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    await wiring.close();

    // A late request must not arm a timer the owner already believes it shut
    // down; `null` is the same "did not land" answer a refused flush gives.
    await expect(wiring.setRenderMath(true)).resolves.toBeNull();
  });
});
