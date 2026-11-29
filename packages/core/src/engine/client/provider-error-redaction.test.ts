/**
 * Regression for the credential a provider's own failure text can echo back.
 *
 * The scenario: a provider rejects the configured API key, and its HTTP 401 body
 * names the key it rejected. The engine interpolates that body into its error
 * payload and ships it in an ordinary inbound frame, so the credential arrives
 * at every consumer of the frame - the merge, the content model, both shells,
 * the renderer - while the *diagnostic* copy of the same text was already
 * redacted. The cases below drive the real production stack: the real pool, the
 * real transport over an in-memory socket, the real frame reader. Only the dial
 * is replaced, and only the credential is synthetic.
 *
 * The key is assembled from parts rather than written out. A tracked file must
 * not contain a credential-shaped literal - a scanner cannot tell a fixture from
 * a leak - so the pieces are joined at runtime into something obviously fake
 * (`fixture-placeholder-not-a-real-key`) that still has the provider-key shape
 * the redaction has to recognise.
 */

import { afterEach, describe, expect, it } from "vitest";

import { PATH_PLACEHOLDER, TOKEN_PLACEHOLDER } from "./diagnostics";
import {
  SUBMITTED_CREDENTIAL_LIMIT,
  createSubmittedCredentialRegistry,
  redactProviderErrorFrame,
  submittedProviderCredentials,
} from "./provider-error-redaction";
import type { CommandRequest, DiagnosticRecord, EngineEventFrame } from "./types";
import { AGENTS, endpointFor, openChannel, releaseRigs, rigOf, tracked } from "./wiring-rig";

afterEach(releaseRigs);

/* --- The synthetic credential, and the record shapes it travels in --- */

const PROVIDER_KEY = ["sk", "fixture", "placeholder", "not", "a", "real", "key", "0000"].join("-");

const BEARER = "Bearer";

/** The credential as a provider names it in a rejection sentence. */
const ECHO = `${BEARER} ${PROVIDER_KEY}`;

/**
 * The provider's own 401 body, as the engine interpolates it.
 *
 * Shape taken from the recorded provider-error frame: the engine embeds the
 * provider's JSON document in `message` as a *string*, two levels of `error`
 * deep, so the credential sits inside JSON inside a JSON string. A redactor that
 * only looked at top-level strings would miss it.
 */
function providerBody(): string {
  const sentence = `Incorrect API key provided: ${ECHO}. Check your key.`;

  return JSON.stringify({
    error: {
      error: {
        type: "llm_error",
        message: `401: ${JSON.stringify({ message: sentence, type: "invalid_request_error" })}`,
      },
    },
  });
}

const ENVELOPE = {
  runtime: { agent_id: AGENTS[0], conversation_id: "c-ada" },
  event_seq: 7,
  emitted_at: "2026-01-01T00:00:00.000Z",
  idempotency_key: "test.ping:7",
};

/** The error payload the recorded corpus carries for a failed provider call. */
function providerErrorRecord(): Record<string, unknown> {
  return {
    type: "test.ping",
    ...ENVELOPE,
    delta: {
      id: "lifecycle-0f0e0d0c-1a2b-4c5d-8e9f-0a1b2c3d4e5f",
      date: "2026-01-01T00:00:00.000Z",
      message_type: "loop_error",
      run_id: "local-run-2",
      is_terminal: false,
      stop_reason: "llm_api_error",
      message: providerBody(),
      api_error: {
        message_type: "error_message",
        message: `401: Incorrect API key provided: ${ECHO}`,
        error_type: "llm_error",
        detail: `Incorrect API key provided: ${ECHO}. Check your key.`,
        run_id: "local-run-2",
      },
    },
  };
}

/** Normal model text, including three shapes a blanket redactor would rewrite. */
const ASSISTANT_TEXT = [
  "The commit is 3f786850e387550fdab836ed7e6dc881de23001b.",
  "The entry point is /home/ada/project/src/main.ts.",
  `A request would carry ${ECHO}.`,
].join(" ");

