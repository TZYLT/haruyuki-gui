/**
 * The working-directory write the settings channel accepts from a conversation
 * pane, and the claim that authorises it.
 *
 * Why these cases mount the real boundary and the real actions
 *   The defect this covers is a pair mismatch, not a decoding bug: the pane names
 *   the conversation on screen, while the process still remembers the pair it
 *   bound before. Testing the IPC with a fake action set would prove only that a
 *   decoded request reaches a spy. These cases build the production action set
 *   over a recording command port, mount the real registrar, and drive one
 *   `writeCwd` request through the same rename, scope check, engine write and
 *   readback the window performs -- so a claim that is not resolved, or a write
 *   that lands on the remembered pair, is visible in the engine calls.
 *
 * Why the fake engine emits a device status
 *   The settings action confirms a write by asking the engine to re-state the
 *   scope and waiting for the status frame that names it. The fake port answers
 *   `conversation.sync` with exactly that frame, carrying the directory the
 *   preceding `device.setState` set. A reading can therefore only come back when
 *   the write was addressed to the claimed pair.
 */

import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply, MergerChange } from "@haruyuki/core";

import { createSettingsActions } from "../settings-actions.js";
import { registerSettingsActionsIpc } from "../settings-actions-ipc.js";
import { SETTINGS_CHANNELS } from "../../../shared/channels/settings.js";

/** The pair the pane shows, and the one the process still remembers. */
const PANE = { agentId: "agent-1", conversationId: "conversation-on-screen" } as const;
const REMEMBERED = { agentId: "agent-1", conversationId: "conversation-remembered" } as const;

/** A second pane, for the case where the claim moves. */
const OTHER = { agentId: "agent-2", conversationId: "conversation-other" } as const;

/** A directory with a space in an isolated segment, as the reader typed it. */
const SPACED_CWD = "C:/isolated dir/nested fold/work";

/** The generation both sides serve. */
const GENERATION = 7;

/** The token the fake main issues for the pane's claim. */
const TOKEN = "pane-claim-1";

/** One registered handler, with the two methods the registrar uses. */
class FakeIpc {
  readonly handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();

  handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  async invoke(payload: unknown, sender: unknown = { id: 1 }): Promise<unknown> {
    const handler = this.handlers.get(SETTINGS_CHANNELS.invoke);

    if (handler === undefined) throw new Error("settings handler is not registered");

    return await handler({ sender }, payload);
  }
}

/** An answered command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One mounted boundary: the IPC, the engine calls and the claim table. */
interface Rig {
  readonly ipc: FakeIpc;
  readonly calls: CommandCall[];
  /** Resolve a token the fake main currently holds to its pair. */
  readonly accept: (token: string, pair: { agentId: string; conversationId: string }) => void;
  /** Forget a token, which is what a released or replaced claim looks like. */
  readonly release: (token: string) => void;
}

/**
 * Mount the production settings actions and the real IPC boundary.
 *
 * @param options whether the engine answers a readback, and the pair it writes
 * @returns the IPC, the recorded engine calls and the claim table
 */
