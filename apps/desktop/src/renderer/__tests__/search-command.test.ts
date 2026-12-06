/**
 * A desktop pane's `/search` section.
 *
 * The cases pin what this adapter decides on its own:
 *
 * - the path it advertises, and that the pane wiring hands it to the page at all;
 * - the scope it sends: the pane's own claim token and pair, read at press time,
 *   and never a request without one;
 * - the line it refuses before sending: a bare word, a widening, and a flag the
 *   tree does not declare;
 * - the words of the three answers: a receipt that addresses every match, an
 *   empty search stated as an empty search, and the host's own refusal sentence.
 *
 * The payloads are synthetic and shaped like the route's forwarded readings; no
 * engine is started and no window is created.
 */

import { describe, expect, it, vi } from "vitest";

import type { ReloadCommandResult } from "@haruyuki/ui";

import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";
import { MESSAGE_SEARCH_CHANNEL } from "../../shared/channels/message-search.js";
import { buildSearchCommandSection } from "../search-command.js";

const BINDING = { agentId: "agent-ada", conversationId: "conv-1" } as const;
const SCOPE = `${BINDING.agentId}/${BINDING.conversationId}`;

/** One hit as the route forwards it. */
function hit(
  messageId: string,
  createdAt = "2026-01-01T00:00:00.000Z",
  messageType: string | null = "user_message",
): unknown {
  return {
    triple: { ...BINDING, messageId },
    createdAt,
    messageType,
    raw: { message_type: messageType, content: "the quasar note" },
  };
}

/** One successful reading. */
function reading(hits: readonly unknown[], hidden = 0, unattributed = 0): Record<string, unknown> {
  return { ok: true, reading: { hits, empty: hits.length === 0, hidden, unattributed } };
}

/** One classified refusal, with the engine's own sentence beside it. */
function refusal(code: string, detail: string, engineText: string | null = null): unknown {
  return { ok: false, code, detail, engineText };
}

/** One recorded request. */
interface Sent {
  readonly channel: string;
  readonly payload: Record<string, unknown>;
}

/** A section over a fake bridge, with one answer per call in order. */
function sectionOf(
  answers: readonly unknown[],
  claim: string | null = "claim-1",
): {
  readonly run: (path: string, args?: string) => Promise<ReloadCommandResult>;
  readonly supports: (path: string) => boolean;
  readonly sent: Sent[];
} {
  const sent: Sent[] = [];
  let index = 0;

  const invoke = vi.fn((channel: string, payload?: unknown) => {
    sent.push({ channel, payload: payload as Record<string, unknown> });

    const answer = answers[index];
    index += 1;

    if (answer === undefined) throw new Error("the section sent an unexpected request");

    return Promise.resolve(answer);
  });

  const section = buildSearchCommandSection({
    bridge: { invoke },
    binding: BINDING,
    claim: () => claim,
  });

  if (section === undefined) throw new Error("the section was not built");

  const { run, supports } = section;

  if (run === undefined || supports === undefined) {
    throw new Error("the section cannot run a path");
  }

  return { run: (path: string, args = "") => run(path, args), supports, sent };
}

/** Read the receipt text out of a completed run. */
function outputOf(result: ReloadCommandResult): string {
  if (result.kind !== "completed" || result.output === null) {
    throw new Error(`expected a receipt, got ${result.kind}`);
  }

  return result.output;
}

/** Read the refusal sentence out of a refused run. */
function reasonOf(result: ReloadCommandResult): string {
  if (result.kind !== "refused" || result.reason === null) {
    throw new Error(`expected a refusal, got ${result.kind}`);
  }

  return result.reason;
}