/** An assistant delta, the frame shape that must reach consumers untouched. */
function assistantRecord(): Record<string, unknown> {
  return {
    type: "test.status",
    runtime: { agent_id: AGENTS[0], conversation_id: "c-ada" },
    event_seq: 8,
    emitted_at: "2026-01-01T00:00:01.000Z",
    idempotency_key: "test.status:8",
    delta: {
      id: "lifecycle-1a2b3c4d-5e6f-4708-9a0b-1c2d3e4f5a6b",
      date: "2026-01-01T00:00:01.000Z",
      message_type: "assistant_message",
      run_id: "local-run-2",
      seq_id: 3,
      content: [{ type: "text", text: ASSISTANT_TEXT }],
    },
  };
}

/* --- The function, on its own --- */

describe("redactProviderErrorFrame", () => {
  it("masks the provider key an error body echoes, and keeps the sentence usable", () => {
    const raw = JSON.stringify(providerErrorRecord());
    const redacted = redactProviderErrorFrame(raw, [endpointFor(AGENTS[0]).token]);

    expect(redacted).not.toContain(PROVIDER_KEY);
    expect(redacted).not.toContain(ECHO);
    expect(redacted).toContain(TOKEN_PLACEHOLDER);

    // The information a person needs to act on: status, provider error type, and
    // the provider's own sentence. Masking the credential must not cost that.
    expect(redacted).toContain("Incorrect API key provided");
    expect(redacted).toContain("401");
    expect(redacted).toContain("invalid_request_error");
    expect(redacted).toContain("llm_error");

    // Still one JSON document: the channel parses what this returns.
    expect(() => JSON.parse(redacted)).not.toThrow();
  });

  it("keeps message identity, stop reason and the wire envelope", () => {
    const original = providerErrorRecord();
    const redacted = redactProviderErrorFrame(JSON.stringify(original), [
      endpointFor(AGENTS[0]).token,
    ]);
    const parsed = JSON.parse(redacted) as typeof original;

    // The envelope is what the channel routes and merges on; it must survive
    // byte for byte, not just "the frame still parses".
    expect(parsed.type).toBe(original.type);
    expect(parsed.runtime).toEqual(ENVELOPE.runtime);
    expect(parsed.event_seq).toBe(ENVELOPE.event_seq);
    expect(parsed.emitted_at).toBe(ENVELOPE.emitted_at);
    expect(parsed.idempotency_key).toBe(ENVELOPE.idempotency_key);

    // Identity fields are not error text. A whole-delta redaction would eat the
    // long lifecycle id through the opaque-run rule; this asserts it did not.
    const delta = parsed.delta as Record<string, unknown>;
    expect(delta.id).toBe("lifecycle-0f0e0d0c-1a2b-4c5d-8e9f-0a1b2c3d4e5f");
    expect(delta.date).toBe("2026-01-01T00:00:00.000Z");
    expect(delta.message_type).toBe("loop_error");
    expect(delta.run_id).toBe("local-run-2");
    expect(delta.stop_reason).toBe("llm_api_error");
    expect(delta.is_terminal).toBe(false);
  });

  it("leaves normal model text alone, including shapes a blanket pass would rewrite", () => {
    const raw = JSON.stringify(assistantRecord());

    // Identity, not merely "equal after parsing": a frame with nothing to hide
    // is never re-serialised, so formatting and escaping cannot drift either.
    expect(redactProviderErrorFrame(raw, [endpointFor(AGENTS[0]).token])).toBe(raw);
  });

  it("leaves an error sentence with no credential alone, byte for byte", () => {
    const raw = JSON.stringify({
      type: "test.ping",
      ...ENVELOPE,
      delta: {
        id: "lifecycle-0f0e0d0c-1a2b-4c5d-8e9f-0a1b2c3d4e5f",
        message_type: "loop_error",
        message: "the provider is temporarily unavailable",
      },
    });

    expect(redactProviderErrorFrame(raw)).toBe(raw);
  });

  it("erases a known secret value that no shape rule recognises", () => {
    const token = endpointFor(AGENTS[0]).token;
    const raw = JSON.stringify({
      type: "test.ping",
      delta: {
        id: "lifecycle-0f0e0d0c-1a2b-4c5d-8e9f-0a1b2c3d4e5f",
        message_type: "loop_error",
        detail: `the engine rejected ${token}`,
      },
    });

    // This token is short and hyphenated, so the shape rules cannot see it; only
    // the value list can. The second assertion is what proves that half is
    // load-bearing rather than decoration.
    expect(redactProviderErrorFrame(raw, [token])).toContain(TOKEN_PLACEHOLDER);
    expect(redactProviderErrorFrame(raw, [token])).not.toContain(token);
    expect(redactProviderErrorFrame(raw)).toBe(raw);
  });

  it("treats error text exactly like a diagnostic record, paths included", () => {
    const raw = JSON.stringify({
      type: "test.ping",
      delta: {
        id: "lifecycle-0f0e0d0c-1a2b-4c5d-8e9f-0a1b2c3d4e5f",
        message_type: "loop_error",
        detail: "cannot open /home/ada/project/src/main.ts",
      },
    });

    const redacted = redactProviderErrorFrame(raw);

    // One fence rather than two: the sentence stays, and the location is masked
    // by the same rule a stored diagnostic would be. A hand-picked rule subset
    // would reorder the shared table and break this equivalence.
    expect(redacted).toContain("cannot open");
    expect(redacted).toContain(PATH_PLACEHOLDER);
    expect(redacted).not.toContain("main.ts");
  });

  it("still masks every credential shape the shared table knows", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const digest = "3f786850e387550fdab836ed7e6dc881de23001b";
    const raw = JSON.stringify({
      type: "test.ping",
      delta: {
        id: "lifecycle-0f0e0d0c-1a2b-4c5d-8e9f-0a1b2c3d4e5f",
        message_type: "loop_error",
        message: [
          `Incorrect API key provided: ${ECHO}.`,
          `The provider rejected ${jwt}.`,
          `Checksum ${digest} did not match.`,
          `GET https://api.example.com/v1?token=short-secret failed.`,
        ].join(" "),
      },
    });

    const redacted = redactProviderErrorFrame(raw, [endpointFor(AGENTS[0]).token]);

    expect(redacted).not.toContain(PROVIDER_KEY);
    expect(redacted).not.toContain(jwt);
    expect(redacted).not.toContain(digest);
    expect(redacted).not.toContain("short-secret");
    // Four shapes, four placeholders: the query rule keeps its parameter name, so
    // a reader still sees which credential the endpoint rejected.
    expect(redacted.split(TOKEN_PLACEHOLDER)).toHaveLength(5);
    expect(redacted).toContain("?token=");
    expect(redacted).toContain("Checksum");
  });

  it("returns input it cannot read unchanged, and never throws", () => {
    for (const input of ["not json", "[]", "null", '"a string"', "{ }"]) {
      expect(redactProviderErrorFrame(input)).toBe(input);
    }
  });

  it("is idempotent", () => {
    const once = redactProviderErrorFrame(JSON.stringify(providerErrorRecord()));
    expect(redactProviderErrorFrame(once)).toBe(once);
  });
});