function mount(options: { readonly readback?: boolean; readonly pane?: typeof PANE } = {}): Rig {
  const pane = options.pane ?? PANE;
  const ipc = new FakeIpc();
  const calls: CommandCall[] = [];
  const claims = new Map<string, { agentId: string; conversationId: string }>();
  const listeners = new Set<(change: MergerChange) => void>();

  claims.set(TOKEN, pane);

  /** The directory the fake engine currently reports for the pane. */
  let cwd: string | null = "C:/before";
  let cwdRevision = 1;

  /** Emit one device status for the scope a request named. */
  function emitStatus(runtime: NonNullable<CommandCall["runtime"]>): void {
    const change = {
      kind: "state.device",
      value: {
        runtime,
        event_seq: 1,
        device_status: {
          current_working_directory: cwd,
          cwd_revision: cwdRevision,
          permission_mode_locked: false,
        },
      },
    } as unknown as MergerChange;

    for (const listener of listeners) listener(change);
  }

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    if (call.capability === "conversation.sync") {
      // The engine emits the replay before it answers; that order is what makes
      // the frame this write's confirmation instead of traffic already travelling.
      if (options.readback !== false && call.runtime !== undefined) emitStatus(call.runtime);

      return answered({});
    }

    if (call.capability === "device.setState") {
      const payload = call.body["payload"] as { cwd?: unknown } | undefined;

      if (typeof payload?.cwd === "string") {
        cwd = payload.cwd;
        cwdRevision += 1;
      }

      return answered({});
    }

    return answered({});
  };

  const actions = createSettingsActions({
    invoke,
    changes: {
      subscribe: (callback) => {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    // The defect: this process still remembers a pair the pane is not showing.
    currentScope: () => REMEMBERED,
    generation: () => GENERATION,
    rememberConversation: () => undefined,
    noticePath: path.join(os.tmpdir(), `haruyuki-notices-${String(Date.now())}-claim.json`),
  });

  registerSettingsActionsIpc({
    ipc,
    actions,
    ledger: { keyOf: (sender) => (sender === null ? null : "window-1") },
    currentScope: () => REMEMBERED,
    generation: () => GENERATION,
    // The real rule: a token resolves only when this process holds it for the
    // window that presented it.
    resolveClaim: (_sender, senderKey, token) =>
      senderKey === "window-1" ? (claims.get(token) ?? null) : null,
  });

  return {
    ipc,
    calls,
    accept: (token, pair) => {
      claims.set(token, pair);
    },
    release: (token) => {
      claims.delete(token);
    },
  };
}

/** One working-directory write, as the page sends it. */
function write(
  rig: Rig,
  request: {
    readonly scope: { agentId: string; conversationId: string };
    readonly generation?: number;
    readonly cwd?: string;
    readonly claim?: string;
  },
): Promise<unknown> {
  const { claim = TOKEN, generation = GENERATION, cwd = SPACED_CWD, scope } = request;

  return rig.ipc.invoke({
    action: "writeCwd",
    claim,
    request: { scope, generation, cwd },
  });
}

/** The engine calls that carried one pair, in the wire's own spelling. */
function callsFor(rig: Rig, pair: { agentId: string; conversationId: string }): CommandCall[] {
  return rig.calls.filter(
    (call) =>
      call.runtime?.agent_id === pair.agentId &&
      call.runtime.conversation_id === pair.conversationId,
  );
}

describe("a pane's working-directory write through the settings boundary", () => {
  it("writes and reads back the conversation the claim names, not the remembered pair", async () => {
    const rig = mount();

    const reply = await write(rig, { scope: PANE });

    // The path travels verbatim: the engine resolves it, not this process.
    expect(reply).toMatchObject({
      ok: true,
      value: { scope: PANE, generation: GENERATION, cwd: SPACED_CWD, cwdRevision: 2 },
    });

    const writes = rig.calls.filter((call) => call.capability === "device.setState");

    expect(writes).toHaveLength(1);
    expect(writes[0]?.runtime).toEqual({
      agent_id: PANE.agentId,
      conversation_id: PANE.conversationId,
    });
    expect((writes[0]?.body["payload"] as { cwd?: unknown }).cwd).toBe(SPACED_CWD);

    // The confirmation asked the claimed pair to re-state itself, and nothing
    // asked the remembered pair anything.
    expect(callsFor(rig, PANE).some((call) => call.capability === "conversation.sync")).toBe(true);
    expect(callsFor(rig, REMEMBERED)).toHaveLength(0);
  });

  it("refuses before the engine is asked when the claim has been released", async () => {
    const rig = mount();

    rig.release(TOKEN);

    const reply = await write(rig, { scope: PANE });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(rig.calls).toHaveLength(0);
  });

  it("refuses a request whose pair is not the claimed one instead of retargeting it", async () => {
    const rig = mount();

    const reply = await write(rig, { scope: REMEMBERED });

    // The claim is valid, but it names another conversation than the request.
    // Retargeting the write to the claim would hide the disagreement.
    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(rig.calls).toHaveLength(0);
  });

  it("refuses a write stamped for the previous connection before the engine is asked", async () => {
    const rig = mount();

    const reply = await write(rig, { scope: PANE, generation: GENERATION - 1 });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(rig.calls).toHaveLength(0);
  });

  it("cannot spend an old pane's claim on the conversation its pane moved to", async () => {
    const rig = mount();

    rig.release(TOKEN);
    rig.accept("pane-claim-2", OTHER);

    // The old token with the old pair is the pane that is gone.
    await expect(write(rig, { scope: PANE, claim: TOKEN })).resolves.toMatchObject({ ok: false });
    expect(rig.calls).toHaveLength(0);

    // The re-bound pane's own claim is the one that writes, and it writes OTHER.
    const reply = await write(rig, { scope: OTHER, claim: "pane-claim-2" });

    expect(reply).toMatchObject({ ok: true, value: { scope: OTHER, cwd: SPACED_CWD } });
    expect(callsFor(rig, PANE)).toHaveLength(0);
    expect(callsFor(rig, OTHER).length).toBeGreaterThan(0);
  });

  it("reports an unconfirmed effect, never a confirmation, when no readback arrives", async () => {
    // One second: the settle window the action waits for a status it will never get.
    const rig = mount({ readback: false });

    const reply = await write(rig, { scope: PANE });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "effect", code: "no-status" } });
    // The write was sent before the reread failed; that is why the phase is
    // "effect" and not "save", and why the page keeps the reader's draft.
    expect(rig.calls.filter((call) => call.capability === "device.setState")).toHaveLength(1);
  });
});