describe("buildSearchCommandSection", () => {
  it("advertises the search path and nothing else", () => {
    const { supports } = sectionOf([]);

    expect(supports("search")).toBe(true);
    expect(supports("dream status")).toBe(false);
    expect(supports("")).toBe(false);
  });

  it("is part of the pane's command slot, so the page is told it can run", () => {
    const transports = buildPaneCommandTransports({
      session: undefined,
      bridge: { invoke: () => Promise.resolve(reading([hit("message-1")])) },
      agentId: BINDING.agentId,
      conversationId: BINDING.conversationId,
      home: null,
      generation: null,
      claim: () => "claim-1",
    });

    // The command that was a declared-but-refused word before this section
    // existed: the page now offers it because a family claims it.
    expect(transports?.supports("search")).toBe(true);
  });

  it("sends the query under the pane's own claim and pair", async () => {
    const live = sectionOf([reading([hit("message-1")])]);

    await live.run("search", "quasar");

    expect(live.sent).toEqual([
      {
        channel: MESSAGE_SEARCH_CHANNEL,
        payload: {
          query: "quasar",
          claim: { token: "claim-1", ...BINDING },
        },
      },
    ]);
  });

  it("carries the declared flags on the request", async () => {
    const live = sectionOf([reading([])]);

    await live.run("search", "quasar --limit 5 --mode fts --from 2026-01-01 --to 2026-02-01");

    expect(live.sent[0]?.payload).toEqual({
      query: "quasar",
      claim: { token: "claim-1", ...BINDING },
      limit: 5,
      search_mode: "fts",
      start_date: "2026-01-01",
      end_date: "2026-02-01",
    });
  });

  it("keeps a quoted query as one phrase", async () => {
    const live = sectionOf([reading([])]);

    await live.run("search", '"quasar over the ridge"');

    expect(live.sent[0]?.payload["query"]).toBe("quasar over the ridge");
  });

  it("reads the claim at press time, so a re-bind is the token presented", async () => {
    let token: string | null = "claim-1";

    const invoke = vi.fn((_channel: string, _payload?: unknown) => Promise.resolve(reading([])));
    const section = buildSearchCommandSection({
      bridge: { invoke },
      binding: BINDING,
      claim: () => token,
    });
    const run = section?.run;

    if (run === undefined) throw new Error("the section cannot run a path");

    await run("search", "quasar");
    token = "claim-2";
    await run("search", "quasar");

    expect(
      vi.mocked(invoke).mock.calls.map((call) => (call[1] as { claim: unknown }).claim),
    ).toEqual([
      { token: "claim-1", ...BINDING },
      { token: "claim-2", ...BINDING },
    ]);
  });

  it("draws the engine's rows with their addresses, times and kinds", async () => {
    const receipt = outputOf(
      await sectionOf([
        reading([hit("message-1"), hit("message-2", "2026-01-02T00:00:00.000Z")]),
      ]).run("search", "quasar"),
    );

    expect(receipt.split("\n")).toEqual([
      `search for "quasar" as agent ${SCOPE}`,
      "2 matches:",
      `- 2026-01-01T00:00:00.000Z user_message ${SCOPE}#message-1`,
      `- 2026-01-02T00:00:00.000Z user_message ${SCOPE}#message-2`,
      "note: this window did not project the matches' text; each row names its message.",
    ]);
  });

  it("states an empty answer as a search that found nothing", async () => {
    const receipt = outputOf(await sectionOf([reading([])]).run("search", "quasar"));

    expect(receipt).toContain("the engine found no matching message.");
  });

  it("keeps the host's own sentence for a refusal, verbatim", async () => {
    const reason = reasonOf(
      await sectionOf([
        refusal("invalid-scope", "the route refused the request", "invalid_scope: no scope"),
      ]).run("search", "quasar"),
    );

    expect(reason).toBe("invalid_scope: no scope");
  });

  it("falls back to the route's detail when the engine wrote no sentence", async () => {
    const reason = reasonOf(
      await sectionOf([refusal("claim-mismatch", "the claim moved")]).run("search", "quasar"),
    );

    expect(reason).toBe("the claim moved");
  });

  it("refuses a bare word, a widening and an undeclared flag without sending anything", async () => {
    for (const args of ["", "quasar --all-agents", "quasar --bogus", 'quasar "open']) {
      const live = sectionOf([]);

      expect((await live.run("search", args)).kind, args).toBe("refused");
      expect(live.sent, args).toEqual([]);
    }
  });

  it("refuses instead of inventing a claim when the pane has none", async () => {
    const live = sectionOf([reading([hit("message-1")])], null);
    const result = await live.run("search", "quasar");

    expect(result.kind).toBe("refused");
    expect(reasonOf(result)).toContain("no confirmed conversation claim");
    expect(live.sent).toEqual([]);
  });

  it("refuses an answer it cannot address instead of trimming the list", async () => {
    const live = sectionOf([reading([hit("message-1"), { triple: { agentId: BINDING.agentId } }])]);

    expect(reasonOf(await live.run("search", "quasar"))).toContain("cannot address");
  });

  it("prints the decoder's two losses beside the rows", async () => {
    const receipt = outputOf(
      await sectionOf([reading([hit("message-1")], 2, 1)]).run("search", "quasar"),
    );

    expect(receipt).toContain("note: 2 results were removed by the visibility check.");
    expect(receipt).toContain("note: 1 result named no agent or conversation and cannot be shown.");
  });

  it("is not built at all for a pane with no bridge", () => {
    expect(
      buildSearchCommandSection({
        bridge: null,
        binding: BINDING,
        claim: () => "claim-1",
      }),
    ).toBeUndefined();
  });
});
