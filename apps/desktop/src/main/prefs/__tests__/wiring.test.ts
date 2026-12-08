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

/** Two theme combinations the store may be given. */
const LIGHT = { mode: "light", contrast: "normal" } as const;
const DARK_HIGH = { mode: "dark", contrast: "high" } as const;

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
  it("acknowledges rail preferences only after writing them without replacing display preferences", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });
    const save = handlers.get(PREFS_SAVE);
    const state = handlers.get(PREFS_STATE);
    wiring.setFontScale("l");

    const rails = { leftHidden: true, rightHidden: false };
    await expect(save?.({}, { rails })).resolves.toEqual({ ok: true });
    expect(readValues(prefsPath(userData, "desktop"))).toMatchObject({
      "ui.fontScale": "l",
      "rail.leftHidden": true,
      "rail.rightHidden": false,
    });
    expect(state?.({}, { rails: true })).toMatchObject({ ok: true, rails });

    await wiring.close();
    const reopened = await createPrefsWiring({ userData, ipc });
    expect(reopened.rails()).toEqual(rails);
    await reopened.close();
  });

  it("migrates only missing valid rail preferences", async () => {
    const userData = temporaryUserData();
    const file = prefsPath(userData, "desktop");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        values: { "rail.leftHidden": false, "rail.rightHidden": "invalid", untouched: 7 },
      }),
    );
    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });
    expect(await wiring.migrateRails({ leftHidden: true, rightHidden: false })).toBe(true);
    expect(readValues(file)).toMatchObject({
      "rail.leftHidden": false,
      "rail.rightHidden": false,
      untouched: 7,
    });
    await wiring.close();
  });

  it("reports a failed rail write and makes the same request retryable", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });
    const file = prefsPath(userData, "desktop");
    mkdirSync(file, { recursive: true });
    const save = handlers.get(PREFS_SAVE);
    const rails = { leftHidden: true, rightHidden: false };
    await expect(save?.({}, { rails })).resolves.toEqual({ ok: false, code: "PREFS_WRITE_FAILED" });

    rmSync(file, { recursive: true });
    await expect(save?.({}, { rails })).resolves.toEqual({ ok: true });
    expect(readValues(file)).toMatchObject({ "rail.leftHidden": true, "rail.rightHidden": false });
    await wiring.close();
  });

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

    // The payload is the whole display state: the channel refuses a density on its
    // own, so every write here names a theme as well.
    expect(handlers.get(PREFS_SAVE)?.(null, { fontScale: "l", theme: LIGHT })).toEqual({
      ok: true,
    });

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

  it("serves the stored theme to the next launch's boot URL under the platform's own keys", async () => {
    const userData = temporaryUserData();
    const first = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc, debounceMs: 5 });

    first.setTheme(DARK_HIGH);
    await first.close();

    const second = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    expect(second.theme()).toEqual(DARK_HIGH);
    // `theme` and `contrast` are the two parameter names the boot URL already
    // carries for the platform's combination, so a stored choice overrides it in
    // one query string instead of introducing a second pair of names.
    expect(second.bootParams()).toEqual({ theme: "dark", contrast: "high" });

    await second.close();
  });

  it("stores the two theme keys under the shared namespace", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc, debounceMs: 5 });
    const file = prefsPath(userData, "desktop");

    expect(handlers.get(PREFS_SAVE)?.(null, { fontScale: "m", theme: DARK_HIGH })).toEqual({
      ok: true,
    });

    await waitForStored(file, "m");

    expect(readValues(file)["ui.theme.mode"]).toBe("dark");
    expect(readValues(file)["ui.theme.contrast"]).toBe("high");

    await wiring.close();
  });

  it("reports a half-stored theme as nothing stored, and keeps both keys", async () => {
    const userData = temporaryUserData();
    const file = prefsPath(userData, "desktop");

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ version: 1, values: { "ui.theme.mode": "dark" } }),
      "utf8",
    );

    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    // A mode without a contrast is not a combination anybody chose; the platform's
    // own theme is the defined answer, and the file is left alone.
    expect(wiring.theme()).toBeNull();
    expect(wiring.bootParams()).toEqual({});

    await wiring.close();
    expect(readValues(file)["ui.theme.mode"]).toBe("dark");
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

    for (const payload of [null, {}, { fontScale: "xl" }, { fontScale: 3 }, { fontScale: "l" }]) {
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

    expect(handlers.get(PREFS_SAVE)?.(null, { fontScale: "l", theme: LIGHT })).toEqual({
      ok: true,
    });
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

  it("persists themePreset, serves it in bootParams, and notifies on save", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const onThemeChange = vi.fn();
    const wiring = await createPrefsWiring({ userData, ipc, debounceMs: 5, onThemeChange });

    expect(wiring.themePreset?.()).toBeNull();
    expect(
      handlers.get(PREFS_SAVE)?.(null, {
        fontScale: "m",
        theme: DARK_HIGH,
        themePreset: "warm",
      }),
    ).toEqual({ ok: true });
    expect(onThemeChange).toHaveBeenCalledWith(DARK_HIGH, "warm");

    await wiring.close();

    const reopened = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });
    expect(reopened.themePreset?.()).toBe("warm");
    expect(reopened.bootParams()).toEqual({
      fontScale: "m",
      theme: "dark",
      contrast: "high",
      themePreset: "warm",
    });
    await reopened.close();
  });

  it("ignores an invalid stored themePreset without failing", async () => {
    const userData = temporaryUserData();
    const file = prefsPath(userData, "desktop");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ version: 1, values: { "ui.theme.preset": "neon" } }),
      "utf8",
    );

    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });
    expect(wiring.themePreset?.()).toBeNull();
    expect(wiring.bootParams()).toEqual({});
    await wiring.close();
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

