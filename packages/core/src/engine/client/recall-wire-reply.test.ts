/**
 * The recall reads, driven through the chain the shells actually run.
 *
 * Every other case in this directory hands a decoder a hand-built record, which
 * is why the defect these cases pin stayed invisible: the fakes wrote the whole
 * engine output into `data`, so a decoder that required the verdict passed while
 * the running product could never satisfy it.
 *
 * These cases build the real pieces and let them meet:
 *
 *   a reply frame exactly as the engine writes one
 *     -> `JSON.stringify` and `channel.ingest` (the transport's one entry)
 *       -> `createFrameReader` (the production reader, no double)
 *         -> the channel's settle path
 *           -> the domain action the shell calls
 *
 * So a case can only pass if the payload the action receives is the one the
 * production reader produces. The frame type is asked of the capability table
 * rather than spelled, so these cases also stay inside the directory's rule that
 * no wire id is written by hand.
 *
 * What the defect was: the reader settles the verdict into `ok` and forwards a
 * payload without the `success` member, and the recall decoders demanded that
 * same member a second time. The fix is on this side of the seam - the action
 * that holds the outcome tells the decoder what it knows - so the transport is
 * unchanged and the cases below fail if any decoder goes back to reading a field
 * the transport removed.
 */

import { afterEach, describe, expect, it } from "vitest";

import type { CapabilityName } from "./capability-names.js";
import { replyWireOf } from "./capability-names.js";
import {
  assertNoLeakedTimers,
  makeClock,
  trackChannel,
  trackClock,
} from "./channel-test-support.js";
import type { EngineChannel } from "./channel.js";
import { createChannel } from "./channel.js";
import { createFrameReader } from "./frame-reader.js";
import { createPassiveRecall, decodePassiveRecallNow } from "./passive-recall.js";
import { decodeRecallStatus, type RecallStatus } from "./recall.js";
import type { RecallCommand, RecallTransport } from "./recall.js";
import { createRecall } from "./recall-actions.js";
import type { RecallCommandPort } from "./recall-settings.js";
import { createRecallSettingsActions } from "./recall-settings.js";

afterEach(() => {
  // Asserts before it cleans: see `assertNoLeakedTimers`. Calling
  // `closeHarnesses()` first would free the timers and make the check vacuous.
  assertNoLeakedTimers();
});

const AGENT = "agent-ada";
const SCOPE = { agentId: AGENT, conversationId: "conv-1" } as const;

/** The lexical row as the engine stores it. */
function lexicalSettings(): Record<string, unknown> {
  return {
    enabled: true,
    timeoutMs: 1500,
    dedupTurns: 10,
    limit: 3,
    excerptCharacters: 400,
    totalCharacters: 1600,
    minScoreRatio: 0.3,
    diversity: "none",
    excerptLines: 2,
    display: "summary",
  };
}

/** The vector index's status, as the frame carries it. */
function indexStatus(): Record<string, unknown> {
  return {
    enabled: false,
    ready: false,
    settings: {
      enabled: false,
      backend: "builtin",
      model: "bge-small-zh-v1.5",
      endpoint: null,
      weight: 0.5,
      candidate_depth: 50,
      chunk_target: 200,
      chunk_max: 256,
      chunk_overlap: 32,
      max_chunks_per_message: 1024,
      threads: 0,
      gpu: "auto",
      quantization: "float32",
      keep_spaces: 2,
    },
    space: null,
    calibration: null,
    build: null,
    egress: false,
    failure: null,
  };
}

/**
 * A channel that writes into a list, with the production reader installed.
 *
 * The frame is handed back as text because that is what `ingest` takes: a case
 * that handed an object to the reader would skip the parse and could pass on a
 * shape the transport never produces.
 */
interface Wire {
  /** The channel itself, for a case that sends one command directly. */
  readonly channel: EngineChannel;
  /** The port the passive-recall actions are built over. */
  readonly port: RecallCommandPort;
  /** The transport the recall actions are built over. */
  readonly transport: RecallTransport;
  /** The correlation id of the last command the channel wrote. */
  lastRequestId(): string | undefined;
  /** Feed a successful reply to the channel the way the socket would. */
  answer(capability: CapabilityName, body: Record<string, unknown>): void;
  /** Feed a refusal, the shape the engine answers `success: false` with. */
  refuse(capability: CapabilityName, body: Record<string, unknown>): void;
}

