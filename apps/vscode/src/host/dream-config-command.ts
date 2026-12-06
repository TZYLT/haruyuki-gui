/**
 * The panel's `/dream config` word: the dream record read from the engine and
 * written one knob at a time over the panel's live command route.
 *
 * ## Why the word sends a capability rather than the page's own route
 *
 * The dream page's link carries the three knobs the page draws, and its write
 * restates all three; it cannot express one knob of the nine the resolved record
 * also holds. The two dream settings capabilities carry a single-knob patch and
 * answer the full snapshot, so this word sends them over the command port the
 * other engine-backed owners already use. The page and this word therefore read
 * the same engine record through two capabilities: neither invents a value the
 * other could not see.
 *
 * ## Why the name and the patch validator are the shared ones
 *
 * The capability-name literal does not belong in a shell tree, and the validator
 * that refuses an unknown knob or an empty patch is the one the engine's own
 * request decoder uses. Both come from `@haruyuki/core`: the browser-safe
 * `./dream` entry publishes the names and the request bodies, and the same entry
 * publishes the validator and the snapshot decoder. This module spells no wire
 * name and re-implements no decode.
 *
 * ## Why the write is filed under the panel's confirmed pair
 *
 * A write carries the patch under `settings` and the layer under `scope`, and the
 * call's runtime is the agent the request belongs to. Both halves come from the
 * binding the host verified, and an empty half is refused here instead of being
 * sent: the engine would file the request under an id nobody showed. The layer
 * is this agent's override, because that is the layer the read the word prints
 * resolves for the same agent.
 *
 * ## Why an unreachable engine is a refusal here
 *
 * The word needs one live connection to name a home and one validated command
 * port. Without it this module answers a sentence and sends nothing, the same
 * way the other engine-backed owners do, instead of leaving the page waiting.
 */

import {
  decodeDreamSettingsReply,
  dreamSettingsReadRequest,
  dreamSettingsWriteRequest,
  validateDreamSettingsPatch,
  type DreamSettings,
} from "@haruyuki/core/dream";
import type { CommandReply } from "@haruyuki/core";
import {
  DREAM_CONFIG_PATH,
  dreamConfigReadReceipt,
  dreamConfigWriteReceipt,
  readDreamConfigArguments,
} from "@haruyuki/ui";

