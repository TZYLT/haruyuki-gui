/**
 * The shared reading of an `input_accepted` answer.
 *
 * Three claims, each of which a shell could get wrong on its own: a refusal
 * keeps both the code it branches on and the engine's own sentence it shows; a
 * written-but-unanswered send is reported as `unknown` rather than as a failure
 * or as a started turn; and an acknowledgement states one of two dispositions
 * this build knows, with everything else read as `unknown` instead of guessed.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "../command/types.js";
import { dispositionOf, mapInputAccepted } from "./send.js";

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

describe("mapInputAccepted", () => {
  it("reads the disposition the acknowledgement states", () => {
    expect(mapInputAccepted(answered({ disposition: "started" }))).toEqual({
      ok: true,
      disposition: "started",
    });
    expect(mapInputAccepted(answered({ disposition: "queued" }))).toEqual({
      ok: true,
      disposition: "queued",
    });
  });

  it("does not claim a disposition a written-but-unanswered send never stated", () => {
    expect(mapInputAccepted({ ok: true, completion: "accepted" })).toEqual({
      ok: true,
      disposition: "unknown",
    });
  });

  it("keeps the engine's sentence and this side's detail on a refusal", () => {
    expect(
      mapInputAccepted({
        ok: false,
        code: "TIMEOUT",
        engineText: "turn took too long",
        detail: "expired",
      }),
    ).toEqual({
      ok: false,
      code: "TIMEOUT",
      engineText: "turn took too long",
      detail: "expired",
    });
  });

  it("reports a refusal that carried neither string as two nulls", () => {
    expect(mapInputAccepted({ ok: false, code: "TIMEOUT" })).toEqual({
      ok: false,
      code: "TIMEOUT",
      engineText: null,
      detail: null,
    });
  });
});

describe("dispositionOf", () => {
  it.each([undefined, null, 42, "started", [], {}, { disposition: "paused" }] as const)(
    "answers unknown for %s rather than guessing",
    (value) => {
      expect(dispositionOf(value)).toBe("unknown");
    },
  );

  it("reads the two dispositions the engine states", () => {
    expect(dispositionOf({ disposition: "started" })).toBe("started");
    expect(dispositionOf({ disposition: "queued" })).toBe("queued");
  });
});
