/**
 * The takeover sentences, taken as a contract rather than as catalogue entries.
 *
 * The desktop shell draws the same `error.runtimeHome*` keys from two places: the
 * conflict page in the renderer and the native question the main process asks.
 * A locale file and a shell can be released independently, and when one of them
 * loses a key the user does not get an error -- they get a sentence in the other
 * language, or a dialog with a hole in it. This file pins the part a translator
 * must keep, and it is deliberately narrow: the catalogue-wide properties (key
 * sets, ICU validity, the shared placeholder rule) belong to the i18n gate, which
 * checks every key. What is checked here is the fixed list the takeover surface
 * agreed on.
 *
 * The placeholder comparison is written even though none of the sixteen carries
 * one today: the first sentence that gains `{pid}` has to fail here when only one
 * catalogue learned about it, and a test that assumed "no placeholders" would
 * pass silently.
 */

import { describe, expect, it } from "vitest";

import { createTranslator } from "./index.js";
import type { MessageKey } from "./locales/en.js";
import { en } from "./locales/en.js";
import { zhCN } from "./locales/zh-CN.js";

/**
 * The sixteen sentences the takeover surface is built on.
 *
 * Typed against the English catalogue, so renaming one in the catalogue and not
 * here is a compile error before it can become a missing sentence at runtime.
 */
const TAKEOVER_KEYS = [
  "error.runtimeHomeTakenOver",
  "error.runtimeHomeTakenOverDetail",
  "error.runtimeHomeTakeOver",
  "error.runtimeHomeTakeOverTitle",
  "error.runtimeHomeTakeOverImpact",
  "error.runtimeHomeTakeOverConfirm",
  "error.runtimeHomeTakeOverCancel",
  "error.runtimeHomeTakeOverRefused",
  "error.runtimeHomeTakeOverNoEngine",
  "error.runtimeHomeTakeOverEngineIsHost",
  "error.runtimeHomeTakeOverIdentity",
  "error.runtimeHomeTakeOverKillFailed",
  "error.runtimeHomeTakeOverStartFailed",
  "error.runtimeHomeStaleRecovered",
  "error.runtimeHomeChooseOther",
  "error.runtimeHomeReconnect",
] as const satisfies readonly MessageKey[];

/** The named ICU arguments one message interpolates, in appearance order. */
function argumentsIn(message: string): string[] {
  const names: string[] = [];

  for (const match of message.matchAll(/\{\s*([a-zA-Z][a-zA-Z0-9_]*)/g)) {
    const name = match[1];

    if (name !== undefined && !names.includes(name)) names.push(name);
  }

  return names;
}

/** Read one key from a catalogue without widening it to `string`. */
function messageOf(catalogue: Readonly<Record<string, string>>, key: string): string {
  const message = catalogue[key];

  if (typeof message !== "string") throw new Error(`${key} is not declared`);

  return message;
}

describe("the takeover sentences", () => {
  it("is declared in both catalogues", () => {
    for (const key of TAKEOVER_KEYS) {
      expect(messageOf(en, key).trim(), `en ${key}`).not.toBe("");
      expect(messageOf(zhCN, key).trim(), `zh-CN ${key}`).not.toBe("");
    }
  });

  it("uses the same interpolation arguments in both catalogues", () => {
    for (const key of TAKEOVER_KEYS) {
      expect(argumentsIn(messageOf(zhCN, key)), key).toEqual(argumentsIn(messageOf(en, key)));
    }
  });

  it("is translated rather than copied into the Chinese catalogue", () => {
    for (const key of TAKEOVER_KEYS) {
      expect(messageOf(zhCN, key), key).not.toBe(messageOf(en, key));
    }
  });

  it("never calls an agent 代理 in the Chinese sentences", () => {
    for (const key of TAKEOVER_KEYS) {
      expect(messageOf(zhCN, key), key).not.toContain("代理");
    }
  });

  it("renders through the translator the shell actually uses", () => {
    const enTranslator = createTranslator("en");
    const zhTranslator = createTranslator("zh-CN");

    for (const key of TAKEOVER_KEYS) {
      expect(enTranslator(key)).toBe(messageOf(en, key));
      expect(zhTranslator(key)).toBe(messageOf(zhCN, key));
    }
  });
});
