/**
 * The typed domain section on the renderer shell.
 *
 * These cases pin the one line a Desktop domain contributes: its declared actions
 * become the slot's `supports`, a press is handed the typed action rather than a
 * bare path, and the four binding facts the receipt key is composed from stay the
 * slotted pane's own. The composition rules themselves are covered beside this
 * file; this one is about the seam a domain module uses.
 */

import { describe, expect, it, vi } from "vitest";

import { conversationCommandScopeKey, createDomainActionCatalog } from "@haruyuki/ui";

import {
  composePaneCommands,
  domainActionSection,
  type PaneCommandScope,
} from "../conversation-command-composition.js";

const SCOPE: PaneCommandScope = {
  homeId: "home-a",
  connectionGeneration: "7",
  agentId: "agent-ada",
  conversationId: "conv-1",
};

/** One domain, declared the way a domain module would declare it. */
const CATALOG = createDomainActionCatalog({
  domain: "schedule",
  actions: [
    { action: "list", kind: "read", path: "schedule list" },
    { action: "page", kind: "open-page", path: "schedule page", page: "schedule" },
  ],
});

describe("domainActionSection", () => {
  it("advertises exactly the paths the domain declared", () => {
    const section = domainActionSection({
      catalog: CATALOG,
      run: () => Promise.resolve({ kind: "unknown" }),
    });

    expect(section.supports?.("schedule list")).toBe(true);
    expect(section.supports?.("schedule page")).toBe(true);
    expect(section.supports?.("schedule delete")).toBe(false);
    expect(section.supports?.("reload")).toBe(false);
  });

  it("hands the runner the typed action and the reader's arguments", async () => {
    const run = vi.fn(() => Promise.resolve({ kind: "completed", output: "ok" } as const));
    const section = domainActionSection({ catalog: CATALOG, run });

    await section.run?.("schedule page", "3");

    expect(run).toHaveBeenCalledWith(
      {
        domain: "schedule",
        action: "page",
        kind: "open-page",
        path: "schedule page",
        page: "schedule",
      },
      "3",
    );
  });

  it("refuses a path the catalogue does not declare without reaching the runner", async () => {
    const run = vi.fn(() => Promise.resolve({ kind: "completed", output: "ok" } as const));
    const section = domainActionSection({ catalog: CATALOG, run });

    expect(await section.run?.("schedule delete", "")).toEqual({ kind: "refused", reason: null });
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps the pane's four binding facts when the domain is composed into the slot", async () => {
    const run = vi.fn(() => Promise.resolve({ kind: "completed", output: "ok" } as const));
    const slot = composePaneCommands(SCOPE, domainActionSection({ catalog: CATALOG, run }));

    expect(slot?.scopeKey).toBe(conversationCommandScopeKey(SCOPE));
    expect(slot?.supports("schedule list")).toBe(true);

    expect(await slot?.run("schedule list", "")).toEqual({ kind: "completed", output: "ok" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("refuses a pressed path the slot never advertised, in the domain's own words", async () => {
    const run = vi.fn(() => Promise.resolve({ kind: "completed", output: "ok" } as const));
    const slot = composePaneCommands(SCOPE, domainActionSection({ catalog: CATALOG, run }));

    // The page should not press this, but a stale line can still name it: the
    // section answers with the same refusal a path nobody claimed gets.
    expect(await slot?.run("schedule delete", "")).toEqual({ kind: "refused", reason: null });
    expect(run).not.toHaveBeenCalled();
  });
});
