/**
 * The memory data plane.
 *
 * The cases pin what the module exists for:
 *
 * - **a refusal is not an empty answer** - the engine's `success: false` reply
 *   carries empty payload members, and every action reports the refusal rather
 *   than an empty reading;
 * - **specific refusals stay distinct** - a missing file, a path outside the
 *   root, a permission denial and a non-text file each get their own code;
 * - **truncation is marked** - a list chunk that is not the last, an entry cap,
 *   a `total` larger than the delivered entries, and a history at its limit all
 *   say so;
 * - **an illegal write sends nothing** - absolute paths, escaping paths and
 *   invalid base64 are refused before the sender is called, and a spy proves it;
 * - **the request is built to the wire** - each body carries exactly the members
 *   the protocol declares, with the path normalised to `/` separators.
 */

import { describe, expect, it, vi } from "vitest";

import { wireIdOf } from "./capability-names.js";

import type { EngineClientErrorCode } from "./errors.js";
import {
  MEMORY_DEFAULT_HISTORY_LIMIT,
  MEMORY_MAX_HISTORY_LIMIT,
  MEMORY_MAX_LIST_ENTRIES,
  buildMemoryCommitDiffBody,
  buildMemoryDeleteFileBody,
  buildMemoryFileAtRefBody,
  buildMemoryHistoryBody,
  buildMemoryListBody,
  buildMemoryReadFileBody,
  buildMemoryWriteFileBody,
  classifyMemoryRefusal,
  createMemoryActions,
  decodeMemoryCommitDiff,
  decodeMemoryFile,
  decodeMemoryFileAtRef,
  decodeMemoryHistory,
  decodeMemoryListChunk,
  readMemoryPath,
} from "./memory.js";
import type { MemoryActions, MemoryListStream, MemoryPorts } from "./memory.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

const AGENT = "agent-a";
const PATH = "notes/today.md";

/** One successful command result carrying `data`. */
function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One failed command result with the engine client's own error shape. */
function failed(code: EngineClientErrorCode, engineText?: string): CommandResult {
  return engineText === undefined
    ? { ok: false, error: { code, detail: `detail for ${code}` } }
    : { ok: false, error: { code, detail: `detail for ${code}`, engineText } };
}

/** One success payload. */
function responseOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, ...overrides };
}

/** One refused payload. */
function refusalOf(error: string): Record<string, unknown> {
  return { success: false, error };
}

/** One list entry in the engine's shape. */
function entryOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    relative_path: PATH,
    is_system: false,
    description: "today",
    content: "# Today",
    size: 7,
    kind: "markdown",
    mime_type: "text/markdown",
    references: [],
    ...overrides,
  };
}

/** One list chunk. */
function listChunkOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return responseOf({
    entries: [],
    done: true,
    total: 0,
    memfs_enabled: true,
    memfs_initialized: true,
    ...overrides,
  });
}

/** One read-file payload. */
function fileOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return responseOf({
    agent_id: AGENT,
    path: PATH,
    content: "# Today",
    encoding: "utf8",
    ...overrides,
  });
}

type Send = (request: CommandRequest) => Promise<CommandResult>;
type SendSpy = ReturnType<typeof vi.fn<Send>>;

/** One actions object over a fixed reply, plus the sender spy. */
function harness(reply: CommandResult | ((request: CommandRequest) => CommandResult)): {
  actions: MemoryActions;
  send: SendSpy;
} {
  const send = vi.fn<Send>(async (request) =>
    typeof reply === "function" ? reply(request) : reply,
  );
  return { actions: createMemoryActions({ send }), send };
}

/** One actions object over a chunk stream, plus the sender and stream spies. */
function streamHarness(
  chunks: readonly unknown[],
  end?: CommandResult,
): { actions: MemoryActions; send: SendSpy; stream: ReturnType<typeof vi.fn<MemoryListStream>> } {
  const send = vi.fn<Send>(async () => answered(chunks[0]));
  const stream = vi.fn<MemoryListStream>(async (_request, receive) => {
    for (const chunk of chunks) receive(chunk);
    return end ?? answered(chunks[0]);
  });
  const ports: MemoryPorts = { send, streamList: stream };
  return { actions: createMemoryActions(ports), send, stream };
}

