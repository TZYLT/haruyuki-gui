/**
 * The panel's `/search` word in the extension host.
 *
 * These cases pin what this dispatcher decides on its own:
 *
 * - the paths it carries: the one search word, and nothing another owner answers;
 * - the scope it sends: the pair the host verified for this panel, as the
 *   request's runtime, with no widening flag anywhere on the wire;
 * - the line it refuses before the child is asked: a bare word, a widening, and a
 *   flag the tree does not declare;
 * - the receipts: rows addressed with their text, an empty answer stated as an
 *   empty search, an engine refusal carrying the engine's sentence, and a lost
 *   answer that is neither;
 * - the re-check: a row the engine placed outside the panel's agent refuses the
 *   whole answer instead of being printed.
 *
 * The payloads are synthetic, shaped like the recorded engine answers; no engine
 * is started and no editor is launched.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { panelCommandOwnerOf } from "../../shared/panel-command-actions.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import { createPanelCommandChain } from "../panel-command-chain.js";
import {
  SEARCH_COMMAND_ACTION_PATHS,
  createSearchCommandDispatch,
  createSearchCommandOwner,
} from "../search-command-dispatch.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;
const PAIR = { agentId: "agent-ada", conversationId: "conv-1" } as const;
const SCOPE_TEXT = `${PAIR.agentId}/${PAIR.conversationId}`;

/** One connected engine. */
const CONNECTED = { home: HOME, generation: GENERATION, phase: "connected" } as const;

/** The scope the panel command channel hands the dispatcher. */
const SCOPE: PanelCommandScope = {
  ...PAIR,
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

/** One successful engine answer with the given rows. */
function answer(rows: readonly Record<string, unknown>[]): CommandReply {
  return { ok: true, completion: "answered", data: { success: true, results: rows } };
}

/** One engine refusal with its own sentence. */
function refusal(text: string): CommandReply {
  return { ok: true, completion: "answered", data: { success: false, error: text } };
}

/** One readable result element. */
function row(messageId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    message_id: messageId,
    created_at: "2026-01-01T00:00:00.000Z",
    agent_id: PAIR.agentId,
    conversation_id: PAIR.conversationId,
    message_type: "user_message",
    content: "the quasar note",
    ...overrides,
  };
}

/** A dispatcher over a fake child, with one answer per call in order. */
function dispatchOf(
  answers: readonly CommandReply[],
  connection: { home: string; generation: number; phase: string } = CONNECTED,
): {
  readonly run: (path: string, args: string, scope?: PanelCommandScope) => Promise<CommandReply>;
  readonly handles: (path: string) => boolean;
  readonly calls: CommandCall[];
  readonly homes: string[];
} {
  const calls: CommandCall[] = [];
  const homes: string[] = [];
  let index = 0;

  const source: AgentCommandSource = {
    connection: () => connection,
    invoke: async (home: string, call: CommandCall): Promise<CommandReply> => {
      homes.push(home);
      calls.push(call);

      const reply = answers[index];
      index += 1;

      if (reply === undefined) throw new Error("the dispatcher sent an unexpected request");

      return reply;
    },
  };

  const dispatch = createSearchCommandDispatch({ source });

  return {
    run: (path, args, scope = SCOPE) => dispatch.run(scope, path, args),
    handles: (path) => dispatch.handles(path),
    calls,
    homes,
  };
}

/** Read the receipt text out of an answered reply. */
function outputOf(reply: CommandReply): string {
  if (!reply.ok || reply.completion !== "answered") {
    throw new Error(`expected an answered reply, got ${reply.ok ? reply.completion : reply.code}`);
  }

  const output = (reply.data as { readonly output?: unknown }).output;

  if (typeof output !== "string") throw new Error("the reply carried no receipt");

  return output;
}

/** The body of the one call a run made. */
function bodyOf(call: CommandCall | undefined): Record<string, unknown> {
  if (call === undefined) throw new Error("the run made no call");

  return call.body as Record<string, unknown>;
}

