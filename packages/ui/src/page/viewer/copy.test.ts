/**
 * The copy contract the viewer asks the copy package to satisfy.
 *
 * The keys are checked against the catalogue's own grammar, the defaults are
 * checked to cover every key, and the translator is checked to draw the injected
 * sentence rather than the module's default. A missing default would be a blank
 * label on the viewer; a translator that ignored the overrides would make every
 * host that wired its catalogue look broken.
 */

import { describe, expect, it } from "vitest";

import { MESSAGE_KEY_PATTERN } from "../../i18n/index.js";

import {
  DEFAULT_VIEWER_COPY,
  VIEWER_COPY_KEYS,
  createViewerTranslator,
  resolveViewerCopy,
} from "./copy.js";

describe("viewer copy", () => {
  it("declares every key in the catalogue's own grammar", () => {
    for (const key of VIEWER_COPY_KEYS) {
      expect(key).toMatch(MESSAGE_KEY_PATTERN);
    }
  });

  it("ships a non-empty English default for every key", () => {
    for (const key of VIEWER_COPY_KEYS) {
      expect(DEFAULT_VIEWER_COPY[key].trim()).not.toBe("");
    }
  });

  it("returns the defaults untouched when a caller supplies no overrides", () => {
    expect(resolveViewerCopy()).toBe(DEFAULT_VIEWER_COPY);
  });

  it("replaces only the keys a caller supplied, and freezes the result", () => {
    const copy = resolveViewerCopy({ "page.viewer.title": "Fichier" });

    expect(copy["page.viewer.title"]).toBe("Fichier");
    expect(copy["page.viewer.emptyTitle"]).toBe(DEFAULT_VIEWER_COPY["page.viewer.emptyTitle"]);
    expect(Object.isFrozen(copy)).toBe(true);
  });

  it("draws the injected sentence through the translator", () => {
    const t = createViewerTranslator({ "page.viewer.locateAction": "Show in tree" });

    expect(t("page.viewer.locateAction")).toBe("Show in tree");
    expect(t("page.viewer.emptyTitle")).toBe(DEFAULT_VIEWER_COPY["page.viewer.emptyTitle"]);
  });

  it("keeps three different sentences for the three open failures", () => {
    const headings = [
      DEFAULT_VIEWER_COPY["page.viewer.missingTitle"],
      DEFAULT_VIEWER_COPY["page.viewer.permissionTitle"],
      DEFAULT_VIEWER_COPY["page.viewer.tooLargeTitle"],
    ];

    expect(new Set(headings).size).toBe(headings.length);
  });

  it("keeps an explicit empty override rather than treating it as absent", () => {
    const t = createViewerTranslator({ "page.viewer.title": "" });

    expect(t("page.viewer.title")).toBe("");
  });
});
