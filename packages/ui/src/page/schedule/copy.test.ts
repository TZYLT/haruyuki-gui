/**
 * The schedule page's catalogue.
 *
 * Two claims are worth a test. First, every key the page can draw has a
 * non-empty English sentence and a key shaped like the shared catalogue's own
 * keys, so moving this table into that catalogue is a copy rather than a rename.
 * Second, the page reads its copy through the injected translator: an override
 * wins, and named values are interpolated. That is what lets a host translate the
 * page without touching the component and lets a test prove the page is not
 * drawing a literal of its own.
 */

import { describe, expect, it } from "vitest";

import { MESSAGE_KEY_PATTERN } from "../../i18n/index.js";
import { SCHEDULE_PAGE_COPY, createSchedulePageTranslate, formatSchedulePageCopy } from "./copy.js";

describe("the schedule page catalogue", () => {
  const entries = Object.entries(SCHEDULE_PAGE_COPY);

  it("carries a sentence for every key, and every key is a catalogue key shape", () => {
    expect(entries.length).toBeGreaterThan(0);

    for (const [key, sentence] of entries) {
      expect(MESSAGE_KEY_PATTERN.test(key)).toBe(true);
      expect(key.startsWith("page.schedule.")).toBe(true);
      expect(sentence.trim()).not.toBe("");
    }
  });

  it("keeps the sentences the page must not paraphrase", () => {
    // These three are the honesty of the page: an unknown result, a control that
    // is not wired, and a run the engine did not confirm. Rewording them is fine;
    // deleting them would leave the state with nothing to say.
    expect(SCHEDULE_PAGE_COPY["page.schedule.trigger.unknown"]).not.toBe("");
    expect(SCHEDULE_PAGE_COPY["page.schedule.trigger.blocked"]).not.toBe("");
    expect(SCHEDULE_PAGE_COPY["page.schedule.note.notWired"]).not.toBe("");
    expect(SCHEDULE_PAGE_COPY["page.schedule.row.nextRunUnknown"]).not.toBe("");
  });

  it("interpolates named values and leaves an unpassed placeholder visible", () => {
    expect(
      formatSchedulePageCopy("{action}: {name}", { action: "Run now", name: "morning brief" }),
    ).toBe("Run now: morning brief");
    expect(formatSchedulePageCopy("{action}: {name}", { action: "Run now" })).toBe(
      "Run now: {name}",
    );
    expect(formatSchedulePageCopy("no values here")).toBe("no values here");
  });

  it("lets a host replace a sentence and keeps the rest", () => {
    const t = createSchedulePageTranslate({
      "page.schedule.action.trigger": "Feuern",
      "page.schedule.action.named": "{action}: {name}",
    });

    expect(t("page.schedule.action.trigger")).toBe("Feuern");
    expect(t("page.schedule.action.named", { action: "Feuern", name: "brief" })).toBe(
      "Feuern: brief",
    );
    expect(t("page.schedule.status.active")).toBe(
      SCHEDULE_PAGE_COPY["page.schedule.status.active"],
    );
  });
});
