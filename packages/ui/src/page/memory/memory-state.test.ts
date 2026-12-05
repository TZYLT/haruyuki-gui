/**
 * The memory state vocabulary as pure functions.
 *
 * The tests pin the three decisions that are easy to get wrong and expensive to
 * get wrong: a scope change must be recognised from the readings themselves,
 * the block order must be total, and a read that answered with no content is a
 * fact about the file rather than a failed read.
 */

import { describe, expect, it } from "vitest";

import { createMemoryTranslator } from "./copy.js";
import {
  MEMORY_SHORT_SHA_LENGTH,
  memoryBlockOf,
  memoryClearReasonOf,
  memoryFailureDetail,
  memoryFailureTitle,
  memoryFileSelectionOf,
  memoryFileStateOf,
  memoryHistoryStateOf,
  memoryListStateOf,
  memoryScopeKeyOf,
  memoryShortSha,
  memorySizeText,
} from "./memory-state.js";
import {
  memoryCommitFixture,
  memoryEntryFixture,
  memoryFileFixture,
  memoryListFixture,
  memoryReadingsFixture,
  memoryScopeFixture,
} from "./test-fixtures.js";
import type { MemoryFailure } from "./types.js";

const t = createMemoryTranslator();

/** A failure with the given kind and text. */
function failure(kind: MemoryFailure["kind"] = "engine", message = ""): MemoryFailure {
  return { kind, message };
}

describe("memory scope identity", () => {
  it("folds every scope field into one distinct key", () => {
    const base = memoryScopeFixture();

    expect(memoryScopeKeyOf(base)).not.toBe(memoryScopeKeyOf({ ...base, homeId: "home-b" }));
    expect(memoryScopeKeyOf(base)).not.toBe(memoryScopeKeyOf({ ...base, agentId: "agent-b" }));
    expect(memoryScopeKeyOf(base)).not.toBe(memoryScopeKeyOf({ ...base, generation: 2 }));
  });

  it("ignores the value a separator could hide behind", () => {
    // A home id containing the separator would otherwise be able to impersonate
    // two different scopes; folding with a NUL keeps them apart only when values
    // cannot contain it, which is why the fixtures use realistic ids.
    expect(memoryScopeKeyOf(memoryScopeFixture({ homeId: "home-ab", agentId: "c" }))).not.toBe(
      memoryScopeKeyOf(memoryScopeFixture({ homeId: "home-a", agentId: "bc" })),
    );
  });

  it("names home, agent and connection changes separately", () => {
    const scope = memoryScopeFixture();

    expect(memoryClearReasonOf(scope, scope)).toBeNull();
    expect(memoryClearReasonOf(scope, { ...scope, homeId: "home-b" })).toBe("home");
    expect(memoryClearReasonOf(scope, { ...scope, agentId: "agent-b" })).toBe("agent");
    expect(memoryClearReasonOf(scope, { ...scope, generation: 2 })).toBe("connection");
  });

  it("reports a home change before an agent change on the same readings", () => {
    const readingsScope = memoryScopeFixture();

    expect(
      memoryClearReasonOf(readingsScope, {
        ...readingsScope,
        homeId: "home-b",
        agentId: "agent-b",
      }),
    ).toBe("home");
  });
});

describe("memory block", () => {
  it("draws when the readings belong to the scope and the link is up", () => {
    const scope = memoryScopeFixture();

    expect(memoryBlockOf(scope, { status: "connected" }, memoryReadingsFixture())).toEqual({
      kind: "ready",
    });
  });

  it("clears stale readings and names the reason", () => {
    const scope = memoryScopeFixture();

    expect(
      memoryBlockOf(
        { ...scope, homeId: "home-b" },
        { status: "connected" },
        memoryReadingsFixture(),
      ),
    ).toEqual({ kind: "cleared", reason: "home" });
  });

  it("keeps the engine's own sentence for a lost link", () => {
    const scope = memoryScopeFixture();

    expect(
      memoryBlockOf(
        scope,
        { status: "disconnected", reason: "socket closed" },
        memoryReadingsFixture(),
      ),
    ).toEqual({ kind: "disconnected", reason: "socket closed" });
  });

  it("lets a lost link outrank a missing selection and a stale reading", () => {
    const scope = memoryScopeFixture({ agentId: "" });

    expect(
      memoryBlockOf(scope, { status: "disconnected", reason: null }, memoryReadingsFixture()),
    ).toEqual({ kind: "disconnected", reason: null });
  });

  it("asks for an agent instead of reading without a scope", () => {
    const empty = memoryScopeFixture({ agentId: "" });
    const readings = memoryReadingsFixture({ scope: empty });

    expect(memoryBlockOf(empty, { status: "connected" }, readings)).toEqual({ kind: "no-agent" });
  });

  it("lets a missing selection outrank a stale reading", () => {
    const scope = memoryScopeFixture({ agentId: "" });

    expect(
      memoryBlockOf(
        scope,
        { status: "connected" },
        memoryReadingsFixture({ scope: memoryScopeFixture({ homeId: "home-b" }) }),
      ),
    ).toEqual({ kind: "no-agent" });
  });
});