describe("the preferences wiring's rail arrangements", () => {
  const LEFT_ONLY = { leftHidden: true, rightHidden: false } as const;
  const RIGHT_ONLY = { leftHidden: false, rightHidden: true } as const;

  it("keeps the same agent id in two homes on two arrangements", async () => {
    const userData = temporaryUserData();
    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });
    const file = prefsPath(userData, "desktop");

    await wiring.setRails(LEFT_ONLY, { home: "home-a", agentId: "shared" });
    await wiring.setRails(RIGHT_ONLY, { home: "home-b", agentId: "shared" });

    // The pair, not the agent alone, is the key: reading one home must never
    // answer with the other home's choice, even though both name `shared`.
    expect(wiring.rails({ home: "home-a", agentId: "shared" })).toEqual(LEFT_ONLY);
    expect(wiring.rails({ home: "home-b", agentId: "shared" })).toEqual(RIGHT_ONLY);
    expect(readValues(file)).toMatchObject({
      "rail.scopes.home-a/shared.leftHidden": true,
      "rail.scopes.home-a/shared.rightHidden": false,
      "rail.scopes.home-b/shared.leftHidden": false,
      "rail.scopes.home-b/shared.rightHidden": true,
    });

    // The restart reads the file: the two arrangements are still separate, so the
    // separation is stored rather than kept in this process's memory.
    await wiring.close();
    const reopened = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    expect(reopened.rails({ home: "home-a", agentId: "shared" })).toEqual(LEFT_ONLY);
    expect(reopened.rails({ home: "home-b", agentId: "shared" })).toEqual(RIGHT_ONLY);

    await reopened.close();
  });

  it("keeps a late legacy write for one home away from an answer already keyed by its pair", async () => {
    const userData = temporaryUserData();
    const { ipc } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });

    await wiring.setRails(LEFT_ONLY, { home: "home-a", agentId: "shared" });
    // A write from a build that has no home token -- or from a surface that lost
    // it -- lands on the old per-agent key. It must not replace the pair's value,
    // because those are two different arrangements as far as this file is
    // concerned.
    await wiring.setRails(RIGHT_ONLY, { agentId: "shared" });

    expect(wiring.rails({ home: "home-a", agentId: "shared" })).toEqual(LEFT_ONLY);

    // The legacy key is still the fallback for a read that names no home.
    expect(wiring.rails({ agentId: "shared" })).toEqual(RIGHT_ONLY);

    await wiring.close();
  });

  it("adopts the global arrangement for the first pair that is read", async () => {
    const userData = temporaryUserData();
    const file = prefsPath(userData, "desktop");

    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        values: { "rail.leftHidden": true, "rail.rightHidden": false },
      }),
      "utf8",
    );

    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });

    // The first keyed read is the home activation: what the reader had is the
    // arrangement that home and agent inherit, not the defaults.
    expect(wiring.rails({ home: "home-a", agentId: "shared" })).toEqual(LEFT_ONLY);

    await wiring.close();
    expect(readValues(file)).toMatchObject({
      "rail.leftHidden": true,
      "rail.rightHidden": false,
      "rail.scopes.home-a/shared.leftHidden": true,
      "rail.scopes.home-a/shared.rightHidden": false,
    });
  });

  it("keys by the agent alone while no home is active", async () => {
    const userData = temporaryUserData();
    const wiring = await createPrefsWiring({ userData, ipc: createFakeIpc().ipc });
    const file = prefsPath(userData, "desktop");

    await wiring.setRails(LEFT_ONLY, { agentId: "shared" });

    // No canonical home token exists yet, so there is nothing to key by; the old
    // per-agent shape is what this build can still write, and the pair inherits
    // it once a home is activated.
    expect(readValues(file)).toMatchObject({
      "rail.agents.shared.leftHidden": true,
      "rail.agents.shared.rightHidden": false,
    });
    expect(Object.keys(readValues(file)).some((key) => key.startsWith("rail.scopes."))).toBe(false);
    expect(wiring.rails({ home: "home-a", agentId: "shared" })).toEqual(LEFT_ONLY);

    await wiring.close();
  });

  it("treats a blank home token as no home rather than as its own key", async () => {
    const userData = temporaryUserData();
    const { ipc, handlers } = createFakeIpc();
    const wiring = await createPrefsWiring({ userData, ipc });
    const file = prefsPath(userData, "desktop");

    await handlers.get(PREFS_SAVE)?.(null, {
      rails: LEFT_ONLY,
      home: "   ",
      agentId: "shared",
    });

    expect(readValues(file)).toMatchObject({
      "rail.agents.shared.leftHidden": true,
      "rail.agents.shared.rightHidden": false,
    });
    expect(Object.keys(readValues(file)).some((key) => key.startsWith("rail.scopes."))).toBe(false);

    await wiring.close();
  });
});
