// @vitest-environment jsdom
/**
 * The desktop transport's two reply shapes.
 *
 * Both were wrong in the same way and neither had a test: the channels answer with
 * their provider's own shape, not with a command reply wrapped in `data`. The
 * consequences were invisible in a unit test and obvious in the shell -- a draft
 * that never came back, and every send reported as queued.
 */

import { describe, expect, it } from "vitest";

import type { SendOutcome } from "@haruyuki/ui";

import { readDraftReply, readSendReply } from "../conversation-transport-host.js";

describe("reading a draft reply", () => {
  it("reads the text at the top level, which is the shape the channel answers", () => {
    // `LayoutChannel.handleDraftGet` returns `{ text }`; the IPC handler passes it
    // through untouched.
    expect(readDraftReply({ text: "half a sentence" })).toBe("half a sentence");
  });

  it("answers null for a conversation with no draft", () => {
    expect(readDraftReply({ text: null })).toBeNull();
  });

  it("answers null rather than guessing at anything else", () => {
    expect(readDraftReply(null)).toBeNull();
    expect(readDraftReply("a string")).toBeNull();
    expect(readDraftReply({ data: { text: "wrapped" } })).toBeNull();
  });
});

describe("reading a send reply", () => {
  it("reports a started turn as accepted", () => {
    // `SendResult` carries `{ ok, disposition }`; nothing in it is called
    // `completion`, and a reader that looked for that would fall back to "queued"
    // on every success.
    expect(readSendReply({ ok: true, disposition: "started" })).toEqual<SendOutcome>({
      kind: "accepted",
    });
  });

  it("reports a message behind a running turn as queued", () => {
    expect(readSendReply({ ok: true, disposition: "queued" })).toEqual<SendOutcome>({
      kind: "queued",
    });
  });

  it("passes the engine's own sentence through a refusal", () => {
    expect(
      readSendReply({ ok: false, code: "REJECTED", engineText: "that conversation is gone" }),
    ).toEqual<SendOutcome>({ kind: "failed", reason: "that conversation is gone" });
  });

  it("falls back to the code when the engine wrote nothing", () => {
    expect(readSendReply({ ok: false, code: "REJECTED" })).toEqual<SendOutcome>({
      kind: "failed",
      reason: "REJECTED",
    });
  });

  it("refuses rather than hanging on a reply it cannot read", () => {
    expect(readSendReply(undefined)).toEqual<SendOutcome>({
      kind: "failed",
      reason: "the shell answered nothing",
    });
  });
});
