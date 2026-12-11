/**
 * The page directions the composition root hands two pages.
 *
 * Two facts are pinned here, both of them wiring rather than behaviour:
 *
 * - the concurrent-work page is given this document's session-request route and
 *   the link's frame tap, so its read is answered from what the child pushed;
 * - the schedule page is given the run-open destinations, so a recorded run's
 *   "open" control reaches the composition root's ports instead of a sentence
 *   saying this build cannot open it.
 *
 * Both are one argument in an assembly call, which is exactly the kind of thing
 * that silently stops being passed when the assembly grows.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "@haruyuki/core";

import type { TrustedBinding } from "../command-path.js";
import { createPageDirections, type PageDirectionsDeps } from "../page-directions.js";
import type { ScheduleRunOpenPorts } from "../schedule-run-open.js";

/** The pair the host confirms for every case. */
const PAIR: TrustedBinding = { agentId: "agent-a", conversationId: "default" };

/** One refused command reply, for a build with no engine behind it. */
const REFUSED: CommandReply = { ok: false, code: "NOT_CONNECTED", detail: "no engine" };

/**
 * Build the directions of one page over fake seams.
 *
 * @param pageId the page the document draws
 * @param extra the optional deps a case supplies
 * @returns the directions and the recorded requests
 */
function directions(
  pageId: PageDirectionsDeps["pageId"],
  extra: Partial<PageDirectionsDeps> = {},
): { readonly dirs: ReturnType<typeof createPageDirections>; readonly requests: string[] } {
  const requests: string[] = [];

  const dirs = createPageDirections({
    pageId,
    post: () => undefined,
    invoke: async () => REFUSED,
    binding: () => PAIR,
    onBindingChange: () => () => undefined,
    sessionRequest: (payload) => {
      requests.push(payload);

      return true;
    },
    frames: { onFrame: () => () => undefined },
    log: () => undefined,
    ...extra,
  });

  return { dirs, requests };
}

describe("createPageDirections", () => {
  it("gives the concurrent-work page its session route and subscribes on a read", () => {
    const { dirs, requests } = directions("concurrency");

    expect(dirs.concurrencyPage).not.toBeNull();

    dirs.concurrencyPage?.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "read",
    });

    const selectors = requests
      .map((text) => JSON.parse(text) as { t: string; body: { selector: string } })
      .filter((frame) => frame.t === "session.subscribe")
      .map((frame) => frame.body.selector);

    expect(selectors).toEqual(["entity.queue", "entity.subagents", "view.subagentTree"]);
  });

  it("builds no concurrent-work direction for another page", () => {
    expect(directions("conversation").dirs.concurrencyPage).toBeNull();
  });

  it("hands the schedule page's open verb the run-open destinations", async () => {
    const openConversation = vi.fn();
    const openRecords = vi.fn(() => true);

    const ports: ScheduleRunOpenPorts = {
      invoke: async () => REFUSED,
      shownAgentId: () => "agent-a",
      openConversation,
      openRecords,
    };

    const posted: Record<string, unknown>[] = [];
    const { dirs } = directions("schedule", {
      post: (message) => {
        posted.push(message as Record<string, unknown>);
      },
      scheduleOpen: ports,
    });

    dirs.schedulePage?.receive({
      kind: "schedule.page.request",
      requestId: "r-1",
      action: "openRun",
      conversationId: "run-conversation",
      agentId: null,
      runId: "run-1",
    });

    await vi.waitFor(() =>
      expect(posted.find((message) => message["kind"] === "schedule.page.answer")).toBeDefined(),
    );

    const answer = posted.find((message) => message["kind"] === "schedule.page.answer");

    // A record that attributes no agent is refused before any destination is
    // asked, which is what proves the ports arrived rather than the build's own
    // "this build cannot open a recorded run" sentence.
    expect(answer?.["result"]).toMatchObject({
      ok: false,
      error: { code: "refused" },
    });
    expect(openConversation).not.toHaveBeenCalled();
    expect(openRecords).not.toHaveBeenCalled();
  });
});
