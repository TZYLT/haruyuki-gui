/**
 * The pane claims and the reload check over them.
 *
 * The problem these exist for: one window's panes all arrive over one
 * `WebContents`, so a request that has to act on "the conversation this pane
 * shows" has nothing to name it by. A claim supplies that name; the check is what
 * turns a claim into a decision.
 *
 * What is deliberately *not* claimed here
 *   These tests do not say a pane can only ever reload the conversation it shows.
 *   The refusals they cover are the staging shape: a pane that has not finished
 *   claiming is refused rather than served the window's conversation. A claim that
 *   is current is served, in both panes, independently.
 *
 * The threat these tests do cover is narrower and real: a renderer that states the
 * pair itself must not be believed, because the pair it states comes from its own
 * state and would otherwise make a layout document an authorisation.
 */

import { afterEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  createPaneBindingRegistry,
  createPaneReloadPolicy,
  createSenderLedger,
  rememberShellConversation,
  type PaneBindingRegistry,
} from "../conversation.js";
import { registerConversationBindIpc } from "../page-channels.js";
import { createSessionWiring } from "../../session/wiring.js";
import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";

/** A `conversation.list` answer naming the given conversations for one agent. */
function listing(conversationIds: readonly string[]): CommandReply {
  return {
    ok: true,
    completion: "answered",
    data: {
      conversations: conversationIds.map((conversationId) => ({
        conversation_id: conversationId,
        title: null,
      })),
    },
  };
}

/** A verifier that answers `conversation.list` from a fixed table. */
function createVerifier(table: Record<string, readonly string[] | null>): {
  calls: string[];
  invoke: (call: { readonly body: Record<string, unknown> }) => Promise<CommandReply>;
} {
  const calls: string[] = [];

  return {
    calls,
    invoke: (call) => {
      const query = call.body["query"] as { agent_id?: string } | undefined;
      const agentId = query?.agent_id ?? "";

      calls.push(agentId);

      const rows = table[agentId];

      return Promise.resolve(
        rows === null || rows === undefined ? { ok: false, code: "NOT_CONNECTED" } : listing(rows),
      );
    },
  };
}

/** One window's worth of ledger, driven without Electron. */
function createSender(id: number): {
  id: number;
  listeners: Map<string, () => void>;
  on(event: string, listener: () => void): unknown;
} {
  const listeners = new Map<string, () => void>();

  return {
    id,
    listeners,
    on: (event, listener) => {
      listeners.set(event, listener);
    },
  };
}

/** The registry with a verifier that knows one agent and two conversations. */
function createFixture(): {
  bindings: PaneBindingRegistry;
  ledger: ReturnType<typeof createSenderLedger>;
  verifier: ReturnType<typeof createVerifier>;
  sender: ReturnType<typeof createSender>;
  lost: string[];
} {
  const verifier = createVerifier({ "agent-a": ["conv-1", "conv-2"] });
  const bindings = createPaneBindingRegistry({ invoke: verifier.invoke });
  const lost: string[] = [];
  const ledger = createSenderLedger({ onLost: (senderKey) => lost.push(senderKey) });
  const sender = createSender(7);

  return { bindings, ledger, verifier, sender, lost };
}

/** Every case starts with no shell pair remembered. */
afterEach(() => {
  rememberShellConversation(null);
});

describe("the agent-direct conversation", () => {
  /** One claim, over a verifier that knows one agent's listing. */
  async function claimDefault(options: {
    readonly shellPair: { readonly agentId: string; readonly conversationId: string } | null;
    readonly listed: readonly string[];
    readonly agentId?: string;
  }) {
    rememberShellConversation(options.shellPair);

    const verifier = createVerifier({ "agent-a": options.listed });
    const bindings = createPaneBindingRegistry({ invoke: verifier.invoke });
    const ledger = createSenderLedger({ onLost: () => undefined });
    const sender = createSender(7);

    return bindings.claim({
      senderKey: ledger.keyOf(sender) ?? "",
      generation: ledger.generationOf(sender),
      tabId: "tab-a",
      agentId: options.agentId ?? "agent-a",
      conversationId: "default",
    });
  }

  it("accepts it for the agent the shell's own pair resolution settled on", async () => {
    // The engine's agent-direct conversation is usually not a listing row, so the
    // second source is the shell's pair: it was read out of `agent.list` and
    // `conversation.list`, which is the engine answering about this agent.
    const result = await claimDefault({
      shellPair: { agentId: "agent-a", conversationId: "default" },
      listed: [],
    });

    expect(result.ok).toBe(true);
  });

  it("accepts it when the listing itself named it", async () => {
    const result = await claimDefault({ shellPair: null, listed: ["default", "conv-2"] });

    expect(result.ok).toBe(true);
  });

  it("refuses another agent's default on convention alone", async () => {
    // The listing answered for agent-a and named no agent-direct row, and the
    // shell's pair is a different conversation. Nothing in this process can say
    // that agent-a's `default` exists, so the name is not assumed.
    const result = await claimDefault({
      shellPair: { agentId: "agent-a", conversationId: "conv-2" },
      listed: ["conv-2"],
    });

    expect(result).toEqual({ ok: false, reason: "unverified-target" });
  });

  it("does not lend one agent's resolution to another", async () => {
    const result = await claimDefault({
      shellPair: { agentId: "agent-b", conversationId: "default" },
      listed: [],
    });

    expect(result).toEqual({ ok: false, reason: "unverified-target" });
  });
});

