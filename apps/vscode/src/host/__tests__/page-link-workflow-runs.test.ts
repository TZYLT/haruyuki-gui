/**
 * The workflow-run direction a conversation document's link answers.
 *
 * The strip's reading is a capability's answer, so only this process can make it;
 * the document asks by message and names no pair. What this file drives is the
 * page link's real assembly: the channel is created for every conversation link,
 * the read goes through the child's command route with the pair the link
 * confirmed, and disposal stops it answering.
 *
 * Why the harness is here rather than in `page-link.test.ts`: that file owns the
 * reload and topic directions and has reached its size budget. The direction
 * under test is independent of both, and its own file keeps the failure a
 * one-direction regression says which direction broke.
 */

import type { CommandCall, CommandReply, ConversationTarget } from "@haruyuki/core";
import type { PageId, SendOutcome } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

import type { ConversationFeed } from "../conversation-feed.js";
import type { CoreHost } from "../core-host.js";
import { createPagePosters } from "../page-posters.js";
import { createPageLink } from "../page-link.js";
import type { DisplayPrefsPublished, StatusMessage } from "../panel-messages.js";
import type { PanelLink } from "../panel.js";

/** The pair the link's feed confirmed. */
const PAIR: ConversationTarget = { agentId: "agent-a", conversationId: "conv-1" };

/** One workflow-run request, as the panel posts it. */
function workflowRunsRequest(requestId: string): unknown {
  return { kind: "conversation.workflow-runs.request", requestId };
}

/** The engine answer that makes one run reading, as the command layer carries it. */
const WORKFLOW_RUNS_ANSWER = {
  success: true,
  retention_ms: 300_000,
  runs: [
    {
      task_id: "task-1",
      name: "review the change",
      description: "three reviewers over one diff",
      status: "running",
      started_at_ms: 1_700_000_000_000,
      finished_at_ms: null,
      duration_ms: 4200,
      agents_total: 3,
      agents_done: 1,
      agents_failed: 0,
      agents_running: 2,
      total_tokens: 1200,
      execution_dir: "C:/engine/workflow/task-1",
      output_file: "C:/engine/workflow/task-1/output.log",
      error: null,
      phases: [],
      logs: [],
    },
  ],
};

/** Let the channel's promises settle. */
async function flush(): Promise<void> {
  for (let round = 0; round < 4; round += 1) await Promise.resolve();
}

/**
 * Build one host whose child answers commands through `reply`.
 *
 * @param reply what the fake child answers a command with
 * @returns the host and the fakes a case asserts on
 */
function createWorkflowHost(reply: (call: CommandCall) => CommandReply) {
  const calls: CommandCall[] = [];
  const links = new Map<PageId, Map<string, PanelLink>>();

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return reply(call);
  });

  const core = {
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    invoke,
    sessionRequest: () => undefined,
    announce: () => undefined,
  } as unknown as CoreHost;

  const feed = {
    identity: PAIR,
    settled: true,
    resolve: async () => undefined,
    adopt: () => undefined,
    subscribe: () => () => undefined,
    publish: () => undefined,
  } as unknown as ConversationFeed;

  const log = {
    write: () => undefined,
    event: () => undefined,
    failure: () => undefined,
    show: () => undefined,
    droppedLines: 0,
  };

  /**
   * Open one conversation document's link.
   *
   * @param key this document's instance key
   * @returns the link and the messages it posted
   */
  function open(key: string): { readonly link: PanelLink; readonly posted: unknown[] } {
    const posted: unknown[] = [];
    const concrete = {
      webview: {
        postMessage(message: unknown): void {
          posted.push(message);
        },
      },
    } as unknown as Parameters<typeof createPageLink>[2];

    createPageLink(
      {
        core,
        conversation: feed,
        prefs: { set: () => undefined },
        log,
        statusPosters: createPagePosters<StatusMessage>(),
        prefsPosters: createPagePosters<DisplayPrefsPublished>(),
        links,
        publishDisplayPrefs: () => undefined,
        lastStatus: () => null,
        rememberStatus: () => undefined,
        handleAction: () => undefined,
        chat: {
          send: async (): Promise<SendOutcome> => ({ kind: "accepted" }),
          stop: () => undefined,
          readDraft: async () => null,
          writeDraft: async () => undefined,
        },
      },
      {
        announcementOf: () => null,
        applyDisplayPrefsChange: () => undefined,
        actionOf: () => null,
      },
      concrete,
      "conversation",
      key,
    );

    const link = links.get("conversation")?.get(key);

    if (link === undefined) throw new Error("the link did not register itself");

    return { link, posted };
  }

  return { calls, invoke, links, open };
}

describe("the workflow-run read the footer strip asks for", () => {
  it("answers with the runs of the binding this link confirmed", async () => {
    const host = createWorkflowHost(() => ({
      ok: true,
      completion: "answered",
      data: WORKFLOW_RUNS_ANSWER,
    }));
    const document = host.open("conversation-1");

    document.link.receive(workflowRunsRequest("runs-1"));

    await vi.waitFor(() => {
      expect(document.posted).toContainEqual(
        expect.objectContaining({
          kind: "conversation.workflow-runs.answer",
          requestId: "runs-1",
          ok: true,
        }),
      );
    });

    // The request named no pair, so the read went to the one this link verified:
    // the scope is the host's fact, never the document's claim.
    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]).toEqual({
      capability: "workflow.executionsList",
      body: {},
      runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
    });

    const answer = document.posted.find(
      (message) => (message as { requestId?: unknown })["requestId"] === "runs-1",
    ) as { reading?: { agentId?: string; retentionMs?: number; runs?: unknown[] } };

    expect(answer.reading?.agentId).toBe(PAIR.agentId);
    expect(answer.reading?.retentionMs).toBe(300_000);
    expect(answer.reading?.runs).toHaveLength(1);
  });

  it("answers an empty list as a reading with its window, not as a failure", async () => {
    const host = createWorkflowHost(() => ({
      ok: true,
      completion: "answered",
      data: { success: true, retention_ms: 300_000, runs: [] },
    }));
    const document = host.open("conversation-2");

    document.link.receive(workflowRunsRequest("runs-2"));

    await vi.waitFor(() => {
      expect(document.posted).toContainEqual(
        expect.objectContaining({
          kind: "conversation.workflow-runs.answer",
          requestId: "runs-2",
          ok: true,
          reading: expect.objectContaining({ empty: true, retentionMs: 300_000 }),
        }),
      );
    });
  });

  it("carries the engine's refusal sentence instead of an empty reading", async () => {
    const host = createWorkflowHost(() => ({
      ok: true,
      completion: "answered",
      data: { success: false, error: "the workflow registry is busy", runs: [], retention_ms: 0 },
    }));
    const document = host.open("conversation-3");

    document.link.receive(workflowRunsRequest("runs-3"));

    await vi.waitFor(() => {
      expect(document.posted).toContainEqual({
        kind: "conversation.workflow-runs.answer",
        requestId: "runs-3",
        ok: false,
        code: "refused",
        detail: "the workflow registry is busy",
        engineText: "the workflow registry is busy",
      });
    });
  });

  it("answers nothing once the document's link is disposed", async () => {
    const host = createWorkflowHost(() => ({
      ok: true,
      completion: "answered",
      data: WORKFLOW_RUNS_ANSWER,
    }));
    const document = host.open("conversation-4");

    document.link.dispose();
    document.link.receive(workflowRunsRequest("runs-4"));

    await flush();

    expect(host.invoke).not.toHaveBeenCalled();
    expect(document.posted).toHaveLength(0);
  });
});