/* --- The production ingress --- */

describe("the wired channel's ingress", () => {
  it("delivers the frame without the key, and the next frame untouched", async () => {
    // `reader: null` installs the wiring's own production reader: the default is
    // the thing under test, so the rig must not substitute its marker double.
    const rig = rigOf({ reader: null });
    const channel = openChannel(rig, AGENTS[0]);
    await rig.settle();

    const seen: EngineEventFrame[] = [];
    channel.onEvent((frame) => seen.push(frame));

    const socket = rig.connection(AGENTS[0]).socket;
    socket.emitMessage(JSON.stringify(providerErrorRecord()));
    socket.emitMessage(JSON.stringify(assistantRecord()));

    expect(seen).toHaveLength(2);

    const errorFrame = seen[0];
    const assistantFrame = seen[1];
    if (errorFrame === undefined || assistantFrame === undefined) {
      throw new Error("the ingress delivered fewer frames than were emitted");
    }

    // The frame every consumer receives - the merger, the content model, both
    // shells, the renderer - is the parsed value, so that is what must be clean.
    expect(JSON.stringify(errorFrame)).not.toContain(PROVIDER_KEY);
    expect(JSON.stringify(errorFrame)).not.toContain(ECHO);
    expect(JSON.stringify(errorFrame)).toContain(TOKEN_PLACEHOLDER);
    expect(errorFrame.type).toBe("test.ping");
    expect(errorFrame.envelope).toEqual(ENVELOPE);

    // A model's own words are not error text: the hash, the path and its
    // sentence survive exactly as written.
    expect(assistantFrame.raw).toEqual(assistantRecord());
  });

  it("keeps the engine's refusal reason without the key", async () => {
    const rig = rigOf({ reader: null });
    const channel = openChannel(rig, AGENTS[0]);
    await rig.settle();

    const records: DiagnosticRecord[] = [];
    channel.onDiagnostic((record) => records.push(record));

    const pending = channel.send({ ...tracked(AGENTS[0]), requestId: "provider-echo" });
    rig.connection(AGENTS[0]).socket.emitMessage(
      JSON.stringify({
        type: "test.ping",
        request_id: "provider-echo",
        success: false,
        error: { type: "invalid_request_error", message: `Incorrect API key provided: ${ECHO}` },
      }),
    );
    const result = await pending;

    if (result.ok) {
      throw new Error("expected the engine to refuse the request");
    }

    // The reason travels to the caller's error and to the diagnostic log; both
    // are read by people, and neither may carry the credential.
    expect(result.error.detail).toContain("Incorrect API key provided");
    expect(result.error.detail).not.toContain(PROVIDER_KEY);
    expect(result.error.detail).not.toContain(ECHO);
    expect(JSON.stringify(result.error)).toContain(TOKEN_PLACEHOLDER);

    expect(records.length).toBeGreaterThan(0);
    expect(JSON.stringify(records)).not.toContain(PROVIDER_KEY);
  });
});

