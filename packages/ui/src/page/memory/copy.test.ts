/**
 * The copy contract this module asks the copy package to satisfy.
 *
 * The keys are checked against the catalogue's own grammar, the defaults are
 * checked to cover every key, and the translator is checked to draw the
 * injected sentence rather than the module's default. A missing default would be
 * a blank label on the memory page; a translator that ignored the overrides
 * would make every host that wired its catalogue look broken.
 */

import { describe, expect, it } from "vitest";

import { MESSAGE_KEY_PATTERN } from "../../i18n/index.js";

import {
  DEFAULT_MEMORY_COPY,
  MEMORY_COPY_KEYS,
  createMemoryTranslator,
  resolveMemoryCopy,
} from "./copy.js";

describe("memory copy", () => {
  it("declares every key in the catalogue's own grammar", () => {
    for (const key of MEMORY_COPY_KEYS) {
      expect(key).toMatch(MESSAGE_KEY_PATTERN);
    }
  });

  it("ships a non-empty English default for every key", () => {
    for (const key of MEMORY_COPY_KEYS) {
      expect(DEFAULT_MEMORY_COPY[key].trim()).not.toBe("");
    }
  });

  it("returns the defaults untouched when a caller supplies no overrides", () => {
    expect(resolveMemoryCopy()).toBe(DEFAULT_MEMORY_COPY);
  });

  it("replaces only the keys a caller supplied", () => {
    const copy = resolveMemoryCopy({ "page.memory.filesTitle": "Memoria" });

    expect(copy["page.memory.filesTitle"]).toBe("Memoria");
    expect(copy["page.memory.emptyTitle"]).toBe(DEFAULT_MEMORY_COPY["page.memory.emptyTitle"]);
  });

  it("returns a frozen map so one page cannot edit another's wording", () => {
    expect(Object.isFrozen(resolveMemoryCopy({ "page.memory.filesTitle": "Memoria" }))).toBe(true);
  });

  it("draws the injected sentence through the translator", () => {
    const t = createMemoryTranslator({ "page.memory.confirmDeleteTitle": "Remove this note?" });

    expect(t("page.memory.confirmDeleteTitle")).toBe("Remove this note?");
    expect(t("page.memory.save")).toBe(DEFAULT_MEMORY_COPY["page.memory.save"]);
  });

  it("keeps four different sentences for the four ways a graph can say nothing", () => {
    const sentences = [
      DEFAULT_MEMORY_COPY["page.memory.graphEmpty"],
      DEFAULT_MEMORY_COPY["page.memory.graphNoLinks"],
      DEFAULT_MEMORY_COPY["page.memory.graphUnreadableTitle"],
      DEFAULT_MEMORY_COPY["page.memory.graphFailed"],
    ];

    // An empty store, files that link nowhere, an answer that stated no links and
    // a read that failed are four different facts. One sentence for any two of
    // them would tell a reader their memory has no links when it does.
    expect(new Set(sentences).size).toBe(sentences.length);
  });

  it("keeps an explicit empty override rather than treating it as absent", () => {
    const t = createMemoryTranslator({ "page.memory.readOnly": "" });

    expect(t("page.memory.readOnly")).toBe("");
  });
});
