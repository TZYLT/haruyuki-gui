/**
 * The ChatGPT plan-usage read.
 *
 * The cases below pin what the module exists for:
 *
 * - **the snapshot decodes whole** - the provider, the plan, both named windows,
 *   the additional ones, the credits and the spend limit, read from the shape the
 *   engine actually sends;
 * - **`null` is not `0`** - a window whose percentage the endpoint withheld keeps
 *   `null` through the decoder, while a reported `0` stays a measured zero;
 * - **a refusal is classified** - `not_connected` and `unsupported_target` map to
 *   their own codes with the engine's sentence, a rate limit keeps the wait it
 *   asked for, and every other refusal keeps its words under one code;
 * - **an unreadable answer is refused, not trimmed** - a window with no label, a
 *   numeric member sent as a string and a missing snapshot are all named;
 * - **the request is named, bounded and target-bound** - the capability name, the
 *   family's timeout ceiling, the target in the body, the alias and the refresh in
 *   the wire's spelling, no `runtime`, and a request that names no usable target
 *   never sent.
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult } from "./types.js";
import { defaultTimeoutMs } from "./timeouts.js";
import {
  CHATGPT_USAGE_MAX_PROVIDER_CHARS,
  chatGPTUsageFailureOf,
  createChatGPTUsageReader,
  decodeChatGPTUsageReply,
} from "./chatgpt-usage.js";
import type {
  ChatGPTUsageFailure,
  ChatGPTUsagePorts,
  ChatGPTUsageReadRequest,
  ChatGPTUsageReader,
  ChatGPTUsageSettled,
} from "./chatgpt-usage.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The instant every fixture snapshot was taken at. */
const FETCHED_AT = "2026-01-01T00:00:00.000Z";

/** One reset instant, in the epoch seconds the payload carries. */
const RESETS_AT = 1767225600;

/**
 * One usage window, in the shape the engine sends it.
 *
 * @param overrides members to replace
 * @returns the window payload
 */
function window(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: "5h",
    usedPercent: 58,
    windowDurationMins: 300,
    resetsAt: RESETS_AT,
    ...overrides,
  };
}

/**
 * One snapshot, in the shape the engine sends it.
 *
 * @param overrides members to replace
 * @returns the snapshot payload
 */
function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providerName: "chatgpt",
    fetchedAt: FETCHED_AT,
    summary: "Usage: 5h 42% left · weekly 0% left",
    planType: "plus",
    limitReached: false,
    rateLimitReachedType: null,
    primary: window(),
    secondary: window({ label: "weekly", windowDurationMins: 10080 }),
    additional: [],
    credits: null,
    individualLimit: null,
    ...overrides,
  };
}

/**
 * One successful reply, in the shape the channel hands back.
 *
 * @param overrides members to replace
 * @returns the reply payload
 */
function reply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { success: true, target: "local", usage: snapshot(), ...overrides };
}

/** An answer that asked for one thing and was given another. */
function refused(codes: {
  readonly code: string;
  readonly message?: string;
  readonly engineCode?: string;
}): CommandResult {
  return {
    ok: false,
    error: {
      code: "REJECTED",
      detail: `the engine refused request req-1: ${codes.code}`,
      engineText: codes.message ?? codes.code,
      ...(codes.engineCode === undefined ? {} : { engineCode: codes.engineCode }),
    },
  };
}

/**
 * A sender that records its requests and answers each in turn.
 *
 * @param answers the answers to give, one per send
 * @returns the ports and the recorded requests
 */
function recorder(answers: readonly CommandResult[]): {
  readonly ports: ChatGPTUsagePorts;
  readonly sent: CommandRequest[];
} {
  const sent: CommandRequest[] = [];

  return {
    sent,
    ports: {
      send: async (request) => {
        sent.push(request);
        const answer = answers[sent.length - 1];

        if (answer === undefined) {
          throw new Error("the reader sent more requests than the fixture answers");
        }

        return answer;
      },
    },
  };
}

/**
 * Read once through a fresh reader and return what it settled to.
 *
 * @param answers the answers to give
 * @param request the read to make
 * @returns the settlement and the requests that were sent
 */
async function readOnce(
  answers: readonly CommandResult[],
  request: ChatGPTUsageReadRequest,
): Promise<{ readonly settled: ChatGPTUsageSettled; readonly sent: readonly CommandRequest[] }> {
  const fixture = recorder(answers);
  const reader: ChatGPTUsageReader = createChatGPTUsageReader(fixture.ports);

  return { settled: await reader.read(request), sent: fixture.sent };
}

/**
 * The failure arm of a settlement, failing the test when the read succeeded.
 *
 * @param settled the settlement to inspect
 * @returns the failure
 */
