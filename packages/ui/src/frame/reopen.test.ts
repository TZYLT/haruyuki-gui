/**
 * Re-opening a page that is already open.
 *
 * The dock resolves a request to an existing instance with the page's own
 * identity rules (`instance.ts`); these cases pin what the frame then does with
 * that instance. The dock's half is a fake that records the record it is handed,
 * because the record the frame delivers -- and nothing about how a dock stores
 * it -- is the fact the frame controls.
 */

import { describe, expect, it, vi } from "vitest";

import type { PageDefinition } from "../page/index.js";

import { instanceOf } from "./instance.js";
import { reopenInstance, type ReopenablePanel } from "./reopen.js";

/** A component is required by the contract but identity never reads it. */
function NoopPage() {
  return null;
}

/** @param id the panel's page @returns a definition with a conversation-like key */
function definition(id: string): PageDefinition {
  return {
    id,
    titleKey: "page.nav.title",
    icon: "file",
    component: NoopPage,
    allowMultiple: true,
    instanceKey: (params) =>
      typeof params.conversationId === "string" ? params.conversationId : null,
  };
}

/** One fake dock panel, shaped like the part of a panel re-opening touches. */
type FakePanel = ReopenablePanel & {
  readonly id: string;
  readonly params?: unknown;
  readonly api: {
    readonly setActive: ReturnType<typeof vi.fn<() => void>>;
    readonly updateParameters: ReturnType<typeof vi.fn<(next: Record<string, unknown>) => void>>;
  };
};

/**
 * @param id the tab id
 * @param params the page's own params
 * @param pageId the page the tab routes to
 * @returns a fake panel
 */
function panel(id: string, params: Record<string, unknown> = {}, pageId = "context"): FakePanel {
  return {
    id,
    params: { pageId, ...params },
    api: {
      setActive: vi.fn<() => void>(),
      updateParameters: vi.fn<(next: Record<string, unknown>) => void>(),
    },
  };
}

describe("reopenInstance", () => {
  it("hands a new request's params to the instance it names", () => {
    const open = panel("context-1", { conversationId: "conv-1" });

    reopenInstance(open, "context", { conversationId: "conv-1", section: "usage" });

    expect(open.api.setActive).toHaveBeenCalledTimes(1);
    expect(open.api.updateParameters).toHaveBeenCalledWith({
      pageId: "context",
      conversationId: "conv-1",
      section: "usage",
    });
  });

  it("leaves the params of a request that names no view alone", () => {
    // A rail click is "show me this page", not "this page with no params": an
    // instance that dropped what it was opened with would lose its identity.
    const open = panel("context-1", { conversationId: "conv-1" });

    reopenInstance(open, "context");

    expect(open.api.setActive).toHaveBeenCalledTimes(1);
    expect(open.api.updateParameters).not.toHaveBeenCalled();
  });

  it("marks the keys the new request no longer carries", () => {
    // A dock merges the params it is handed, so an omitted key would keep its
    // old value. `undefined` is the dock's own "remove this key": the merge drops
    // it, so the page never receives one.
    const open = panel("context-1", { conversationId: "conv-1", section: "usage" });

    reopenInstance(open, "context", { conversationId: "conv-1" });

    expect(open.api.updateParameters).toHaveBeenCalledWith({
      pageId: "context",
      conversationId: "conv-1",
      section: undefined,
    });
  });

  it("keeps the name a tab already carries when the request names none", () => {
    const open = panel(
      "conversation-1",
      { conversationId: "conv-1", title: "Release notes", split: true },
      "conversation",
    );

    reopenInstance(open, "conversation", { conversationId: "conv-1", compaction: "preview" });

    expect(open.api.updateParameters).toHaveBeenCalledTimes(1);
    const next = open.api.updateParameters.mock.calls[0]?.[0] ?? {};

    // A title is display data, not a destination: a request that names none has
    // not said the conversation is nameless, so it must not be marked for
    // removal. `toHaveBeenCalledWith` ignores an `undefined` value; `hasOwn` is
    // what proves the frame did not hand the dock a removal.
    expect(Object.hasOwn(next, "title")).toBe(false);
    // Everything else keeps the rule this module already had: the split view is
    // a destination the request left behind.
    expect(next["split"]).toBeUndefined();
    expect(next).toMatchObject({
      pageId: "conversation",
      conversationId: "conv-1",
      compaction: "preview",
    });
  });

  it("hands a request's own name over the one the tab carries", () => {
    const open = panel(
      "conversation-1",
      { conversationId: "conv-1", title: "Old name" },
      "conversation",
    );

    reopenInstance(open, "conversation", { conversationId: "conv-1", title: "New name" });

    expect(open.api.updateParameters).toHaveBeenCalledWith({
      pageId: "conversation",
      conversationId: "conv-1",
      title: "New name",
    });
  });

  it("still focuses an instance whose host cannot replace params", () => {
    const setActive = vi.fn();
    const open: ReopenablePanel = { params: { pageId: "context" }, api: { setActive } };

    reopenInstance(open, "context", { section: "usage" });

    expect(setActive).toHaveBeenCalledTimes(1);
  });
});

describe("one request, one instance", () => {
  it("delivers to the named instance and leaves another page's panel untouched", () => {
    const context = panel("context-1", { conversationId: "conv-1" });
    const notes = panel("notes-1", {}, "notes");
    const request = { conversationId: "conv-1", section: "usage" };
    const existing = instanceOf([context, notes], definition("context"), request);

    if (existing === undefined) throw new Error("fixture is wrong: the instance should match");

    reopenInstance(existing, "context", request);

    expect(context.api.updateParameters).toHaveBeenCalledTimes(1);
    expect(context.api.setActive).toHaveBeenCalledTimes(1);
    expect(notes.api.updateParameters).not.toHaveBeenCalled();
    expect(notes.api.setActive).not.toHaveBeenCalled();
    expect(notes.params).toEqual({ pageId: "notes" });
  });
});
