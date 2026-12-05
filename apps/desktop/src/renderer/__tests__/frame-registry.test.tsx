// @vitest-environment jsdom
/**
 * The dock registry the desktop frame resolves page ids against.
 *
 * The frame mounts whatever this registry resolves, so the set here is the set a
 * reader can open from the page picker. These cases pin three things a layout
 * document depends on: the pages earlier builds registered are still there, the
 * two pages this build declares arrive with the registry rather than behind a
 * separate list, and every registered id is inside the frozen catalogue -- a page
 * the renderer can draw but the main process cannot validate would open once and
 * disappear on the next launch.
 *
 * The bridge is a fake, and only its boot facts are supplied: registering a page
 * reads no window at all, and this file is about the list, not about a mount.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: { invoke: () => Promise.resolve(undefined), on: () => () => undefined },
}));

import { PAGE_IDS, unknownPageDefinitions } from "@haruyuki/ui";

import { frameRegistry } from "../frame-registry.js";

describe("the desktop frame registry", () => {
  it("registers the pages a reader can open, in reading order", () => {
    expect(frameRegistry.list().map((page) => page.id)).toEqual([
      "nav",
      "conversation",
      "patterns",
      "tree",
      "settings",
      "context",
      "search",
      "schedule",
    ]);
  });

  it("keeps every page an earlier build registered", () => {
    // A page that vanished here would be a saved tab that no longer draws. The
    // list is the reading order of the samples and the shell's own pages, which
    // are the ids earlier documents already carry.
    for (const id of ["nav", "conversation", "patterns", "tree", "settings", "context"]) {
      expect(frameRegistry.has(id), id).toBe(true);
    }
  });

  it("resolves the two pages this build declares before it can fill them", () => {
    for (const id of ["search", "schedule"]) {
      const page = frameRegistry.get(id);

      expect(page?.id, id).toBe(id);
      // Placed by the desktop host, not by the page: the shared definition names
      // no container, and a page that named one could not run in the other shell.
      expect(page?.zone, id).toBe("main");
      expect(page?.minWidth, id).toBe(480);
    }
  });

  it("stays inside the frozen page catalogue", () => {
    expect(unknownPageDefinitions(frameRegistry)).toEqual([]);

    for (const id of ["search", "schedule"]) {
      expect(PAGE_IDS, id).toContain(id);
    }
  });

  it("shows each declared page once, because its statement is the whole page", () => {
    expect(frameRegistry.get("search")?.allowMultiple).toBe(false);
    expect(frameRegistry.get("schedule")?.allowMultiple).toBe(false);
  });
});
