/**
 * The one message family that carries a command action from a panel to its host.
 *
 * A panel states the canonical path its line resolved to and the raw arguments
 * after it, and the host builds whatever it needs from those two. That is the
 * same split the reload intent makes: a page may name an action, never a target
 * it cannot vouch for.
 *
 * The whitelist lives here because a panel is a browser context and its messages
 * are untrusted, so the set of actions this transport may carry is a closed list
 * rather than "whatever the dispatcher implements". It is also what the page
 * advertises through `supports`, so the menu and the host cannot disagree about
 * which paths a click can reach. Adding an action is one edit here.
 *
 * Two nonces, because a reply can outlive the ask: the per-ask nonce settles
 * exactly one ask, and the binding nonce says which binding it belonged to, so a
 * reply for a binding the page has since left is dropped rather than written into
 * the current one.
 */

import type { CommandReply } from "@haruyuki/core";

/** Page to host: run one action of the shared command tree. */
export const PANEL_COMMAND_RUN_KIND = "command.run";

/** Host to page: what that action came to. */
export const PANEL_COMMAND_REPLY_KIND = "command.run.reply";

/** The longest nonce either side will carry back; longer is a page bug. */
export const PANEL_COMMAND_NONCE_LIMIT = 64;

/** The longest argument string this family carries; the grammar is short. */
export const PANEL_COMMAND_ARGS_LIMIT = 4096;

/**
 * The actions this transport may carry, by canonical tree path.
 *
 * Canonical paths only, so a migrated spelling never reaches a dispatcher under
 * its old name. An action whose dispatcher is absent is refused by the host,
 * which is why the list may name one it cannot run: the refusal is a sentence the
 * page can show, not silence.
 */
export const PANEL_COMMAND_ACTIONS: readonly string[] = Object.freeze([
  "new",
  "resume",
  "fork",
  "btw",
  "session rename",
  "agent rename",
  "agent list",
  "agent pinned",
  "agent describe",
  "agent pin",
  "agent unpin",
  "agent profile",
  "agent personality",
  "agent system",
  "agent toolset",
  "agent subagents",
  "compact.select-topic",
  // Maintenance reads and the one write the maintenance family carries.
  "doctor",
  "reflect",
  "recompile",
  // Session and message readings. Both act on the binding the host verified and
  // answer with what they read, so the channel is the destination.
  "session id",
  "messages history",
  // `/clear` is a path this channel carries, not a path it advertises: the page
  // answers `supports("clear")` from the host's backend proof, so listing it here
  // only decides whether a run the page already allowed may cross. The host
  // re-checks the proof before it acts, and refuses with the reason when it no
  // longer holds.
  "clear",
]);

/** The same list as a lookup, built once because a run checks it once. */
const ACTION_PATHS: ReadonlySet<string> = new Set(PANEL_COMMAND_ACTIONS);

/**
 * The one prefix a runtime-declared mod command travels under.
 *
 * The command tree is a closed list of canonical paths, and mod ids are not in
 * it: they appear and vanish with the runtime. One prefix carries them all, with
 * the engine's own id grammar after it, so the whitelist learns a prefix instead
 * of every id a mod may declare.
 */
const MOD_ACTION_PREFIX = "mod.";

/** The engine's id grammar, mirrored: the catalog keeps only ids that match it. */
const MOD_ACTION_ID = /^[a-z0-9][a-z0-9-]*$/;

/** Longest mod id this transport carries; the runtime's own ids are far shorter. */
const MOD_ACTION_ID_LIMIT = 100;

/**
 * @param value whatever named an action
 * @returns whether it is one of {@link PANEL_COMMAND_ACTIONS} or a mod command
 */
export function isPanelCommandPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (ACTION_PATHS.has(value)) return true;
  if (!value.startsWith(MOD_ACTION_PREFIX)) return false;

  const id = value.slice(MOD_ACTION_PREFIX.length);

  return id.length > 0 && id.length <= MOD_ACTION_ID_LIMIT && MOD_ACTION_ID.test(id);
}

/** The binding one command run is about; both halves are the host's own facts. */
export interface PanelCommandScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** Page to host: one action run, named so its answer can be matched to it. */
export interface PanelCommandRunMessage {
  readonly kind: typeof PANEL_COMMAND_RUN_KIND;
  /** The page's own name for this ask. */
  readonly nonce: string;
  /** The binding this ask belongs to, so a later reply can be dropped. */
  readonly bindingNonce: string;
  readonly agentId: string;
  readonly conversationId: string;
  /** The canonical command-tree path the reader's line resolved to. */
  readonly path: string;
  /** Everything after the path, exactly as the reader's line carried it. */
  readonly args: string;
}

/** Host to page: the answer to one {@link PanelCommandRunMessage}. */
export interface PanelCommandReplyMessage {
  readonly kind: typeof PANEL_COMMAND_REPLY_KIND;
  /** The ask this answers, echoed unchanged. */
  readonly nonce: string;
  /** The binding the ask belonged to, echoed unchanged. */
  readonly bindingNonce: string;
  readonly reply: CommandReply;
}

/** One inbound run, or the reason it was refused on names this side can answer. */
export type PanelCommandRunReading =
  | { readonly ok: true; readonly run: PanelCommandRunMessage }
  | {
      readonly ok: false;
      /** The ask being refused, when it named itself well enough to answer. */
      readonly nonce: string | null;
      /** The binding that ask belonged to, for the same reason. */
      readonly bindingNonce: string | null;
      readonly reason: string;
    };

