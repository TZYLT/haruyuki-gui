// @vitest-environment jsdom
/**
 * The dock registry the desktop frame resolves page ids against.
 *
 * The frame mounts whatever this registry resolves, so the set here is the set a
 * reader can open from the page picker. These cases pin three things a layout
 * document depends on: the pages earlier builds registered are still there, the
 * domain pages arrive with the registry rather than behind a separate list, and
 * every registered id is inside the frozen catalogue -- a page the renderer can
 * draw but the main process cannot validate would open once and disappear on the
 * next launch.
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

/** The domain pages this build places, in the order the registry lists them. */
const DOMAIN_IDS = ["search", "schedule", "memory", "topics", "dream"] as const;

describe("the desktop frame registry", () => {
  it("registers the pages a reader can open, in reading order", () => {
    expect(frameRegistry.list().map((page) => page.id)).toEqual([
      "nav",
      "conversation",
      "patterns",
      "tree",
      "settings",
      "context",
      ...DOMAIN_IDS,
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

  it("resolves every domain page the shared catalogue declares", () => {
    for (const id of DOMAIN_IDS) {
      const page = frameRegistry.get(id);

      expect(page?.id, id).toBe(id);
      // Placed by the desktop host, not by the page: the shared definition names
      // no container, and a page that named one could not run in the other shell.
      expect(page?.zone, id).toBe("main");
      expect(page?.minWidth, id).toBe(480);
      // A single instance while the page reads no params: two tabs could not
      // name two scopes yet.
      expect(page?.allowMultiple, id).toBe(false);
    }
  });

  it("stays inside the frozen page catalogue", () => {
    expect(unknownPageDefinitions(frameRegistry)).toEqual([]);

    for (const id of DOMAIN_IDS) {
      expect(PAGE_IDS, id).toContain(id);
    }
  });

  it("leaves an id no build defines unresolved", () => {
    // Adding pages must not turn the registry into one that answers for any id:
    // a layout tab from a newer build still has to fall into the unknown path.
    expect(frameRegistry.has("newer-page")).toBe(false);
    expect(frameRegistry.get("newer-page")).toBeUndefined();
  });
});