function createWire(): Wire {
  const clock = makeClock();
  trackClock(clock);
  const requestIds: string[] = [];

  const channel: EngineChannel = trackChannel(
    createChannel({
      agentId: AGENT,
      write: (_request, requestId) => {
        if (requestId !== undefined) requestIds.push(requestId);
      },
      reader: createFrameReader(),
      clock: clock.clock,
    }),
  );

  /** The frame the engine would write for one answered command. */
  function frame(
    capability: CapabilityName,
    body: Record<string, unknown>,
    success: boolean,
  ): string {
    const frameType = replyWireOf(capability);
    if (frameType === undefined) throw new Error(`${capability} has no reply frame`);
    const requestId = requestIds[requestIds.length - 1];
    if (requestId === undefined) throw new Error("the command was never written");
    return JSON.stringify({ type: frameType, request_id: requestId, success, ...body });
  }

  return {
    channel,
    port: channel,
    // The recall action module's transport: the same channel, narrowed to the
    // answer-or-failure shape it states. `ok` here is the verdict the transport
    // settled, which is the whole point of these cases.
    transport: {
      async send(command: RecallCommand) {
        const result = await channel.send(command);
        return result.ok
          ? { ok: true as const, response: result.data }
          : { ok: false as const, error: result.error };
      },
    },
    lastRequestId: () => requestIds[requestIds.length - 1],
    answer(capability, body) {
      channel.ingest(frame(capability, body, true));
    },
    refuse(capability, body) {
      channel.ingest(frame(capability, body, false));
    },
  };
}

describe("the passive-recall read, through the frame the engine sends", () => {
  it("decodes the values from the reply the reader forwards", async () => {
    // Red while the decoder re-read the verdict the transport had consumed: every
    // live `/recall status` answered "no readable success flag" while a
    // hand-built record passed.
    const wire = createWire();
    const passive = createPassiveRecall(wire.port);

    const pending = passive.read(SCOPE);
    wire.answer("settings.getRecallSettings", { settings: lexicalSettings() });
    const reading = await pending;

    // Asserted as the message rather than the boolean so a regression names
    // itself: "the engine's recall settings answer has no readable success flag"
    // is the sentence a reader saw.
    expect(reading.ok ? "read" : reading.error.message).toBe("read");
    if (!reading.ok) return;
    expect(reading.value.enabled).toBe(true);
    expect(reading.value.limit).toBe(3);
    expect(reading.value.display).toBe("summary");
  });

  it("decodes a dry-run answer from the reply the reader forwards", async () => {
    const wire = createWire();
    const passive = createPassiveRecall(wire.port);

    const pending = passive.now(SCOPE, "where did we land on the retry policy");
    wire.answer("settings.recallNow", {
      status: "injected",
      passages: [{ source: "transcript", header: "turn 4", text: "we chose exponential backoff" }],
      timedOut: false,
    });
    const reading = await pending;

    expect(reading.ok ? "read" : reading.error.message).toBe("read");
    if (!reading.ok) return;
    expect(reading.value.status).toBe("injected");
    expect(reading.value.passages).toEqual([
      { source: "transcript", header: "turn 4", text: "we chose exponential backoff" },
    ]);
    expect(reading.value.timedOut).toBe(false);
    expect(reading.value.reason).toBeNull();
  });

  it("still refuses a reply whose verdict said the engine declined", async () => {
    // The reader classifies `success: false` as a failure before any decoder
    // runs, so the action returns the transport's refusal and never reads the
    // body. This case fails if a change lets a declined read through as data.
    const wire = createWire();
    const passive = createPassiveRecall(wire.port);

    const pending = passive.read(SCOPE);
    wire.refuse("settings.getRecallSettings", { settings: null, error: "recall_disabled" });
    const reading = await pending;

    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    // The engine's own sentence survives the trip: a declined read reported
    // without its reason would be an unexplained failure.
    expect(reading.error.engineText).toBe("recall_disabled");
  });
});