/** The one request a spy was handed. */
function requestOf(send: SendSpy): CommandRequest {
  const call = send.mock.calls[0];
  if (call === undefined) throw new Error("expected the transport to have been called");
  return call[0];
}

/** A value TypeScript accepts but the wire must refuse. */
function asValue<T>(value: unknown): T {
  return value as T;
}

/* ------------------------------------------------------------------------- */
/* Path normalisation                                                        */
/* ------------------------------------------------------------------------- */

describe("readMemoryPath", () => {
  it("normalises separators and drops dot segments", () => {
    expect(readMemoryPath("a\\b/./c.md")).toEqual({ ok: true, path: "a/b/c.md" });
    expect(readMemoryPath("notes//today.md")).toEqual({ ok: true, path: "notes/today.md" });
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    [".", "empty"],
    ["/etc/passwd", "absolute"],
    ["\\server\\share", "absolute"],
    ["C:\\memory\\a.md", "absolute"],
    ["../outside.md", "escaping"],
    ["a/../../b.md", "escaping"],
    ["a\u0000b", "invalid"],
    ["a:b", "absolute"],
  ] as const)("refuses %j as %s", (value, problem) => {
    expect(readMemoryPath(value)).toEqual({ ok: false, problem });
  });

  it("refuses a path longer than the wire bound", () => {
    expect(readMemoryPath("a".repeat(4097))).toEqual({ ok: false, problem: "too-long" });
  });
});

describe("classifyMemoryRefusal", () => {
  it.each([
    ["ENOENT: no such file or directory, open 'x'", "not-found"],
    ["fatal: path 'a.md' does not exist in 'HEAD'", "not-found"],
    ["fatal: bad object deadbeef", "not-found"],
    ["EACCES: permission denied, open 'x'", "permission-denied"],
    ["EPERM: operation not permitted", "permission-denied"],
    ["memfs is not enabled for this agent", "permission-denied"],
    [`${wireIdOf("memory.readFile")}: path must resolve inside the memory root`, "outside-root"],
    ["something else went wrong", "refused"],
  ] as const)("classifies %j as %s", (message, code) => {
    expect(classifyMemoryRefusal(message)).toBe(code);
  });
});

/* ------------------------------------------------------------------------- */
/* Request construction                                                      */
/* ------------------------------------------------------------------------- */

describe("buildMemoryListBody", () => {
  it("sends the agent and asks for references only when requested", () => {
    expect(buildMemoryListBody({ agentId: AGENT })).toEqual({
      ok: true,
      body: { agent_id: AGENT },
    });
    expect(buildMemoryListBody({ agentId: AGENT, includeReferences: true })).toEqual({
      ok: true,
      body: { agent_id: AGENT, include_references: true },
    });
  });

  it("refuses a blank agent and a non-boolean flag", () => {
    expect(buildMemoryListBody({ agentId: "" })).toMatchObject({ ok: false });
    expect(
      buildMemoryListBody(asValue({ agentId: AGENT, includeReferences: "yes" })),
    ).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
  });
});

describe("buildMemoryReadFileBody", () => {
  it("defaults to utf8 and forwards base64", () => {
    expect(buildMemoryReadFileBody({ agentId: AGENT, path: PATH })).toEqual({
      ok: true,
      body: { agent_id: AGENT, path: PATH, encoding: "utf8" },
    });
    expect(buildMemoryReadFileBody({ agentId: AGENT, path: PATH, encoding: "base64" })).toEqual({
      ok: true,
      body: { agent_id: AGENT, path: PATH, encoding: "base64" },
    });
  });

  it("refuses an absolute or escaping path as outside-root", () => {
    for (const path of ["/etc/passwd", "C:\\a.md", "../a.md"]) {
      expect(buildMemoryReadFileBody({ agentId: AGENT, path })).toMatchObject({
        ok: false,
        failure: { code: "outside-root" },
      });
    }
  });

  it("refuses an unknown encoding", () => {
    expect(
      buildMemoryReadFileBody(asValue({ agentId: AGENT, path: PATH, encoding: "utf16" })),
    ).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
  });
});

