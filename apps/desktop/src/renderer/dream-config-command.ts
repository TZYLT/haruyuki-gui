/**
 * The desktop pane's `/dream config` word: the dream record, read from the
 * engine and written one knob at a time through the pane's command client.
 *
 * ## Why this section sends a capability rather than mounting the dream route
 *
 * The dream page's route carries the three knobs the page draws (switch, per-run
 * cap, tier switches) and a whole-patch write of them; it cannot express one knob
 * of the nine the record also holds. The two dream settings capabilities do carry
 * a single-knob patch and answer the full resolved snapshot, so this word sends
 * them over the pane's own command client — the same route `/memory config`
 * drives. The dream page's route and this word therefore read one engine record
 * through two capabilities; neither invents a value the other could not see.
 *
 * ## Why the name is not spelled here
 *
 * `scripts/check-capabilities.mjs` refuses a capability-name literal in this
 * tree, and the renderer may not value-import the package root because that path
 * reaches the engine transport. Both facts point the same way: the name and the
 * request body come from the browser-safe `@haruyuki/core/dream` entry, and the
 * patch is validated by the same module the engine's own route uses.
 *
 * ## Why the write's scope is this pane's confirmed pair
 *
 * A settings write carries the patch under `settings` and the layer under
 * `scope`; the pair the request belongs to travels as the call's runtime. This
 * section takes both from the confirmed binding it was built with, and refuses a
 * binding with an empty half instead of sending a request the engine would file
 * under nothing. The layer is this agent's override: the read the word prints is
 * resolved for the same agent, so an override is what the read-back can show.
 *
 * ## Why the read-back decides what the receipt says
 *
 * The engine answers a write with the resolved snapshot, and that answer is a
 * receipt, not proof: a value that was quietly replaced still comes back in a
 * successful answer. So the word reads the record again and prints what that read
 * holds. A read that disagrees is stated as a disagreement, and a read that never
 * answered is stated as "written, not read back" — never as a save.
 */

import {
  decodeDreamSettingsReply,
  dreamSettingsReadRequest,
  dreamSettingsWriteRequest,
  validateDreamSettingsPatch,
  type DreamSettings,
} from "@haruyuki/core/dream";
import {
  createDomainActionCatalog,
  dreamConfigReadReceipt,
  dreamConfigWriteReceipt,
  readDreamConfigArguments,
  DREAM_CONFIG_PATH,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import type { CommandReply } from "@haruyuki/core";

import { createCommandClient, type CommandClient } from "./command.js";
import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";

/** The one path this section advertises. */
const DREAM_CONFIG_ACTIONS: DomainActionGroup = {
  domain: "dream",
  actions: [{ action: "config", kind: "write", path: DREAM_CONFIG_PATH }],
};

/** The typed table this section advertises. */
export const DESKTOP_DREAM_CONFIG_COMMAND_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(DREAM_CONFIG_ACTIONS);

/** The one member of the preload bridge this section uses. */
export interface DreamConfigCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The pane's confirmed binding, or `null` before one is settled. */
export interface DreamConfigCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the window supplies to build one pane's section. */
export interface DreamConfigCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: DreamConfigCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: DreamConfigCommandBinding | null;
}

/** The sentence a pane without a usable pair is refused with. */
const NO_SCOPE_TEXT =
  "this pane has no confirmed agent and conversation, so the dream settings request was not sent.";

/** The sentence an answer that named another capability is refused with. */
const UNREADABLE_TEXT = "the dream settings answer could not be read.";

/**
 * The codes that prove nothing left this window.
 *
 * Every other failure may have been acted on after the request left, so a write
 * that got one is reported as unknown rather than as refused: "refused" would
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

/**
 * Read one command answer into a settings snapshot.
 *
 * @param reply the pane command client's answer
 * @returns the decoded snapshot, or the sentence and whether the answer was lost
 */