function failureOf(settled: ChatGPTUsageSettled): ChatGPTUsageFailure {
  expect(settled.ok).toBe(false);

  if (settled.ok) {
    throw new Error("the fixture read succeeded where a failure was expected");
  }

  return settled.failure;
}

/* ------------------------------------------------------------------------- */
/* Decoding a measured reply                                                 */
/* ------------------------------------------------------------------------- */

describe("decodeChatGPTUsageReply", () => {
  it("decodes the windows, the plan and the provider from a measured reply", () => {
    const decoded = decodeChatGPTUsageReply(reply());

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.value.target).toBe("local");
    expect(decoded.value.providerName).toBe("chatgpt");
    expect(decoded.value.fetchedAt).toBe(FETCHED_AT);
    expect(decoded.value.planType).toBe("plus");
    expect(decoded.value.limitReached).toBe(false);
    expect(decoded.value.rateLimitReachedType).toBeNull();
    expect(decoded.value.primary).toEqual({
      label: "5h",
      usedPercent: 58,
      windowDurationMins: 300,
      resetsAt: RESETS_AT,
    });
    expect(decoded.value.secondary).toEqual({
      label: "weekly",
      usedPercent: 58,
      windowDurationMins: 10080,
      resetsAt: RESETS_AT,
    });
    expect(decoded.value.additional).toEqual([]);
  });

  it("keeps the additional windows and the engine's own summary", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({
        usage: snapshot({
          additional: [window({ label: "o3", usedPercent: 12 })],
        }),
      }),
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.value.additional).toHaveLength(1);
    expect(decoded.value.additional[0]?.label).toBe("o3");
    expect(decoded.value.additional[0]?.usedPercent).toBe(12);
    expect(decoded.value.summary).toBe("Usage: 5h 42% left · weekly 0% left");
  });

  it("decodes the credits and the spend limit when the account reported them", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({
        usage: snapshot({
          credits: { balance: "12.50", availableCount: 3, hasCredits: true, unlimited: false },
          individualLimit: {
            limit: "100",
            used: "20",
            remainingPercent: 80,
            resetsAt: RESETS_AT,
          },
        }),
      }),
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.value.credits).toEqual({
      balance: "12.50",
      availableCount: 3,
      hasCredits: true,
      unlimited: false,
    });
    expect(decoded.value.individualLimit).toEqual({
      limit: "100",
      used: "20",
      remainingPercent: 80,
      resetsAt: RESETS_AT,
    });
  });

  it("keeps a withheld percentage as null and a reported zero as zero", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({
        usage: snapshot({
          primary: window({ usedPercent: 0 }),
          secondary: window({ label: "weekly", usedPercent: null, resetsAt: null }),
        }),
      }),
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.value.primary?.usedPercent).toBe(0);
    expect(decoded.value.secondary?.usedPercent).toBeNull();
    expect(decoded.value.secondary?.resetsAt).toBeNull();
  });

  it("answers with no window when the account reported none", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({ usage: snapshot({ primary: null, secondary: null, additional: [] }) }),
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.value.primary).toBeNull();
    expect(decoded.value.secondary).toBeNull();
    expect(decoded.value.additional).toEqual([]);
  });

  it("reads the target the reply echoed", () => {
    const decoded = decodeChatGPTUsageReply(reply({ target: "api" }));

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.value.target).toBe("api");
  });
});

/* ------------------------------------------------------------------------- */
/* Refusals                                                                  */
/* ------------------------------------------------------------------------- */

