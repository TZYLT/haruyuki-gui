/**
 * The copy contract this module asks the copy package to satisfy.
 *
 * The keys are checked against the catalogue's own grammar, the defaults are
 * checked to cover every key, and the override path is checked to replace one
 * sentence without disturbing the rest. A missing default would be a blank
 * label on a settings page; a mutable merge would be one panel changing
 * another's wording.
 */

import { describe, expect, it } from "vitest";

import { MESSAGE_KEY_PATTERN } from "../../i18n/index.js";

import { DEFAULT_RECALL_COPY, RECALL_COPY_KEYS, resolveRecallCopy } from "./copy.js";

describe("recall copy", () => {
  it("declares every key in the catalogue's own grammar", () => {
    for (const key of RECALL_COPY_KEYS) {
      expect(key).toMatch(MESSAGE_KEY_PATTERN);
    }
  });

  it("ships a non-empty English default for every key", () => {
    for (const key of RECALL_COPY_KEYS) {
      expect(DEFAULT_RECALL_COPY[key].trim()).not.toBe("");
    }
  });

  it("returns the defaults untouched when a caller supplies no overrides", () => {
    expect(resolveRecallCopy()).toBe(DEFAULT_RECALL_COPY);
  });

  it("replaces only the keys a caller supplied", () => {
    const copy = resolveRecallCopy({ "page.recall.title": "Indexus" });

    expect(copy["page.recall.title"]).toBe("Indexus");
    expect(copy["page.recall.buildTitle"]).toBe(DEFAULT_RECALL_COPY["page.recall.buildTitle"]);
  });

  it("returns a frozen map so one panel cannot edit another's wording", () => {
    const copy = resolveRecallCopy({ "page.recall.title": "Indexus" });

    expect(Object.isFrozen(copy)).toBe(true);
  });

  it("keeps an explicit empty override rather than treating it as absent", () => {
    const copy = resolveRecallCopy({ "page.recall.title": "" });

    expect(copy["page.recall.title"]).toBe("");
  });
});
