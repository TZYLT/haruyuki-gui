/**
 * The two-language command copy: coverage, alignment and the one fallback.
 *
 * The cases are written against the command tree rather than against a second
 * hand-written list. A path the catalogue starts offering, stops offering or
 * starts barring therefore turns this file red with the path name in the
 * assertion message, which is the only way a translation table can stay honest
 * while another module owns the set it translates.
 */

import { describe, expect, it } from "vitest";

import { en } from "../i18n/locales/en.js";
import { zhCN } from "../i18n/locales/zh-CN.js";
import {
  COMMAND_COPY_PATHS,
  commandBarrierText,
  commandCopyOf,
  isCommandCopyPath,
  runtimeCommandCopy,
} from "./conversation-command-copy.js";
import { listConversationCommands } from "./conversation-command-tree.js";
import type { ConversationCommandBarrier } from "./conversation-command-tree.js";

/** The paths the candidate list offers, in menu order. */
const OFFERED = listConversationCommands();

/** The offered paths, as a set for comparisons that do not care about order. */
const OFFERED_PATHS = new Set(OFFERED.map((row) => row.path));

/** The barrier sentences' catalogue keys, by barrier code. */
const BARRIER_KEYS = {
  "not-wired": "page.composer.slashNotWired",
  "shell-only": "page.composer.slashTerminalOnly",
  "host-native": "page.composer.slashHostNative",
  "backend-only": "page.composer.slashBackendOnly",
  "unproven-backend": "page.composer.slashClearUnconfirmed",
} as const;

describe("the offered path set", () => {
  it("equals the paths the command tree offers", () => {
    const copyPaths = new Set<string>(COMMAND_COPY_PATHS);

    expect(new Set(COMMAND_COPY_PATHS).size, "duplicate path in the copy table").toBe(
      COMMAND_COPY_PATHS.length,
    );
    expect(OFFERED_PATHS.size, "duplicate path in the tree").toBe(OFFERED.length);
    expect([...OFFERED_PATHS].filter((path) => !copyPaths.has(path))).toEqual([]);
    expect([...copyPaths].filter((path) => !OFFERED_PATHS.has(path))).toEqual([]);

    // The table claims menu order, so a reordered catalogue is a failure too.
    expect(COMMAND_COPY_PATHS).toEqual(OFFERED.map((row) => row.path));
  });

  it("has copy for both languages on every offered path", () => {
    for (const path of OFFERED_PATHS) {
      const chinese = commandCopyOf(path, "zh-CN");
      const english = commandCopyOf(path, "en");

      expect(chinese?.detail, path).toBeTruthy();
      expect(english?.detail, path).toBeTruthy();
      expect(chinese?.detail, path).not.toBe(english?.detail);
      expect(chinese?.detail, path).not.toMatch(/TODO|FIXME|lorem|placeholder/iu);
    }
  });
});

describe("the English side", () => {
  it("keeps the command catalogue's own description for every path", () => {
    for (const row of OFFERED) {
      expect(commandCopyOf(row.path, "en")?.detail, row.path).toBe(row.detail);
    }
  });
});

describe("availability", () => {
  it("marks exactly the paths the catalogue bars, with the catalogue's reason", () => {
    for (const row of OFFERED) {
      const copy = commandCopyOf(row.path, "zh-CN");

      expect(copy?.barrier, row.path).toBe(row.unavailableReason);
      if (row.unavailableReason === undefined) {
        expect(copy?.unavailable, row.path).toBeUndefined();
      } else {
        expect(copy?.unavailable, row.path).toBe(
          commandBarrierText(row.unavailableReason as ConversationCommandBarrier, "zh-CN"),
        );
      }
    }
  });

  it("states every barrier code in both languages with the catalogue's wording", () => {
    for (const [code, key] of Object.entries(BARRIER_KEYS)) {
      const barrier = code as keyof typeof BARRIER_KEYS;

      expect(commandBarrierText(barrier, "en"), barrier).toBe(en[key]);
      expect(commandBarrierText(barrier, "zh-CN"), barrier).toBe(zhCN[key]);
    }
  });
});

describe("the fallback", () => {
  it("returns the runtime description unchanged for a mod command", () => {
    expect(runtimeCommandCopy("Run the mod's own job")).toEqual({
      detail: "Run the mod's own job",
    });
  });

  it("keeps the fallback out of every path lookup", () => {
    expect(commandCopyOf("mod-command", "zh-CN")).toBeUndefined();
    expect(commandCopyOf("", "en")).toBeUndefined();
  });

  it("does not fall back for a hidden path, a retired spelling or a slash form", () => {
    for (const path of ["clear", "messages clear", "context-limit", "/agent"]) {
      expect(commandCopyOf(path, "zh-CN"), path).toBeUndefined();
      expect(commandCopyOf(path, "en"), path).toBeUndefined();
    }
  });

  it("recognises only the paths it has copy for", () => {
    expect(isCommandCopyPath("agent list")).toBe(true);
    expect(isCommandCopyPath("agent ade")).toBe(false);
    expect(isCommandCopyPath("not a command")).toBe(false);
  });
});
