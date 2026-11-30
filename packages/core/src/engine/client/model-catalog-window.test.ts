/**
 * The catalogue layer: a model's declared window, and the case it exists for.
 *
 * Every case pins one of the readings in the module's header, because each one is
 * a place where the obvious implementation fabricates a denominator:
 *
 * - a model the catalogue lists must answer with its `updateArgs.context_window`,
 *   so a user who set no limit still divides by the model's own window;
 * - a model the catalogue does not list must answer silence, so an earlier answer
 *   for another model stands and the lower layers keep their turn;
 * - a listed model whose entry names no window must clear the layer rather than
 *   leave a stale ceiling behind;
 * - a value that is not a usable window must read as "no ceiling" rather than as a
 *   number coerced into one;
 * - the decoded catalogue and the raw payload must answer the same, or a caller
 *   that kept the decoded entries silently loses the window.
 *
 * The end-to-end cases run the reader through the resolver, because the layer is
 * only correct if it produces both a limit and a drawable share.
 */

import { describe, expect, it, vi } from "vitest";

import { deriveContextView, resolveContextLimit } from "../../session/context.js";
import { createSessionStore } from "../../session/store.js";
import { catalogEntryWindow, catalogWindow, fileCatalogWindow } from "./model-catalog-window.js";

/** One measured report, as the merger hands it over. */
const MEASURED = { contextTokens: 23_169 } as const;

/** A catalogue as `model.list` answers it: the window lives in `updateArgs`. */
const CATALOG = [
  {
    id: "vendor/model-a",
    handle: "vendor/model-a",
    label: "Model A",
    description: "",
    updateArgs: { context_window: 200_000 },
  },
  { id: "vendor/model-b", handle: "vendor/model-b", label: "Model B", description: "" },
] as const;

describe("catalogEntryWindow", () => {
  it("reads updateArgs.context_window", () => {
    expect(catalogEntryWindow({ handle: "m", updateArgs: { context_window: 200_000 } })).toBe(
      200_000,
    );
  });

  it("accepts the snake_case spelling of updateArgs", () => {
    expect(catalogEntryWindow({ handle: "m", update_args: { context_window: 64_000 } })).toBe(
      64_000,
    );
  });

  it("answers null for an entry that names no window, or is not an object", () => {
    expect(catalogEntryWindow({ handle: "m" })).toBeNull();
    expect(catalogEntryWindow({ handle: "m", updateArgs: {} })).toBeNull();
    expect(catalogEntryWindow(null)).toBeNull();
    expect(catalogEntryWindow("row")).toBeNull();
  });
});

describe("catalogWindow", () => {
  it("reads the window for the model the agent uses", () => {
    expect(catalogWindow(CATALOG, "vendor/model-a")).toEqual({
      stated: true,
      window: 200_000,
    });
  });

  it("matches the catalogue id as well as the handle", () => {
    expect(
      catalogWindow(
        [{ id: "vendor/model-a", updateArgs: { context_window: 200_000 } }],
        "vendor/model-a",
      ),
    ).toEqual({ stated: true, window: 200_000 });
  });

  it("reads the decoded catalogue's own field as the same answer", () => {
    // A caller that kept the decoded entries rather than the raw payload must get
    // the same ceiling; reading it as "no window" would be the drift this module
    // exists to end.
    expect(
      catalogWindow([{ handle: "vendor/model-a", contextWindow: 200_000 }], "vendor/model-a"),
    ).toEqual({ stated: true, window: 200_000 });
  });

  it("reports a listed model with no window as stated and nameless", () => {
    // The catalogue answered about this model; the answer names no ceiling, so the
    // catalogue layer is cleared rather than left holding another model's window.
    expect(catalogWindow(CATALOG, "vendor/model-b")).toEqual({ stated: true, window: null });
    expect(catalogWindow([{ handle: "m", contextWindow: null }], "m")).toEqual({
      stated: true,
      window: null,
    });
  });

  it("answers silence for a model the catalogue does not list", () => {
    expect(catalogWindow(CATALOG, "vendor/model-z")).toEqual({ stated: false });
    expect(catalogWindow(CATALOG, null)).toEqual({ stated: false });
    expect(catalogWindow(null, "vendor/model-a")).toEqual({ stated: false });
  });

  it("refuses a value that is not a usable window instead of coercing it", () => {
    for (const value of ["200000", 0, -1, Number.NaN, Number.POSITIVE_INFINITY, true]) {
      expect(catalogWindow([{ handle: "m", updateArgs: { context_window: value } }], "m")).toEqual({
        stated: true,
        window: null,
      });
    }
  });
});