describe("chatGPTUsageFailureOf", () => {
  it("classifies a refusal that named no connected account", () => {
    const failure = chatGPTUsageFailureOf({
      success: false,
      target: "local",
      error: {
        code: "not_connected",
        message: "No local ChatGPT OAuth provider is connected.",
      },
    });

    expect(failure).toEqual({
      code: "not-connected",
      message: "No local ChatGPT OAuth provider is connected.",
    });
  });

  it("classifies a refusal that named an unsupported target", () => {
    const failure = chatGPTUsageFailureOf({
      success: false,
      target: "local",
      error: {
        code: "unsupported_target",
        message: "ChatGPT usage is only available for local or cloud providers.",
      },
    });

    expect(failure?.code).toBe("unsupported-target");
    expect(failure?.message).toBe("ChatGPT usage is only available for local or cloud providers.");
  });

  it("keeps the wait a rate-limited read asked for", () => {
    const failure = chatGPTUsageFailureOf({
      success: false,
      target: "api",
      error: { code: "rate_limited", message: "Slow down.", retryAfterMs: 2500 },
    });

    expect(failure).toEqual({ code: "rate-limited", message: "Slow down.", retryAfterMs: 2500 });
  });

  it("keeps every other refusal's words under one code", () => {
    const failure = chatGPTUsageFailureOf({
      success: false,
      target: "local",
      error: { code: "forbidden", message: "ChatGPT usage is not available for this account." },
    });

    expect(failure?.code).toBe("refused");
    expect(failure?.message).toBe("ChatGPT usage is not available for this account.");
  });

  it("answers a refusal that carried no error with its own sentence", () => {
    const failure = chatGPTUsageFailureOf({ success: false, target: "local" });

    expect(failure?.code).toBe("refused");
    expect(failure?.message).not.toBe("");
  });

  it("answers null when the reply is not a refusal", () => {
    expect(chatGPTUsageFailureOf(reply())).toBeNull();
    expect(chatGPTUsageFailureOf(null)).toBeNull();
    expect(chatGPTUsageFailureOf([])).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* Unreadable answers                                                        */
/* ------------------------------------------------------------------------- */

describe("decodeChatGPTUsageReply refusals of shape", () => {
  it("names the payload when the answer is not a record", () => {
    expect(decodeChatGPTUsageReply(null)).toEqual({ ok: false, problem: "payload" });
    expect(decodeChatGPTUsageReply(["usage"])).toEqual({ ok: false, problem: "payload" });
  });

  it("names the refusal itself rather than decoding it as a reading", () => {
    expect(decodeChatGPTUsageReply({ success: false, target: "local" })).toEqual({
      ok: false,
      problem: "refused",
    });
  });

  it("names the target when it is missing or unknown", () => {
    expect(decodeChatGPTUsageReply(reply({ target: undefined }))).toEqual({
      ok: false,
      problem: "target",
    });
    expect(decodeChatGPTUsageReply(reply({ target: "cloud" }))).toEqual({
      ok: false,
      problem: "target",
    });
  });

  it("names the snapshot when the reply carried none", () => {
    expect(decodeChatGPTUsageReply(reply({ usage: undefined }))).toEqual({
      ok: false,
      problem: "usage",
    });
  });

  it("refuses a window with no readable name instead of renaming it", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({ usage: snapshot({ primary: window({ label: "   " }) }) }),
    );

    expect(decoded).toEqual({ ok: false, problem: "window" });
  });

  it("refuses a numeric member sent in a type this build cannot show", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({ usage: snapshot({ primary: window({ usedPercent: "58" }) }) }),
    );

    expect(decoded).toEqual({ ok: false, problem: "window" });
  });

  it("refuses a negative percentage instead of clamping it", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({ usage: snapshot({ primary: window({ usedPercent: -1 }) }) }),
    );

    expect(decoded).toEqual({ ok: false, problem: "window" });
  });

  it("refuses a window list that is not a list", () => {
    const decoded = decodeChatGPTUsageReply(reply({ usage: snapshot({ additional: "none" }) }));

    expect(decoded).toEqual({ ok: false, problem: "window" });
  });

  it("refuses an unreadable window inside the list rather than dropping it", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({ usage: snapshot({ additional: [window({ label: "" })] }) }),
    );

    expect(decoded).toEqual({ ok: false, problem: "window" });
  });

  it("reports unsent fields as absent rather than as zero", () => {
    const decoded = decodeChatGPTUsageReply(
      reply({ usage: snapshot({ summary: undefined, credits: { availableCount: "many" } }) }),
    );

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.value.summary).toBeNull();
    expect(decoded.value.credits).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The reader                                                                */
/* ------------------------------------------------------------------------- */

describe("createChatGPTUsageReader", () => {
  it("names the capability, the target and the family's timeout", async () => {
    const { sent } = await readOnce([{ ok: true, data: reply(), raw: {} }], { target: "local" });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.capability).toBe("usage.chatgpt");
    expect(sent[0]?.body).toEqual({ target: "local" });
    expect(sent[0]?.timeoutMs).toBe(defaultTimeoutMs("usage.chatgpt"));
    expect(sent[0] !== undefined && "runtime" in sent[0]).toBe(false);
  });

  it("forwards the provider alias and the forced refresh in the wire's spelling", async () => {
    const { sent } = await readOnce([{ ok: true, data: reply(), raw: {} }], {
      target: "api",
      providerName: "chatgpt-work",
      forceRefresh: true,
    });

    expect(sent[0]?.body).toEqual({
      target: "api",
      provider_name: "chatgpt-work",
      force_refresh: true,
    });
  });

  it("omits the optional members the caller did not state", async () => {
    const { sent } = await readOnce([{ ok: true, data: reply(), raw: {} }], { target: "local" });

    expect(sent[0]?.body).not.toHaveProperty("provider_name");
    expect(sent[0]?.body).not.toHaveProperty("force_refresh");
  });

  it("sends nothing when the request names no usable target", async () => {
    const cases: unknown[] = [{}, { target: "cloud" }, { target: 1 }, null];

    for (const request of cases) {
      const fixture = recorder([]);
      const settled = await createChatGPTUsageReader(fixture.ports).read(
        request as ChatGPTUsageReadRequest,
      );

      expect(failureOf(settled).code).toBe("invalid-request");
      expect(fixture.sent).toHaveLength(0);
    }
  });

  it("sends nothing when the provider alias is empty or too long", async () => {
    const aliases = ["", "   ", "x".repeat(CHATGPT_USAGE_MAX_PROVIDER_CHARS + 1)];

    for (const providerName of aliases) {
      const fixture = recorder([]);
      const settled = await createChatGPTUsageReader(fixture.ports).read({
        target: "local",
        providerName,
      });

      expect(failureOf(settled).code).toBe("invalid-request");
      expect(fixture.sent).toHaveLength(0);
    }
  });

  it("sends nothing when the forced refresh is not a boolean", async () => {
    const fixture = recorder([]);
    const settled = await createChatGPTUsageReader(fixture.ports).read({
      target: "local",
      forceRefresh: "yes" as unknown as boolean,
    });

    expect(failureOf(settled).code).toBe("invalid-request");
    expect(fixture.sent).toHaveLength(0);
  });

  it("answers a measured reply with the reading", async () => {
    const { settled } = await readOnce([{ ok: true, data: reply(), raw: {} }], { target: "local" });

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.providerName).toBe("chatgpt");
    expect(settled.value.primary?.label).toBe("5h");
  });

  it("answers a payload refusal with its own classification", async () => {
    const refusal = {
      success: false,
      target: "local",
      error: { code: "not_connected", message: "No local ChatGPT OAuth provider is connected." },
    };
    const { settled } = await readOnce([{ ok: true, data: refusal, raw: refusal }], {
      target: "local",
    });

    expect(failureOf(settled).code).toBe("not-connected");
  });

  it("passes a transport failure's code and the engine's words through", async () => {
    const { settled } = await readOnce([refused({ code: "not_connected" })], { target: "local" });
    const failure = failureOf(settled);

    expect(failure.code).toBe("REJECTED");
    expect(failure.message).toBe("not_connected");
  });

  it("classifies the engine's own code from the transport path", async () => {
    // Red when: `engineFailure` ignores `error.engineCode` and returns the
    // client's REJECTED. The page then draws a generic refusal where the engine
    // said exactly why, which is the defect the code field exists to fix.
    const { settled } = await readOnce(
      [
        refused({
          code: "not_connected",
          engineCode: "not_connected",
          message: "No local ChatGPT OAuth provider is connected.",
        }),
      ],
      { target: "local" },
    );
    const failure = failureOf(settled);

    expect(failure.code).toBe("not-connected");
    expect(failure.message).toBe("No local ChatGPT OAuth provider is connected.");
  });

  it("classifies an unsupported target from the transport path", async () => {
    const { settled } = await readOnce(
      [refused({ code: "unsupported_target", engineCode: "unsupported_target" })],
      { target: "api" },
    );

    expect(failureOf(settled).code).toBe("unsupported-target");
  });

  it("keeps the old answer for an engine code this build does not know", async () => {
    // Red when: an unrecognised engine word is published as itself, inventing a
    // branch the contract's code set never declared. The client's REJECTED is
    // the fallback, exactly as before the code was carried.
    const { settled } = await readOnce(
      [refused({ code: "brand_new_reason", engineCode: "brand_new_reason" })],
      { target: "local" },
    );
    const failure = failureOf(settled);

    expect(failure.code).toBe("REJECTED");
    expect(failure.message).toBe("brand_new_reason");
  });

  it("keeps the old answer when the transport refusal carried no code", async () => {
    const { settled } = await readOnce([refused({ code: "something" })], { target: "local" });

    expect(failureOf(settled).code).toBe("REJECTED");
  });

  it("answers an unreadable successful reply as unreadable", async () => {
    const { settled } = await readOnce([{ ok: true, data: { nothing: true }, raw: {} }], {
      target: "local",
    });

    expect(failureOf(settled).code).toBe("unreadable-answer");
  });

  it("asks the engine again for every read", async () => {
    const { ports } = recorder([
      { ok: true, data: reply(), raw: {} },
      { ok: true, data: reply({ usage: snapshot({ planType: "pro" }) }), raw: {} },
    ]);
    const reader = createChatGPTUsageReader(ports);

    const first = await reader.read({ target: "local" });
    const second = await reader.read({ target: "local" });

    expect(first.ok && first.value.planType).toBe("plus");
    expect(second.ok && second.value.planType).toBe("pro");
  });
});
