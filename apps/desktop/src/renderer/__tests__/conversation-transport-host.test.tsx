// @vitest-environment jsdom
/**
 * The owner a compaction prepare travels with.
 *
 * The page deliberately does not know which agent owns the conversation it
 * draws, so it asks its transport for a preview with an empty owner and expects
 * the shell to fill it in. The shell forgot to: the request reached the main
 * process without an `agentId`, and the check on that side refused it, so
 * `/compact` answered "the compaction request is not valid" and never ran.
 *
 * What is checked here is the posted payload, not a private helper: the page's
 * empty owner becomes the window's, a caller that does name an owner keeps it,
 * and a window whose runtime resolved no owner posts nothing at all rather than
 * earning a refusal that blames the wrong thing.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { CompactionPhase } from "@haruyuki/core/compaction";
import { useConversationTransport, type ReloadCommandResult } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { conversationModelBridge } from "../conversation-model-bridge.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";
import { createReloadAvailabilityStore } from "../reload-availability.js";
import { engineReady } from "../runtime-wiring.js";

/** The conversation these cases compact. */
const CONVERSATION = "conversation-1";

/** The owner the window settled on. */
const WINDOW_OWNER = "agent-1";

/** An owner a page states itself, distinct from the window's so an override shows. */
const PAGE_OWNER = "agent-2";

it("shares a pending model write across mirrors while keeping another home writable", async () => {
  let finish!: (value: unknown) => void;
  const invoke = vi.fn(
    () =>
      new Promise<unknown>((resolve) => {
        finish = resolve;
      }),
  );
  const bridge = { invoke };
  const source = conversationModelBridge(bridge, "source-token", "home-a/agent/conversation");
  const mirror = conversationModelBridge(bridge, "mirror-token", "home-a/agent/conversation");
  const otherHome = conversationModelBridge(bridge, "other-token", "home-b/agent/conversation");
  const listener = vi.fn();
  const unsubscribe = mirror.subscribe(listener);
  const selection = { model_id: "model-max", model_handle: "provider/model" };

  const running = source.write(selection);
  expect(mirror.isWriting()).toBe(true);
  expect(otherHome.isWriting()).toBe(false);
  await expect(mirror.write(selection)).resolves.toMatchObject({ ok: false });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(BRIDGE_CHANNEL_NAMES.conversationModel, {
    token: "source-token",
    action: "write",
    selection,
  });
  finish({
    ok: true,
    value: { handle: selection.model_handle, effort: "max", scope: "conversation" },
  });
  await expect(running).resolves.toMatchObject({ ok: true });
  expect(mirror.isWriting()).toBe(false);
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
});

/**
 * A page stub that asks its transport for one preview when clicked.
 *
 * Mounting the real host and reading its context is the point: a helper exported
 * for a test would prove nothing about what a page's call carries.
 *
 * @param props the owner the caller states, and where the phase goes
 * @returns the trigger
 */
function PrepareProbe({
  owner,
  onPhase,
}: {
  readonly owner: string;
  readonly onPhase: (phase: CompactionPhase) => void;
}): ReactElement {
  const transport = useConversationTransport();

  return (
    <button
      type="button"
      onClick={() => {
        const prepare = transport.compact?.prepare;

        if (prepare === undefined) throw new Error("the window offered no compaction transport");

        void prepare({ conversationId: CONVERSATION, agentId: owner }).then(onPhase);
      }}
    >
      prepare
    </button>
  );
}

/** A bridge whose compaction channel answers one given value. */
function makeBridge(reply: unknown = { ok: false, code: "REJECTED" }): {
  readonly bridge: TransportBridge;
  readonly invoke: ReturnType<typeof vi.fn>;
} {
  const invoke = vi.fn().mockResolvedValue(reply);
  const bridge: TransportBridge = { invoke };

  return { bridge, invoke };
}

/**
 * Mount the host over one probe and click it once.
 *
 * @param windowOwner the owner the shell resolved, or `null` before it did
 * @param callerOwner the owner the probe's own call states
 * @param bridge the fake bridge
 * @param onPhase where the answered phase goes
 * @returns the mock the bridge records calls on
 */
async function prepareOnce(
  windowOwner: string | null,
  callerOwner: string,
  bridge: TransportBridge,
  onPhase: (phase: CompactionPhase) => void,
): Promise<void> {
  render(
    <ConversationTransportHost bridge={bridge} conversationId={CONVERSATION} agentId={windowOwner}>
      <PrepareProbe owner={callerOwner} onPhase={onPhase} />
    </ConversationTransportHost>,
  );

  await act(async () => {
    fireEvent.click(screen.getByText("prepare"));
  });
}