describe("buildMemoryWriteFileBody", () => {
  it("normalises the path and forwards a trimmed commit message", () => {
    expect(
      buildMemoryWriteFileBody({
        agentId: AGENT,
        path: "notes\\today.md",
        content: "hello",
        commitMessage: "  update notes  ",
      }),
    ).toEqual({
      ok: true,
      body: {
        agent_id: AGENT,
        path: PATH,
        content: "hello",
        encoding: "utf8",
        commit_message: "update notes",
      },
    });
  });

  it("omits an empty commit message", () => {
    const built = buildMemoryWriteFileBody({
      agentId: AGENT,
      path: PATH,
      content: "hello",
      commitMessage: "   ",
    });
    expect(built.ok && built.body).not.toHaveProperty("commit_message");
  });

  it("accepts padded base64 and refuses anything else", () => {
    expect(
      buildMemoryWriteFileBody({
        agentId: AGENT,
        path: "images/a.png",
        content: "aGVsbG8=",
        encoding: "base64",
      }),
    ).toMatchObject({ ok: true });
    for (const content of ["not base64!", "abc", "a==="]) {
      expect(
        buildMemoryWriteFileBody({
          agentId: AGENT,
          path: "images/a.png",
          content,
          encoding: "base64",
        }),
      ).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
    }
  });

  it("refuses a non-string body and an escaping path", () => {
    expect(
      buildMemoryWriteFileBody(asValue({ agentId: AGENT, path: PATH, content: 42 })),
    ).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
    expect(
      buildMemoryWriteFileBody({ agentId: AGENT, path: "../a.md", content: "x" }),
    ).toMatchObject({ ok: false, failure: { code: "outside-root" } });
  });
});

describe("buildMemoryDeleteFileBody", () => {
  it("normalises the path", () => {
    expect(buildMemoryDeleteFileBody({ agentId: AGENT, path: "notes\\today.md" })).toEqual({
      ok: true,
      body: { agent_id: AGENT, path: PATH },
    });
  });

  it("refuses an escaping path as outside-root", () => {
    expect(buildMemoryDeleteFileBody({ agentId: AGENT, path: "../a.md" })).toMatchObject({
      ok: false,
      failure: { code: "outside-root" },
    });
  });
});

describe("buildMemoryHistoryBody", () => {
  it("sends the default window and the narrowing path", () => {
    expect(buildMemoryHistoryBody({ agentId: AGENT })).toEqual({
      ok: true,
      body: { agent_id: AGENT, limit: MEMORY_DEFAULT_HISTORY_LIMIT },
    });
    expect(buildMemoryHistoryBody({ agentId: AGENT, filePath: PATH, limit: 10 })).toEqual({
      ok: true,
      body: { agent_id: AGENT, limit: 10, file_path: PATH },
    });
  });

  it("clamps the window into the accepted range", () => {
    expect(buildMemoryHistoryBody({ agentId: AGENT, limit: 0 })).toMatchObject({
      ok: true,
      body: { limit: 1 },
    });
    expect(buildMemoryHistoryBody({ agentId: AGENT, limit: 9_999 })).toMatchObject({
      ok: true,
      body: { limit: MEMORY_MAX_HISTORY_LIMIT },
    });
  });

  it("refuses a non-numeric window instead of clamping it", () => {
    expect(buildMemoryHistoryBody(asValue({ agentId: AGENT, limit: "10" }))).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
  });

  it("refuses an escaping file path", () => {
    expect(buildMemoryHistoryBody({ agentId: AGENT, filePath: "../a.md" })).toMatchObject({
      ok: false,
      failure: { code: "outside-root" },
    });
  });
});