describe("the vector-index status read, through the frame the engine sends", () => {
  it("decodes the status the settings actions read", async () => {
    // The shell's own vector-status path. It already tolerated the stripped flag,
    // so this case pins that a fix on the other decoder cannot regress it.
    const wire = createWire();
    const recall = createRecallSettingsActions(wire.port);

    const pending = recall.readStatus(SCOPE);
    wire.answer("settings.getRecallStatus", { status: indexStatus() });
    const reading = await pending;

    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.value.enabled).toBe(false);
    expect(reading.value.ready).toBe(false);
    expect(reading.value.egress).toBe(false);
    expect(reading.value.model).toBe("bge-small-zh-v1.5");
  });

  it("decodes the status the data-plane decoder reads", async () => {
    // `recall.ts` holds the second status decoder, reached through
    // `recall-actions`. It required a boolean `success` from a payload the
    // transport had already stripped, so through the real reader it answered
    // "unreadable" for every live reply.
    const wire = createWire();
    const recall = createRecall(wire.transport);

    const pending = recall.readStatus();
    wire.answer("settings.getRecallStatus", { status: indexStatus() });
    const reading = await pending;

    expect(reading.ok ? "ok" : reading.failure.code).toBe("ok");
    if (!reading.ok) return;
    expect(reading.value.enabled).toBe(false);
    expect(reading.value.ready).toBe(false);
    expect(reading.value.egress).toBe(false);
    expect(reading.value.building).toBe(false);
  });
});

describe("what the supplied verdict cannot override", () => {
  // Three protections the decode-side change must leave standing. Each one calls
  // the decoder on a body this build builds, because what is under test is the
  // decoder's own reading rule rather than the channel's routing; the mutation
  // evidence for each is recorded beside the case it protects.

  it("refuses an unknown shape whatever verdict it was given", () => {
    // A body that is not a record has no member to trust, and "an answer
    // arrived" says nothing about what arrived in. Removing the record guard
    // makes this case throw instead of refusing.
    for (const shape of [null, undefined, "nope", 7, [], ["settings"]]) {
      expect(decodePassiveRecallNow(shape, true)).toEqual({ ok: false, field: "payload" });
      expect(decodePassiveRecallNow(shape, false)).toEqual({ ok: false, field: "payload" });
      expect(decodePassiveRecallNow(shape)).toEqual({ ok: false, field: "payload" });
    }
  });

  it("refuses a body whose own verdict says the engine declined", () => {
    // The refusal is the engine's, and a caller's "an answer arrived" is not
    // evidence about it. Deleting the `declared === false` branch turns this
    // into a reading of the passages listed beside the refusal.
    const refusedBody = {
      success: false,
      status: "injected",
      timedOut: false,
      passages: [{ source: "transcript", header: "turn 4", text: "never injected" }],
      error: "recall_locked",
    };

    expect(decodePassiveRecallNow(refusedBody, true)).toEqual({
      ok: false,
      field: "success:false",
    });
    expect(decodePassiveRecallNow(refusedBody, false)).toEqual({
      ok: false,
      field: "success:false",
    });
    expect(decodePassiveRecallNow(refusedBody)).toEqual({ ok: false, field: "success:false" });
  });

  it("refuses a contradicted verdict instead of picking one", () => {
    // The conflict: the caller says the transport refused, and the body says the
    // engine answered. Believing either one silently would report a read that
    // never happened or hide one that did.
    expect(
      decodePassiveRecallNow({ status: "injected", timedOut: false, passages: [] }, false),
    ).toEqual({ ok: false, field: "success:false" });

    // A non-boolean flag is not a verdict this build can read, whatever the
    // caller says; reading `"no"` as truthy would accept an answer the protocol
    // never declared.
    expect(
      decodePassiveRecallNow(
        { success: "no", status: "injected", timedOut: false, passages: [] },
        true,
      ),
    ).toEqual({ ok: false, field: "success flag" });
  });

  it("still demands the flag when no caller supplies a verdict", () => {
    // The hand-built-record path keeps today's strictness: a body with no
    // `success` is not an answer unless someone who knows says it is. Without
    // this, the decode-side change would have made every decoder permissive.
    const unflagged = { status: "injected", timedOut: false, passages: [] };

    expect(decodePassiveRecallNow(unflagged)).toEqual({ ok: false, field: "success flag" });
    expect(decodePassiveRecallNow(unflagged, true).ok).toBe(true);
  });
});

