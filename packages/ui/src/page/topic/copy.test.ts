/**
 * The copy layer: template substitution and the translator a host is handed.
 *
 * The interesting assertions are about what the substitution refuses to do --
 * invent a value, eat a placeholder, or re-parse a value that happens to contain
 * braces -- and about the override merge leaving every unsupplied key on its
 * default rather than blank.
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_TOPIC_TRANSLATOR,
  fillTopicTemplate,
  TOPIC_COPY_DEFAULTS,
  TOPIC_COPY_KEYS,
  topicTranslator,
} from "./copy.js";

describe("fillTopicTemplate", () => {
  it("substitutes each named value", () => {
    expect(fillTopicTemplate("Block {index} of {total}", { index: 2, total: 5 })).toBe(
      "Block 2 of 5",
    );
  });

  it("leaves a placeholder whose value was not supplied visible", () => {
    expect(fillTopicTemplate("The limit is {max}.", {})).toBe("The limit is {max}.");
  });

  it("inserts a value literally instead of parsing it as a placeholder", () => {
    expect(fillTopicTemplate("Anchor {id}", { id: "{max}" })).toBe("Anchor {max}");
  });

  it("returns the sentence unchanged when no values are given", () => {
    expect(fillTopicTemplate("Markers in context order", undefined)).toBe(
      "Markers in context order",
    );
  });
});

describe("TOPIC_COPY_KEYS", () => {
  it("lists every declared key exactly once", () => {
    expect(new Set(TOPIC_COPY_KEYS).size).toBe(TOPIC_COPY_KEYS.length);
    expect([...TOPIC_COPY_KEYS].sort()).toEqual(Object.keys(TOPIC_COPY_DEFAULTS).sort());
  });
});

describe("TOPIC_COPY_DEFAULTS", () => {
  it("gives every key a non-empty English sentence", () => {
    for (const key of TOPIC_COPY_KEYS) {
      expect(TOPIC_COPY_DEFAULTS[key].trim().length).toBeGreaterThan(0);
    }
  });
});

describe("DEFAULT_TOPIC_TRANSLATOR", () => {
  it("substitutes values for a default sentence", () => {
    expect(DEFAULT_TOPIC_TRANSLATOR("page.topic.show.bytes", { bytes: 40, budget: 8000 })).toBe(
      "40 of 8000 bytes",
    );
  });
});

describe("topicTranslator", () => {
  it("returns the defaults when no overrides are supplied", () => {
    expect(topicTranslator()("page.topic.mode.blocks")).toBe("Blocks");
  });

  it("prefers a supplied sentence and keeps the defaults for the rest", () => {
    const t = topicTranslator({ "page.topic.mode.blocks": "Blocs" });

    expect(t("page.topic.mode.blocks")).toBe("Blocs");
    expect(t("page.topic.mode.context")).toBe(TOPIC_COPY_DEFAULTS["page.topic.mode.context"]);
  });

  it("substitutes values into a supplied template", () => {
    const t = topicTranslator({ "page.topic.row.messages": "{count} Nachrichten" });

    expect(t("page.topic.row.messages", { count: 3 })).toBe("3 Nachrichten");
  });

  it("ignores an override for a key the page does not draw", () => {
    const t = topicTranslator({
      // A stale caller can pass a key from an older build; it is not part of the
      // resolved map, so the current key keeps its default.
      ["page.topic.removedKey" as never]: "gone",
    });

    expect(t("page.topic.mode.all")).toBe(TOPIC_COPY_DEFAULTS["page.topic.mode.all"]);
  });
});
