/**
 * The dream page's run-opening sentences are in the shared catalogues.
 *
 * The dream body shipped five sentences (`status.openRun`, `status.opening`,
 * `status.openedRun`, `status.openMissing`, `status.openFailed`) before their
 * catalogue entries landed, so `useDreamTranslator` resolved them from the page's
 * own English table. The entries are merged now, and this test is the seam that
 * keeps the two statements one statement: the catalogue's English must stay the
 * page's English, both catalogues must carry the key, and the page's fallback must
 * keep answering.
 *
 * The fallback branch stays on purpose. A shell that builds the translator over an
 * older catalogue must still draw the page's sentences; deleting the fallback
 * because today's catalogue happens to be complete would make the next stale shell
 * blank five labels instead of falling back to readable copy.
 */

import { describe, expect, it } from "vitest";

import { CATALOGUES, createTranslator, type MessageKey } from "../../i18n/index.js";
import { DREAM_DEFAULT_COPY, dreamTranslator, type DreamCopyKey } from "../dream/index.js";

const tEn = createTranslator("en");
const tZh = createTranslator("zh-CN");

/** The five run-opening sentences, each with the page key it words. */
const RUN_OPEN_COPY: readonly { readonly key: MessageKey; readonly pageKey: DreamCopyKey }[] = [
  { key: "page.dream.status.openRun", pageKey: "status.openRun" },
  { key: "page.dream.status.opening", pageKey: "status.opening" },
  { key: "page.dream.status.openedRun", pageKey: "status.openedRun" },
  { key: "page.dream.status.openMissing", pageKey: "status.openMissing" },
  { key: "page.dream.status.openFailed", pageKey: "status.openFailed" },
];

describe("dream run-opening copy", () => {
  it("declares each sentence in both catalogues with the page's own English", () => {
    for (const { key, pageKey } of RUN_OPEN_COPY) {
      expect(Object.prototype.hasOwnProperty.call(CATALOGUES.en, key), key).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(CATALOGUES["zh-CN"], key), key).toBe(true);

      // One wording, not two that happen to agree: the merged entry is the
      // sentence the page already drew from its own table.
      expect(tEn(key), key).toBe(DREAM_DEFAULT_COPY[pageKey]);
      expect(tZh(key).length, key).toBeGreaterThan(0);
    }
  });

  it("still resolves the sentences from the page's English fallback", () => {
    const fallback = dreamTranslator();

    for (const { pageKey } of RUN_OPEN_COPY) {
      expect(fallback(pageKey)).toBe(DREAM_DEFAULT_COPY[pageKey]);
    }
  });

  it("keeps the four run-opening outcomes distinct", () => {
    const outcomes = [
      tEn("page.dream.status.opening"),
      tEn("page.dream.status.openedRun"),
      tEn("page.dream.status.openMissing"),
      tEn("page.dream.status.openFailed"),
    ];

    expect(new Set(outcomes).size).toBe(outcomes.length);
  });
});
