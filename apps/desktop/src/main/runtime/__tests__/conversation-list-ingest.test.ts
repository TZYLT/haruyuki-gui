/**
 * The conversation listing's second job: filing what it fetched.
 *
 * The context page reads a conversation entity out of the session snapshot, and a
 * conversation only enters that snapshot through this listing. The handler
 * therefore hands the engine's own rows to the store before it answers -- and
 * still answers with the page it built, because the renderer's contract is not
 * this module's to change.
 *
 * `hasMore` is asserted from both sides of the boundary: a short page is the end
 * of the list, and only the page's own cursor says otherwise. Nothing here may
 * invent one.
 */

import type { IpcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionStore } from "@haruyuki/protocol";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import { rememberShellConversation } from "../conversation.js";
import { installConversationListStore, registerConversationListIpc } from "../page-channels.js";

/** One raw engine row, as the reply carries it. */
function row(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, agent_id: "agent-a", title: id, last_message_at: "2024-01-01T00:00", ...extra };
}

/** The handler the registration installed, plus what the store recorded. */
function harness(reply: unknown): {
  handle: (after: unknown) => Promise<unknown>;
  ingest: ReturnType<typeof vi.fn>;
  invoke: ReturnType<typeof vi.fn>;
} {
  const handlers = new Map<string, (event: unknown, after: unknown) => Promise<unknown>>();
  const ipc = {
    handle(channel: string, handler: (event: unknown, after: unknown) => Promise<unknown>): void {
      handlers.set(channel, handler);
    },
  } as unknown as IpcMain;

  const ingest = vi.fn();
  installConversationListStore({ ingestConversations: ingest } as unknown as SessionStore);

  const invoke = vi.fn(async () => reply);

  registerConversationListIpc(ipc, invoke as never);

  const handler = handlers.get(BRIDGE_CHANNEL_NAMES.conversationList);

  if (handler === undefined) throw new Error("the listing channel was not registered");

  return { handle: (after) => handler({}, after), ingest, invoke };
}

beforeEach(() => {
  rememberShellConversation({ agentId: "agent-a", conversationId: "default" });
});

describe("the conversation listing's store half", () => {
  it("files the engine's own rows and answers with the projected page unchanged", async () => {
    const listing = [row("conv-1"), row("conv-2"), row("default", { title: "direct" })];

    const { handle, ingest } = harness({
      ok: true,
      completion: "answered",
      data: { conversations: listing },
    });

    const page = (await handle(null)) as {
      ok: boolean;
      rows: readonly { conversationId: string }[];
      next: string | null;
    };

    // The renderer still receives the page it always did: the agent-direct row
    // first, then the listed ones, with the conversation it names skipped.
    expect(page.ok).toBe(true);
    expect(page.rows.map((entry) => entry.conversationId)).toEqual(["default", "conv-1", "conv-2"]);
    expect(page.next).toBeNull();

    // The store got the raw rows, not the projection: they keep the ids and the
    // window field a conversation entity is keyed by.
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest.mock.calls[0]?.[0]).toEqual(listing);
    expect(ingest.mock.calls[0]?.[1]).toEqual({ hasMore: false });
  });

  it("reports more behind a full page, using the page's own cursor", async () => {
    const listing = Array.from({ length: 50 }, (_, index) => row(`conv-${String(index)}`));

    const { handle, ingest } = harness({
      ok: true,
      completion: "answered",
      data: { conversations: listing },
    });

    const page = (await handle(null)) as { next: string | null };

    expect(page.next).not.toBeNull();
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest.mock.calls[0]?.[1]).toEqual({ hasMore: true });
  });

  it("uses the requested agent and only lists conversations confirmed by the engine", async () => {
    const listing = [row("conv-b", { agent_id: "agent-b" })];
    const { handle, ingest, invoke } = harness({
      ok: true,
      completion: "answered",
      data: { conversations: listing },
    });

    await expect(handle({ agentId: "agent-b", after: null })).resolves.toEqual({
      ok: true,
      rows: [
        {
          activityAt: "2024-01-01T00:00",
          agentId: "agent-b",
          conversationId: "conv-b",
          title: "conv-b",
        },
      ],
      next: null,
    });
    expect(invoke).toHaveBeenCalledWith({
      capability: "conversation.list",
      body: { query: { agent_id: "agent-b", include_hidden: false, limit: 51, order: "desc" } },
    });
    expect(ingest).toHaveBeenCalledWith(listing, { hasMore: false });
  });

  it("keeps a mismatched engine reply out of the scoped view and session store", async () => {
    const { handle, ingest } = harness({
      ok: true,
      completion: "answered",
      data: { conversations: [row("conv-a")] },
    });

    await expect(handle({ agentId: "agent-b", after: null })).resolves.toMatchObject({ ok: false });
    expect(ingest).not.toHaveBeenCalled();
  });

  it("files nothing when the listing was refused", async () => {
    const { handle, ingest } = harness({ ok: false, code: "REJECTED", detail: "no" });

    const page = await handle(null);

    expect(page).toMatchObject({ ok: false });
    expect(ingest).not.toHaveBeenCalled();
  });

  it("files nothing when the engine never answered", async () => {
    const { handle, ingest } = harness({ ok: true, completion: "accepted" });

    await handle(null);

    expect(ingest).not.toHaveBeenCalled();
  });
});