describe("a compaction prepare's owner", () => {
  it("posts the window's agent when the caller states none", async () => {
    const { bridge, invoke } = makeBridge();

    await prepareOnce(WINDOW_OWNER, "", bridge, () => undefined);

    expect(invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.compaction, {
      operation: "prepare",
      conversationId: CONVERSATION,
      agentId: WINDOW_OWNER,
    });
  });

  it("keeps the caller's own agent rather than overriding it", async () => {
    const { bridge, invoke } = makeBridge();

    await prepareOnce(WINDOW_OWNER, PAGE_OWNER, bridge, () => undefined);

    expect(invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.compaction, {
      operation: "prepare",
      conversationId: CONVERSATION,
      agentId: PAGE_OWNER,
    });
  });

  it("posts nothing and fails when the runtime resolved no owner", async () => {
    const { bridge, invoke } = makeBridge();
    const onPhase = vi.fn();

    await prepareOnce(null, "", bridge, onPhase);
    await waitFor(() => expect(onPhase).toHaveBeenCalledTimes(1));

    // The check in the main process refuses an ownerless prepare with a sentence
    // about the request's shape. Nothing was sent, so that is not what the reader
    // is told: the phase names the missing owner instead.
    expect(invoke).not.toHaveBeenCalled();
    expect(onPhase).toHaveBeenCalledWith({
      kind: "failed",
      failure: {
        kind: "unknown",
        commandCode: null,
        engineText: "this window has no resolved owner for the conversation it shows",
      },
    });
  });
});

describe("a compaction reply whose verdict is not a boolean", () => {
  /** A preview the parser accepts, so only the verdict can decide the phase. */
  const PREVIEW = {
    prepare_id: "prep-1",
    topic_report: {
      model: "deepseek/deepseek-flash",
      overview: "",
      blocks: [
        {
          index: 1,
          title: null,
          created_by: null,
          message_count: 2,
          tokens: 456,
          starts_at: "2026-11-25T10:44:54.290Z",
        },
      ],
      suggestion_index: 1,
      degraded: false,
    },
  };

  /** The phase an unreadable answer must produce, whatever it claimed. */
  const UNREADABLE = {
    kind: "failed",
    failure: { kind: "unknown", commandCode: "REJECTED", engineText: null },
  };

  it("still reads a real true as the success it is", async () => {
    const { bridge } = makeBridge({ ok: true, completion: "answered", data: PREVIEW });
    const onPhase = vi.fn();

    await prepareOnce(WINDOW_OWNER, "", bridge, onPhase);
    await waitFor(() => expect(onPhase).toHaveBeenCalledTimes(1));

    expect(onPhase.mock.calls[0]?.[0]).toMatchObject({ kind: "preview" });
  });

  it("still reads a real false as the refusal it is, with the engine's code", async () => {
    const { bridge } = makeBridge({ ok: false, code: "TIMEOUT", detail: "timed out" });
    const onPhase = vi.fn();

    await prepareOnce(WINDOW_OWNER, "", bridge, onPhase);
    await waitFor(() => expect(onPhase).toHaveBeenCalledTimes(1));

    expect(onPhase.mock.calls[0]?.[0]).toMatchObject({
      kind: "failed",
      failure: { kind: "unknown", commandCode: "TIMEOUT" },
    });
  });

  // `"false"` is in here on purpose: it is truthy, and a truthiness test would
  // have read it as success. It is not a refusal either -- this layer has no
  // verdict to act on, so it takes the same unreadable branch as the rest.
  const unreadableVerdicts: ReadonlyArray<readonly [string, unknown]> = [
    ['the string "true"', "true"],
    ['the string "false"', "false"],
    ["the number 1", 1],
    ["the number 0", 0],
    ["an object", {}],
    ["an array", []],
    ["undefined", undefined],
  ];

  it.each(unreadableVerdicts)(
    "reads %s as unreadable, never as a verdict",
    async (label, verdict) => {
      const { bridge } = makeBridge({ ok: verdict, completion: "answered", data: PREVIEW });
      const onPhase = vi.fn();

      await prepareOnce(WINDOW_OWNER, "", bridge, onPhase);
      await waitFor(() => expect(onPhase).toHaveBeenCalledTimes(1));

      // Nothing about the answer is used to fill a preview: the phase is a failure
      // the reader can retry from, not an empty preview presented as the engine's.
      expect(onPhase.mock.calls[0]?.[0], label).toEqual(UNREADABLE);
    },
  );

  it("reads a reply that carries no verdict at all the same way", async () => {
    const { bridge } = makeBridge({ completion: "answered", data: PREVIEW });
    const onPhase = vi.fn();

    await prepareOnce(WINDOW_OWNER, "", bridge, onPhase);
    await waitFor(() => expect(onPhase).toHaveBeenCalledTimes(1));

    expect(onPhase.mock.calls[0]?.[0]).toEqual(UNREADABLE);
  });
});

