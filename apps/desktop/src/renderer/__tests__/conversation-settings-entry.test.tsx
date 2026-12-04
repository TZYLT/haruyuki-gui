// @vitest-environment jsdom
/**
 * The settings entry the desktop pane's transport carries.
 *
 * The settings page is another tab in the same frame, so its provider is not a
 * parent of the conversation page. These cases mount the real transport host --
 * the normal entry, with no settings provider anywhere -- and check the entry the
 * command slot publishes: the pane's pair, the served generation, the routes the
 * settings page draws, and the one working-directory write `/cd` uses, taken
 * from the same settings channel the settings page itself uses.
 *
 * Why the claim is the subject of several cases
 *   The main process authorises a scoped write against the pair it verified, not
 *   against a pair a request restates. A conversation opened from the native
 *   tree can be on screen before the window's own remembered pair has moved, and
 *   the pane's claim is the only record that names the conversation actually
 *   shown. These cases therefore treat a write that arrives without the claim as
 *   the defect: the fake main refuses it exactly as the real one does, so a route
 *   that stopped presenting the claim would go red here rather than in the
 *   window. Nothing here starts a host: the bridge is a fake that answers the
 *   settings verbs and the pane bind the route needs.
 */

import { act, render, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useConversationTransport, type ConversationCommandTransport } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { SETTINGS_CHANNELS } from "../../shared/channels/settings.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";
import type { SessionCommandPorts } from "../workspace-session-command-transport.js";

/** The pair the window resolved. */
const PAIR = { agentId: "agent-1", conversationId: "conv-1" };

/** The connection generation the host says it serves. */
const GENERATION = 7;

/** A working directory with a space in an isolated segment, as a reader can choose one. */
const SPACED_CWD = "C:/isolated dir/nested fold/work";

/** One working-directory write's request, as the fake main sees it. */
interface CwdRequest {
  readonly scope: { readonly agentId: string; readonly conversationId: string };
  readonly generation: number;
  readonly cwd: string;
}

/** One settings envelope, as the fake main reads it. */
interface SettingsEnvelope {
  readonly action?: unknown;
  readonly claim?: unknown;
  readonly request?: unknown;
}

/**
 * The window bridge the route reads, and the mock its calls are recorded on.
 *
 * Production has one preload surface on the window and every renderer module
 * reads it; the host is given the same invoke as a prop, so the fake is installed
 * where both read it.
 */
const invoke = vi.fn();
const bridge: TransportBridge = { invoke };

/** How many claims the fake main has issued. */
let claimsIssued = 0;

/** Whether the fake main refuses the next write as a claim it does not hold. */
let refuseClaim = false;

/** The reading a successful write answers with, in the page's own shape. */
function readingOf(request: CwdRequest) {
  return {
    scope: request.scope,
    generation: request.generation,
    cwd: request.cwd,
    cwdRevision: 2,
    rules: { state: "none" },
    permissionMode: null,
    toolsets: { state: "absent" },
    toolsetPreference: null,
  };
}

/**
 * Answer the two settings verbs the route needs, plus the pane bind it claims on.
 *
 * The write is refused unless the envelope carries the token this main issued,
 * which is the contract the real boundary enforces: a pair in the request is not
 * an authorisation, and the fake must not be more permissive than the real one or
 * these cases would pass on a route that dropped the claim.
 */
function answerMain(channel: string, payload?: unknown): unknown {
  if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
    // A release travels on the same channel; only a claim is issued a token.
    if ((payload as { kind?: unknown } | undefined)?.kind !== "claim") return { ok: true };

    claimsIssued += 1;

    return { ok: true, token: `claim-${String(claimsIssued)}` };
  }

  if (channel !== SETTINGS_CHANNELS.invoke) return { ok: false };

  const body = payload as SettingsEnvelope;

  if (body.action === "context") return { scope: PAIR, generation: GENERATION };

  if (body.action === "writeCwd") {
    if (refuseClaim) {
      return {
        ok: false,
        failure: { phase: "save", detail: "the pane claim is not current in this window" },
      };
    }

    if (typeof body.claim !== "string") {
      return {
        ok: false,
        failure: { phase: "save", detail: "the request presents no pane claim" },
      };
    }

    return { ok: true, value: readingOf(body.request as CwdRequest) };
  }

  return { ok: false };
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (channel: string, payload?: unknown) =>
    answerMain(channel, payload),
  );
  claimsIssued = 0;
  refuseClaim = false;
  window.haruyuki = { invoke, on: () => () => undefined, channelAllowlist: [] };
});

afterEach(() => {
  delete window.haruyuki;
});