describe("buildMemoryFileAtRefBody", () => {
  it("keeps a revision expression verbatim", () => {
    expect(buildMemoryFileAtRefBody({ agentId: AGENT, path: PATH, ref: "HEAD~2" })).toEqual({
      ok: true,
      body: { agent_id: AGENT, file_path: PATH, ref: "HEAD~2" },
    });
  });

  it.each(["-x", "a:b", "HEAD 2", ""])("refuses the ref %j", (ref) => {
    expect(buildMemoryFileAtRefBody({ agentId: AGENT, path: PATH, ref })).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
  });

  it("refuses an absolute file path as outside-root", () => {
    expect(buildMemoryFileAtRefBody({ agentId: AGENT, path: "/a.md", ref: "HEAD" })).toMatchObject({
      ok: false,
      failure: { code: "outside-root" },
    });
  });
});

describe("buildMemoryCommitDiffBody", () => {
  it("accepts a hex sha", () => {
    expect(buildMemoryCommitDiffBody({ agentId: AGENT, sha: "abc1234" })).toEqual({
      ok: true,
      body: { agent_id: AGENT, sha: "abc1234" },
    });
  });

  it.each(["", "xyz", "-abc123", "abc 123"])("refuses the sha %j", (sha) => {
    expect(buildMemoryCommitDiffBody({ agentId: AGENT, sha })).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Decoding                                                                  */
/* ------------------------------------------------------------------------- */

describe("decodeMemoryListChunk", () => {
  it("decodes entries and falls back to the mime type for the kind", () => {
    const decoded = decodeMemoryListChunk(
      listChunkOf({
        entries: [
          entryOf(),
          entryOf({ relative_path: "images/a.png", kind: undefined, mime_type: "image/png" }),
        ],
        total: 2,
      }),
    );
    expect(decoded).toMatchObject({
      kind: "value",
      value: {
        total: 2,
        done: true,
        memfsEnabled: true,
        entries: [
          { path: PATH, kind: "markdown", description: "today", references: [] },
          { path: "images/a.png", kind: "image", mimeType: "image/png" },
        ],
      },
    });
  });

  it("refuses an unreadable entry instead of dropping it", () => {
    expect(decodeMemoryListChunk(listChunkOf({ entries: [entryOf({ size: "7" })] }))).toEqual({
      kind: "unreadable",
      problem: "entry",
    });
  });

  it("reads a refusal as a refusal", () => {
    expect(decodeMemoryListChunk(refusalOf("ENOENT: no such file"))).toEqual({
      kind: "refused",
      message: "ENOENT: no such file",
    });
  });
});

describe("decodeMemoryFile", () => {
  it("decodes a successful read", () => {
    expect(decodeMemoryFile(fileOf())).toEqual({
      kind: "value",
      value: { path: PATH, encoding: "utf8", content: "# Today" },
    });
  });

  it("refuses a success whose content is null", () => {
    expect(decodeMemoryFile(fileOf({ content: null }))).toEqual({
      kind: "unreadable",
      problem: "payload",
    });
  });

  it("reads a refusal as a refusal", () => {
    expect(decodeMemoryFile(refusalOf("EACCES: permission denied"))).toEqual({
      kind: "refused",
      message: "EACCES: permission denied",
    });
  });
});

describe("decodeMemoryFileAtRef", () => {
  it("decodes a successful read", () => {
    expect(
      decodeMemoryFileAtRef(responseOf({ file_path: PATH, ref: "HEAD~1", content: "old" })),
    ).toEqual({ kind: "value", value: { filePath: PATH, ref: "HEAD~1", content: "old" } });
  });

  it("refuses a success whose content is null", () => {
    expect(
      decodeMemoryFileAtRef(responseOf({ file_path: PATH, ref: "HEAD", content: null })),
    ).toEqual({ kind: "unreadable", problem: "payload" });
  });
});

describe("decodeMemoryHistory", () => {
  it("decodes commits", () => {
    expect(
      decodeMemoryHistory(
        responseOf({
          file_path: PATH,
          commits: [
            {
              sha: "abc1234",
              message: "update",
              timestamp: "2026-12-01T10:00:00+08:00",
              author_name: "agent-a",
            },
          ],
        }),
      ),
    ).toEqual({
      kind: "value",
      value: {
        filePath: PATH,
        commits: [
          {
            sha: "abc1234",
            message: "update",
            timestamp: "2026-12-01T10:00:00+08:00",
            authorName: "agent-a",
          },
        ],
      },
    });
  });

  it("refuses a malformed commit", () => {
    expect(decodeMemoryHistory(responseOf({ file_path: PATH, commits: [{ sha: "" }] }))).toEqual({
      kind: "unreadable",
      problem: "payload",
    });
  });
});

describe("decodeMemoryCommitDiff", () => {
  it("decodes a patch", () => {
    expect(decodeMemoryCommitDiff(responseOf({ sha: "abc1234", diff: "diff --git a b" }))).toEqual({
      kind: "value",
      value: { sha: "abc1234", diff: "diff --git a b" },
    });
  });

  it("reads a refusal as a refusal", () => {
    expect(decodeMemoryCommitDiff(refusalOf("fatal: bad object abc1234"))).toEqual({
      kind: "refused",
      message: "fatal: bad object abc1234",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The list read                                                             */
/* ------------------------------------------------------------------------- */

describe("list", () => {
  it("assembles one full chunk", async () => {
    const { actions, send } = harness(answered(listChunkOf({ entries: [entryOf()], total: 1 })));
    const result = await actions.list({ agentId: AGENT });

    expect(result.ok && result.value).toMatchObject({
      total: 1,
      chunks: 1,
      truncated: false,
      empty: false,
      entries: [{ path: PATH }],
    });
    expect(requestOf(send)).toEqual({ capability: "memory.list", body: { agent_id: AGENT } });
  });

  it("keeps an empty success empty and reports the memory switch", async () => {
    const { actions } = harness(
      answered(listChunkOf({ entries: [], total: 0, memfs_enabled: false })),
    );
    const result = await actions.list({ agentId: AGENT });

    expect(result.ok && result.value).toMatchObject({
      entries: [],
      empty: true,
      truncated: false,
      memfsEnabled: false,
    });
  });

  it("does not read a refusal as an empty list", async () => {
    const { actions } = harness(
      answered(responseOf({ entries: [], done: true, total: 0, success: false, error: "ENOENT" })),
    );
    const result = await actions.list({ agentId: AGENT });

    expect(result).toEqual({ ok: false, failure: { code: "not-found", message: "ENOENT" } });
  });

  it("marks a first chunk that is not the last as truncated", async () => {
    const entries = Array.from({ length: 5 }, (_item, index) =>
      entryOf({ relative_path: `note-${index}.md` }),
    );
    const { actions } = harness(answered(listChunkOf({ entries, done: false, total: 12 })));
    const result = await actions.list({ agentId: AGENT });

    expect(result.ok && result.value).toMatchObject({ truncated: true, total: 12, chunks: 1 });
  });

  it("assembles every streamed chunk", async () => {
    const { actions } = streamHarness([
      listChunkOf({ entries: [entryOf()], done: false, total: 2 }),
      listChunkOf({
        entries: [entryOf({ relative_path: "notes/second.md" })],
        done: true,
        total: 2,
      }),
    ]);
    const result = await actions.list({ agentId: AGENT });

    expect(result.ok && result.value).toMatchObject({
      entries: [{ path: PATH }, { path: "notes/second.md" }],
      truncated: false,
      chunks: 2,
    });
  });

  it("stops at the entry cap and marks the read truncated", async () => {
    const entries = Array.from({ length: MEMORY_MAX_LIST_ENTRIES + 2 }, (_item, index) =>
      entryOf({ relative_path: `note-${index}.md` }),
    );
    const { actions } = harness(answered(listChunkOf({ entries, total: entries.length })));
    const result = await actions.list({ agentId: AGENT });

    expect(result.ok && result.value.entries).toHaveLength(MEMORY_MAX_LIST_ENTRIES);
    expect(result.ok && result.value.truncated).toBe(true);
  });

  it("marks a final chunk shorter than the engine's total as truncated", async () => {
    const { actions } = harness(
      answered(listChunkOf({ entries: [entryOf()], done: true, total: 9 })),
    );
    const result = await actions.list({ agentId: AGENT });

    expect(result.ok && result.value).toMatchObject({ truncated: true, total: 9 });
  });

  it("fails the whole read when a later chunk is refused", async () => {
    const { actions } = streamHarness([
      listChunkOf({ entries: [entryOf()], done: false, total: 2 }),
      refusalOf("EACCES: permission denied"),
    ]);
    const result = await actions.list({ agentId: AGENT });

    expect(result).toEqual({
      ok: false,
      failure: { code: "permission-denied", message: "EACCES: permission denied" },
    });
  });

  it("reports a throwing stream as a transport failure", async () => {
    const stream = vi.fn<MemoryListStream>(async () => {
      throw new Error("socket gone");
    });
    const actions = createMemoryActions({
      send: vi.fn<Send>(async () => answered(listChunkOf())),
      streamList: stream,
    });

    expect(await actions.list({ agentId: AGENT })).toEqual({
      ok: false,
      failure: { code: "transport-failed", message: "The memory request could not be sent." },
    });
  });

  it("sends nothing when the request is refused", async () => {
    const { actions, send } = harness(answered(listChunkOf()));

    expect(await actions.list(asValue({ agentId: AGENT, includeReferences: "yes" }))).toMatchObject(
      { ok: false, failure: { code: "invalid-request" } },
    );
    expect(send).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------- */
/* File reads                                                                */
/* ------------------------------------------------------------------------- */

describe("readFile", () => {
  it("sends the capability and decodes a utf8 read", async () => {
    const { actions, send } = harness(answered(fileOf()));
    const result = await actions.readFile({ agentId: AGENT, path: PATH });

    expect(requestOf(send)).toEqual({
      capability: "memory.readFile",
      body: { agent_id: AGENT, path: PATH, encoding: "utf8" },
    });
    expect(result).toEqual({
      ok: true,
      value: { path: PATH, encoding: "utf8", content: "# Today" },
    });
  });

  it("keeps a base64 read as bytes without a binary check", async () => {
    const { actions } = harness(answered(fileOf({ encoding: "base64", content: "AAECAw==" })));
    const result = await actions.readFile({
      agentId: AGENT,
      path: "images/a.bin",
      encoding: "base64",
    });

    expect(result.ok && result.value).toMatchObject({ encoding: "base64", content: "AAECAw==" });
  });

  it.each([
    ["ENOENT: no such file or directory, open 'x'", "not-found"],
    ["EACCES: permission denied, open 'x'", "permission-denied"],
    ["EPERM: operation not permitted", "permission-denied"],
    [`${wireIdOf("memory.readFile")}: path must resolve inside the memory root`, "outside-root"],
  ] as const)("classifies %j as %s", async (message, code) => {
    const { actions } = harness(answered(refusalOf(message)));
    const result = await actions.readFile({ agentId: AGENT, path: PATH });

    expect(result).toEqual({ ok: false, failure: { code, message } });
  });

  it("reports replacement characters as a binary file", async () => {
    const { actions } = harness(answered(fileOf({ content: "abc\uFFFDdef" })));
    const result = await actions.readFile({ agentId: AGENT, path: "images/a.png" });

    expect(result).toMatchObject({ ok: false, failure: { code: "binary-file" } });
  });

  it("refuses an encoding the engine did not echo", async () => {
    const { actions } = harness(answered(fileOf({ encoding: "base64", content: "AA==" })));
    const result = await actions.readFile({ agentId: AGENT, path: PATH });

    expect(result).toMatchObject({ ok: false, failure: { code: "unreadable-answer" } });
  });

  it("sends nothing for an illegal path", async () => {
    const { actions, send } = harness(answered(fileOf()));

    expect(await actions.readFile({ agentId: AGENT, path: "../secret" })).toMatchObject({
      ok: false,
      failure: { code: "outside-root" },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("passes an engine client failure through unchanged", async () => {
    const { actions } = harness(failed("TIMEOUT", "waited 10000 ms"));
    const result = await actions.readFile({ agentId: AGENT, path: PATH });

    expect(result).toEqual({ ok: false, failure: { code: "TIMEOUT", message: "waited 10000 ms" } });
  });

  it("reports a throwing sender as a transport failure", async () => {
    const send = vi.fn<Send>(async () => {
      throw new Error("socket gone");
    });
    const actions = createMemoryActions({ send });

    expect(await actions.readFile({ agentId: AGENT, path: PATH })).toEqual({
      ok: false,
      failure: { code: "transport-failed", message: "The memory request could not be sent." },
    });
  });

  it("reports a malformed reply as a transport failure", async () => {
    const actions = createMemoryActions({
      send: vi.fn<Send>(async () => asValue(undefined)),
    });

    expect(await actions.readFile({ agentId: AGENT, path: PATH })).toMatchObject({
      ok: false,
      failure: { code: "transport-failed" },
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Writes and deletes                                                        */
/* ------------------------------------------------------------------------- */

describe("writeFile", () => {
  it("sends the built body and decodes the commit receipt", async () => {
    const { actions, send } = harness(
      answered(
        responseOf({
          agent_id: AGENT,
          path: PATH,
          committed: true,
          commit_sha: "abc1234",
        }),
      ),
    );
    const result = await actions.writeFile({
      agentId: AGENT,
      path: "notes\\today.md",
      content: "hello",
      commitMessage: "update notes",
    });

    expect(requestOf(send)).toEqual({
      capability: "memory.writeFile",
      body: {
        agent_id: AGENT,
        path: PATH,
        content: "hello",
        encoding: "utf8",
        commit_message: "update notes",
      },
    });
    expect(result).toEqual({
      ok: true,
      value: { path: PATH, committed: true, commitSha: "abc1234" },
    });
  });

  it("reports a write that made no change", async () => {
    const { actions } = harness(answered(responseOf({ path: PATH, committed: false })));
    const result = await actions.writeFile({ agentId: AGENT, path: PATH, content: "same" });

    expect(result).toEqual({ ok: true, value: { path: PATH, committed: false, commitSha: null } });
  });

  it("keeps the engine's refusal sentence", async () => {
    const { actions } = harness(answered(refusalOf("EACCES: permission denied")));
    const result = await actions.writeFile({ agentId: AGENT, path: PATH, content: "x" });

    expect(result).toEqual({
      ok: false,
      failure: { code: "permission-denied", message: "EACCES: permission denied" },
    });
  });

  it.each([
    [{ agentId: AGENT, path: "../escape.md", content: "x" }],
    [{ agentId: AGENT, path: "/etc/passwd", content: "x" }],
    [{ agentId: AGENT, path: PATH, content: "x", encoding: "base64" }],
    [{ agentId: AGENT, path: PATH, content: 42 }],
    [{ agentId: "", path: PATH, content: "x" }],
  ])("sends nothing for the illegal request %j", async (request) => {
    const { actions, send } = harness(answered(responseOf({ path: PATH, committed: true })));
    const result = await actions.writeFile(asValue(request));

    expect(result.ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("deleteFile", () => {
  it("reports a removal with its commit", async () => {
    const { actions, send } = harness(
      answered(responseOf({ path: PATH, committed: true, commit_sha: "abc1234" })),
    );
    const result = await actions.deleteFile({ agentId: AGENT, path: PATH });

    expect(requestOf(send)).toEqual({
      capability: "memory.deleteFile",
      body: { agent_id: AGENT, path: PATH },
    });
    expect(result).toEqual({
      ok: true,
      value: { path: PATH, found: true, committed: true, commitSha: "abc1234" },
    });
  });

  it("reports the idempotent no-op when the file was already absent", async () => {
    const { actions } = harness(answered(responseOf({ path: PATH, committed: false })));
    const result = await actions.deleteFile({ agentId: AGENT, path: PATH });

    expect(result).toEqual({
      ok: true,
      value: { path: PATH, found: false, committed: false, commitSha: null },
    });
  });

  it("sends nothing for an escaping path", async () => {
    const { actions, send } = harness(answered(responseOf({ path: PATH, committed: true })));

    expect(await actions.deleteFile({ agentId: AGENT, path: "../../x.md" })).toMatchObject({
      ok: false,
      failure: { code: "outside-root" },
    });
    expect(send).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------- */
/* History, ref reads and diffs                                              */
/* ------------------------------------------------------------------------- */

describe("history", () => {
  it("decodes commits and marks the engine's cap as truncation", async () => {
    const { actions, send } = harness(
      answered(
        responseOf({
          file_path: PATH,
          commits: [
            {
              sha: "abc1234",
              message: "update",
              timestamp: "2026-12-01T10:00:00+08:00",
              author_name: null,
            },
          ],
        }),
      ),
    );
    const result = await actions.history({ agentId: AGENT, filePath: PATH, limit: 1 });

    expect(requestOf(send).body).toEqual({ agent_id: AGENT, limit: 1, file_path: PATH });
    expect(result.ok && result.value).toMatchObject({
      filePath: PATH,
      truncated: true,
      empty: false,
    });
  });

  it("keeps an empty history empty", async () => {
    const { actions } = harness(answered(responseOf({ file_path: "", commits: [] })));
    const result = await actions.history({ agentId: AGENT });

    expect(result.ok && result.value).toMatchObject({ commits: [], empty: true, truncated: false });
  });

  it("sends nothing for an escaping narrowing path", async () => {
    const { actions, send } = harness(answered(responseOf({ file_path: "", commits: [] })));

    expect(await actions.history({ agentId: AGENT, filePath: "../x" })).toMatchObject({
      ok: false,
      failure: { code: "outside-root" },
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("fileAtRef", () => {
  it("decodes the content at a ref", async () => {
    const { actions, send } = harness(
      answered(responseOf({ file_path: PATH, ref: "HEAD~1", content: "old" })),
    );
    const result = await actions.fileAtRef({ agentId: AGENT, path: PATH, ref: "HEAD~1" });

    expect(requestOf(send).body).toEqual({ agent_id: AGENT, file_path: PATH, ref: "HEAD~1" });
    expect(result).toEqual({
      ok: true,
      value: { filePath: PATH, ref: "HEAD~1", content: "old" },
    });
  });

  it("classifies a missing path at the ref as not-found", async () => {
    const { actions } = harness(
      answered(refusalOf("fatal: path 'notes/today.md' does not exist in 'HEAD'")),
    );
    const result = await actions.fileAtRef({ agentId: AGENT, path: PATH, ref: "HEAD" });

    expect(result).toMatchObject({ ok: false, failure: { code: "not-found" } });
  });

  it("reports replacement characters as a binary file", async () => {
    const { actions } = harness(
      answered(responseOf({ file_path: "a.bin", ref: "HEAD", content: "\uFFFD" })),
    );
    const result = await actions.fileAtRef({ agentId: AGENT, path: "a.bin", ref: "HEAD" });

    expect(result).toMatchObject({ ok: false, failure: { code: "binary-file" } });
  });

  it("sends nothing for an invalid ref", async () => {
    const { actions, send } = harness(
      answered(responseOf({ file_path: PATH, ref: "HEAD", content: "x" })),
    );

    expect(await actions.fileAtRef({ agentId: AGENT, path: PATH, ref: "-x" })).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("commitDiff", () => {
  it("decodes a patch", async () => {
    const { actions, send } = harness(
      answered(responseOf({ sha: "abc1234", diff: "diff --git a b" })),
    );
    const result = await actions.commitDiff({ agentId: AGENT, sha: "abc1234" });

    expect(requestOf(send).body).toEqual({ agent_id: AGENT, sha: "abc1234" });
    expect(result).toEqual({ ok: true, value: { sha: "abc1234", diff: "diff --git a b" } });
  });

  it("classifies an unknown commit as not-found", async () => {
    const { actions } = harness(answered(refusalOf("fatal: bad object abc1234")));
    const result = await actions.commitDiff({ agentId: AGENT, sha: "abc1234" });

    expect(result).toMatchObject({ ok: false, failure: { code: "not-found" } });
  });

  it("sends nothing for a malformed sha", async () => {
    const { actions, send } = harness(answered(responseOf({ sha: "abc1234", diff: "" })));

    expect(await actions.commitDiff({ agentId: AGENT, sha: "not-a-sha" })).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
    expect(send).not.toHaveBeenCalled();
  });
});