/* --- Exact values from the connect command --------------------------------- */

/**
 * A key with no shape any rule can see.
 *
 * The `sk-` rule needs a 16-character body; this one has eight, so it is below
 * every floor. Only remembering the exact submitted value can mask it.
 */
const SHORT_PROVIDER_KEY = ["sk", "sh0rt", "x9"].join("-");

describe("submittedProviderCredentials", () => {
  it("reads the api key out of a connect body, and nothing else", () => {
    const request = {
      capability: "provider.connect",
      body: {
        target: "local",
        provider_id: "deepseek",
        fields: { apiKey: SHORT_PROVIDER_KEY, baseUrl: "https://api.example" },
      },
    } satisfies CommandRequest;

    expect(submittedProviderCredentials(request)).toEqual([SHORT_PROVIDER_KEY]);
  });

  it("accepts the snake_case spelling the wire body also allows", () => {
    const request = {
      capability: "provider.connect",
      body: { target: "local", provider_id: "deepseek", fields: { api_key: SHORT_PROVIDER_KEY } },
    } satisfies CommandRequest;

    expect(submittedProviderCredentials(request)).toEqual([SHORT_PROVIDER_KEY]);
  });

  it("reads no other capability, so an ordinary command registers nothing", () => {
    for (const request of [
      { capability: "provider.listConnected", body: { target: "local" } },
      { capability: "provider.disconnect", body: { target: "local", provider_id: "deepseek" } },
      { capability: "provider.connect", body: { target: "local" } },
      { capability: "provider.connect", body: { fields: { apiKey: 7 } } },
    ] satisfies readonly CommandRequest[]) {
      expect(submittedProviderCredentials(request)).toEqual([]);
    }
  });
});