/** A session family that advertises nothing, so the slot exists for the route. */
function sessionPorts(): SessionCommandPorts {
  return {
    create: async () => ({ status: "refused", agentId: null, code: "unavailable" }),
    resume: async () => ({
      status: "refused",
      agentId: null,
      code: "unavailable",
      reason: null,
    }),
    open: () => undefined,
    readHistory: async () => ({ blocks: [], hasMore: false, cursor: null, error: null }),
    currentAgentId: () => PAIR.agentId,
  };
}

/** What one mounted host published. */
let published: ConversationCommandTransport | undefined;

/** Publish the slot the page reads, so a case can inspect it. */
function Capture(): ReactElement | null {
  const transport = useConversationTransport();

  published = transport.commands;

  return null;
}

/** The pane host one case mounts, with the pair a rerender can change. */
function paneHost(pair: { agentId: string; conversationId: string }): ReactElement {
  return (
    <ConversationTransportHost
      bridge={bridge}
      tabId="pane-tab"
      agentId={pair.agentId}
      conversationId={pair.conversationId}
      sessionCommands={sessionPorts()}
    >
      <Capture />
    </ConversationTransportHost>
  );
}

/**
 * Mount the host over the fake bridge and wait for the route to reach the slot.
 *
 * @returns the render result, so a case can re-bind the pane
 */
async function mountHost(): Promise<ReturnType<typeof render>> {
  published = undefined;

  const mounted = render(paneHost(PAIR));

  await waitFor(() => {
    expect(published?.settings?.generation).toBe(GENERATION);
  });

  return mounted;
}

/**
 * Wait until the pane's claim has been issued and recorded by the host.
 *
 * The claim arrives after the first render, in a promise callback the host reads
 * at request time rather than in render; flushing the microtask queue is what
 * makes the press see the token.
 */
async function waitForClaim(count: number): Promise<void> {
  await waitFor(() => {
    expect(claimsIssued).toBe(count);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

/** The write the route published, or a throw, because a missing one fails the case. */
function cwdWrite(): NonNullable<
  NonNullable<ConversationCommandTransport["settings"]>["writeCwd"]
> {
  const write = published?.settings?.writeCwd;

  if (write === undefined) throw new Error("the route stated no working-directory write");

  return write;
}

describe("the desktop settings route on a pane's command slot", () => {
  it("states the pane's pair, the served generation and the routes it opens", async () => {
    await mountHost();

    expect(published?.settings).toMatchObject({
      scope: PAIR,
      generation: GENERATION,
      sections: { secrets: true, experiments: true, compaction: true },
    });
  });

  it("presents the pane's verified claim with the working-directory write", async () => {
    await mountHost();
    await waitForClaim(1);

    await expect(
      cwdWrite()({ scope: PAIR, generation: GENERATION, cwd: SPACED_CWD }),
    ).resolves.toMatchObject({ ok: true, value: { cwd: SPACED_CWD } });

    expect(invoke).toHaveBeenCalledWith(SETTINGS_CHANNELS.invoke, {
      action: "writeCwd",
      claim: "claim-1",
      request: { scope: PAIR, generation: GENERATION, cwd: SPACED_CWD },
    });
  });

  it("reads the claim at request time, after the pane re-binds to another conversation", async () => {
    const mounted = await mountHost();
    await waitForClaim(1);

    const next = { agentId: PAIR.agentId, conversationId: "conv-2" };

    mounted.rerender(paneHost(next));
    await waitFor(() => {
      expect(published?.settings?.scope).toEqual(next);
    });
    await waitForClaim(2);

    await expect(
      cwdWrite()({ scope: next, generation: GENERATION, cwd: SPACED_CWD }),
    ).resolves.toMatchObject({ ok: true });

    expect(invoke).toHaveBeenLastCalledWith(SETTINGS_CHANNELS.invoke, {
      action: "writeCwd",
      claim: "claim-2",
      request: { scope: next, generation: GENERATION, cwd: SPACED_CWD },
    });
  });

  it("reports the main process refusal and never retries the write without the claim", async () => {
    await mountHost();
    await waitForClaim(1);

    refuseClaim = true;

    const result = await cwdWrite()({ scope: PAIR, generation: GENERATION, cwd: SPACED_CWD });

    expect(result).toMatchObject({
      ok: false,
      failure: { phase: "save", detail: "the pane claim is not current in this window" },
    });

    const writes = invoke.mock.calls.filter(
      (call) =>
        call[0] === SETTINGS_CHANNELS.invoke &&
        (call[1] as SettingsEnvelope | undefined)?.action === "writeCwd",
    );

    expect(writes).toHaveLength(1);
    expect((writes[0]?.[1] as SettingsEnvelope).claim).toBe("claim-1");
  });

  it("leaves every conversation path the host's own family advertises", async () => {
    await mountHost();

    // The route is data, not a second command family: `/cd` is added by the page
    // layer that reads the route, and the host's slot keeps its own answer.
    expect(published?.supports("cd")).toBe(false);
  });
});