describe("the catalogue layer end to end", () => {
  /** The catalogue for a model whose declared window is 200k. */
  const KNOWN = [{ handle: "vendor/model-a", updateArgs: { context_window: 200_000 } }] as const;

  it("answers a limit and a ratio when the user set nothing but the catalogue knows the model", () => {
    // The case this layer exists for: no conversation override, no agent setting,
    // and a model the catalogue lists. The ceiling is the model's own window, the
    // provenance says so, and a page can draw a share.
    const reading = catalogWindow(KNOWN, "vendor/model-a");
    const candidates = { modelCatalog: reading.stated ? reading.window : null };
    const view = deriveContextView(MEASURED, candidates);

    expect(view.limit).toBe(200_000);
    expect(view.source).toBe("model-catalog");
    expect(view.percentage).not.toBeNull();
    expect(view.percentage).toBeCloseTo((23_169 / 200_000) * 100, 6);
  });

  it("answers no limit and no ratio when the catalogue does not know the model either", () => {
    // No ceiling is not a ceiling of zero: a page draws the raw figure, not 0%.
    const reading = catalogWindow(KNOWN, "vendor/unknown");
    const candidates = { modelCatalog: reading.stated ? reading.window : null };
    const view = deriveContextView(MEASURED, candidates);

    expect(resolveContextLimit(candidates)).toEqual({ limit: null, source: "none" });
    expect(view.limit).toBeNull();
    expect(view.source).toBe("none");
    expect(view.percentage).toBeNull();
  });
});

describe("fileCatalogWindow", () => {
  const KNOWN = [{ handle: "vendor/model-a", updateArgs: { context_window: 200_000 } }] as const;

  it("files the catalogue's window for every conversation of the agent", () => {
    const write = vi.fn();

    const filed = fileCatalogWindow(KNOWN, "vendor/model-a", ["c-1", "c-2"], write);

    expect(filed).toBe(2);
    expect(write.mock.calls).toEqual([
      ["c-1", 200_000, "model-catalog"],
      ["c-2", 200_000, "model-catalog"],
    ]);
  });

  it("files nothing when the catalogue is silent about the model", () => {
    const write = vi.fn();

    expect(fileCatalogWindow(KNOWN, "vendor/unknown", ["c-1"], write)).toBe(0);
    expect(fileCatalogWindow(KNOWN, null, ["c-1"], write)).toBe(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("files a clearing write when the catalogue lists the model without a window", () => {
    const write = vi.fn();

    expect(fileCatalogWindow([{ handle: "m" }], "m", ["c-1"], write)).toBe(1);
    expect(write).toHaveBeenCalledWith("c-1", null, "model-catalog");
  });

  it("reaches a real store and the conversation's view divides by it", () => {
    // The whole point of a write point: the layer must land in the store the page
    // reads from, not merely in a spy. Removing the write turns this red.
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a", name: "Agent A" }]);
    store.ingestConversations([{ id: "c-1", agent_id: "agent-a" }], { hasMore: false });
    store.ingestUsage("c-1", { contextTokens: 50_000 }, null);

    fileCatalogWindow(KNOWN, "vendor/model-a", ["c-1"], (id, limit, source) => {
      store.setContextLimit(id, limit, source);
    });

    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      limit: 200_000,
      source: "model-catalog",
      percentage: 25,
    });
  });
});
