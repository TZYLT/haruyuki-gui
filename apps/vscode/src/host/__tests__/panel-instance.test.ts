/**
 * The panel host's copies of the two conversation-reading pages' instance keys.
 *
 * The extension host cannot import a page definition: a definition carries its
 * component, so reading one here would put the renderer into the bundle that
 * talks to the editor. `panel.ts` therefore mirrors each page's `instanceKey`,
 * and a copy is only safe while something compares the two -- which is what this
 * file does, by putting the same params through both functions.
 *
 * No document is needed: the page definition is an object with a pure function on
 * it, and nothing here renders the component that object also carries.
 */

import { describe, expect, it, vi } from "vitest";

import { contextPage, conversationPage, type PageDefinition } from "@haruyuki/ui";

// `panel.ts` binds the editor API; nothing here calls it, but the module graph has
// to resolve without a running editor. Registered before the import below, the
// same way `panel.test.ts` installs its recording double.
vi.mock("vscode", () => ({}));

import { contextInstanceKey, conversationInstanceKey } from "../panel.js";

/** The conversation page definition as the host reads it: one erased identity rule. */
const definition = conversationPage as unknown as PageDefinition;

/** The context page definition, read the same way. */
const contextDefinition = contextPage as unknown as PageDefinition;

/** Every params shape the conversation page's own contract lists, plus the empty ones. */
const SHAPES: readonly Record<string, unknown>[] = [
  {},
  { conversationId: "conv-a" },
  { conversationId: "" },
  { followsWindow: true },
  { followsWindow: true, conversationId: "conv-a" },
  { conversationId: "conv-a", split: true },
  { conversationId: "conv-a", split: true, splitOf: "right" },
  { split: true, splitOf: "" },
  { conversationId: "conv-a", followsWindow: false },
];

/** Every params shape the context page's own contract lists. */
const CONTEXT_SHAPES: readonly Record<string, unknown>[] = [
  {},
  { conversationId: "conv-a" },
  { conversationId: "" },
  { section: "usage" },
  { conversationId: "conv-a", section: "usage" },
];

describe("the conversation instance key this host mirrors", () => {
  it("agrees with the page's own key for every params shape", () => {
    const pageKey = definition.instanceKey;

    expect(pageKey).toBeTypeOf("function");

    for (const params of SHAPES) {
      // Agreement rather than a table of expected strings: the page is the
      // authority, and a host that drifted from it would open two tabs for one
      // conversation, or reveal one tab for two.
      expect(conversationInstanceKey(params)).toBe(pageKey?.(params));
    }
  });

  it("never produces an empty key, so the single-instance slot stays free", () => {
    // The host stores a page's unkeyed instance under the empty string; a key
    // that could be empty would make one conversation share that slot.
    for (const params of SHAPES) expect(conversationInstanceKey(params)).not.toBe("");
  });
});

describe("the context instance key this host mirrors", () => {
  it("agrees with the page's own key for every params shape", () => {
    const pageKey = contextDefinition.instanceKey;

    expect(pageKey).toBeTypeOf("function");

    for (const params of CONTEXT_SHAPES) {
      // The same agreement, for the same reason: a context tab reopened for
      // another conversation has to be a second tab, and a second request for one
      // conversation has to be the tab already open.
      expect(contextInstanceKey(params)).toBe(pageKey?.(params));
    }
  });

  it("never produces an empty key, so the single-instance slot stays free", () => {
    for (const params of CONTEXT_SHAPES) expect(contextInstanceKey(params)).not.toBe("");
  });
});
