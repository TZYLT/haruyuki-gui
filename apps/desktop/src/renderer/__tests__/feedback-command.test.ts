/**
 * The local feedback command a desktop pane contributes to its command slot.
 *
 * These cases pin the four things this adapter can get wrong, each of which the
 * main process cannot repair afterwards:
 *
 * - the path it advertises: exactly the one the domain declares, and only when
 *   the pane has a confirmed binding and a claim;
 * - the request it builds: the pane's own binding and the claim read at press
 *   time, and no path -- the renderer never names a location the host opens;
 * - the receipt it draws: the absolute path, the byte count and the host's
 *   masked-content description, with the sentence that nothing was sent;
 * - the answer it refuses to retell: a failed write keeps the host's own error
 *   as a refusal, and a lost answer is unknown rather than a refusal that invites
 *   a second write.
 */

import { describe, expect, it, vi } from "vitest";

import {
  DESKTOP_FEEDBACK_CATALOG,
  FEEDBACK_COMMAND_PATH,
  FEEDBACK_OPEN_LABEL,
  FEEDBACK_USAGE,
  buildFeedbackCommandSection,
  feedbackExportReceipt,
} from "../feedback-command.js";
import { FEEDBACK_REPORT_CHANNEL } from "../../shared/channels/feedback.js";

/** The pane's confirmed binding. */
const BINDING = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  home: "dh-0123456789abcdef",
  generation: 2,
} as const;

/** What the fake route answers for one written report. */
const EXPORT_REPLY = {
  ok: true,
  verb: "export",
  report: {
    path: "C:\\Users\\ana\\AppData\\Roaming\\Haruyuki\\feedback\\feedback-2026-12-05T13-45-00-123Z.txt",
    bytes: 4_231,
    contents: {
      logRecords: 3,
      errors: 1,
      warnings: 0,
      rendererEntries: 1,
      crashRecords: 0,
      omittedRecords: 0,
      unreadableLines: 0,
      bytes: 4_231,
    },
    description:
      "contents: 3 shell log records (1 error, 0 warning, 1 renderer breadcrumb), no crash records, app and engine facts; masked: credentials and absolute paths; no transcript text and no message text",
  },
} as const;

/**
 * The section over a fake bridge.
 *
 * @param answer whatever the route answers, or a function of the press
 * @param options the claim, the binding and the pane's live ids
 * @returns the section and the fake bridge
 */
function sectionOf(
  answer: unknown | (() => Promise<unknown>),
  options: {
    readonly claim?: string | null;
    readonly binding?: typeof BINDING | null;
    readonly currentAgentId?: () => string | null;
    readonly currentConversationId?: () => string | null;
    readonly report?: (code: string, detail?: Record<string, unknown>) => void;
  } = {},
): {
  readonly section: ReturnType<typeof buildFeedbackCommandSection>;
  readonly invoke: ReturnType<typeof vi.fn>;
} {
  const invoke = vi.fn(
    typeof answer === "function"
      ? (answer as () => Promise<unknown>)
      : () => Promise.resolve(answer),
  );

  const section = buildFeedbackCommandSection({
    bridge: { invoke },
    binding: options.binding === undefined ? BINDING : options.binding,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
    currentAgentId: options.currentAgentId ?? (() => BINDING.agentId),
    currentConversationId: options.currentConversationId ?? (() => BINDING.conversationId),
    report: options.report ?? (() => undefined),
  });

  return { section, invoke };
}

describe("the advertised path", () => {
  it("is the one the domain declares", () => {
    const { section } = sectionOf(EXPORT_REPLY);

    expect(DESKTOP_FEEDBACK_CATALOG.actions.map((action) => action.path)).toEqual([
      FEEDBACK_COMMAND_PATH,
    ]);
    expect(section?.supports?.(FEEDBACK_COMMAND_PATH)).toBe(true);
    expect(section?.supports?.("maintenance bg")).toBe(false);
  });

  it("is not offered without a confirmed binding or a bridge", () => {
    expect(sectionOf(EXPORT_REPLY, { binding: null }).section).toBeUndefined();

    const built = buildFeedbackCommandSection({
      bridge: null,
      binding: BINDING,
      claim: () => "claim-1",
    });

    expect(built).toBeUndefined();
  });
});

