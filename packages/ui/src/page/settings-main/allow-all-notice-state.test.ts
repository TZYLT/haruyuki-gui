/**
 * Tests for the once-per-agent notice's state.
 *
 * The properties here are the ones a screenshot cannot show: a record that was
 * never read is not "dismissed", an answer for another agent cannot hide this
 * agent's notice, and a dismissal that the host did not record does not disappear
 * from the screen.
 */

import { describe, expect, it } from "vitest";

import type { Settled } from "./contract.js";
import {
  beginDismiss,
  beginNoticeRead,
  initialAllowAllNotice,
  noticeNeedsRead,
  noticeVisible,
  pointAtAgent,
  settleDismiss,
  settleNoticeRead,
  type AllowAllNoticeModel,
} from "./allow-all-notice-state.js";

type State = "open" | "dismissed" | "unreadable";

const ok = (value: State): Settled<State> => ({ ok: true, value });
const failed = (phase: "read" | "save" | "effect"): Settled<State> => ({
  ok: false,
  failure: { phase, detail: null },
});

function openFor(agentId: string): AllowAllNoticeModel {
  return settleNoticeRead(
    beginNoticeRead(pointAtAgent(initialAllowAllNotice(), agentId)),
    agentId,
    ok("open"),
  );
}

describe("reading the record", () => {
  it("starts idle, which is not the same as dismissed", () => {
    const model = initialAllowAllNotice();

    expect(model.phase).toBe("idle");
    expect(noticeVisible(model, "unrestricted")).toBe(false);
  });

  it("only asks when the tier is the allow-everything one", () => {
    const model = pointAtAgent(initialAllowAllNotice(), "agent-a");

    expect(noticeNeedsRead(model, "agent-a", "standard")).toBe(false);
    expect(noticeNeedsRead(model, "agent-a", "unrestricted")).toBe(true);
    expect(noticeNeedsRead(model, "agent-a", null)).toBe(false);
  });

  it("shows the notice when the record says it is open and the tier allows everything", () => {
    const model = openFor("agent-a");

    expect(noticeVisible(model, "unrestricted")).toBe(true);
    expect(noticeVisible(model, "standard")).toBe(false);
  });

  it("draws nothing when the record says it was closed", () => {
    const model = settleNoticeRead(
      beginNoticeRead(pointAtAgent(initialAllowAllNotice(), "agent-a")),
      "agent-a",
      ok("dismissed"),
    );

    expect(noticeVisible(model, "unrestricted")).toBe(false);
  });

  it("draws nothing when the record could not be read, and does not claim it was seen", () => {
    const model = settleNoticeRead(
      beginNoticeRead(pointAtAgent(initialAllowAllNotice(), "agent-a")),
      "agent-a",
      failed("read"),
    );

    expect(model.phase).toBe("unreadable");
    expect(noticeVisible(model, "unrestricted")).toBe(false);
    expect(model.phase).not.toBe("dismissed");
  });

  it("drops an answer that belongs to the previous agent", () => {
    const forA = pointAtAgent(initialAllowAllNotice(), "agent-a");
    const forB = pointAtAgent(forA, "agent-b");
    const settled = settleNoticeRead(forB, "agent-a", ok("dismissed"));

    expect(settled.phase).toBe("idle");
    expect(noticeNeedsRead(settled, "agent-b", "unrestricted")).toBe(true);
  });

  it("keeps the phase when the same agent is re-pointed", () => {
    const model = openFor("agent-a");

    expect(pointAtAgent(model, "agent-a")).toBe(model);
  });
});

describe("dismissing", () => {
  it("is refused while the notice is not showing", () => {
    const idle = pointAtAgent(initialAllowAllNotice(), "agent-a");

    expect(beginDismiss(idle)).toBe(idle);
  });

  it("hides the notice once the host records the acknowledgement", () => {
    const model = openFor("agent-a");
    const travelling = beginDismiss(model);

    expect(travelling.dismissing).toBe(true);

    const settled = settleDismiss(travelling, "agent-a", ok("dismissed"));

    expect(settled.phase).toBe("dismissed");
    expect(settled.dismissing).toBe(false);
    expect(noticeVisible(settled, "unrestricted")).toBe(false);
  });

  it("keeps the notice up when the host says it is still open", () => {
    const settled = settleDismiss(beginDismiss(openFor("agent-a")), "agent-a", ok("open"));

    expect(settled.phase).toBe("open");
    expect(noticeVisible(settled, "unrestricted")).toBe(true);
    expect(settled.dismissFailure?.phase).toBe("effect");
  });

  it("keeps the notice up and states the failure when the record could not be written", () => {
    const settled = settleDismiss(beginDismiss(openFor("agent-a")), "agent-a", failed("save"));

    expect(settled.phase).toBe("open");
    expect(settled.dismissFailure?.phase).toBe("save");
    expect(noticeVisible(settled, "unrestricted")).toBe(true);
  });

  it("drops a dismissal answered for another agent", () => {
    const forA = openFor("agent-a");
    const forB = pointAtAgent(forA, "agent-b");
    const settled = settleDismiss(beginDismiss(forB), "agent-a", ok("dismissed"));

    expect(settled.phase).toBe("idle");
  });
});

describe("once per agent", () => {
  it("does not ask again for an agent whose record was already read", () => {
    const model = openFor("agent-a");

    expect(noticeNeedsRead(model, "agent-a", "unrestricted")).toBe(false);
  });

  it("keeps one agent's dismissal from hiding another agent's notice", () => {
    const dismissedA = settleDismiss(beginDismiss(openFor("agent-a")), "agent-a", ok("dismissed"));
    const forB = pointAtAgent(dismissedA, "agent-b");

    expect(noticeVisible(forB, "unrestricted")).toBe(false);
    expect(noticeNeedsRead(forB, "agent-b", "unrestricted")).toBe(true);

    const openB = settleNoticeRead(beginNoticeRead(forB), "agent-b", ok("open"));

    expect(noticeVisible(openB, "unrestricted")).toBe(true);
  });
});