/**
 * Read one value as a plain non-empty string within a length bound.
 *
 * @param value the candidate
 * @param limit the longest string this field may carry
 * @returns the string, or `null` when it is not usable
 */
function boundedString(value: unknown, limit: number): string | null {
  if (typeof value !== "string" || value === "" || value.length > limit) return null;

  return value;
}

/**
 * Read one untrusted value as a run message.
 *
 * `null` means "not this family", and the caller leaves the message to whoever
 * owns its kind. A message of this kind that cannot be read is a refusal with its
 * names kept when usable: the page is waiting for that answer, and an ask that is
 * dropped disables the input for good.
 *
 * @param raw whatever the page posted
 * @returns the run, the refusal, or `null` when this is not a run message
 */
export function readPanelCommandRun(raw: unknown): PanelCommandRunReading | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== PANEL_COMMAND_RUN_KIND) return null;

  const nonce = boundedString(record["nonce"], PANEL_COMMAND_NONCE_LIMIT);
  const bindingNonce = boundedString(record["bindingNonce"], PANEL_COMMAND_NONCE_LIMIT);

  if (nonce === null) {
    return { ok: false, nonce, bindingNonce, reason: "the command run has no usable nonce" };
  }

  if (bindingNonce === null) {
    return { ok: false, nonce, bindingNonce, reason: "the command run named no binding" };
  }

  const agentId = boundedString(record["agentId"], PANEL_COMMAND_NONCE_LIMIT);
  const conversationId = boundedString(record["conversationId"], PANEL_COMMAND_NONCE_LIMIT);

  if (agentId === null || conversationId === null) {
    return { ok: false, nonce, bindingNonce, reason: "the command run named no binding" };
  }

  const path = record["path"];

  // The whitelist is checked before anything can act on the path: a path this
  // family does not carry is refused here, whatever a dispatcher would do.
  if (!isPanelCommandPath(path)) {
    return {
      ok: false,
      nonce,
      bindingNonce,
      reason: "the command run named an action this panel may not carry",
    };
  }

  const args = record["args"];

  if (typeof args !== "string" || args.length > PANEL_COMMAND_ARGS_LIMIT) {
    return {
      ok: false,
      nonce,
      bindingNonce,
      reason: "the command run carried unreadable arguments",
    };
  }

  return {
    ok: true,
    run: {
      kind: PANEL_COMMAND_RUN_KIND,
      nonce,
      bindingNonce,
      agentId,
      conversationId,
      path,
      args,
    },
  };
}

/**
 * Read one untrusted value as a reply to a run this page made.
 *
 * @param raw whatever the host posted
 * @returns the reply, or `null` when it is not one this page can settle
 */
export function readPanelCommandReply(raw: unknown): PanelCommandReplyMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== PANEL_COMMAND_REPLY_KIND) return null;

  const nonce = boundedString(record["nonce"], PANEL_COMMAND_NONCE_LIMIT);
  const bindingNonce = boundedString(record["bindingNonce"], PANEL_COMMAND_NONCE_LIMIT);

  if (nonce === null || bindingNonce === null) return null;

  const reply = record["reply"];

  if (typeof reply !== "object" || reply === null) return null;

  const answer = reply as Record<string, unknown>;

  // The engine's failure arm is the only other shape a reply may have. An
  // unreadable answer is dropped, and the caller's budget resolves it `unknown`.
  if (answer["ok"] === true) {
    return {
      kind: PANEL_COMMAND_REPLY_KIND,
      nonce,
      bindingNonce,
      reply: answer as unknown as CommandReply,
    };
  }

  if (answer["ok"] !== false || typeof answer["code"] !== "string") return null;

  return {
    kind: PANEL_COMMAND_REPLY_KIND,
    nonce,
    bindingNonce,
    reply: answer as unknown as CommandReply,
  };
}

/**
 * Build one run message.
 *
 * @param scope the binding the ask belongs to
 * @param bindingNonce the page's name for that binding
 * @param nonce the page's own name for this ask
 * @param path the canonical action path
 * @param args the raw arguments after it
 * @returns the message to post
 */
export function panelCommandRunMessage(
  scope: PanelCommandScope,
  bindingNonce: string,
  nonce: string,
  path: string,
  args: string,
): PanelCommandRunMessage {
  return {
    kind: PANEL_COMMAND_RUN_KIND,
    nonce,
    bindingNonce,
    agentId: scope.agentId,
    conversationId: scope.conversationId,
    path,
    args,
  };
}

/**
 * Build one reply message.
 *
 * @param nonce the ask being answered
 * @param bindingNonce the binding that ask belonged to
 * @param reply what the action came to
 * @returns the message to post
 */
export function panelCommandReplyMessage(
  nonce: string,
  bindingNonce: string,
  reply: CommandReply,
): PanelCommandReplyMessage {
  return { kind: PANEL_COMMAND_REPLY_KIND, nonce, bindingNonce, reply };
}

/**
 * The host-side dispatcher a panel's command family runs through.
 *
 * The controller injects it; the transport never guesses at one. It receives only
 * the facts the host itself vouched for -- the checked binding, and the path and
 * arguments the whitelist accepted.
 */
export interface PanelCommandDispatch {
  /**
   * Run one whitelisted action for one checked binding.
   *
   * @param scope the binding the host verified
   * @param path the canonical action path
   * @param args the raw arguments after it
   * @returns the engine's answer; a failure is the `ok: false` arm, never a throw
   */
  run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply>;
}