describe("the status decoder's own reading rules, with a verdict supplied", () => {
  /** One status body the data-plane decoder can read. */
  function statusBody(): Record<string, unknown> {
    return {
      enabled: false,
      ready: false,
      settings: {
        backend: "builtin",
        model: "bge-small-zh-v1.5",
        endpoint: null,
        quantization: "float32",
        gpu: "auto",
        threads: 0,
      },
      space: null,
      calibration: null,
      build: null,
      egress: false,
      failure: null,
    };
  }

  it("refuses an unknown shape whatever verdict it was given", () => {
    // No record, no status: the caller's verdict says an answer arrived, not
    // that the answer was a status. Deleting the record guard makes this throw.
    for (const shape of [null, undefined, "nope", 7, []]) {
      expect(decodeRecallStatus(shape, true).ok).toBe(false);
      expect(decodeRecallStatus(shape, false).ok).toBe(false);
      expect(decodeRecallStatus(shape).ok).toBe(false);
    }
  });

  it("keeps an engine refusal a refusal when the caller said an answer arrived", () => {
    // The engine declining with no status is the missing runtime port, not a
    // reading. Believing the caller's `true` over the body's `false` would report
    // an index this listener never had.
    const declined = { success: false, status: null, error: "not_configured" };

    for (const answered of [true, false, undefined]) {
      const result = decodeRecallStatus(declined, answered);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("runtime-unavailable");
      expect(result.failure.engineText).toBe("not_configured");
    }
  });

  it("refuses a refusal that still carries a status", () => {
    // The contradiction: declined, yet a status is present. There is no reading
    // that honours both, and inventing one would show a refused read as a live
    // index.
    const contradictory = { success: false, status: statusBody() };

    for (const answered of [true, false, undefined]) {
      expect(decodeRecallStatus(contradictory, answered).ok).toBe(false);
    }
  });

  it("still demands the flag when no caller supplies a verdict", () => {
    // The strict reading is unchanged for a caller holding a bare body: this is
    // what stops a hand-built record from becoming an answer.
    expect(decodeRecallStatus({ status: statusBody() }).ok).toBe(false);
    expect(decodeRecallStatus({ status: statusBody() }, true).ok).toBe(true);
  });

  it("lets the caller's verdict decide only when the body has none", () => {
    // The real path: the transport consumed the member, so the payload has no
    // flag and the caller's answer is the only evidence left.
    const forwarded = { status: statusBody() };

    const result = decodeRecallStatus(forwarded, true);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.enabled).toBe(false);
    expect(result.value.ready).toBe(false);
    expect(result.value.egress).toBe(false);
    expect(result.value.failure).toBeNull();
  });
});

/**
 * Wait until the channel writes another command.
 *
 * A write action re-reads the status, so its answer and the re-read's answer are
 * two separate frames with two correlation ids. Answering both at once would send
 * the second frame under the first request's id, which the settle path has already
 * resolved and would drop.
 *
 * @param wire the wire to watch
 * @param previous the request id that must be replaced
 */
async function untilWritten(wire: Wire, previous: string | undefined): Promise<void> {
  for (let tick = 0; tick < 20; tick += 1) {
    if (wire.lastRequestId() !== previous) return;
    await Promise.resolve();
  }

  throw new Error("the channel wrote nothing new");
}

/** A decoded status the build gate permits: the index is on. */
function buildableStatus(): RecallStatus {
  return { ...indexStatus(), enabled: true, building: false } as RecallStatus;
}

/** A decoded status the cancel gate permits: a build is live. */
function buildingStatus(): RecallStatus {
  return { ...indexStatus(), enabled: true, building: true } as RecallStatus;
}