describe("exporting one report", () => {
  it("sends the verb, the target and the claim read at press time", async () => {
    const { section, invoke } = sectionOf(EXPORT_REPLY);

    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    expect(invoke).toHaveBeenCalledWith(FEEDBACK_REPORT_CHANNEL, {
      verb: "export",
      claim: "claim-1",
      target: {
        agentId: BINDING.agentId,
        conversationId: BINDING.conversationId,
        scope: { home: BINDING.home, generation: BINDING.generation },
      },
    });
    expect(result?.kind).toBe("completed");
  });

  it("draws the path, the byte count, the masked-content description and the no-egress sentence", async () => {
    const { section } = sectionOf(EXPORT_REPLY);
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    if (result?.kind !== "completed") throw new Error("expected a completed receipt");

    const output = result.output ?? "";

    expect(output).toContain("C:\\Users\\ana\\AppData\\Roaming\\Haruyuki\\feedback");
    expect(output).toContain("4231 bytes");
    expect(output).toContain("masked: credentials and absolute paths");
    expect(output).toContain("nothing was sent anywhere");
    expect(output).toContain(`/${FEEDBACK_COMMAND_PATH} open`);
  });

  it("refuses without a claim and sends nothing", async () => {
    const { section, invoke } = sectionOf(EXPORT_REPLY, { claim: null });
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    if (result?.kind !== "refused") throw new Error("expected a refusal");

    expect(result.reason).toContain("no verified claim");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps the host's own sentence when the write failed", async () => {
    const { section } = sectionOf({
      ok: false,
      verb: "export",
      code: "write-failed",
      detail: "the report could not be written: EACCES: permission denied, open 'feedback'",
      sent: false,
    });
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    if (result?.kind !== "refused") throw new Error("expected a refusal");

    expect(result.reason).toContain("EACCES: permission denied");
  });

  it("reports an answer nobody can read as unknown, not as a refusal", async () => {
    const { section } = sectionOf({ ok: true, verb: "export" });
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    expect(result?.kind).toBe("unknown");
  });

  it("reports a thrown invoke as unknown, because a report may exist", async () => {
    const { section } = sectionOf(() => Promise.reject(new Error("the bridge broke")));
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    expect(result?.kind).toBe("unknown");
  });

  it("reports an answer that outlived the pane as unknown", async () => {
    let agentId: string | null = BINDING.agentId;

    const { section } = sectionOf(
      () => {
        agentId = "agent-grace";

        return Promise.resolve(EXPORT_REPLY);
      },
      { currentAgentId: () => agentId },
    );
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    expect(result?.kind).toBe("unknown");
  });

  it("refuses a refusal that claims something was written as unknown", async () => {
    const { section } = sectionOf({
      ok: false,
      verb: "export",
      code: "write-failed",
      detail: "the answer did not arrive",
      sent: true,
    });
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    expect(result?.kind).toBe("unknown");
  });
});

describe("opening the location", () => {
  it("sends the reveal verb and draws the folder the host opened", async () => {
    const { section, invoke } = sectionOf({
      ok: true,
      verb: "reveal",
      path: "C:\\Users\\ana\\AppData\\Roaming\\Haruyuki\\feedback",
    });
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, " open ");

    if (result?.kind !== "completed") throw new Error("expected a completed receipt");

    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ verb: "reveal" });
    expect(result.output).toContain("opened the local feedback folder");
    expect(result.output).toContain("AppData\\Roaming\\Haruyuki\\feedback");
  });

  it("refuses an argument it does not know, naming the two accepted forms", async () => {
    const { section, invoke } = sectionOf(EXPORT_REPLY);
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "now please");

    if (result?.kind !== "refused") throw new Error("expected a refusal");

    expect(result.reason).toBe(FEEDBACK_USAGE);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the receipt's follow-up action", () => {
  it("offers the one host verb on a completed receipt", async () => {
    const { section } = sectionOf(EXPORT_REPLY);
    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    if (result?.kind !== "completed") throw new Error("expected a completed receipt");

    expect(result.action?.label).toBe(FEEDBACK_OPEN_LABEL);
    expect(typeof result.action?.run).toBe("function");
  });

  it("opens the folder through the route when the receipt's action runs", async () => {
    const invoke = vi.fn((_channel: string, payload?: unknown) => {
      const request = payload as { readonly verb?: string } | undefined;

      return Promise.resolve(
        request?.verb === "reveal"
          ? { ok: true, verb: "reveal", path: "/profile/feedback" }
          : EXPORT_REPLY,
      );
    });
    const section = buildFeedbackCommandSection({
      bridge: { invoke },
      binding: BINDING,
      claim: () => "claim-1",
      currentAgentId: () => BINDING.agentId,
      currentConversationId: () => BINDING.conversationId,
      report: () => undefined,
    });

    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    if (result?.kind !== "completed") throw new Error("expected a completed receipt");

    result.action?.run();
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1]?.[1]).toMatchObject({ verb: "reveal", claim: "claim-1" });
  });

  it("records a follow-up the route refused, because the receipt cannot be redrawn", async () => {
    const reported: string[] = [];
    const invoke = vi.fn((_channel: string, payload?: unknown) => {
      const request = payload as { readonly verb?: string } | undefined;

      return Promise.resolve(
        request?.verb === "reveal"
          ? {
              ok: false,
              verb: "reveal",
              code: "reveal-failed",
              detail: "no file manager",
              sent: false,
            }
          : EXPORT_REPLY,
      );
    });
    const section = buildFeedbackCommandSection({
      bridge: { invoke },
      binding: BINDING,
      claim: () => "claim-1",
      currentAgentId: () => BINDING.agentId,
      currentConversationId: () => BINDING.conversationId,
      report: (code) => reported.push(code),
    });

    const result = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    if (result?.kind !== "completed") throw new Error("expected a completed receipt");

    result.action?.run();

    await vi.waitFor(() => expect(reported).toEqual(["feedback.reveal-refused"]));
  });

  it("offers no action on a refusal or an unknown answer", async () => {
    const { section } = sectionOf({
      ok: false,
      verb: "export",
      code: "write-failed",
      detail: "the report could not be written: EACCES",
      sent: false,
    });
    const refused = await section?.run?.(FEEDBACK_COMMAND_PATH, "");

    expect(refused?.kind).toBe("refused");
    expect(
      refused !== undefined && "action" in refused ? refused.action : undefined,
    ).toBeUndefined();
  });
});

describe("the receipt's wording", () => {
  it("still names a contents line when the host states no description", () => {
    expect(feedbackExportReceipt({ path: "/p/a.txt", bytes: 12, description: "" })).toContain(
      "contents: the shell's own diagnostics records",
    );
  });
});
