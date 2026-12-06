/**
 * The copy sheet the workflow-run strip draws, and the name of its one control.
 *
 * Two facts this file exists to keep true:
 *
 * - **every key resolves.** The section addresses each label through the key
 *   list, so a key the catalogue dropped would render as an error at runtime and
 *   a key resolved to its own name would read like an id. The English and Chinese
 *   catalogues are both asked, which is also how a translator's edit is proven to
 *   reach the strip.
 * - **the close control names its row.** Several rows can be on screen at once, so
 *   a name of "Dismiss" alone would give a screen-reader user several identically
 *   named buttons with no way to tell which run each closes.
 */

import { describe, expect, it } from "vitest";

import { createTranslator } from "../../i18n/index.js";

import {
  resolveWorkflowRunsCopy,
  WORKFLOW_RUNS_COPY_KEYS,
  workflowRunsDismissSentence,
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

  it("carries no sentence about an empty list", () => {
    // An empty run list draws nothing at all, so there is no sheet key for it: a
    // key left behind would be a sentence with no caller, waiting for someone to
    // draw the line this strip stopped drawing.
    const copy = resolveWorkflowRunsCopy(en);

    for (const key of Object.keys(copy)) {
      expect(key).not.toMatch(/empty|retention/i);
    }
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
