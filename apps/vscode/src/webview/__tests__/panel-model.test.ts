/**
 * The panel's model transport, over the webview's own message channel.
 *
 * The page cannot call the extension host, so these cases pin the rules that
 * make the two-message conversation safe: an answer settles exactly the ask it
 * names, a mirror's write state is drawn for its own binding only, and a second
 * press while a write is running is answered without a second command.
 */

import { describe, expect, it } from "vitest";

import { createPanelModel } from "../panel-model.js";
import {
  MODEL_REQUEST_KIND,
  MODEL_RESET_KIND,
  MODEL_RESULT_KIND,
  MODEL_WRITING_KIND,
} from "../../shared/model-messages.js";

const AGENT = "agent-a";
const CONVERSATION = "conv-1";

/** One panel transport plus the messages it posted and the state it published. */
function panel(replyBudgetMs?: number): {
  readonly model: ReturnType<typeof createPanelModel>;
  readonly posted: Record<string, unknown>[];
  readonly changes: () => number;
} {
  const posted: Record<string, unknown>[] = [];
  const model = createPanelModel({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    agentId: AGENT,
    conversationId: CONVERSATION,
    ...(replyBudgetMs === undefined ? {} : { replyBudgetMs }),
  });
  let changes = 0;

  model.transport.subscribe(() => {
    changes += 1;
  });

  return {
    model,
    posted,
    changes: () => changes,
  };
}

/** The one request of one action this page posted. */
function postedRequest(
  posted: readonly Record<string, unknown>[],
  action: string,
): Record<string, unknown> {
  const found = posted.find((message) => message["action"] === action);

  if (found === undefined) throw new Error(`the page posted no ${action} request`);

  return found;
}

/** Let a promise's continuations run. */
async function flush(): Promise<void> {
  for (let round = 0; round < 4; round += 1) await Promise.resolve();
}

describe("the panel's model transport", () => {
  it("settles a reading with the answer that names its ask", async () => {
    const { model, posted } = panel();
    const reading = model.transport.read();
    const ask = postedRequest(posted, "read");

    expect(ask).toMatchObject({ kind: MODEL_REQUEST_KIND, action: "read" });
    expect(typeof ask["requestId"]).toBe("string");

    model.receive({
      kind: MODEL_RESULT_KIND,
      requestId: ask["requestId"],
      result: { ok: true, value: { handle: "provider/model", effort: "high", scope: "agent" } },
    });

    await expect(reading).resolves.toEqual({
      ok: true,
      value: { handle: "provider/model", effort: "high", scope: "agent" },
    });
  });

  it("settles a catalogue with its own answer", async () => {
    const { model, posted } = panel();
    const catalogue = model.transport.list();
    const ask = postedRequest(posted, "list");

    model.receive({
      kind: MODEL_RESULT_KIND,
      requestId: ask["requestId"],
      result: {
        ok: true,
        value: [
          {
            id: "row-1",
            handle: "h",
            label: "L",
            effort: null,
            effortOverrides: [],
            isDefault: true,
          },
        ],
      },
    });

    await expect(catalogue).resolves.toMatchObject({ ok: true });
  });

  it("drops an answer that names no ask this document made", async () => {
    const { model, posted } = panel();
    const reading = model.transport.read();
    let settled = false;

    void reading.then(() => {
      settled = true;
    });
    model.receive({
      kind: MODEL_RESULT_KIND,
      requestId: "somebody-else",
      result: { ok: true, value: { handle: "x", effort: null, scope: "conversation" } },
    });
    await flush();

    expect(settled).toBe(false);
    expect(postedRequest(posted, "read")).toBeDefined();
  });

  it("refuses a second write before sending it, and publishes its own writing state", async () => {
    const { model, posted, changes } = panel();
    const first = model.transport.write({ model_id: "row-1", model_handle: "provider/model" });

    expect(model.transport.isWriting()).toBe(true);
    await expect(
      model.transport.write({ model_id: "row-1", model_handle: "provider/model" }),
    ).resolves.toEqual({
      ok: false,
      reason: "This conversation is saving its model settings.",
    });

    const asks = posted.filter((message) => message["action"] === "write");

    expect(asks).toHaveLength(1);

    model.receive({
      kind: MODEL_RESULT_KIND,
      requestId: asks[0]?.["requestId"],
      result: {
        ok: true,
        value: { handle: "provider/model", effort: null, scope: "conversation" },
      },
    });
    await first;

    expect(model.transport.isWriting()).toBe(false);
    // One notification when the write began, one when its answer landed.
    expect(changes()).toBe(2);
  });

  it("draws a mirror's writing state only for the binding it shows", () => {
    const { model } = panel();

    model.receive({
      kind: MODEL_WRITING_KIND,
      agentId: "agent-b",
      conversationId: CONVERSATION,
      writing: true,
    });

    expect(model.transport.isWriting()).toBe(false);

    model.receive({
      kind: MODEL_WRITING_KIND,
      agentId: AGENT,
      conversationId: CONVERSATION,
      writing: true,
    });

    expect(model.transport.isWriting()).toBe(true);
  });

  it("ignores a result that is not one, and answers nothing after disposal", async () => {
    const { model } = panel();
    const reading = model.transport.read();
    let settled = false;

    void reading.then(() => {
      settled = true;
    });
    model.receive({ kind: MODEL_RESULT_KIND, requestId: "x", result: { ok: "yes" } });
    model.receive({ kind: MODEL_RESULT_KIND });
    await flush();

    expect(settled).toBe(false);

    model.dispose();

    await expect(model.transport.read()).resolves.toEqual({
      ok: false,
      reason: "this panel is no longer showing a conversation",
    });
  });
});

