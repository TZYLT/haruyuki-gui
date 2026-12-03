/**
 * One workspace action, submitted once across two panels.
 *
 * The fence is driven directly: what is under test is the claim/join/retry rule,
 * not the command that a caller eventually issues. Every case states what the
 * reader sees in both panels, because "one submission" is only useful if the
 * second panel learns the same outcome.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createWorkspaceActionFence,
  type WorkspaceActionReply,
  type WorkspaceActionTarget,
} from "../workspace-conversation-action-fence.js";

/** The conversation both panels show. */
const CONVERSATION = { agentId: "agent-a", conversationId: "default" };

/** The captured target the submission is expected to receive. */
const CAPTURED: WorkspaceActionTarget = {
  home: "/homes/alpha",
  agentId: CONVERSATION.agentId,
  conversationId: CONVERSATION.conversationId,
};

/** An activation the fence is told about. */
interface Scope {
  readonly home: string;
  readonly generation: number;
}

/** @returns a promise and the function that settles it */
function deferred<T>(): { readonly promise: Promise<T>; readonly settle: (value: T) => void } {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/**
 * Build a fence over one mutable activation.
 *
 * @param initial the activation the host serves
 * @returns the fence and the cell a case moves
 */
function fenceOver(initial: Scope | null) {
  const cell = { scope: initial };
  const log = vi.fn();
  const fence = createWorkspaceActionFence({ scope: () => cell.scope, log });

  return { fence, cell, log };
}

describe("two panels pressing the same action", () => {
  it("submits once and answers both panels with the same outcome", async () => {
    const { fence } = fenceOver({ home: "/homes/alpha", generation: 1 });
    const send = vi.fn(async (): Promise<WorkspaceActionReply> => ({ state: "submitted" }));

    const first = fence.submit({ kind: "stop", instanceId: "panel-a", target: CONVERSATION }, send);
    const second = fence.submit(
      { kind: "stop", instanceId: "panel-b", target: CONVERSATION },
      send,
    );

    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(CAPTURED);
    expect(firstResult).toEqual({
      state: "submitted",
      owner: "panel-a",
      joined: false,
      target: CAPTURED,
    });
    expect(secondResult).toEqual({
      state: "submitted",
      owner: "panel-a",
      joined: true,
      target: CAPTURED,
    });
    expect(fence.pending).toBe(0);
  });

  it("keeps one instance's double press to one submission", async () => {
    const { fence } = fenceOver({ home: "/homes/alpha", generation: 1 });
    const send = vi.fn(async (): Promise<WorkspaceActionReply> => ({ state: "submitted" }));

    const first = fence.submit({ kind: "stop", instanceId: "panel-a", target: CONVERSATION }, send);
    const again = fence.submit({ kind: "stop", instanceId: "panel-a", target: CONVERSATION }, send);

    await Promise.all([first, again]);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps different actions on one conversation independent", async () => {
    const { fence } = fenceOver({ home: "/homes/alpha", generation: 1 });
    const send = vi.fn(async (): Promise<WorkspaceActionReply> => ({ state: "submitted" }));

    const stop = fence.submit({ kind: "stop", instanceId: "panel-a", target: CONVERSATION }, send);
    const approval = fence.submit(
      { kind: "approval", instanceId: "panel-a", target: CONVERSATION, subject: "request-1" },
      send,
    );
    const otherApproval = fence.submit(
      { kind: "approval", instanceId: "panel-b", target: CONVERSATION, subject: "request-2" },
      send,
    );

    await Promise.all([stop, approval, otherApproval]);

    expect(send).toHaveBeenCalledTimes(3);
  });
});

describe("an action that failed", () => {
  it("can be retried, and the retry keeps the target the claim captured", async () => {
    const { fence } = fenceOver({ home: "/homes/alpha", generation: 1 });
    const targets: WorkspaceActionTarget[] = [];
    let refuse = true;
    const send = vi.fn(async (target: WorkspaceActionTarget): Promise<WorkspaceActionReply> => {
      targets.push(target);

      return refuse ? { state: "refused", code: "APPROVAL_EXPIRED" } : { state: "submitted" };
    });
    const request = {
      kind: "approval" as const,
      instanceId: "panel-a",
      target: CONVERSATION,
      subject: "request-1",
    };

    const refused = await fence.submit(request, send);
    expect(refused.state).toBe("refused");
    expect(refused.code).toBe("APPROVAL_EXPIRED");

    // The reader's page may have moved on; the retry still names the request it
    // was pressed for, and the fence hands that same target to the command.
    refuse = false;
    const retried = await fence.submit(request, send);

    expect(retried.state).toBe("submitted");
    expect(send).toHaveBeenCalledTimes(2);
    expect(targets).toEqual([CAPTURED, CAPTURED]);
  });

  it("tells a joined panel about the refusal so it can retry too", async () => {
    const { fence } = fenceOver({ home: "/homes/alpha", generation: 1 });
    let attempts = 0;
    const send = vi.fn(async (): Promise<WorkspaceActionReply> => {
      attempts += 1;

      return attempts === 1
        ? { state: "refused", code: "COMPACTION_BUSY" }
        : { state: "submitted" };
    });

    const first = fence.submit(
      { kind: "compaction", instanceId: "panel-a", target: CONVERSATION },
      send,
    );
    const second = fence.submit(
      { kind: "compaction", instanceId: "panel-b", target: CONVERSATION },
      send,
    );
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult).toMatchObject({ state: "refused", joined: false });
    expect(secondResult).toMatchObject({ state: "refused", joined: true });

    // The claim is gone, so the next press submits again instead of joining a
    // result that can no longer change.
    const retried = await fence.submit(
      { kind: "compaction", instanceId: "panel-b", target: CONVERSATION },
      send,
    );

    expect(retried.state).toBe("submitted");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("treats a throwing command as a refusal rather than losing the panel", async () => {
    const { fence } = fenceOver({ home: "/homes/alpha", generation: 1 });
    const result = await fence.submit(
      { kind: "stop", instanceId: "panel-a", target: CONVERSATION },
      async () => {
        throw new Error("the pipe is closed");
      },
    );

    expect(result.state).toBe("refused");
    expect(result.code).toBe("PANEL_ACTION_THREW");
    expect(fence.pending).toBe(0);
  });
});

describe("an activation that moved", () => {
  it("drops an in-flight action's answer and submits again in the new activation", async () => {
    const { fence, cell } = fenceOver({ home: "/homes/alpha", generation: 1 });
    const pending = deferred<WorkspaceActionReply>();
    const send = vi.fn(async (): Promise<WorkspaceActionReply> => pending.promise);
    const joinedSend = vi.fn(async (): Promise<WorkspaceActionReply> => ({ state: "submitted" }));

    const first = fence.submit({ kind: "stop", instanceId: "panel-a", target: CONVERSATION }, send);
    const joined = fence.submit(
      { kind: "stop", instanceId: "panel-b", target: CONVERSATION },
      joinedSend,
    );

    cell.scope = { home: "/homes/alpha", generation: 2 };
    pending.settle({ state: "submitted" });

    const [firstResult, joinedResult] = await Promise.all([first, joined]);

    expect(firstResult.state).toBe("stale");
    expect(joinedResult.state).toBe("stale");
    expect(send).toHaveBeenCalledTimes(1);
    expect(joinedSend).not.toHaveBeenCalled();
    expect(fence.pending).toBe(0);

    // The new activation's press is a new action, not a join of the old one.
    const after = await fence.submit(
      { kind: "stop", instanceId: "panel-a", target: CONVERSATION },
      joinedSend,
    );

    expect(after.state).toBe("submitted");
    expect(joinedSend).toHaveBeenCalledTimes(1);
  });

  it("refuses to submit when no home is live", async () => {
    const { fence } = fenceOver(null as unknown as Scope);
    const send = vi.fn(async (): Promise<WorkspaceActionReply> => ({ state: "submitted" }));

    const result = await fence.submit(
      { kind: "stop", instanceId: "panel-a", target: CONVERSATION },
      send,
    );

    expect(result).toMatchObject({ state: "stale", owner: "panel-a", joined: false });
    expect(send).not.toHaveBeenCalled();
  });
});
