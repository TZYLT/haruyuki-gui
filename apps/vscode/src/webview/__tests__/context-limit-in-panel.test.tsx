/** @vitest-environment jsdom */
/**
 * `/context-limit` in the panel's real composer.
 *
 * The command is a chain: the line the reader types, the shared policy that reads
 * the words and checks the floor, the transport the extension host injected, and
 * the receipt the page draws. This case drives the whole chain through the panel's
 * real entry, so what it proves is that the composer reaches the host at all --
 * the difference this change removes was that VS Code injected no write, and the
 * form fell into its "not wired" sentence.
 *
 * The two answers are the two ends of the contract: the applied answer draws the
 * existing "window set" copy and spends the reader's line, and an engine refusal
 * draws the engine's own sentence and leaves the line where they typed it.
 */

import { waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import {
  CONTEXT_LIMIT_REQUEST_KIND,
  CONTEXT_LIMIT_RESULT_KIND,
} from "../../shared/context-limit-messages.js";

import { mountPanel, StubResizeObserver } from "./support/panel-document.js";

beforeAll(() => {
  Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);
});

describe("the panel's composer /context-limit", () => {
  it("asks the host for the judged window and draws the receipt it deserves", async () => {
    const panel = await mountPanel();

    await panel.open("agent-alpha", "conv-alpha");

    panel.type("/context-limit 200k");
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_LIMIT_REQUEST_KIND).length === 0) {
        throw new Error("the composer posted no window request");
      }
    });

    const ask = panel.sent(CONTEXT_LIMIT_REQUEST_KIND)[0];

    // The policy ran in the page: the host receives the judged number, not a
    // string, and the pair it acts on is the host's own binding, so no agent id
    // may travel from here.
    expect(ask?.["conversationId"]).toBe("conv-alpha");
    expect(ask?.["tokens"]).toBe(200_000);
    expect(ask?.["reset"]).toBe(false);
    expect(ask?.["override"]).toBe(false);
    expect(ask?.["agentId"]).toBeUndefined();

    // The line stays while the write is out: a refusal must leave something the
    // reader can correct.
    expect(panel.input().value).toBe("/context-limit 200k");

    panel.deliver({
      kind: CONTEXT_LIMIT_RESULT_KIND,
      requestId: ask?.["requestId"],
      outcome: { kind: "applied" },
    });

    await waitFor(() => {
      expect(panel.receipt()).toBe(
        panel.t("page.composer.slashContextLimitApplied", { limit: 200_000 }),
      );
    });

    // A confirmed write spends the line it was typed into.
    await waitFor(() => {
      expect(panel.input().value).toBe("");
    });

    // A second request, refused by the engine: the existing receipt copy quotes
    // the engine's own sentence, and the reader's line is kept so they can fix it.
    panel.type("/context-limit 400k");
    panel.submit();

    await waitFor(() => {
      if (panel.sent(CONTEXT_LIMIT_REQUEST_KIND).length < 2) {
        throw new Error("the composer posted no second window request");
      }
    });

    const second = panel.sent(CONTEXT_LIMIT_REQUEST_KIND)[1];

    panel.deliver({
      kind: CONTEXT_LIMIT_RESULT_KIND,
      requestId: second?.["requestId"],
      outcome: { kind: "refused", reason: "the engine refused this window" },
    });

    await waitFor(() => {
      expect(panel.receipt()).toBe("the engine refused this window");
    });

    expect(panel.input().value).toBe("/context-limit 400k");
  });
});
