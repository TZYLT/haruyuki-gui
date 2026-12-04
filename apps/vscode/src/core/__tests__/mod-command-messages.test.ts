/**
 * Tests for the mod command message family.
 *
 * What this suite is pinning
 *   This family is the one place an untrusted mod command crosses a process
 *   boundary, so each case asserts both halves of the boundary rule: a field the
 *   other side may not send is refused with a reason, and a field the family does
 *   document survives the round trip unchanged. A case that only checked "ok" would
 *   stay green if the narrowing dropped the connection or the declaration -- the
 *   two facts the child's re-check depends on.
 *
 *   The last group drives the family through the union's own entry points, so the
 *   wiring in `ipc.ts` is exercised rather than assumed: a family that narrows
 *   correctly but is not dispatched by the union is a family the host never sees.
 */

import { describe, expect, it } from "vitest";

import type { ModCatalogSnapshot, ModCommandOutcome } from "@haruyuki/core";

import {
  MOD_COMMAND_INVOKE_KIND,
  MOD_COMMAND_REPLY_KIND,
  narrowModCommandInvoke,
  narrowModCommandReply,
} from "../mod-command-messages.js";
import { narrowCoreToHost, narrowHostToCore } from "../ipc.js";

/** One declared command. */
function commandOf(id = "deploy") {
  return { id, description: `Runs ${id}`, usage: null };
}

/** One frozen snapshot, as the child would state it. */
function snapshotOf(overrides: Partial<ModCatalogSnapshot> = {}): ModCatalogSnapshot {
  return {
    target: { agentId: "agent-mod", conversationId: "conv-mod" },
    connection: 4,
    commands: [commandOf()],
    blocked: [],
    repeated: [],
    ...overrides,
  } as ModCatalogSnapshot;
}

/** The declaration the page would have drawn. */
const DECLARATION = { id: "deploy", description: "Runs deploy", usage: null };

/** One completed outcome. */
const COMPLETED: ModCommandOutcome = {
  state: "completed",
  requestId: "req-1",
  commandId: "deploy",
  output: "deployed",
  settlement: "receipt",
  declaration: "unchanged",
};

/** One refused outcome. */
const REFUSED: ModCommandOutcome = {
  state: "refused",
  code: "RECEIPTS_UNAVAILABLE",
  detail: "the engine does not advertise receipts",
  commandId: "deploy",
  sent: false,
};

/** One unknown outcome. */
const UNKNOWN: ModCommandOutcome = {
  state: "unknown",
  code: "RECONNECTED",
  detail: "the connection moved",
  commandId: "deploy",
  requestId: "req-1",
  sent: true,
};

/** A read invoke. */
function readInvoke(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: MOD_COMMAND_INVOKE_KIND,
    callId: "call-1",
    op: "read",
    target: { agentId: "agent-mod", conversationId: "conv-mod" },
    ...overrides,
  };
}

/** A run invoke. */
function runInvoke(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...readInvoke(),
    op: "run",
    connection: 4,
    declaration: DECLARATION,
    args: " staging ",
    ...overrides,
  };
}

/** A read reply. */
function readReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: MOD_COMMAND_REPLY_KIND,
    callId: "call-1",
    op: "read",
    ok: true,
    reading: { kind: "snapshot", snapshot: snapshotOf() },
    ...overrides,
  };
}

/** A run reply. */
function runReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: MOD_COMMAND_REPLY_KIND,
    callId: "call-1",
    op: "run",
    ok: true,
    outcome: COMPLETED,
    ...overrides,
  };
}

describe("one invoke", () => {
  it("carries a read ask unchanged", () => {
    const narrowed = narrowModCommandInvoke(readInvoke());

    expect(narrowed.ok).toBe(true);
    expect(narrowed.ok ? narrowed.message : null).toEqual({
      kind: MOD_COMMAND_INVOKE_KIND,
      callId: "call-1",
      op: "read",
      target: { agentId: "agent-mod", conversationId: "conv-mod" },
    });
  });

  it("carries the connection, the declaration and the arguments of a run", () => {
    const narrowed = narrowModCommandInvoke(runInvoke());

    expect(narrowed.ok).toBe(true);
    expect(narrowed.ok ? narrowed.message : null).toEqual({
      kind: MOD_COMMAND_INVOKE_KIND,
      callId: "call-1",
      op: "run",
      target: { agentId: "agent-mod", conversationId: "conv-mod" },
      connection: 4,
      declaration: DECLARATION,
      args: " staging ",
    });
  });

  it("refuses an ask whose id, op, pair or generation is not usable", () => {
    for (const invalid of [
      readInvoke({ callId: "" }),
      readInvoke({ op: "delete" }),
      readInvoke({ target: { agentId: "", conversationId: "conv-mod" } }),
      readInvoke({ target: { agentId: "agent-mod" } }),
      runInvoke({ connection: -1 }),
      runInvoke({ connection: 1.5 }),
      runInvoke({ declaration: { id: "", description: "Runs deploy", usage: null } }),
      runInvoke({ declaration: { id: "deploy", description: "", usage: null } }),
      runInvoke({ declaration: { id: "deploy", description: "Runs deploy", usage: 3 } }),
      runInvoke({ args: 3 }),
      runInvoke({ args: "x".repeat(5000) }),
    ]) {
      expect(narrowModCommandInvoke(invalid).ok, JSON.stringify(invalid).slice(0, 80)).toBe(false);
    }
  });
});