describe("createSearchCommandDispatch", () => {
  it("carries the one search word and nothing another owner answers", () => {
    const live = dispatchOf([]);

    expect(SEARCH_COMMAND_ACTION_PATHS).toEqual(["search"]);
    expect(live.handles("search")).toBe(true);
    expect(live.handles("dream status")).toBe(false);
    expect(live.handles("topic search")).toBe(false);
  });

  it("sends the query on the panel's own pair, with no widening on the wire", async () => {
    const live = dispatchOf([answer([row("message-1")])]);

    await live.run("search", "quasar");

    expect(live.homes).toEqual([HOME]);
    expect(live.calls[0]?.capability).toBe("message.search");
    expect(live.calls[0]?.runtime).toEqual({
      agent_id: PAIR.agentId,
      conversation_id: PAIR.conversationId,
    });
    expect(bodyOf(live.calls[0])).toEqual({
      query: "quasar",
      search_mode: "fts",
      limit: 10,
    });
    expect(bodyOf(live.calls[0])["all_agents"]).toBeUndefined();
  });

  it("carries the declared flags and a quoted query", async () => {
    const live = dispatchOf([answer([])]);

    await live.run("search", '"quasar over the ridge" --limit 5 --mode hybrid --from 2026-01-01');

    expect(bodyOf(live.calls[0])).toEqual({
      query: "quasar over the ridge",
      search_mode: "hybrid",
      limit: 5,
      start_date: "2026-01-01",
    });
  });

  it("draws the engine's rows with their text, address, time and kind", async () => {
    const live = dispatchOf([answer([row("message-1")])]);
    const receipt = outputOf(await live.run("search", "quasar"));

    expect(receipt.split("\n")).toEqual([
      `search for "quasar" as agent ${SCOPE_TEXT}`,
      "1 match:",
      `- 2026-01-01T00:00:00.000Z user_message ${SCOPE_TEXT}#message-1: the quasar note`,
    ]);
  });

  it("states an empty answer as a search that found nothing", async () => {
    const receipt = outputOf(await dispatchOf([answer([])]).run("search", "quasar"));

    expect(receipt).toContain("the engine found no matching message.");
  });

  it("keeps the engine's own sentence for its refusal", async () => {
    const reply = await dispatchOf([
      refusal("invalid_scope: message_search requires runtime.agent_id"),
    ]).run("search", "quasar");

    expect(reply).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "invalid_scope: message_search requires runtime.agent_id",
    });
  });

  it("refuses a bare word, a widening and an undeclared flag before the child is asked", async () => {
    for (const args of ["", "quasar --all-agents", "quasar --bogus"]) {
      const live = dispatchOf([]);
      const reply = await live.run("search", args);

      expect(reply.ok, args).toBe(false);
      expect(live.calls, args).toEqual([]);
    }
  });

  it("refuses a row the engine placed outside the panel's agent", async () => {
    const live = dispatchOf([
      answer([row("message-1"), row("message-2", { agent_id: "agent-b" })]),
    ]);
    const reply = await live.run("search", "quasar");

    expect(reply.ok).toBe(false);
    expect(reply.ok ? "" : reply.detail).toContain("outside this conversation's agent");
  });

  it("answers a lost answer as unknown rather than as a refusal", async () => {
    const reply = await dispatchOf([{ ok: true, completion: "accepted" }]).run("search", "quasar");

    expect(reply.ok ? "" : reply.code).toBe("TIMEOUT");
  });

  it("refuses before sending when the engine is not connected", async () => {
    const live = dispatchOf([], { home: "", generation: GENERATION, phase: "idle" });
    const reply = await live.run("search", "quasar");

    expect(reply.ok ? "" : reply.detail).toContain("not connected");
    expect(live.calls).toEqual([]);
  });

  it("refuses a panel stamped under an activation the host no longer serves", async () => {
    const stale: PanelCommandScope = {
      ...PAIR,
      origin: { homeId: HOME, connectionGeneration: String(GENERATION - 1) },
    };
    const live = dispatchOf([]);
    const reply = await live.run("search", "quasar", stale);

    expect(reply.ok ? "" : reply.detail).toContain("connection moved");
    expect(live.calls).toEqual([]);
  });
});

describe("the panel command chain reaches this owner", () => {
  it("routes the search path to the search dispatcher", async () => {
    // The row and the registration together are what make the path reachable:
    // the table names the owner, and the chain asks the owner the table named.
    expect(panelCommandOwnerOf("search")).toBe("search");

    const calls: CommandCall[] = [];
    const owner = createSearchCommandOwner({
      source: {
        connection: () => CONNECTED,
        invoke: async (_home: string, call: CommandCall): Promise<CommandReply> => {
          calls.push(call);

          return answer([row("message-1")]);
        },
      },
    });
    const chain = createPanelCommandChain({ owners: [owner] });

    expect(chain.handles("search")).toBe(true);

    const reply = await chain.run(SCOPE, "search", "quasar");

    expect(outputOf(reply)).toContain(`${SCOPE_TEXT}#message-1`);
    expect(calls).toHaveLength(1);
  });

  it("is refused by a chain that never registered the owner", async () => {
    const chain = createPanelCommandChain({});

    // Without the registration the row names an owner nobody built, and the
    // shared composer's refusal is what the page receives -- which is exactly why
    // the registration is part of wiring this word rather than an extra.
    expect(chain.handles("search")).toBe(false);
  });
});
