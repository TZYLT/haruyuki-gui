/**
 * The renderer's memory transport.
 *
 * The facts pinned here are the six payloads the route decodes (operation
 * included, the pane's claim added, snake-case members spelled as the route reads
 * them); the confirmation rule that a write or a delete with no explicit `true`
 * sends nothing at all; the route's reading or receipt passed back unchanged and
 * only for the operation that was asked; the route's classified refusals passed
 * back with the engine's own sentence; and the two failures that exist only on
 * this side of the bridge. The bridge is a fake, so no Electron and no preload are
 * involved, and the channel, operation vocabulary, failure table and confirmation
 * sentence are compared with the main-process route's own declarations.
 */

import { describe, expect, it, vi } from "vitest";

import {
  MEMORY_FAILURE_CODES,
  MEMORY_IPC_CHANNEL,
  MEMORY_OPERATIONS,
} from "../../main/runtime/memory-ipc.js";
import { NOT_CONFIRMED_TEXT } from "../../main/runtime/memory-ipc-writes.js";
import {
  createMemoryTransport,
  MEMORY_LIFECYCLE_TRANSPORT_OPERATIONS,
  MEMORY_TRANSPORT_CHANNEL,
  MEMORY_TRANSPORT_FAILURE_CODES,
  MEMORY_TRANSPORT_OPERATIONS,
  type MemoryPaneClaim,
  type MemoryTransportReply,
} from "../memory-transport.js";

/** What the fake bridge resolves; the transport validates it like any answer. */
type ReplyFixture = unknown;

/** The pane claim the host built the transport with. */
const CLAIM: MemoryPaneClaim = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
};

/** One list reading, as the main process forwards it. */
const LIST_READING = {
  entries: [],
  total: 0,
  memfsEnabled: true,
  truncated: false,
  empty: true,
};

/** One file reading, as the main process forwards it. */
const FILE_READING = { path: "notes/a.md", encoding: "utf8", content: "hello" };

/** One history reading, as the main process forwards it. */
const HISTORY_READING = { filePath: "notes/a.md", commits: [], truncated: false, empty: true };

/** One ref reading, as the main process forwards it. */
const REF_READING = { filePath: "notes/a.md", ref: "HEAD~1", content: "hello" };

/** One write receipt, as the main process forwards it. */
const WRITE_RECEIPT = { path: "notes/a.md", committed: true, commitSha: "sha-1" };

/** One delete receipt, as the main process forwards it. */
const DELETE_RECEIPT = { path: "notes/a.md", found: true, committed: true, commitSha: "sha-1" };

/** @param reply the answer the fake bridge resolves @returns the fake + the transport */
function harnessOf(
  reply: ReplyFixture | Error = { ok: true, operation: "list", reading: LIST_READING },
) {
  const invoke = vi.fn(async (_channel: string, _payload?: unknown) => {
    if (reply instanceof Error) throw reply;

    return reply;
  });

  return { invoke, transport: createMemoryTransport({ bridge: { invoke }, claim: CLAIM }) };
}

/** The refusals the route can answer; each must survive the transport untouched. */
const REFUSALS = [
  {
    code: "refused",
    detail: "the engine refused the memory operation",
    engineText: "the path is not permitted",
  },
  { code: "timeout", detail: "the engine did not answer in time", engineText: null },
  { code: "disconnected", detail: "there is no live link", engineText: null },
  { code: "stale", detail: "the agent changed while the operation was running", engineText: null },
  { code: "not-found", detail: "the memory file does not exist", engineText: "no such file" },
] as const;

