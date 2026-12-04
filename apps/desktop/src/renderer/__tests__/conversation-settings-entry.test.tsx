// @vitest-environment jsdom
/**
 * The settings entry the desktop pane's transport carries.
 *
 * The settings page is another tab in the same frame, so its provider is not a
 * parent of the conversation page. These cases mount the real transport host --
 * the normal entry, with no settings provider anywhere -- and check that the
 * command slot it publishes states the settings pair, the generation and the one
 * working-directory write, taken from the same settings channel the settings page
 * itself uses. Nothing here starts a host: the bridge is a fake that answers the
 * two settings verbs the route needs.
 */

import { render, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useConversationTransport, type ConversationCommandTransport } from "@haruyuki/ui";

import { SETTINGS_CHANNELS } from "../../shared/channels/settings.js";
import { ConversationTransportHost, type TransportBridge } from "../conversation-transport-host.js";
import type { SessionCommandPorts } from "../workspace-session-command-transport.js";

/** The pair the window resolved. */
const PAIR = { agentId: "agent-1", conversationId: "conv-1" };

/** The connection generation the host says it serves. */
const GENERATION = 7;

/** One working-directory write's request, as the fake bridge sees it. */
interface CwdRequest {
  readonly scope: { readonly agentId: string; readonly conversationId: string };
  readonly generation: number;
  readonly cwd: string;
}

/**
 * The window bridge the route reads, and the mock its calls are recorded on.
 *
 * Production has one preload surface on the window and every renderer module
 * reads it; the host is given the same object as a prop, so the fake is installed
 * where both read it.
 */
const invoke = vi.fn();
const bridge: TransportBridge = { invoke };

/** Answer the two settings verbs the route needs, and refuse anything else. */
function answerSettings(channel: string, payload?: unknown): unknown {
  if (channel !== SETTINGS_CHANNELS.invoke) return { ok: false };

  const body = payload as { readonly action?: unknown; readonly request?: unknown };

  if (body.action === "context") return { scope: PAIR, generation: GENERATION };

  if (body.action === "writeCwd") {
    const request = body.request as CwdRequest;

    return {
      ok: true,
      value: {
        scope: request.scope,
        generation: request.generation,
        cwd: request.cwd,
        cwdRevision: 2,
        rules: { state: "none" },
        permissionMode: null,
        toolsets: { state: "absent" },
        toolsetPreference: null,
      },
    };
  }

  return { ok: false };
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(answerSettings);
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

/**
 * Mount the host over the fake bridge and wait for the route to reach the slot.
 *
 * @returns the invoke mock the bridge records calls on
 */
async function mountHost(): Promise<ReturnType<typeof vi.fn>> {
  invoke.mockReset();
  invoke.mockImplementation(answerSettings);
  published = undefined;

  render(
    <ConversationTransportHost bridge={bridge} {...PAIR} sessionCommands={sessionPorts()}>
      <Capture />
    </ConversationTransportHost>,
  );

  await waitFor(() => {
    expect(published?.settings?.generation).toBe(GENERATION);
  });

  return invoke;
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

  it("writes the working directory through the settings action channel", async () => {
    const invoke = await mountHost();

    const write = published?.settings?.writeCwd;

    if (write === undefined) throw new Error("the route stated no working-directory write");

    await expect(
      write({ scope: PAIR, generation: GENERATION, cwd: "C:/工作 dir" }),
    ).resolves.toMatchObject({ ok: true, value: { cwd: "C:/工作 dir" } });

    expect(invoke).toHaveBeenCalledWith(SETTINGS_CHANNELS.invoke, {
      action: "writeCwd",
      request: { scope: PAIR, generation: GENERATION, cwd: "C:/工作 dir" },
    });
  });

  it("leaves every conversation path the host's own family advertises", async () => {
    await mountHost();

    // The route is data, not a second command family: `/cd` is added by the page
    // layer that reads the route, and the host's slot keeps its own answer.
    expect(published?.supports("cd")).toBe(false);
  });
});