describe("the recall write receipts, through the frame the engine sends", () => {
  it("decodes an enable receipt from the reply the reader forwards", async () => {
    // The write path had the same defect as the reads: `writeReply` demanded the
    // `success` member the reader had already consumed into its verdict, so every
    // live enable, disable, build and cancel reported an unreadable answer.
    const wire = createWire();
    const recall = createRecall(wire.transport);

    const pending = recall.enable();
    await untilWritten(wire, undefined);
    const first = wire.lastRequestId();
    wire.answer("settings.enableRecall", { enabled: true, build_started: true, reason: null });
    await untilWritten(wire, first);
    wire.answer("settings.getRecallStatus", { status: indexStatus() });
    const settled = await pending;

    expect(settled.ok ? "settled" : settled.failure.code).toBe("settled");
    if (!settled.ok) return;
    expect(settled.value.receipt.enabled).toBe(true);
    expect(settled.value.receipt.buildStarted).toBe(true);
    // The re-read is still required of every write, and it happened.
    expect(settled.value.reread.ok).toBe(true);
  });

  it("decodes a build receipt from the reply the reader forwards", async () => {
    const wire = createWire();
    const recall = createRecall(wire.transport);

    const pending = recall.build(buildableStatus());
    await untilWritten(wire, undefined);
    wire.answer("settings.buildRecall", { started: true, build_id: "build-7", reason: null });
    const receipt = await pending;

    expect(receipt.ok ? "started" : receipt.failure.code).toBe("started");
    if (!receipt.ok) return;
    expect(receipt.value.buildId).toBe("build-7");
  });

  it("decodes a cancel receipt from the reply the reader forwards", async () => {
    const wire = createWire();
    const recall = createRecall(wire.transport);

    const pending = recall.cancel(buildingStatus());
    await untilWritten(wire, undefined);
    const first = wire.lastRequestId();
    wire.answer("settings.cancelRecall", { cancelled: true });
    await untilWritten(wire, first);
    wire.answer("settings.getRecallStatus", { status: indexStatus() });
    const settled = await pending;

    expect(settled.ok ? "settled" : settled.failure.code).toBe("settled");
    if (!settled.ok) return;
    expect(settled.value.receipt.cancelled).toBe(true);
  });

  it("still refuses a write reply whose verdict said the engine declined", async () => {
    // The protection the receipt decoders keep: the engine's own refusal survives
    // as a refusal, whatever the caller knows about "an answer arrived".
    const wire = createWire();
    const recall = createRecall(wire.transport);

    const pending = recall.enable();
    await untilWritten(wire, undefined);
    wire.refuse("settings.enableRecall", { error: "recall_locked" });
    const settled = await pending;

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    // The refusal is the transport's own classification, and the engine's sentence
    // travels inside it. This module keeps that sentence in `message` rather than
    // lifting it out, so that is where the case reads it.
    expect(settled.failure.code).toBe("REJECTED");
    expect(settled.failure.message).toContain("recall_locked");
  });
});

describe("what the supplied write verdict cannot override", () => {
  /**
   * A transport that reports "an answer arrived" over a body of the caller's
   * shape.
   *
   * The production reader refuses a `success: false` frame before any decoder
   * sees it, so these cases cannot be built through the chain: they are the
   * decoder's own rule, for the caller that holds a verdict and a body that
   * disagrees with it.
   *
   * @param body the body the transport forwards as an answer
   * @returns the transport the actions are built over
   */
  function answeringWith(body: Record<string, unknown>): RecallTransport {
    return {
      send: async () => ({ ok: true as const, response: body }),
    };
  }

  it("refuses a write body whose own verdict says the engine declined", async () => {
    // Deleting the `declared === false` branch turns this into a receipt: the
    // enable would be reported as done when the engine said no.
    const recall = createRecall(answeringWith({ success: false, error: "recall_locked" }));

    const settled = await recall.enable();

    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.failure.engineText).toBe("recall_locked");
  });

  it("refuses a non-boolean flag whatever the caller reported", async () => {
    // The body is otherwise a complete, valid receipt. Accepting its flag as
    // truthy would report the write as done on a word the protocol never declared.
    const recall = createRecall(
      answeringWith({ success: "no", enabled: true, build_started: true, reason: null }),
    );

    const settled = await recall.enable();

    expect(settled.ok).toBe(false);
  });
});