describe("createMemoryTransport", () => {
  it("pins its channel, operation vocabulary and failure table to the main route", () => {
    expect(MEMORY_TRANSPORT_CHANNEL).toBe(MEMORY_IPC_CHANNEL);
    // The transport states the two halves separately; the route answers their
    // union. Comparing the union keeps this a full pin: a verb added to either
    // half without the other side is a failure here, not a silent gap.
    expect([...MEMORY_TRANSPORT_OPERATIONS, ...MEMORY_LIFECYCLE_TRANSPORT_OPERATIONS]).toEqual(
      MEMORY_OPERATIONS,
    );
    expect(MEMORY_TRANSPORT_FAILURE_CODES).toEqual(MEMORY_FAILURE_CODES);
  });

  it("invokes the channel once with the list payload and the pane claim", async () => {
    const { invoke, transport } = harnessOf();

    await transport.list();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(MEMORY_TRANSPORT_CHANNEL, {
      operation: "list",
      claim: CLAIM,
    });
  });

  it("adds a stated reference flag and omits an absent one", async () => {
    const { invoke, transport } = harnessOf();

    await transport.list({ include_references: true });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "list",
      include_references: true,
      claim: CLAIM,
    });

    const second = harnessOf();

    await second.transport.list();

    expect(second.invoke.mock.calls[0]?.[1]).not.toHaveProperty("include_references");
  });

  it("invokes the read payload with its path and encoding", async () => {
    const { invoke, transport } = harnessOf({ ok: true, operation: "read", reading: FILE_READING });

    await transport.read({ path: "notes/a.md", encoding: "base64" });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "read",
      path: "notes/a.md",
      encoding: "base64",
      claim: CLAIM,
    });
  });

  it("invokes the history payload with its optional members", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "history",
      reading: HISTORY_READING,
    });

    await transport.history({ file_path: "notes/a.md", limit: 5 });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "history",
      file_path: "notes/a.md",
      limit: 5,
      claim: CLAIM,
    });
  });

  it("invokes the ref payload with its path and revision", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "file-at-ref",
      reading: REF_READING,
    });

    await transport.fileAtRef({ path: "notes/a.md", ref: "HEAD~1" });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "file-at-ref",
      path: "notes/a.md",
      ref: "HEAD~1",
      claim: CLAIM,
    });
  });

  it("sends a confirmed write with its optional members", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "write",
      reading: WRITE_RECEIPT,
    });

    await transport.write({
      path: "notes/a.md",
      content: "hello",
      encoding: "utf8",
      commit_message: "update a note",
      confirm: true,
    });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "write",
      path: "notes/a.md",
      content: "hello",
      encoding: "utf8",
      commit_message: "update a note",
      claim: CLAIM,
      confirm: true,
    });
  });

  it("sends a confirmed delete with its commit message", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "delete",
      reading: DELETE_RECEIPT,
    });

    await transport.delete({
      path: "notes/a.md",
      commit_message: "remove a note",
      confirm: true,
    });

    expect(invoke.mock.calls[0]?.[1]).toEqual({
      operation: "delete",
      path: "notes/a.md",
      commit_message: "remove a note",
      claim: CLAIM,
      confirm: true,
    });
  });

  it("sends nothing for a write that did not carry the explicit confirmation", async () => {
    const { invoke, transport } = harnessOf();

    const reply = await transport.write({ path: "notes/a.md", content: "hello" });

    expect(invoke).not.toHaveBeenCalled();
    expect(reply.ok ? null : reply.code).toBe("not-confirmed");
    expect(reply.ok ? null : reply.detail).toBe(NOT_CONFIRMED_TEXT);
  });

  it("sends nothing for a write whose confirmation is false", async () => {
    const { invoke, transport } = harnessOf();

    const reply = await transport.write({
      path: "notes/a.md",
      content: "hello",
      confirm: false,
    });

    expect(invoke).not.toHaveBeenCalled();
    expect(reply.ok ? null : reply.code).toBe("not-confirmed");
  });

  it("sends nothing for a delete that did not carry the explicit confirmation", async () => {
    const { invoke, transport } = harnessOf();

    const reply = await transport.delete({ path: "notes/a.md" });

    expect(invoke).not.toHaveBeenCalled();
    expect(reply.ok ? null : reply.code).toBe("not-confirmed");
    expect(reply.ok ? null : reply.detail).toBe(NOT_CONFIRMED_TEXT);
  });

  it("passes each operation's reading back unchanged", async () => {
    const list = harnessOf();

    expect(await list.transport.list()).toEqual({
      ok: true,
      operation: "list",
      reading: LIST_READING,
    });

    const read = harnessOf({ ok: true, operation: "read", reading: FILE_READING });

    expect(await read.transport.read({ path: "notes/a.md" })).toEqual({
      ok: true,
      operation: "read",
      reading: FILE_READING,
    });

    const history = harnessOf({ ok: true, operation: "history", reading: HISTORY_READING });

    expect(await history.transport.history()).toEqual({
      ok: true,
      operation: "history",
      reading: HISTORY_READING,
    });

    const ref = harnessOf({ ok: true, operation: "file-at-ref", reading: REF_READING });

    expect(await ref.transport.fileAtRef({ path: "notes/a.md", ref: "HEAD~1" })).toEqual({
      ok: true,
      operation: "file-at-ref",
      reading: REF_READING,
    });

    const write = harnessOf({ ok: true, operation: "write", reading: WRITE_RECEIPT });

    expect(
      await write.transport.write({ path: "notes/a.md", content: "hello", confirm: true }),
    ).toEqual({ ok: true, operation: "write", reading: WRITE_RECEIPT });

    const removed = harnessOf({ ok: true, operation: "delete", reading: DELETE_RECEIPT });

    expect(await removed.transport.delete({ path: "notes/a.md", confirm: true })).toEqual({
      ok: true,
      operation: "delete",
      reading: DELETE_RECEIPT,
    });
  });

  it("classifies a reading for another operation as unreadable-answer", async () => {
    const { transport } = harnessOf({ ok: true, operation: "read", reading: FILE_READING });

    const reply: MemoryTransportReply<"list"> = await transport.list();

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it("classifies an answer without its reading as unreadable-answer", async () => {
    const { transport } = harnessOf({ ok: true, operation: "list" });

    const reply = await transport.list();

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it.each(REFUSALS)("passes the $code refusal through with its engine text", async (refusal) => {
    const { transport } = harnessOf({ ok: false, ...refusal });

    const reply = await transport.list();

    expect(reply).toEqual({ ok: false, ...refusal });
  });

  it("passes a confirmed write's refusal through with its engine text", async () => {
    const { transport } = harnessOf({
      ok: false,
      code: "refused",
      detail: "the engine refused the memory operation",
      engineText: "the path is not permitted",
    });

    const reply = await transport.write({ path: "notes/a.md", content: "hello", confirm: true });

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the memory operation",
      engineText: "the path is not permitted",
    });
  });

  it("classifies a rejected bridge call as transport-failed", async () => {
    const { transport } = harnessOf(new Error("BRIDGE_CHANNEL_DENIED"));

    const reply = await transport.read({ path: "notes/a.md" });

    expect(reply.ok ? null : reply.code).toBe("transport-failed");
    expect(reply.ok ? null : reply.engineText).toBeNull();
  });

  it("classifies a missing preload bridge as transport-failed", async () => {
    const transport = createMemoryTransport({ bridge: null, claim: CLAIM });

    const reply = await transport.history();

    expect(reply.ok ? null : reply.code).toBe("transport-failed");
  });

  it("classifies a failure code the route never answers as unreadable-answer", async () => {
    const { transport } = harnessOf({
      ok: false,
      code: "SOMETHING_ELSE",
      detail: "x",
      engineText: null,
    });

    const reply = await transport.list();

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it("invokes commit-diff payload with sha and claim", async () => {
    const { invoke, transport } = harnessOf({
      ok: true,
      operation: "commit-diff",
      reading: { sha: "abc1234", diff: "+line\n-old" },
    });

    const reply = await transport.commitDiff?.({ sha: "abc1234" });

    expect(invoke).toHaveBeenCalledWith(MEMORY_TRANSPORT_CHANNEL, {
      operation: "commit-diff",
      sha: "abc1234",
      claim: CLAIM,
    });
    expect(reply).toEqual({
      ok: true,
      operation: "commit-diff",
      reading: { sha: "abc1234", diff: "+line\n-old" },
    });
  });
});