describe("one reply", () => {
  it("carries each reading state", () => {
    const snapshot = narrowModCommandReply(readReply());
    const unstated = narrowModCommandReply(readReply({ reading: { kind: "unstated" } }));
    const unreadable = narrowModCommandReply(readReply({ reading: { kind: "unreadable" } }));

    expect(snapshot.ok ? snapshot.message : null).toMatchObject({ op: "read", ok: true });
    expect(unstated.ok ? unstated.message : null).toMatchObject({ reading: { kind: "unstated" } });
    expect(unreadable.ok ? unreadable.message : null).toMatchObject({
      reading: { kind: "unreadable" },
    });
  });

  it("carries each outcome state", () => {
    for (const outcome of [COMPLETED, REFUSED, UNKNOWN]) {
      const narrowed = narrowModCommandReply(runReply({ outcome }));

      expect(narrowed.ok, outcome.state).toBe(true);
      expect(narrowed.ok ? narrowed.message : null).toMatchObject({ op: "run", ok: true, outcome });
    }
  });

  it("carries a refusal reason without an outcome", () => {
    const narrowed = narrowModCommandReply(
      runReply({ ok: false, outcome: undefined, reason: "the catalog is not held" }),
    );

    expect(narrowed.ok ? narrowed.message : null).toMatchObject({
      ok: false,
      reason: "the catalog is not held",
    });
  });

  it("refuses an unreadable snapshot instead of dropping an entry", () => {
    const broken = readReply({
      reading: {
        kind: "snapshot",
        snapshot: snapshotOf({
          commands: [{ id: "", description: "Runs", usage: null }] as never,
        }),
      },
    });

    expect(narrowModCommandReply(broken).ok).toBe(false);
  });

  it("refuses an unknown failure code and an unknown outcome state", () => {
    expect(
      narrowModCommandReply(runReply({ outcome: { ...REFUSED, code: "SOMETHING_NEW" } })).ok,
    ).toBe(false);
    expect(narrowModCommandReply(runReply({ outcome: { ...COMPLETED, state: "done" } })).ok).toBe(
      false,
    );
    expect(
      narrowModCommandReply(runReply({ outcome: { ...COMPLETED, settlement: "accepted" } })).ok,
    ).toBe(false);
    expect(narrowModCommandReply(runReply({ outcome: { ...UNKNOWN, sent: false } })).ok).toBe(
      false,
    );
  });

  it("refuses a reply with no boolean verdict or no names", () => {
    for (const invalid of [
      readReply({ callId: "" }),
      readReply({ op: "forget" }),
      readReply({ ok: "yes" }),
      runReply({ ok: false, reason: "" }),
      runReply({ outcome: { ...COMPLETED, requestId: "" } }),
      runReply({ outcome: { ...COMPLETED, commandId: "" } }),
    ]) {
      expect(narrowModCommandReply(invalid).ok, JSON.stringify(invalid).slice(0, 80)).toBe(false);
    }
  });
});

describe("the union dispatch", () => {
  it("accepts both directions through the message union", () => {
    const inbound = narrowHostToCore(readInvoke());
    const outbound = narrowCoreToHost(readReply());

    expect(inbound.ok).toBe(true);
    expect(inbound.ok ? inbound.message.kind : "").toBe(MOD_COMMAND_INVOKE_KIND);
    expect(outbound.ok).toBe(true);
    expect(outbound.ok ? outbound.message.kind : "").toBe(MOD_COMMAND_REPLY_KIND);
  });

  it("refuses a malformed member with the family's reason", () => {
    const inbound = narrowHostToCore(readInvoke({ target: null }));
    const outbound = narrowCoreToHost(readReply({ ok: "yes" }));

    expect(inbound.ok).toBe(false);
    expect(inbound.ok ? "" : inbound.reason).toContain("mod command target");
    expect(outbound.ok).toBe(false);
    expect(outbound.ok ? "" : outbound.reason).toContain("mod.command.reply.ok");
  });

  it("leaves the existing command family on its own path", () => {
    const narrowed = narrowHostToCore({
      kind: "command.invoke",
      callId: "call-2",
      call: { capability: "device.info", body: {} },
    });

    expect(narrowed.ok).toBe(true);
    expect(narrowed.ok ? narrowed.message.kind : "").toBe("command.invoke");
  });
});
