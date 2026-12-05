/**
 * The autostart route's declaration: one channel, a closed operation list, the
 * failure vocabulary, and the two decoders both sides use.
 *
 * The declarations are shared by the main-process route and the renderer
 * transport, which is why the decoders live here rather than on one side: a
 * payload spelling that only one of them accepts is exactly the drift the
 * channel's own test catches before a page asks a question nobody answers.
 */

import { describe, expect, it } from "vitest";

import { AUTOSTART_RUN_CHANNEL as BRIDGE_AUTOSTART_CHANNEL } from "../../bridge.js";
import {
  AUTOSTART_RUN_CHANNEL,
  AUTOSTART_RUN_FAILURE_CODES,
  AUTOSTART_RUN_OPERATIONS,
  decodeAutostartReading,
  decodeAutostartRunReply,
  decodeAutostartRunRequest,
} from "../autostart.js";

describe("the autostart declaration", () => {
  it("names one channel whose spelling is the route's own", () => {
    expect(AUTOSTART_RUN_CHANNEL).toBe("bridge:control.autostart.run");
    expect(BRIDGE_AUTOSTART_CHANNEL).toBe(AUTOSTART_RUN_CHANNEL);
  });

  it("answers exactly two operations", () => {
    expect(AUTOSTART_RUN_OPERATIONS).toEqual(["read", "set"]);
  });

  it("names every failure code exactly once", () => {
    expect(new Set(AUTOSTART_RUN_FAILURE_CODES).size).toBe(AUTOSTART_RUN_FAILURE_CODES.length);
    expect([...AUTOSTART_RUN_FAILURE_CODES].sort()).toEqual(
      [
        "disconnected",
        "invalid-request",
        "no-home",
        "refused",
        "stale",
        "timeout",
        "unsupported",
      ].sort(),
    );
  });
});

describe("decoding a request", () => {
  it("reads a read request", () => {
    expect(decodeAutostartRunRequest({ operation: "read" })).toEqual({
      ok: true,
      request: { operation: "read" },
    });
  });

  it("reads a set request with its boolean", () => {
    expect(decodeAutostartRunRequest({ operation: "set", enabled: true })).toEqual({
      ok: true,
      request: { operation: "set", enabled: true },
    });
  });

  it("ignores a member it does not read", () => {
    expect(decodeAutostartRunRequest({ operation: "read", scope: "another-home" })).toEqual({
      ok: true,
      request: { operation: "read" },
    });
  });

  it("refuses a payload that is not an object", () => {
    for (const payload of [null, undefined, "read", 7, []]) {
      const decoded = decodeAutostartRunRequest(payload);

      expect(decoded.ok).toBe(false);
    }
  });

  it("refuses an operation the route does not answer", () => {
    for (const operation of ["write", "READ", "", 1, null]) {
      const decoded = decodeAutostartRunRequest({ operation });

      expect(decoded.ok).toBe(false);
    }
  });

  it("refuses a set request whose enabled is not a boolean", () => {
    for (const enabled of [undefined, null, "true", 1]) {
      const decoded = decodeAutostartRunRequest({ operation: "set", enabled });

      expect(decoded.ok).toBe(false);
    }
  });
});

describe("decoding a reply", () => {
  it("reads a successful reading", () => {
    expect(
      decodeAutostartRunReply({
        ok: true,
        operation: "set",
        reading: { enabled: true, home: "C:\\home", supported: true },
      }),
    ).toEqual({
      ok: true,
      operation: "set",
      reading: { enabled: true, home: "C:\\home", supported: true },
    });
  });

  it("keeps a reason when the host wrote one", () => {
    const reply = decodeAutostartRunReply({
      ok: true,
      operation: "read",
      reading: {
        enabled: false,
        home: "C:\\home",
        supported: true,
        reason: "the task points elsewhere",
      },
    });

    expect(reply?.ok).toBe(true);
    expect(reply?.ok === true ? reply.reading.reason : null).toBe("the task points elsewhere");
  });

  it("reads every failure code", () => {
    for (const code of AUTOSTART_RUN_FAILURE_CODES) {
      expect(decodeAutostartRunReply({ ok: false, code, detail: "a sentence" })).toEqual({
        ok: false,
        code,
        detail: "a sentence",
      });
    }
  });

  it("refuses a reply neither arm describes", () => {
    const unreadable: unknown[] = [
      null,
      {},
      { ok: true },
      { ok: true, operation: "read" },
      { ok: true, operation: "write", reading: { enabled: false, home: "", supported: true } },
      { ok: true, operation: "read", reading: { enabled: false, home: "", supported: "yes" } },
      { ok: false, code: "made-up", detail: "a sentence" },
      { ok: false, code: "refused" },
    ];

    for (const reply of unreadable) expect(decodeAutostartRunReply(reply)).toBeNull();
  });
});

describe("decoding a reading", () => {
  it("refuses a reading with a mis-typed reason", () => {
    expect(
      decodeAutostartReading({ enabled: false, home: "", supported: false, reason: 7 }),
    ).toBeNull();
  });

  it("accepts the empty-home absence", () => {
    expect(decodeAutostartReading({ enabled: false, home: "", supported: true })).toEqual({
      enabled: false,
      home: "",
      supported: true,
    });
  });
});