function settingsOf(reply: CommandReply): SettingsAnswer {
  if (!reply.ok) {
    return {
      ok: false,
      sentence: reply.engineText ?? reply.detail ?? UNREADABLE_TEXT,
      lost: !UNSENT_CODES.has(reply.code),
    };
  }

  // A capability that only accepted the command has no answer to draw.
  if (reply.completion !== "answered") {
    return { ok: false, sentence: UNREADABLE_TEXT, lost: true };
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
 * Run one typed line against the two capabilities.
 *
 * @param client the pane's command client
 * @param runtime the call's runtime scope, from the confirmed pair
 * @param scopeText the pair as a receipt names it
 * @param args everything the reader typed after the path
 * @returns the receipt, or the refusal that keeps the reader's line
 */
async function runWord(
  client: CommandClient,
  runtime: { readonly agent_id: string; readonly conversation_id: string },
  scopeText: string,
  args: string,
): Promise<ReloadCommandResult> {
  const plan = readDreamConfigArguments(args);

  if (plan.kind === "refused") return { kind: "refused", reason: plan.reason };

  if (plan.kind === "read") {
    const request = dreamSettingsReadRequest();
    const answer = settingsOf(
      await client.invoke(request.capability, { ...request.body }, runtime),
    );

    return answer.ok
      ? { kind: "completed", output: dreamConfigReadReceipt(answer.settings, scopeText) }
      : { kind: "refused", reason: answer.sentence };
  }

  // The patch is the validator's: an unknown knob, an empty patch and an
  // out-of-bounds value are refused here, with the sentence the engine's own
  // request decoder would have used, and nothing is sent.
  const validated = validateDreamSettingsPatch(plan.draft);

  if (!validated.ok) return { kind: "refused", reason: validated.error.message };

  const request = dreamSettingsWriteRequest(validated.value);
  const written = await client.invoke(request.capability, { ...request.body }, runtime);

  // A code that proves nothing left this window keeps the reader's line; every
  // other failure may have been acted on after the request left, so it is
  // reported as unknown rather than as a refusal someone would retry.
  if (!written.ok) {
    return UNSENT_CODES.has(written.code)
      ? { kind: "refused", reason: written.engineText ?? written.detail ?? UNREADABLE_TEXT }
      : { kind: "unknown" };
  }

  if (written.completion !== "answered") return { kind: "unknown" };

  const answered = decodeDreamSettingsReply(written.data);

  // A write the engine declined is a refusal; an answer this side could not read
  // may have landed, so it is unknown rather than denied.
  if (!answered.ok) {
    return answered.error.reason === "command-failed" || answered.error.reason === "invalid-input"
      ? { kind: "refused", reason: answered.error.engineText ?? answered.error.message }
      : { kind: "unknown" };
  }

  const readRequest = dreamSettingsReadRequest();
  const readBack = settingsOf(
    await client.invoke(readRequest.capability, { ...readRequest.body }, runtime),
  );

  return {
    kind: "completed",
    output: dreamConfigWriteReceipt({
      key: plan.key,
      typedValue: plan.typedValue,
      patch: validated.value,
      scope: scopeText,
      answered: answered.value,
      readBack: readBack.ok
        ? { ok: true, settings: readBack.settings }
        : { ok: false, detail: readBack.sentence },
    }),
  };
}

/**
 * Build the section one pane composes for `/dream config`.
 *
 * @param input the pane's bridge and confirmed binding
 * @returns the section, or `undefined` when the pane has nothing to send with
 */
export function buildDreamConfigCommandSection(
  input: DreamConfigCommandSectionInput,
): PaneCommandSection | undefined {
  const { bridge, binding } = input;

  if (bridge === null || binding === null) return undefined;

  // An empty half is not a pair: the engine would file the request under an id
  // nobody showed, so nothing is sent until the pane has a settled binding.
  const usable = binding.agentId.trim() !== "" && binding.conversationId.trim() !== "";

  const client = createCommandClient(bridge);

  const runtime = {
    agent_id: binding.agentId,
    conversation_id: binding.conversationId,
  };
  const scopeText = `${binding.agentId}/${binding.conversationId}`;

  return domainActionSection({
    catalog: DESKTOP_DREAM_CONFIG_COMMAND_CATALOG,
    run: (_action, args) =>
      usable
        ? runWord(client, runtime, scopeText, args)
        : Promise.resolve({ kind: "refused", reason: NO_SCOPE_TEXT }),
  });
}