describe("a model request that never hears back", () => {
  it("gives the control back when the reply budget runs out, and a later reply is ignored", async () => {
    const { model, posted } = panel(5);
    const first = model.transport.read();
    const firstAsk = postedRequest(posted, "read");

    await expect(first).resolves.toEqual({
      ok: false,
      reason: "The panel did not hear back about the model.",
    });

    // A retry is a new ask. The abandoned reply names the old one and must not
    // settle it, even though both ask about the same conversation.
    const retry = model.transport.read();
    const retryAsk = postedRequest(
      posted.filter((message) => message["requestId"] !== firstAsk["requestId"]),
      "read",
    );

    model.receive({
      kind: MODEL_RESULT_KIND,
      requestId: firstAsk["requestId"],
      result: { ok: true, value: { handle: "stale/model", effort: null, scope: "conversation" } },
    });

    let retrySettled = false;

    void retry.then(() => {
      retrySettled = true;
    });
    await flush();

    expect(retrySettled).toBe(false);

    model.receive({
      kind: MODEL_RESULT_KIND,
      requestId: retryAsk["requestId"],
      result: { ok: true, value: { handle: "fresh/model", effort: null, scope: "conversation" } },
    });

    await expect(retry).resolves.toMatchObject({ ok: true, value: { handle: "fresh/model" } });
  });

  it("releases the pending read and the write lock when the connection is replaced", async () => {
    const { model, posted } = panel();
    const reading = model.transport.read();
    const write = model.transport.write({ model_id: "row-1", model_handle: "provider/model" });

    expect(model.transport.isWriting()).toBe(true);

    model.receive({
      kind: MODEL_RESET_KIND,
      agentId: AGENT,
      conversationId: CONVERSATION,
    });

    await expect(reading).resolves.toEqual({
      ok: false,
      reason: "The engine connection changed; the model control was reset.",
    });
    await expect(write).resolves.toEqual({
      ok: false,
      reason: "The engine connection changed; the model control was reset.",
    });
    expect(model.transport.isWriting()).toBe(false);

    // The next press is sent, not refused by a lock nothing owns.
    const retry = model.transport.write({ model_id: "row-1", model_handle: "provider/model" });
    const retryAsk = posted
      .filter((message) => message["action"] === "write" && message["requestId"] !== undefined)
      .at(-1);

    model.receive({
      kind: MODEL_RESULT_KIND,
      requestId: retryAsk?.["requestId"],
      result: {
        ok: true,
        value: { handle: "provider/model", effort: null, scope: "conversation" },
      },
    });

    await expect(retry).resolves.toMatchObject({ ok: true });
  });

  it("settles an in-flight ask when the panel is disposed", async () => {
    const { model } = panel();
    const reading = model.transport.read();

    model.dispose();

    await expect(reading).resolves.toEqual({
      ok: false,
      reason: "this panel is no longer showing a conversation",
    });
  });
});
