import { describe, expect, it } from "vitest";

import {
  CHANNEL_ALLOWLIST,
  MEMORY_RUN_CHANNEL as BRIDGE_MEMORY_CHANNEL,
  TOPIC_LIST_CHANNEL as BRIDGE_TOPIC_LIST_CHANNEL,
  TOPIC_MARK_CHANNEL as BRIDGE_TOPIC_MARK_CHANNEL,
  TOPIC_SHOW_CHANNEL as BRIDGE_TOPIC_SHOW_CHANNEL,
  validateChannelName,
} from "../../bridge.js";
import { MEMORY_RUN_CHANNEL, MEMORY_RUN_FAILURE_CODES, MEMORY_RUN_OPERATIONS } from "../memory.js";
import {
  TOPIC_CHANNELS,
  TOPIC_LIST_CHANNEL,
  TOPIC_MARK_CHANNEL,
  TOPIC_RUN_FAILURE_CODES,
  TOPIC_RUN_LIST_MODES,
  TOPIC_SHOW_CHANNEL,
} from "../topic.js";

describe("memory and topic channels", () => {
  it("names the routes the main process declares", () => {
    // The exact strings are part of the contract: the preload compares them, so a
    // silent rename on either side is a route that stops answering from the page.
    expect(MEMORY_RUN_CHANNEL).toBe("bridge:control.memory.run");
    expect(TOPIC_LIST_CHANNEL).toBe("bridge:control.topic.list");
    expect(TOPIC_MARK_CHANNEL).toBe("bridge:control.topic.mark");
    expect(TOPIC_SHOW_CHANNEL).toBe("bridge:control.topic.show");
    expect(TOPIC_CHANNELS).toEqual({
      list: TOPIC_LIST_CHANNEL,
      mark: TOPIC_MARK_CHANNEL,
      show: TOPIC_SHOW_CHANNEL,
    });
  });

  it("is reachable from the page through the preload allowlist", () => {
    for (const channel of [
      MEMORY_RUN_CHANNEL,
      TOPIC_LIST_CHANNEL,
      TOPIC_MARK_CHANNEL,
      TOPIC_SHOW_CHANNEL,
    ]) {
      expect(CHANNEL_ALLOWLIST, channel).toContain(channel);
    }
  });

  it("passes the channel-name grammar", () => {
    for (const channel of [
      MEMORY_RUN_CHANNEL,
      TOPIC_LIST_CHANNEL,
      TOPIC_MARK_CHANNEL,
      TOPIC_SHOW_CHANNEL,
    ]) {
      expect(validateChannelName(channel).ok, channel).toBe(true);
    }
  });

  it("is re-exported through the bridge, so a caller has one import site", () => {
    expect(BRIDGE_MEMORY_CHANNEL).toBe(MEMORY_RUN_CHANNEL);
    expect(BRIDGE_TOPIC_LIST_CHANNEL).toBe(TOPIC_LIST_CHANNEL);
    expect(BRIDGE_TOPIC_MARK_CHANNEL).toBe(TOPIC_MARK_CHANNEL);
    expect(BRIDGE_TOPIC_SHOW_CHANNEL).toBe(TOPIC_SHOW_CHANNEL);
  });

  it("declares every operation the memory route answers", () => {
    // The file tree's six and the store lifecycle's nine, in the order the route
    // composes them: a branch added on one side without the other is a payload
    // the other surface cannot name.
    expect(MEMORY_RUN_OPERATIONS).toEqual([
      "list",
      "read",
      "write",
      "delete",
      "history",
      "file-at-ref",
      "enable",
      "disable",
      "sync",
      "plan-reset",
      "reset",
      "remote-status",
      "remote-set",
      "remote-unset",
      "remote-push",
    ]);
  });

  it("declares the three topic list shapes", () => {
    expect(TOPIC_RUN_LIST_MODES).toEqual(["blocks", "context", "all"]);
  });

  it("declares the failure vocabulary the routes answer with", () => {
    // The arrays are pinned as a whole: a code added on one side of the route is
    // how a refusal arrives at a surface that cannot classify it.
    expect(MEMORY_RUN_FAILURE_CODES).toEqual([
      "invalid-request",
      "not-claimed",
      "claim-mismatch",
      "not-confirmed",
      "invalid-path",
      "outside-root",
      "not-found",
      "permission-denied",
      "binary-file",
      "refused",
      "timeout",
      "disconnected",
      "unreadable-answer",
      "transport-failed",
      "stale",
      "unsupported",
      "backup-failed",
      "backup-unreadable",
      "target-changed",
    ]);
    expect(TOPIC_RUN_FAILURE_CODES).toEqual([
      "invalid-request",
      "not-claimed",
      "claim-mismatch",
      "refused",
      "unavailable",
      "timeout",
      "disconnected",
      "unreadable-answer",
      "transport-failed",
      "stale",
      "cancelled",
      "invalid-target",
      "write-failed",
    ]);
  });
});