describe("memory file selection", () => {
  const path = "notes/today.md";

  it("keeps a loading read's path selected", () => {
    expect(memoryFileSelectionOf({ kind: "loading", path })).toBe(path);
  });

  it("keeps a missing file's path selected", () => {
    expect(memoryFileSelectionOf({ kind: "missing", path })).toBe(path);
  });

  it("reads the path off a completed read", () => {
    expect(memoryFileSelectionOf({ kind: "ready", file: memoryFileFixture({ path }) })).toBe(path);
  });

  it("has no selection when nothing was asked for", () => {
    expect(memoryFileSelectionOf({ kind: "idle" })).toBeNull();
    expect(memoryFileSelectionOf({ kind: "error", failure: failure() })).toBeNull();
  });
});

describe("memory formatters", () => {
  it("prints a size with a unit and no locale-specific separator", () => {
    expect(memorySizeText(0)).toBe("0 B");
    expect(memorySizeText(512)).toBe("512 B");
    expect(memorySizeText(2048)).toBe("2.0 KB");
    expect(memorySizeText(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  it("prints a zero rather than an invented size for a value it cannot read", () => {
    expect(memorySizeText(Number.NaN)).toBe("0 B");
    expect(memorySizeText(-1)).toBe("0 B");
  });

  it("shortens a commit sha to the engine's own short length", () => {
    const sha = "0123456789abcdef";

    expect(memoryShortSha(sha)).toHaveLength(MEMORY_SHORT_SHA_LENGTH);
    expect(memoryShortSha(sha)).toBe("01234567");
  });
});

describe("memory result builders", () => {
  it("turns a listing answer into either a reading or a failure", () => {
    const reading = memoryListFixture();

    expect(memoryListStateOf({ ok: true, reading })).toEqual({ kind: "ready", reading });
    expect(memoryListStateOf({ ok: false, failure: failure("transport", "lost") })).toEqual({
      kind: "error",
      failure: { kind: "transport", message: "lost" },
    });
  });

  it("draws a read that returned no content as a missing file", () => {
    expect(memoryFileStateOf("notes/today.md", { ok: true, file: null })).toEqual({
      kind: "missing",
      path: "notes/today.md",
    });
  });

  it("draws a completed read and a failed one", () => {
    const file = memoryFileFixture();

    expect(memoryFileStateOf(file.path, { ok: true, file })).toEqual({ kind: "ready", file });
    expect(
      memoryFileStateOf(file.path, { ok: false, failure: failure("permission-denied") }),
    ).toEqual({ kind: "error", failure: { kind: "permission-denied", message: "" } });
  });

  it("distinguishes a history with no commits from one that failed", () => {
    expect(
      memoryHistoryStateOf("notes/today.md", { ok: true, commits: [], truncated: false }),
    ).toEqual({
      kind: "empty",
      path: "notes/today.md",
      truncated: false,
    });
    expect(
      memoryHistoryStateOf("notes/today.md", {
        ok: true,
        commits: [memoryCommitFixture()],
        truncated: false,
      }),
    ).toEqual({
      kind: "ready",
      path: "notes/today.md",
      commits: [memoryCommitFixture()],
      truncated: false,
    });
    expect(
      memoryHistoryStateOf("notes/today.md", { ok: false, failure: failure("engine", "nope") }),
    ).toEqual({ kind: "error", failure: { kind: "engine", message: "nope" } });
  });

  it("carries the answer's own truncation statement into both drawable arms", () => {
    expect(
      memoryHistoryStateOf("notes/today.md", { ok: true, commits: [], truncated: true }),
    ).toEqual({ kind: "empty", path: "notes/today.md", truncated: true });
    expect(
      memoryHistoryStateOf("notes/today.md", {
        ok: true,
        commits: [memoryCommitFixture()],
        truncated: true,
      }),
    ).toEqual({
      kind: "ready",
      path: "notes/today.md",
      commits: [memoryCommitFixture()],
      truncated: true,
    });
  });
});

describe("memory failure copy", () => {
  it("gives a permission refusal its own heading", () => {
    expect(memoryFailureTitle(failure("permission-denied"), "page.memory.loadFailed", t)).toBe(
      t("page.memory.permissionDenied"),
    );
  });

  it("uses the section's heading for an ordinary failure", () => {
    expect(memoryFailureTitle(failure("engine", "boom"), "page.memory.loadFailed", t)).toBe(
      t("page.memory.loadFailed"),
    );
  });

  it("relays the engine's text unchanged", () => {
    expect(memoryFailureDetail(failure("engine", "the store is locked"), t)).toBe(
      "the store is locked",
    );
  });

  it("replaces only an empty engine message", () => {
    expect(memoryFailureDetail(failure("engine", ""), t)).toBe(
      t("page.memory.actionFailedFallback"),
    );
  });

  it("explains a scope refusal with the clear sentence", () => {
    expect(memoryFailureDetail(failure("scope-mismatch", "ignored"), t)).toBe(
      t("page.memory.clearedBody"),
    );
  });
});

describe("memory list fixtures", () => {
  it("carries the engine's own flags through", () => {
    const reading = memoryListFixture({ memfsEnabled: false, memfsInitialized: null, done: false });

    expect(reading.memfsEnabled).toBe(false);
    expect(reading.memfsInitialized).toBeNull();
    expect(reading.done).toBe(false);
    expect(reading.entries[0]).toEqual(memoryEntryFixture());
  });
});
