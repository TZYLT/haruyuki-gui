/**
 * The desktop's draft scope: the key shapes two engine homes are kept apart by.
 *
 * The two spellings are exercised here rather than in the store, because the
 * claim this module makes is structural: the renderer's key changes between two
 * activations while the disk key changes only between two homes.
 */

import { describe, expect, it } from "vitest";

import {
  draftHomeDiskKey,
  draftHomeRendererKey,
  draftKeyOfForScope,
  draftUnconnectedSlots,
  isDraftHomeScope,
  isDraftHomeToken,
  parseDraftHomeRendererKey,
  DRAFT_HOME_SEPARATOR,
  DRAFT_UNCONNECTED_SLOT,
} from "../draft-home.js";

/** One home token, as the main process derives them. */
const HOME_A = "dh-0123456789abcdef";
const HOME_B = "dh-fedcba9876543210";

describe("isDraftHomeToken", () => {
  it("accepts the shape the main process derives and nothing else", () => {
    expect(isDraftHomeToken(HOME_A)).toBe(true);
    expect(isDraftHomeToken("dh-0123456789ABCDEF")).toBe(false);
    expect(isDraftHomeToken("dh-0123")).toBe(false);
    expect(isDraftHomeToken("0123456789abcdef")).toBe(false);
    expect(isDraftHomeToken("C:\\home")).toBe(false);
    expect(isDraftHomeToken(null)).toBe(false);
    expect(isDraftHomeToken(7)).toBe(false);
  });
});

describe("isDraftHomeScope", () => {
  it("requires a token and a committed generation", () => {
    expect(isDraftHomeScope({ home: HOME_A, generation: 1 })).toBe(true);
    expect(isDraftHomeScope({ home: HOME_A, generation: 12 })).toBe(true);
    expect(isDraftHomeScope({ home: HOME_A, generation: 0 })).toBe(false);
    expect(isDraftHomeScope({ home: HOME_A, generation: 1.5 })).toBe(false);
    expect(isDraftHomeScope({ home: HOME_A, generation: "2" })).toBe(false);
    expect(isDraftHomeScope({ home: HOME_A })).toBe(false);
    expect(isDraftHomeScope({ generation: 1 })).toBe(false);
    expect(isDraftHomeScope([HOME_A, 1])).toBe(false);
    expect(isDraftHomeScope(null)).toBe(false);
  });
});

describe("the two spellings", () => {
  it("keeps the disk key stable across activations of one home", () => {
    const first = draftHomeDiskKey(HOME_A, "conv-7");
    const second = draftHomeDiskKey(HOME_A, "conv-7");

    expect(first).toBe(`${HOME_A}${DRAFT_HOME_SEPARATOR}conv-7`);
    expect(second).toBe(first);
  });

  it("separates two homes that hand out the same conversation id", () => {
    expect(draftHomeDiskKey(HOME_A, "conv-7")).not.toBe(draftHomeDiskKey(HOME_B, "conv-7"));
  });

  it("moves the renderer key on every activation and round-trips it", () => {
    const key = draftHomeRendererKey({ home: HOME_A, generation: 3 }, "conv-7");

    expect(key).not.toBe(draftHomeRendererKey({ home: HOME_A, generation: 2 }, "conv-7"));
    expect(parseDraftHomeRendererKey(key)).toEqual({
      scope: { home: HOME_A, generation: 3 },
      hostKey: "conv-7",
    });
  });

  it("round-trips a host key that contains the separator's neighbours", () => {
    for (const hostKey of [
      "default",
      "desktop:agent-default:agent-ana",
      "conversation with spaces",
      "conv:with:colons",
      "0",
    ]) {
      const parsed = parseDraftHomeRendererKey(
        draftHomeRendererKey({ home: HOME_B, generation: 1 }, hostKey),
      );

      expect(parsed).toEqual({ scope: { home: HOME_B, generation: 1 }, hostKey });
    }
  });

  it("refuses a key that carries no scope", () => {
    // A page that has not learned its scope yet composes the old key; the host
    // decides what that means, so this reader must not invent one.
    expect(parseDraftHomeRendererKey("conv-7")).toBeNull();
    expect(parseDraftHomeRendererKey("")).toBeNull();
    expect(parseDraftHomeRendererKey("dhm:dh-0123456789abcdef:g0\u0000conv-7")).toBeNull();
    expect(parseDraftHomeRendererKey("dhm:dh-0123456789abcdef\u0000conv-7")).toBeNull();
    expect(parseDraftHomeRendererKey("dhm:not-a-token:g1\u0000conv-7")).toBeNull();
    expect(parseDraftHomeRendererKey("dhm:dh-0123456789abcdef:g1\u0000")).toBeNull();
  });
});

describe("draftKeyOfForScope", () => {
  it("scopes the implicit default conversation by its agent, inside the home", () => {
    const keyOf = draftKeyOfForScope({ home: HOME_A, generation: 2 });

    expect(keyOf({ agentId: "agent-ana", conversationId: "default" })).toBe(
      draftHomeRendererKey({ home: HOME_A, generation: 2 }, "desktop:agent-default:agent-ana"),
    );
    expect(keyOf({ agentId: "agent-ana", conversationId: "conv-7" })).toBe(
      draftHomeRendererKey({ home: HOME_A, generation: 2 }, "conv-7"),
    );
  });

  it("gives two homes two slots for one pair", () => {
    const pair = { agentId: "agent-ana", conversationId: "conv-7" };

    expect(draftKeyOfForScope({ home: HOME_A, generation: 1 })(pair)).not.toBe(
      draftKeyOfForScope({ home: HOME_B, generation: 2 })(pair),
    );
  });
});

describe("the pre-conversation slots a home change revokes", () => {
  it("mirrors the page's sentinel exactly", () => {
    // The page's barrel does not export this constant; the window clears the
    // slots by their exact key, so a change on that side must fail here first.
    expect(DRAFT_UNCONNECTED_SLOT).toBe("\u0000unconnected");
  });

  it("names the bare slot and the owner-scoped one", () => {
    expect(draftUnconnectedSlots(null)).toEqual([DRAFT_UNCONNECTED_SLOT]);
    expect(draftUnconnectedSlots("agent-a")).toEqual([
      DRAFT_UNCONNECTED_SLOT,
      `agent-a${DRAFT_HOME_SEPARATOR}${DRAFT_UNCONNECTED_SLOT}`,
    ]);
  });
});
