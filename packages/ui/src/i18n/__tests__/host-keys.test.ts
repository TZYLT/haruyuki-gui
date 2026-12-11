/**
 * The shell-chrome key lists, checked against the catalogue as one contract.
 *
 * `host-keys.ts` names the sentences the desktop main process and the VS Code
 * extension host resolve for their own chrome -- notifications, the takeover
 * dialog and the Schedule page's run-opening failures. Those keys are declared
 * here as literals rather than written into the app modules that draw them (see
 * the module for why), so this file is where the lists are held to the same
 * rules as any page's key table:
 *
 * - every key is declared in both catalogues and formats in both;
 * - the two catalogues declare the same named arguments, which is what keeps a
 *   count or a process id from disappearing in one language;
 * - every key stays inside the frozen key grammar and inside its own surface's
 *   prefix, so a typo cannot borrow a neighbour's sentence;
 * - no key appears twice across the lists, because two surfaces drawing one
 *   sentence is a decision, and the decision would need a comment here.
 */

import { describe, expect, it } from "vitest";

import { createTranslator } from "../core.js";
import {
  NOTIFICATION_MESSAGE_KEYS,
  SCHEDULE_RUN_OPEN_MESSAGE_KEYS,
  TAKEOVER_MESSAGE_KEYS,
} from "../host-keys.js";
import { en } from "../locales/en.js";
import { zhCN } from "../locales/zh-CN.js";
import { MESSAGE_KEY_PATTERN } from "../types.js";

const tEn = createTranslator("en");
const tZh = createTranslator("zh-CN");

/** Every key the three lists name, in reading order. */
const ALL_HOST_KEYS = [
  ...NOTIFICATION_MESSAGE_KEYS,
  ...TAKEOVER_MESSAGE_KEYS,
  ...SCHEDULE_RUN_OPEN_MESSAGE_KEYS,
];

/**
 * The named ICU arguments one message interpolates, sorted.
 *
 * The pattern requires the `,`/`}` that follows a real argument, so a literal
 * brace inside a `plural` branch ("… one {An approval request …") is not read as
 * an argument; the `#` the branch uses for the count is not one either.
 */
function argumentsIn(message: string): string[] {
  return [
    ...new Set(
      [...message.matchAll(/\{\s*([A-Za-z][A-Za-z0-9_]*)\s*[,}]/g)].map((match) => match[1] ?? ""),
    ),
  ].sort();
}

/** One catalogue's message for a key, or a failure naming the key. */
function messageOf(catalogue: Readonly<Record<string, string>>, key: string): string {
  const message = catalogue[key];

  if (typeof message !== "string") throw new Error(`${key} is not declared`);

  return message;
}

describe("the shell-chrome key lists", () => {
  it("is not empty and declares no key twice", () => {
    expect(NOTIFICATION_MESSAGE_KEYS.length).toBeGreaterThan(0);
    expect(TAKEOVER_MESSAGE_KEYS.length).toBeGreaterThan(0);
    expect(SCHEDULE_RUN_OPEN_MESSAGE_KEYS.length).toBeGreaterThan(0);
    expect(new Set(ALL_HOST_KEYS).size).toBe(ALL_HOST_KEYS.length);
  });

  it("stays inside the frozen key grammar and each surface's prefix", () => {
    for (const key of ALL_HOST_KEYS) {
      expect(MESSAGE_KEY_PATTERN.test(key), `${key} does not match the key pattern`).toBe(true);
      expect(key.split(".").length).toBeLessThanOrEqual(4);
    }

    for (const key of NOTIFICATION_MESSAGE_KEYS) {
      expect(key.startsWith("common.notifications."), key).toBe(true);
    }

    for (const key of TAKEOVER_MESSAGE_KEYS) {
      expect(key.startsWith("common.takeover."), key).toBe(true);
    }

    for (const key of SCHEDULE_RUN_OPEN_MESSAGE_KEYS) {
      expect(key.startsWith("page.schedule.runOpen."), key).toBe(true);
    }
  });

  it("is declared in both catalogues with the same arguments", () => {
    for (const key of ALL_HOST_KEYS) {
      const english = messageOf(en, key);
      const chinese = messageOf(zhCN, key);

      expect(english.trim().length, `en ${key}`).toBeGreaterThan(0);
      expect(chinese.trim().length, `zh-CN ${key}`).toBeGreaterThan(0);
      expect(argumentsIn(chinese), `${key} declares different arguments`).toEqual(
        argumentsIn(english),
      );
    }
  });

  it("is translated rather than copied into the Chinese catalogue", () => {
    for (const key of ALL_HOST_KEYS) {
      expect(messageOf(zhCN, key), key).not.toBe(messageOf(en, key));
    }
  });

  it("formats the sentences that carry a count, a name or a process", () => {
    expect(tEn("common.notifications.approvalPending", { count: 1 })).not.toBe(
      tEn("common.notifications.approvalPending", { count: 3 }),
    );
    expect(tZh("common.notifications.approvalPending", { count: 3 })).toContain("3");
    expect(tEn("common.notifications.scheduleRunFailed", { name: "Nightly" })).toContain("Nightly");
    expect(tZh("common.notifications.scheduleRunFailed", { name: "Nightly" })).toContain("Nightly");
    expect(tEn("common.takeover.confirmMessage", { enginePid: 4321 })).toContain("4321");
    expect(tZh("common.takeover.confirmMessage", { enginePid: 4321 })).toContain("4321");
    expect(tEn("page.schedule.runOpen.foreignRecord", { shown: "agent-a" })).toContain("agent-a");
    expect(tZh("page.schedule.runOpen.foreignRecord", { shown: "agent-a" })).toContain("agent-a");
  });

  it("renders every sentence in both locales", () => {
    const values: Readonly<Record<string, string | number>> = {
      count: 2,
      name: "Nightly",
      latest: "2.0.0",
      current: "1.0.0",
      enginePid: 1,
      shown: "agent-a",
    };

    for (const key of ALL_HOST_KEYS) {
      expect(tEn(key, values).length, `en ${key}`).toBeGreaterThan(0);
      expect(tZh(key, values).length, `zh-CN ${key}`).toBeGreaterThan(0);
    }
  });
});