/**
 * A pane whose binding was revoked by a restart, without the pane moving.
 *
 * The defect this covers: a restart clears every claim in the main process, and a
 * pane whose agent and conversation did not change has nothing that would make it
 * ask again -- so it kept no binding and refused an action the user can plainly see.
 * The signal it follows now is the shell's own engine flag, and what is checked here
 * is the whole consequence rather than the flag: the pane claims again, and the
 * reload it then runs carries the token from the *new* claim.
 */
describe("a pane that outlives a restart", () => {
  /** A bridge that grants claims in order and answers a reload. */
  function createRestartBridge(): {
    readonly bridge: TransportBridge;
    readonly invoke: ReturnType<typeof vi.fn>;
    readonly issued: string[];
  } {
    const issued: string[] = [];
    let claims = 0;

    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
        const request = payload as { readonly kind?: string };

        if (request.kind === "release") return { ok: true };

        claims += 1;

        const token = `token-${String(claims)}`;

        issued.push(token);

        return { ok: true, token };
      }

      if (channel === BRIDGE_CHANNEL_NAMES.commandInvoke) {
        return { ok: true, completion: "answered", data: { output: "reloaded" } };
      }

      return { ok: false, code: "REJECTED" };
    });

    return { bridge: { invoke }, invoke, issued };
  }

  /** A page stub that runs the reload action and reports what it got. */
  function ReloadProbe({
    onResult,
  }: {
    readonly onResult: (result: ReloadCommandResult) => void;
  }): ReactElement {
    const transport = useConversationTransport();

    return (
      <button
        type="button"
        onClick={() => {
          const action = transport.reload;

          if (action === undefined) throw new Error("the pane offered no reload action");

          void action.run().then(onResult);
        }}
      >
        reload
      </button>
    );
  }

  /** How many claim requests one bridge recorded. */
  function claimCount(invoke: ReturnType<typeof vi.fn>): number {
    return invoke.mock.calls.filter(
      ([channel, payload]) =>
        channel === BRIDGE_CHANNEL_NAMES.conversationBind &&
        (payload as { readonly kind?: string }).kind === "claim",
    ).length;
  }

  /** The reload envelopes one bridge recorded, in order. */
  function reloadsOf(
    invoke: ReturnType<typeof vi.fn>,
  ): Array<{ readonly token: string; readonly agentId: string; readonly conversationId: string }> {
    return invoke.mock.calls
      .filter(([channel]) => channel === BRIDGE_CHANNEL_NAMES.commandInvoke)
      .map(
        ([, payload]) =>
          (
            payload as {
              readonly desktopReload?: {
                readonly token: string;
                readonly agentId: string;
                readonly conversationId: string;
              };
            }
          ).desktopReload,
      )
      .filter((envelope): envelope is NonNullable<typeof envelope> => envelope !== undefined);
  }

  it("claims again after the engine comes back, and runs the reload on the new token", async () => {
    const { bridge, invoke, issued } = createRestartBridge();

    // The shell's handshake is accepted and an engine was reachable when the pane
    // mounted; then it went away and came back. This is the sequence the main
    // process's revocation of every claim follows.
    engineReady.setBridgeAccepted();
    engineReady.setRuntimeReady(true);

    const results: ReloadCommandResult[] = [];
    const reload = createReloadAvailabilityStore({ bridge, instanceId: "reload" });

    render(
      <ConversationTransportHost
        bridge={bridge}
        conversationId={CONVERSATION}
        agentId={WINDOW_OWNER}
        tabId="tab-1"
        reload={reload}
      >
        <ReloadProbe onResult={(result) => results.push(result)} />
      </ConversationTransportHost>,
    );

    await waitFor(() => {
      expect(claimCount(invoke)).toBe(1);
    });

    // The runtime goes away. Nothing about the pane moved, which is the whole
    // problem: the claim it held is gone in the main process.
    act(() => {
      engineReady.setRuntimeReady(false);
    });

    // And comes back. Now the pane has to ask again -- and the main process verifies
    // the pair from scratch, which is why the second answer carries a new token.
    act(() => {
      engineReady.setRuntimeReady(true);
    });

    await waitFor(() => {
      // Mount, then the close, then the return: the pane asked again each time
      // rather than keeping a claim the main process had already dropped.
      expect(claimCount(invoke)).toBe(3);
    });

    await act(async () => {
      fireEvent.click(screen.getByText("reload"));
    });

    await waitFor(() => {
      expect(results).toHaveLength(1);
    });

    // The command ran, and it carried the token from the claim that is current --
    // the one the last answer issued, not the one the restart revoked.
    expect(reloadsOf(invoke)).toEqual([
      { token: issued.at(-1), agentId: WINDOW_OWNER, conversationId: CONVERSATION },
    ]);
    expect(issued.at(-1)).toBe("token-3");
    expect(results[0]).toEqual({ kind: "completed", output: "reloaded" });

    act(() => {
      engineReady.setRuntimeReady(false);
    });
  });
});