import type { PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import type { PanelCommandChainDispatch, PanelCommandChainOwner } from "./panel-command-chain.js";

/** The owner id the panel action table names for this row. */
export const DREAM_CONFIG_COMMAND_OWNER = "dream-config" as const;

/** What the dispatcher reads. */
export interface DreamConfigCommandDispatchDeps {
  /** The workspace runtime's live connection and validated command port. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink; codes only, never the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The sentence a panel without a live connection is refused with. */
const NOT_CONNECTED_TEXT =
  "the engine is not connected, so the dream settings were not read. Start the runtime, then run the command again.";

/** The sentence a panel without a usable pair is refused with. */
const NO_SCOPE_TEXT =
  "the host has no confirmed agent and conversation for this panel, so the dream settings request was not sent.";

/** The sentence a failed hand-off is refused with. */
const TRANSPORT_TEXT = "the command port threw instead of answering.";

/**
 * The codes that prove nothing left this window.
 *
 * Every other failure may have been acted on after the request left, so a write
 * that got one is reported as unanswered rather than as refused: "refused" would
 * invite a retry the engine may count twice.
 */
const UNSENT_CODES: ReadonlySet<string> = new Set([
  "COMMAND_BAD_PAYLOAD",
  "COMMAND_CAPABILITY_UNAVAILABLE",
  "COMMAND_SCOPE_REQUIRED",
  "COMMAND_UNKNOWN_CAPABILITY",
  "COMMAND_CHANNEL_UNAVAILABLE",
  "UNKNOWN_COMMAND",
  "REJECTED",
  "AUTH_FAILED",
  "NOT_CONNECTED",
]);

/** One settings answer, or the sentence that stands in for it. */
type SettingsAnswer =
  | { readonly ok: true; readonly settings: DreamSettings }
  | { readonly ok: false; readonly sentence: string; readonly lost: boolean };

/** @param detail the English diagnostic @returns the refusal that keeps the line */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** @param detail the English diagnostic @returns the lost answer the page keeps unknown */
function unanswered(detail: string): CommandReply {
  return { ok: false, code: "TIMEOUT", detail };
}

/** @param output one receipt for the input area @returns the completed answer */
function completed(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/**
 * Read one command answer into a settings snapshot.
 *
 * @param reply the live child's answer
 * @returns the decoded snapshot, or the sentence and whether the answer was lost
 */
function settingsOf(reply: CommandReply): SettingsAnswer {
  if (!reply.ok) {
    return {
      ok: false,
      sentence: reply.engineText ?? reply.detail ?? TRANSPORT_TEXT,
      lost: !UNSENT_CODES.has(reply.code),
    };
  }

  // A capability that only accepted the command has no answer to draw.
  if (reply.completion !== "answered") {
    return { ok: false, sentence: TRANSPORT_TEXT, lost: true };
  }

  const decoded = decodeDreamSettingsReply(reply.data);

  return decoded.ok
    ? { ok: true, settings: decoded.value }
    : {
        ok: false,
        sentence: decoded.error.engineText ?? decoded.error.message,
        lost:
          decoded.error.reason === "malformed-reply" ||
          decoded.error.reason === "transport-unavailable",
      };
}

/**
 * Build the dispatcher one panel command channel asks for this row.
 *
 * @param deps the live runtime, and the log sink when the caller supplies one
 * @returns the dispatcher
 */
export function createDreamConfigCommandDispatch(
  deps: DreamConfigCommandDispatchDeps,
): PanelCommandChainDispatch {
  const log = deps.log ?? ((): void => undefined);

  /**
   * Send one request for the binding the panel asked for.
   *
   * @param capability the shared table's name
   * @param body the request body the shared builder produced
   * @param scope the host-verified binding
   * @returns the answer, or the refusal that prevented one
   */
  async function send(
    capability: string,
    body: Readonly<Record<string, unknown>>,
    scope: PanelCommandScope,
  ): Promise<CommandReply> {
    const live = deps.source.connection();

    if (live.phase !== "connected" || live.home === "") return refused(NOT_CONNECTED_TEXT);

    try {
      return await deps.source.invoke(live.home, {
        capability,
        body: { ...body },
        runtime: { agent_id: scope.agentId, conversation_id: scope.conversationId },
      });
    } catch {
      log("dream-config-failed", { detail: "the command port threw unexpectedly" });

      return unanswered(TRANSPORT_TEXT);
    }
  }

  /** Read the record and print every knob the engine answered with. */
  async function read(scope: PanelCommandScope): Promise<CommandReply> {
    const request = dreamSettingsReadRequest();
    const answer = settingsOf(await send(request.capability, request.body, scope));

    return answer.ok
      ? completed(
          dreamConfigReadReceipt(answer.settings, `${scope.agentId}/${scope.conversationId}`),
        )
      : refused(answer.sentence);
  }

  /** Write one knob, read the record again and print what the engine holds. */
  async function write(
    scope: PanelCommandScope,
    key: string,
    typedValue: string,
    draft: Readonly<Record<string, unknown>>,
  ): Promise<CommandReply> {
    // The patch is the validator's: an unknown knob, an empty patch and an
    // out-of-bounds value are refused here, with the sentence the engine's own
    // request decoder would have used, and nothing is sent.
    const validated = validateDreamSettingsPatch(draft);

    if (!validated.ok) return refused(validated.error.message);

    const request = dreamSettingsWriteRequest(validated.value);
    const written = await send(request.capability, request.body, scope);

    if (!written.ok) return UNSENT_CODES.has(written.code) ? written : unanswered(TRANSPORT_TEXT);
    if (written.completion !== "answered") return unanswered(TRANSPORT_TEXT);

    const answered = decodeDreamSettingsReply(written.data);

    // A write the engine declined is a refusal; an answer this side could not
    // read may have landed, so it is unanswered rather than denied.
    if (!answered.ok) {
      return answered.error.reason === "command-failed" || answered.error.reason === "invalid-input"
        ? refused(answered.error.engineText ?? answered.error.message)
        : unanswered(TRANSPORT_TEXT);
    }

    const readRequest = dreamSettingsReadRequest();
    const readBack = settingsOf(await send(readRequest.capability, readRequest.body, scope));

    return completed(
      dreamConfigWriteReceipt({
        key,
        typedValue,
        patch: validated.value,
        scope: `${scope.agentId}/${scope.conversationId}`,
        answered: answered.value,
        readBack: readBack.ok
          ? { ok: true, settings: readBack.settings }
          : { ok: false, detail: readBack.sentence },
      }),
    );
  }

  return {
    handles(path: string): boolean {
      return path === DREAM_CONFIG_PATH;
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (path !== DREAM_CONFIG_PATH) {
        return refused("this dispatcher does not carry that dream word");
      }

      // An empty half is not a pair: the engine would file the request under an
      // id nobody showed, so nothing is sent until the panel has a binding.
      if (scope.agentId.trim() === "" || scope.conversationId.trim() === "") {
        return refused(NO_SCOPE_TEXT);
      }

      const plan = readDreamConfigArguments(args);

      if (plan.kind === "refused") return refused(plan.reason);

      try {
        return plan.kind === "read"
          ? await read(scope)
          : await write(scope, plan.key, plan.typedValue, plan.draft);
      } catch (error) {
        // The shared validator and decoder answer with values; a throw here is a
        // wiring defect that happened before the write left, so the refusal keeps
        // the reader's line instead of claiming an unknown write.
        log("dream-config-threw", { detail: "the dream settings word threw unexpectedly" });

        return refused(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the live runtime, and the log sink when the caller supplies one
 * @returns the owner entry
 */
export function createDreamConfigCommandOwner(
  deps: DreamConfigCommandDispatchDeps,
): PanelCommandChainOwner {
  const dispatch = createDreamConfigCommandDispatch(deps);

  return { owner: DREAM_CONFIG_COMMAND_OWNER, current: () => dispatch };
}