describe("the remembered exact values", () => {
  it("keeps the newest first and a repeat only once", () => {
    const registry = createSubmittedCredentialRegistry();
    const first = ["fixture", "credential", "a1"].join("-");
    const second = ["fixture", "credential", "b2"].join("-");

    registry.remember([first]);
    registry.remember([second]);

    expect(registry.values().indexOf(second)).toBeLessThan(registry.values().indexOf(first));

    registry.remember([first]);

    expect(registry.values().filter((value) => value === first)).toHaveLength(1);
    expect(registry.values().indexOf(first)).toBe(0);
  });

  it("ignores values too short to replace safely, and values too large to be a key", () => {
    const registry = createSubmittedCredentialRegistry();

    registry.remember(["abc"]);
    expect(registry.values()).not.toContain("abc");

    const oversized = "q".repeat(4097);
    registry.remember([oversized]);
    expect(registry.values()).not.toContain(oversized);
  });

  it("stays within its bound, dropping the oldest value first", () => {
    const registry = createSubmittedCredentialRegistry();
    const prefix = ["fixture", "credential", "bulk"].join("-");
    const values: string[] = [];

    for (let index = 0; index < SUBMITTED_CREDENTIAL_LIMIT + 4; index += 1) {
      values.push(`${prefix}-${String(index)}`);
    }

    registry.remember(values);

    const kept = registry.values();
    expect(kept).toHaveLength(SUBMITTED_CREDENTIAL_LIMIT);
    // Newest first: the four oldest were dropped, not the four newest.
    expect(kept[0]).toBe(values[values.length - 1]);
    expect(kept).not.toContain(values[0]);
  });

  it("is per registry, so one client cannot leak a value into another", () => {
    const first = createSubmittedCredentialRegistry();
    const second = createSubmittedCredentialRegistry();
    const value = ["fixture", "credential", "only-in-first"].join("-");

    first.remember([value]);

    expect(first.values()).toContain(value);
    expect(second.values()).not.toContain(value);
  });
});

describe("the wired channel's ingress: a submitted short key", () => {
  it("masks a key no shape rule recognizes, because its exact value was remembered", async () => {
    // `reader: null` installs the wiring's own production reader, as above.
    const rig = rigOf({ reader: null });
    const channel = openChannel(rig, AGENTS[0]);
    await rig.settle();

    // The real connect command, written through the real write port - the
    // production ingress both shells' settings actions reach.
    const pending = channel.send({
      ...tracked(AGENTS[0]),
      capability: "provider.connect",
      body: { target: "local", provider_id: "deepseek", fields: { apiKey: SHORT_PROVIDER_KEY } },
      requestId: "provider-connect",
    });
    // No reply is emitted for this command; the close rejects it on teardown.
    void pending.catch(() => undefined);

    const seen: EngineEventFrame[] = [];
    channel.onEvent((frame) => seen.push(frame));

    rig.connection(AGENTS[0]).socket.emitMessage(
      JSON.stringify({
        type: "test.ping",
        runtime: { agent_id: AGENTS[0], conversation_id: "c-ada" },
        event_seq: 11,
        emitted_at: "2026-01-01T00:00:03.000Z",
        idempotency_key: "test.ping:11",
        delta: {
          id: "lifecycle-2b3c4d5e-6f70-4819-8a2b-3c4d5e6f7a8b",
          date: "2026-01-01T00:00:03.000Z",
          message_type: "loop_error",
          message: `401: Incorrect API key provided: ${SHORT_PROVIDER_KEY}`,
        },
      }),
    );

    expect(seen).toHaveLength(1);

    const frame = seen[0];
    if (frame === undefined) {
      throw new Error("the ingress delivered no frame");
    }

    const delivered = JSON.stringify(frame);
    expect(delivered).not.toContain(SHORT_PROVIDER_KEY);
    expect(delivered).toContain(TOKEN_PLACEHOLDER);
    expect(delivered).toContain("Incorrect API key provided");
  });
});