describe("a pane's claimed binding", () => {
  it("issues an opaque token for a pair the engine reports", async () => {
    const { bindings, ledger, sender } = createFixture();

    const result = await bindings.claim({
      senderKey: ledger.keyOf(sender) ?? "",
      generation: ledger.generationOf(sender),
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    expect(result.ok).toBe(true);
    // Opaque means "not the pair": a token that spelled its claim would let a
    // caller construct one instead of presenting the one it was given.
    expect(result.ok && result.token).not.toContain("conv-1");
  });

  it("refuses a pair the engine does not report", async () => {
    const { bindings, ledger, sender } = createFixture();

    const result = await bindings.claim({
      senderKey: ledger.keyOf(sender) ?? "",
      generation: ledger.generationOf(sender),
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-made-up",
    });

    expect(result).toEqual({ ok: false, reason: "unverified-target" });
  });

  it("refuses a pair for an agent the engine does not answer for", async () => {
    const { bindings, ledger, sender } = createFixture();

    const result = await bindings.claim({
      senderKey: ledger.keyOf(sender) ?? "",
      generation: ledger.generationOf(sender),
      tabId: "tab-a",
      agentId: "agent-unknown",
      conversationId: "conv-1",
    });

    // "The engine did not answer" is not "the conversation exists", so the claim
    // is refused rather than granted on a silence. It is `not-ready` and not
    // `unverified` because nothing answered at all.
    expect(result).toEqual({ ok: false, reason: "not-ready" });
  });

  it("refuses a pair the engine answered about and does not list", async () => {
    const verifier = createVerifier({ "agent-a": [] });
    const bindings = createPaneBindingRegistry({ invoke: verifier.invoke });

    const result = await bindings.claim({
      senderKey: "1",
      generation: 0,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    // The engine answered and omitted the conversation: that is a verdict about
    // the pair, and the page must not sit waiting for a listing that already came.
    expect(result).toEqual({ ok: false, reason: "unverified-target" });
  });

  it("verifies one agent once, so opening a pane is not a page read each time", async () => {
    const { bindings, ledger, verifier, sender } = createFixture();
    const senderKey = ledger.keyOf(sender) ?? "";

    await bindings.claim({
      senderKey,
      generation: 0,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });
    await bindings.claim({
      senderKey,
      generation: 0,
      tabId: "tab-b",
      agentId: "agent-a",
      conversationId: "conv-2",
    });

    expect(verifier.calls).toEqual(["agent-a"]);
  });

  it("replaces a tab's previous claim when it re-claims", async () => {
    const { bindings, ledger, sender } = createFixture();
    const senderKey = ledger.keyOf(sender) ?? "";

    const first = await bindings.claim({
      senderKey,
      generation: 0,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });
    const second = await bindings.claim({
      senderKey,
      generation: 0,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-2",
    });

    if (!first.ok || !second.ok) throw new Error("fixture claims must succeed");

    // The old token is not merely superseded, it is gone: a pane that switched
    // conversations must not still be able to act on the one it left.
    expect(bindings.resolve(senderKey, 0, first.token)).toBeNull();
    expect(bindings.resolve(senderKey, 0, second.token)?.conversationId).toBe("conv-2");
  });

  it("will not resolve a token from another window", async () => {
    const { bindings, ledger, sender } = createFixture();

    const result = await bindings.claim({
      senderKey: ledger.keyOf(sender) ?? "",
      generation: 0,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    if (!result.ok) throw new Error("fixture claims must succeed");

    expect(bindings.resolve("8", 0, result.token)).toBeNull();
  });

  it("drops a window's claims when its document changes", async () => {
    const { bindings, ledger, sender, lost } = createFixture();
    const senderKey = ledger.keyOf(sender) ?? "";

    const result = await bindings.claim({
      senderKey,
      generation: ledger.generationOf(sender),
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    if (!result.ok) throw new Error("fixture claims must succeed");

    // The renderer reloaded: the ledger advances the generation and withdraws the
    // window's claims, because the document that made them no longer exists.
    sender.listeners.get("did-start-navigation")?.();

    expect(lost).toEqual([senderKey]);
    expect(ledger.generationOf(sender)).toBe(1);
    expect(bindings.resolve(senderKey, 1, result.token)).toBeNull();
  });

  it("drops every claim when the engine is replaced", async () => {
    const { bindings, ledger, sender } = createFixture();

    const result = await bindings.claim({
      senderKey: ledger.keyOf(sender) ?? "",
      generation: 0,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    if (!result.ok) throw new Error("fixture claims must succeed");

    // A pair verified against the engine that ended is not a fact about the next
    // one: the new engine may not hold that conversation at all.
    bindings.revokeAll("engine-handover");

    expect(bindings.resolve(ledger.keyOf(sender) ?? "", 0, result.token)).toBeNull();
  });
});

describe("the reload check", () => {
  /** A policy over a fresh fixture, with the advertisement answer pinned. */
  function createPolicy(availability: "unknown" | "supported" | "unsupported"): {
    fixture: ReturnType<typeof createFixture>;
    check: (question: {
      sender: unknown;
      call: unknown;
      binding: unknown;
    }) => { readonly ok: false; readonly code: string; readonly detail: string } | null;
  } {
    const fixture = createFixture();
    const check = createPaneReloadPolicy({
      bindings: fixture.bindings,
      ledger: fixture.ledger,
      availabilityOf: () => availability,
    });

    return { fixture, check };
  }

  /** A reload call scoped to one pair. */
  function reloadCall(agentId: string, conversationId: string): unknown {
    return {
      capability: "slash.exec",
      body: { command_id: "reload" },
      runtime: { agent_id: agentId, conversation_id: conversationId },
    };
  }

  /** Claim one pane and return its token. */
  async function claim(
    fixture: ReturnType<typeof createFixture>,
    tabId: string,
    conversationId: string,
  ): Promise<string> {
    const result = await fixture.bindings.claim({
      senderKey: fixture.ledger.keyOf(fixture.sender) ?? "",
      generation: fixture.ledger.generationOf(fixture.sender),
      tabId,
      agentId: "agent-a",
      conversationId,
    });

    if (!result.ok) throw new Error("fixture claims must succeed");

    return result.token;
  }

  it("leaves every other capability alone", () => {
    const { check } = createPolicy("supported");

    // A different capability, and a different slash command, keep the path they
    // always had: the check is not a general gate.
    expect(
      check({ sender: {}, call: { capability: "message.send", body: {} }, binding: null }),
    ).toBeNull();
    expect(
      check({
        sender: {},
        call: { capability: "slash.exec", body: { command_id: "compact" } },
        binding: null,
      }),
    ).toBeNull();
  });

  it("refuses a reload with no claim", () => {
    const { fixture, check } = createPolicy("supported");

    const refusal = check({
      sender: fixture.sender,
      call: reloadCall("agent-a", "conv-1"),
      binding: null,
    });

    expect(refusal?.ok).toBe(false);
    expect(refusal?.detail).toContain("has not claimed");
  });

  it("refuses a token this window was never issued", () => {
    const { fixture, check } = createPolicy("supported");

    const refusal = check({
      sender: fixture.sender,
      call: reloadCall("agent-a", "conv-1"),
      binding: "made-up-token",
    });

    expect(refusal?.code).toBe("REJECTED");
    expect(refusal?.detail).toContain("no longer current");
  });

  it("refuses a claim from another window", async () => {
    const { fixture, check } = createPolicy("supported");
    const token = await claim(fixture, "tab-a", "conv-1");
    const other = createSender(9);

    const refusal = check({
      sender: other,
      call: reloadCall("agent-a", "conv-1"),
      binding: token,
    });

    // The same token, presented by a different window, names a claim that window
    // never made.
    expect(refusal?.code).toBe("REJECTED");
  });

  it("refuses a claim that expired with its document", async () => {
    const { fixture, check } = createPolicy("supported");
    const token = await claim(fixture, "tab-a", "conv-1");

    fixture.sender.listeners.get("did-start-navigation")?.();

    const refusal = check({
      sender: fixture.sender,
      call: reloadCall("agent-a", "conv-1"),
      binding: token,
    });

    expect(refusal?.code).toBe("REJECTED");
  });

  it("refuses a claim whose verification had not finished", async () => {
    const { check } = createPolicy("supported");
    const sender = createSender(11);

    // A pane that mounted before the engine answered has no claim yet. It is a
    // normal moment, and the answer is a refusal the caller can show rather than
    // a reload of the window's conversation.
    const refusal = check({
      sender,
      call: reloadCall("agent-a", "conv-1"),
      binding: "",
    });

    expect(refusal?.detail).toContain("has not claimed");
  });

  it("serves each pane its own claim, independently", async () => {
    const { fixture, check } = createPolicy("supported");
    const first = await claim(fixture, "tab-a", "conv-1");
    const second = await claim(fixture, "tab-b", "conv-2");

    // Two tabs, two conversations, one window: both are legitimate targets at
    // once, and neither claim is a statement about the other.
    expect(
      check({
        sender: fixture.sender,
        call: reloadCall("agent-a", "conv-1"),
        binding: first,
      }),
    ).toBeNull();
    expect(
      check({
        sender: fixture.sender,
        call: reloadCall("agent-a", "conv-2"),
        binding: second,
      }),
    ).toBeNull();

    // And a token cannot be spent on the other pair: the scope has to agree with
    // the claim, because a mismatch means the caller and this process disagree
    // about what is being reloaded.
    const crossed = check({
      sender: fixture.sender,
      call: reloadCall("agent-a", "conv-2"),
      binding: first,
    });

    expect(crossed?.detail).toContain("scope");
  });

  it("refuses when the advertisement does not offer reload", async () => {
    const unsupported = createPolicy("unsupported");
    const token = await claim(unsupported.fixture, "tab-a", "conv-1");

    const refusal = unsupported.check({
      sender: unsupported.fixture.sender,
      call: reloadCall("agent-a", "conv-1"),
      binding: token,
    });

    // The renderer's reading said the command was offered; this process reads the
    // same advertisement again, and the engine call is the thing being prevented.
    expect(refusal?.code).toBe("COMMAND_CAPABILITY_UNAVAILABLE");

    const unknown = createPolicy("unknown");
    const unknownToken = await claim(unknown.fixture, "tab-a", "conv-1");

    // An unread advertisement is not a promise: it is refused with its own
    // wording, because "not reported yet" and "not offered" are different.
    expect(
      unknown.check({
        sender: unknown.fixture.sender,
        call: reloadCall("agent-a", "conv-1"),
        binding: unknownToken,
      })?.detail,
    ).toContain("has not reported");
  });

  it("accepts a current claim with a matching scope and an offered command", async () => {
    const { fixture, check } = createPolicy("supported");
    const token = await claim(fixture, "tab-a", "conv-1");

    expect(
      check({
        sender: fixture.sender,
        call: reloadCall("agent-a", "conv-1"),
        binding: token,
      }),
    ).toBeNull();
  });
});

describe("the claim channel", () => {
  /** A recording `ipcMain`, holding the handler the channel registered. */
  function createFakeIpc(): {
    ipc: Parameters<typeof registerConversationBindIpc>[0]["ipc"];
    handler: () => (event: unknown, payload: unknown) => unknown;
  } {
    let registered: ((event: unknown, payload: unknown) => unknown) | null = null;

    const ipc = {
      handle: (channel: string, listener: (event: unknown, payload: unknown) => unknown) => {
        expect(channel).toBe(BRIDGE_CHANNEL_NAMES.conversationBind);
        registered = listener;
      },
      removeHandler: () => undefined,
    };

    return {
      ipc: ipc as unknown as Parameters<typeof registerConversationBindIpc>[0]["ipc"],
      handler: () => {
        if (registered === null) throw new Error("no handler was registered");

        return registered;
      },
    };
  }

  /** The channel over a fresh fixture, plus the handler it registered. */
  function createChannel() {
    const fixture = createFixture();
    const fake = createFakeIpc();

    registerConversationBindIpc({
      ipc: fake.ipc,
      bindings: fixture.bindings,
      ledger: fixture.ledger,
    });

    return { fixture, call: fake.handler() };
  }

  it("answers a verified claim with a token", async () => {
    const { fixture, call } = createChannel();

    const reply = await call(
      { sender: fixture.sender },
      { kind: "claim", tabId: "tab-a", agentId: "agent-a", conversationId: "conv-1" },
    );

    expect(reply).toMatchObject({ ok: true });
    // Opaque: the answer carries no pair for a caller to reuse as its own.
    expect(JSON.stringify(reply)).not.toContain("conv-1");
  });

  it("answers an unverified pair with a refusal rather than a throw", async () => {
    const { fixture, call } = createChannel();

    const reply = await call(
      { sender: fixture.sender },
      { kind: "claim", tabId: "tab-a", agentId: "agent-a", conversationId: "conv-9" },
    );

    // A page is mounting here; a rejection would surface as an unhandled one.
    expect(reply).toEqual({ ok: false, reason: "unverified-target" });
  });

  it("answers a malformed request in the same shape", async () => {
    const { fixture, call } = createChannel();

    expect(await call({ sender: fixture.sender }, { kind: "claim" })).toEqual({
      ok: false,
      reason: "malformed-request",
    });
    expect(await call({ sender: fixture.sender }, null)).toEqual({
      ok: false,
      reason: "malformed-request",
    });
  });

  it("names each open pair once, for the request a handover re-issues", async () => {
    const fixture = createFixture();
    const ledgerKey = fixture.ledger.keyOf(fixture.sender) ?? "";
    const generation = fixture.ledger.generationOf(fixture.sender);

    for (const tabId of ["tab-a", "tab-b"]) {
      await fixture.bindings.claim({
        senderKey: ledgerKey,
        generation,
        tabId,
        agentId: "agent-a",
        conversationId: "conv-1",
      });
    }

    await fixture.bindings.claim({
      senderKey: ledgerKey,
      generation,
      tabId: "tab-c",
      agentId: "agent-a",
      conversationId: "conv-2",
    });

    // Two panes on one conversation are one request, because the engine answers per
    // pair; a third pane on another conversation is a second one.
    expect(fixture.bindings.pairs()).toEqual([
      { agentId: "agent-a", conversationId: "conv-1" },
      { agentId: "agent-a", conversationId: "conv-2" },
    ]);
  });

  it("names no pair once the engine that verified them is gone", async () => {
    const fixture = createFixture();

    await fixture.bindings.claim({
      senderKey: fixture.ledger.keyOf(fixture.sender) ?? "",
      generation: fixture.ledger.generationOf(fixture.sender),
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    fixture.bindings.revokeAll("engine-handover");

    // A claim verified by one engine says nothing about the next one, so there is
    // no pair left to re-ask on its behalf.
    expect(fixture.bindings.pairs()).toEqual([]);
  });

  it("re-verifies a claim a restarted engine revoked, and issues a new token", async () => {
    const fixture = createFixture();
    const ledgerKey = fixture.ledger.keyOf(fixture.sender) ?? "";
    const generation = fixture.ledger.generationOf(fixture.sender);

    const first = await fixture.bindings.claim({
      senderKey: ledgerKey,
      generation,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    expect(first.ok).toBe(true);
    // One listing answer so far: the first claim.
    expect(fixture.verifier.calls).toHaveLength(1);

    // The engine behind those claims went away, and a restarted one has its own
    // answers. Every token this process issued is now meaningless.
    fixture.bindings.revokeAll("engine-gone");

    expect(fixture.bindings.pairs()).toEqual([]);

    // The pane did not move, so it states the same pair again -- and the main
    // process asks the engine again rather than restoring anything from the
    // renderer's word. The cache was dropped with the claims, which is why this is
    // a second question.
    const second = await fixture.bindings.claim({
      senderKey: ledgerKey,
      generation,
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    expect(fixture.verifier.calls).toHaveLength(2);
    expect(second.ok).toBe(true);
    expect(second.ok && second.token).not.toBe(first.ok && first.token);

    // The old token is dead: a claim the new engine never verified cannot be spent.
    expect(fixture.bindings.resolve(ledgerKey, generation, first.ok ? first.token : "")).toBeNull();
    expect(
      fixture.bindings.resolve(ledgerKey, generation, second.ok ? second.token : ""),
    ).not.toBeNull();
  });

  it("refuses a request from a sender it cannot name", async () => {
    const { fixture, call } = createChannel();

    const reply = await call(
      { sender: null },
      { kind: "claim", tabId: "tab-a", agentId: "agent-a", conversationId: "conv-1" },
    );

    expect(reply).toEqual({ ok: false, reason: "unusable-sender" });
  });

  it("reports the pair a verified claim bound, for the device-state request", async () => {
    const fixture = createFixture();
    const fake = createFakeIpc();
    const claimed: Array<{ agentId: string; conversationId: string }> = [];

    registerConversationBindIpc({
      ipc: fake.ipc,
      bindings: fixture.bindings,
      ledger: fixture.ledger,
      onClaimed: (binding) => claimed.push(binding),
    });

    await fake.handler()(
      { sender: fixture.sender },
      { kind: "claim", tabId: "tab-a", agentId: "agent-a", conversationId: "conv-1" },
    );

    // The pair reported is the one verified against the engine, which is the only
    // moment a pane's conversation is a fact rather than a claim. What the shell
    // does with it -- asking the engine for the device state -- is the session
    // adapter's case; here the hand-off is what is pinned.
    expect(claimed).toEqual([{ agentId: "agent-a", conversationId: "conv-1" }]);
  });

  it("reports nothing for a pair it refused or a bare release", async () => {
    const fixture = createFixture();
    const fake = createFakeIpc();
    const claimed: unknown[] = [];

    registerConversationBindIpc({
      ipc: fake.ipc,
      bindings: fixture.bindings,
      ledger: fixture.ledger,
      onClaimed: (binding) => claimed.push(binding),
    });

    await fake.handler()(
      { sender: fixture.sender },
      { kind: "claim", tabId: "tab-a", agentId: "agent-a", conversationId: "conv-9" },
    );
    await fake.handler()({ sender: fixture.sender }, { kind: "release", token: "nothing" });

    // A refused claim must not cause a request: there is no verified pair to ask
    // about, and asking would make the refusal meaningless.
    expect(claimed).toEqual([]);
  });

  it("drops the claim a released token named", async () => {
    const { fixture, call } = createChannel();

    const claimed = (await call(
      { sender: fixture.sender },
      { kind: "claim", tabId: "tab-a", agentId: "agent-a", conversationId: "conv-1" },
    )) as { ok: true; token: string };

    expect(
      await call({ sender: fixture.sender }, { kind: "release", token: claimed.token }),
    ).toEqual({ ok: true });
    expect(
      fixture.bindings.resolve(fixture.ledger.keyOf(fixture.sender) ?? "", 0, claimed.token),
    ).toBeNull();
  });
});

/**
 * A dropped link, seen from the registry the shell actually holds.
 *
 * The recovery has to name the panes that are still open, and the registry is the
 * only thing that knows them: the page did not move, so it will not send a claim.
 * The wiring below is the shell's own, and the pair it asks for is the one the
 * bind channel verified -- not one this test stated.
 */
describe("a dropped link with a verified pane still open", () => {
  it("asks for the pair the registry holds, and the reading comes from that answer", async () => {
    const fixture = createFixture();
    const ledgerKey = fixture.ledger.keyOf(fixture.sender) ?? "";

    const claimed = await fixture.bindings.claim({
      senderKey: ledgerKey,
      generation: fixture.ledger.generationOf(fixture.sender),
      tabId: "tab-a",
      agentId: "agent-a",
      conversationId: "conv-1",
    });

    expect(claimed.ok).toBe(true);

    // The same wiring the shell builds, over a store whose answer this engine
    // double sets when it is asked.
    const answers = new Map<string, string>();
    const asked: Array<{ agentId?: string; conversationId?: string }> = [];

    const session = createSessionWiring({
      store: {
        select: (request: { params?: { agentId?: string } }) => ({
          value: answers.get(request.params?.agentId ?? "") ?? "unknown",
        }),
        rebase: () => undefined,
      } as unknown as Parameters<typeof createSessionWiring>[0]["store"],
      send: () => undefined,
      reloadInvoke: (call: CommandCall): Promise<CommandReply> => {
        asked.push({
          agentId: call.runtime?.agent_id ?? "",
          conversationId: call.runtime?.conversation_id ?? "",
        });

        // The device status the request causes, on the scope it named.
        answers.set(call.runtime?.agent_id ?? "", "supported");

        return Promise.resolve({ ok: true, completion: "answered", data: {} } as CommandReply);
      },
    });

    session.agentLinkClosed("agent-a", {
      requested: false,
      pairs: fixture.bindings.pairs(),
    });

    await Promise.resolve();

    // One request, for the verified pair, produced from the registry alone.
    expect(asked).toEqual([{ agentId: "agent-a", conversationId: "conv-1" }]);
    expect(session.availabilityOf("agent-a")).toBe("supported");

    session.dispose();
  });
});
