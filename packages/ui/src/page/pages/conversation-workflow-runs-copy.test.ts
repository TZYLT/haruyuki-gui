/**
 * The copy sheet the workflow-run strip draws, and the window it states.
 *
 * Three facts this file exists to keep true:
 *
 * - **every key resolves.** The section addresses each sentence through the key
 *   list, so a key the catalogue dropped would render as an error at runtime and
 *   a key resolved to its own name would read like an id. The English and Chinese
 *   catalogues are both asked, which is also how a translator's edit is proven to
 *   reach the strip.
 * - **the window is the reading's, not a constant.** A page that printed "five
 *   minutes" would be inventing a figure the engine never reported; the sentence
 *   is composed from the value the answer carried, in minutes or seconds by the
 *   read layer's own rule.
 * - **no window says nothing.** A reading without a usable window draws no
 *   retention sentence rather than falling back to a number this page made up.
 */

import { describe, expect, it } from "vitest";

import { createTranslator } from "../../i18n/index.js";

import {
  resolveWorkflowRunsCopy,
  WORKFLOW_RUNS_COPY_KEYS,
  workflowRunsDismissSentence,
  workflowRunsEmptySentence,
  workflowRunsRetentionSentence,
} from "./conversation-workflow-runs-copy.js";

const en = createTranslator("en");
const zh = createTranslator("zh-CN");

describe("the sheet the section draws from", () => {
  it("resolves every key to a sentence in both catalogues", () => {
    for (const t of [en, zh]) {
      const copy = resolveWorkflowRunsCopy(t);

      for (const key of WORKFLOW_RUNS_COPY_KEYS) {
        expect(copy[key], key).not.toBe("");
        // A value equal to its key is an untranslated stub, not a sentence.
        expect(copy[key], key).not.toBe(key);
      }
    }
  });

  it("draws the active locale's sentence", () => {
    const english = resolveWorkflowRunsCopy(en)["page.conversation.workflowRunsTitle"];
    const chinese = resolveWorkflowRunsCopy(zh)["page.conversation.workflowRunsTitle"];

    expect(english).not.toBe(chinese);
    expect(chinese).toContain("工作流");
  });

  it("declares the window sentences in both catalogues", () => {
    // The two argument-bearing sentences are not part of the plain sheet; the
    // helpers address them by key, so both catalogues have to declare them and
    // the argument has to interpolate.
    for (const t of [en, zh]) {
      expect(workflowRunsRetentionSentence(t, 300_000)).not.toBeNull();
      expect(workflowRunsEmptySentence(t, resolveWorkflowRunsCopy(t), 300_000)).not.toBe("");
      expect(workflowRunsEmptySentence(t, resolveWorkflowRunsCopy(t), 300_000)).not.toContain(
        "{window}",
      );
    }

    expect(workflowRunsRetentionSentence(zh, 300_000)).toContain("分钟");
  });

  it("keeps a host's replacement and ignores an empty one", () => {
    const copy = resolveWorkflowRunsCopy(en, {
      "page.conversation.workflowRunsTitle": "Werkstrom",
      "page.conversation.workflowRunsAgents": "",
    });

    expect(copy["page.conversation.workflowRunsTitle"]).toBe("Werkstrom");
    expect(copy["page.conversation.workflowRunsAgents"]).toBe(
      en("page.conversation.workflowRunsAgents"),
    );
  });

  it("does not ship a claim that the list carries running runs only", () => {
    // The read is the engine's registry, which lists a finished run for the
    // retention window, so a sentence saying only running runs appear would deny
    // a terminal row that can be on screen at the same time.
    const copy = resolveWorkflowRunsCopy(en);

    expect(copy["page.conversation.workflowRunsVanishedBody"]).not.toMatch(/running runs only/i);
    expect(copy["page.conversation.workflowRunsVanishedBody"]).not.toMatch(
      /cannot say which happened/i,
    );
  });
});

describe("the close control's name", () => {
  it("names the row the press closes, not just the verb", () => {
    // Several rows can be on screen at once. A name of "Dismiss" alone would give
    // a screen-reader user several identically named buttons and no way to tell
    // which run each closes.
    expect(workflowRunsDismissSentence(en, "audit wf-1")).toBe("Dismiss audit wf-1");
    expect(workflowRunsDismissSentence(zh, "audit wf-1")).toContain("audit wf-1");
    expect(workflowRunsDismissSentence(zh, "audit wf-1")).not.toBe(
      workflowRunsDismissSentence(en, "audit wf-1"),
    );
  });

  it("leaves no placeholder unsubstituted in either catalogue", () => {
    for (const t of [en, zh]) {
      expect(workflowRunsDismissSentence(t, "audit wf-1")).not.toContain("{");
    }
  });
});

describe("the retention sentence", () => {
  it("states the window the reading carried, in minutes", () => {
    expect(workflowRunsRetentionSentence(en, 300_000)).toBe(
      "Finished runs are kept for 5 minutes after they finish, and are then dropped.",
    );
    // Not the shipped five-minute constant: the value is the reading's.
    expect(workflowRunsRetentionSentence(en, 600_000)).toContain("10 minutes");
    expect(workflowRunsRetentionSentence(en, 60_000)).toContain("1 minute ");
  });

  it("states a window that is not whole minutes in seconds", () => {
    expect(workflowRunsRetentionSentence(en, 90_000)).toBe(
      "Finished runs are kept for 90 seconds after they finish, and are then dropped.",
    );
    expect(workflowRunsRetentionSentence(en, 1_500)).toContain("2 seconds");
  });

  it("says nothing when the reading carried no usable window", () => {
    for (const value of [null, undefined, Number.NaN, -1]) {
      expect(workflowRunsRetentionSentence(en, value)).toBeNull();
    }
  });
});

describe("the empty sentence", () => {
  it("names the window it was told", () => {
    const sentence = workflowRunsEmptySentence(en, resolveWorkflowRunsCopy(en), 300_000);

    expect(sentence).toContain("The engine lists no runs for this conversation.");
    expect(sentence).toContain("5 minutes");
  });

  it("states the engine's silence without inventing a window", () => {
    const sentence = workflowRunsEmptySentence(en, resolveWorkflowRunsCopy(en), null);

    expect(sentence).toBe("The engine lists no runs for this conversation.");
    expect(sentence).not.toMatch(/minute|second/);
  });

  it("keeps a host's replacement of the plain sentence", () => {
    const copy = resolveWorkflowRunsCopy(en, {
      "page.conversation.workflowRunsEmpty": "No runs here.",
    });

    expect(workflowRunsEmptySentence(en, copy, null)).toBe("No runs here.");
  });

  it("never claims a run finished", () => {
    // The empty window cannot tell a finished run from one that never ran here.
    // The retention sentence speaks about finished runs in general; the empty
    // half may not attribute an ending to this conversation's run.
    const sentence = workflowRunsEmptySentence(en, resolveWorkflowRunsCopy(en), 300_000);

    expect(sentence.startsWith("The engine lists no runs for this conversation.")).toBe(true);
    expect(sentence).not.toMatch(/(this|the|a) run (has )?(finished|completed|failed)/i);
  });
});
