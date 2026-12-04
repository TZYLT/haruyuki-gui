/**
 * The renderer route over the desktop shell's agent verbs.
 *
 * Why this route exists beside the owner
 *   The owner holds the three ports the shared agent verbs need -- the command
 *   dispatcher, the preference store and the trusted connection -- and it answers
 *   the same questions a menu action does. What it does not hold is the identity
 *   of the caller. A renderer can send any object on any channel, and every tab
 *   of one window arrives over the same `event.sender`, so a request that names
 *   only an agent id cannot be attributed to the pane the reader is looking at.
 *   This module is the attribution: the request must present the claim that the
 *   pane's own bind issued, and the target it names must be the agent that claim
 *   was verified for. That is the whole difference from calling the owner
 *   directly, and it is the reason the route is not registered by the owner
 *   module itself.
 *
 * Why the verb list is closed and carries no capability
 *   A renderer that could name a capability could address the engine directly,
 *   and the capability names stay inside the shared module. The closed list is
 *   the owner's own: read, pinned, rename, describe, pin, unpin and the three
 *   saved-profile verbs. A field that does not belong to the named verb is
 *   ignored rather than forwarded, so no shape reaches the owner that the verb
 *   cannot use.
 *
 * Why a refused claim is its own answer
 *   A claim that is missing, expired or issued to another window is not a
 *   malformed request: the shape is right and the sender is simply not the pane
 *   it says it is. The code says that, so a page can ask its pane to bind again
 *   instead of treating the refusal as a caller bug. A target whose agent differs
 *   from the claimed one is refused the same way before any port is touched: the
 *   reader may have switched agents, and acting on the agent this window no
 *   longer shows is the one mistake this route exists to prevent.
 *
 * Why a write is re-checked after it answers
 *   A write may outlive the claim that asked for it -- the pane re-binds, the
 *   renderer reloads, the reader switches agent. The write itself still happened,
 *   so the answer cannot pretend nothing was sent; it reports the shared
 *   `STALE_TARGET` with `sent: true`, which tells the surface to re-read rather
 *   than to confirm or to repeat. A read carries no such guard: a directory that
 *   arrives late is still the directory of the home it was read under.
 *
 * What refresh is
 *   The owner reads the directory after a write and attaches it to the answer,
 *   and this route forwards that reading untouched. It never moves the connection
 *   generation: a rename is not a reconnect, and waking the settings-generation
 *   push would make every rename look like a disconnect to every open page. A
 *   surface repaints from the reply, or from the owner's announce sink, and never
 *   from a generation this route invented.
 */

import type { AgentCommandTarget } from "@haruyuki/core";

import {
  AGENT_COMMAND_BAD_REQUEST,
  AGENT_COMMAND_CHANNEL,
  AGENT_COMMAND_VERBS,
  type AgentCommandBadRequest,
  type AgentCommandVerb,
  type DesktopAgentCommandOwner,
} from "../agent-command-owner.js";
import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";

/**
 * The refusal for a request the sender ledger does not know.
 *
 * Its own code rather than {@link AGENT_COMMAND_BAD_REQUEST} because the request
 * decoded fine: what is missing is the identity behind it, and a page that saw a
 * bad-request code would look for a caller bug that does not exist.
 */
export const AGENT_COMMAND_PANE_REFUSED = "AGENT_COMMAND_PANE_REFUSED" as const;

/**
 * The refusal for a target the presented claim does not own.
 *
 * Also its own code, for the same reason: the claim is real, and it names another
 * agent. The recovery is to act on the agent the pane actually shows.
 */
export const AGENT_COMMAND_TARGET_NOT_CLAIMED = "AGENT_COMMAND_TARGET_NOT_CLAIMED" as const;

/** Why this route refused a request before the owner saw it. */
export type AgentCommandRouteRefusal =
  | AgentCommandBadRequest
  | {
      readonly ok: false;
      readonly code: typeof AGENT_COMMAND_PANE_REFUSED | typeof AGENT_COMMAND_TARGET_NOT_CLAIMED;
      readonly detail: string;
    };

/** The slice of `ipcMain` this route needs. */
export interface AgentCommandIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** What the route needs from the process that owns it. */
export interface AgentCommandIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: AgentCommandIpcMain;
  /** The verbs this process reaches; the owner module builds them. */
  readonly owner: DesktopAgentCommandOwner;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: Pick<PaneBindingRegistry, "resolve">;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: Pick<SenderLedger, "keyOf" | "generationOf">;
  /** Override the channel name; defaults to the owner's own channel. */
  readonly channel?: string;
  /** Diagnostic sink; never receives a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** Longest agent id, home token or claim this route accepts. */
const MAX_ID = 512;

/** Longest free text (a name, a description) this route accepts. */
const MAX_TEXT = 2048;

/** Longest system prompt this route accepts. */
const MAX_PROMPT = 16384;

/**
 * The extension verbs this route accepts beside the shared agent verbs.
 *
 * They are not added to the owner's own list: that list is the pinned surface's
 * vocabulary, and this route is the only caller that also carries the three
 * engine-extension writes. A renderer still cannot name a capability -- these are
 * task words, and the shared extension module owns the capabilities behind them.
 */
const AGENT_EXTENSION_VERBS = ["personality", "system", "toolset"] as const;

/** One extension verb. */
type AgentExtensionVerb = (typeof AGENT_EXTENSION_VERBS)[number];

/** @param value any value @returns whether it is one of the extension verbs */
function isExtensionVerb(value: unknown): value is AgentExtensionVerb {
  return typeof value === "string" && (AGENT_EXTENSION_VERBS as readonly string[]).includes(value);
}

/**
 * A decoded request: one verb, the claim behind it, and the fields that verb
 * cannot run without.
 *
 * A union rather than one loose shape, so the answering switch cannot reach a
 * verb without its arguments: the compiler, not a default, is what keeps a
 * missing target from becoming an empty one.
 */
type DecodedRequest =
  | { readonly verb: "read" }
  | { readonly verb: "pinned" }
  | { readonly verb: "loadProfile" | "deleteProfile"; readonly name: string }
  | {
      readonly verb: "rename" | "saveProfile";
      readonly target: AgentCommandTarget;
      readonly name: string;
    }
  | {
      readonly verb: "describe";
      readonly target: AgentCommandTarget;
      readonly description: string;
    }
  | { readonly verb: "pin"; readonly target: AgentCommandTarget; readonly label: string | null }
  | { readonly verb: "unpin"; readonly target: AgentCommandTarget }
  | { readonly verb: "personality"; readonly target: AgentCommandTarget; readonly preset: string }
  | { readonly verb: "system"; readonly target: AgentCommandTarget; readonly prompt: string }
  | {
      readonly verb: "toolset";
      readonly target: AgentCommandTarget;
      readonly conversationId: string;
      readonly preference: string;
    };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value a bounded non-blank string, or `null` */
function idOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > MAX_ID ? null : trimmed;
}

/** @param value a bounded non-blank text, or `null` */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > MAX_TEXT ? null : trimmed;
}

/**
 * @param value a non-blank system prompt, or `null`
 *
 * The prompt is kept exactly as it was typed, spacing included: a system prompt
 * is prose, and a trim here would silently edit text the reader is looking at.
 */
function promptOf(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "" || value.length > MAX_PROMPT) return null;

  return value;
}

/** @param value any value @returns whether it is one of the accepted verbs */
function isVerb(value: unknown): value is AgentCommandVerb {
  return typeof value === "string" && (AGENT_COMMAND_VERBS as readonly string[]).includes(value);
}

/** One bad-request refusal, in the shape the owner module already uses. */
function badRequest(detail: string): AgentCommandBadRequest {
  return { ok: false, code: AGENT_COMMAND_BAD_REQUEST, detail };
}

/** One pane refusal, before any port is touched. */
function paneRefused(detail: string): AgentCommandRouteRefusal {
  return { ok: false, code: AGENT_COMMAND_PANE_REFUSED, detail };
}

/**
 * The target a request names, or `null` when any half is unusable.
 *
 * The generation is a positive safe integer: an activation is counted from one,
 * and a zero, a fraction or a string is a caller bug this route refuses rather
 * than rounds. The home token travels as the opaque string the runtime published
 * -- this route never parses it into a path.
 *
 * @param value the request's `target` field
 * @returns the target, or `null`
 */
function targetOf(value: unknown): AgentCommandTarget | null {
  if (!isRecord(value)) return null;

  const agentId = idOf(value["agentId"]);
  const home = idOf(value["home"]);
  const generation = value["generation"];

  if (
    agentId === null ||
    home === null ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  ) {
    return null;
  }

  return { agentId, scope: { home, generation } };
}

/**
 * Decode the verb and the fields that verb needs.
 *
 * The claim is read separately: it is what attributes the request, and a request
 * without one never reaches this function's answer.
 *
 * @param value the request, unvalidated
 * @returns the decoded request, or why it could not be used
 */
function decodeRequest(value: unknown): DecodedRequest | AgentCommandBadRequest {
  if (!isRecord(value)) return badRequest("the request is not an object");

  const verb = value["verb"];

  if (!isVerb(verb) && !isExtensionVerb(verb)) return badRequest("the request names no known verb");

  if (verb === "read") return { verb };
  if (verb === "pinned") return { verb };

  if (verb === "loadProfile" || verb === "deleteProfile") {
    const name = textOf(value["name"]);

    return name === null ? badRequest(`${verb} needs a profile name`) : { verb, name };
  }

  const target = targetOf(value["target"]);

  if (target === null) {
    return badRequest(`${verb} needs an agent id and the connection it was read under`);
  }

  if (verb === "personality") {
    const preset = textOf(value["preset"]);

    return preset === null
      ? badRequest("personality needs a preset name")
      : { verb, target, preset };
  }

  if (verb === "system") {
    const prompt = promptOf(value["prompt"]);

    return prompt === null
      ? badRequest("system needs a non-blank prompt")
      : { verb, target, prompt };
  }

  if (verb === "toolset") {
    const conversationId = idOf(value["conversationId"]);
    const preference = textOf(value["preference"]);

    if (conversationId === null) return badRequest("toolset needs a conversation id");
    if (preference === null) return badRequest("toolset needs a preference");

    return { verb, target, conversationId, preference };
  }

  if (verb === "rename" || verb === "saveProfile") {
    const name = textOf(value["name"]);

    return name === null ? badRequest(`${verb} needs a name`) : { verb, target, name };
  }

  if (verb === "describe") {
    const description = textOf(value["description"]);

    return description === null
      ? badRequest("describe needs a description")
      : { verb, target, description };
  }

  if (verb === "pin") {
    const label = textOf(value["label"]);

    return { verb, target, label };
  }

  return { verb, target };
}

/**
 * Answer one decoded request.
 *
 * @param owner the verbs this process reaches
 * @param request the decoded request
 * @returns the owner's answer
 */
async function answer(owner: DesktopAgentCommandOwner, request: DecodedRequest): Promise<unknown> {
  switch (request.verb) {
    case "read":
      return owner.read();
    case "pinned":
      return owner.pinned();
    case "loadProfile":
      return owner.loadProfile(request.name);
    case "deleteProfile":
      return owner.deleteProfile(request.name);
    case "rename":
      return owner.rename(request.target, request.name);
    case "saveProfile":
      return owner.saveProfile(request.target, request.name);
    case "describe":
      return owner.describe(request.target, request.description);
    case "pin":
      return owner.pin(request.target, request.label === null ? {} : { label: request.label });
    case "unpin":
      return owner.unpin(request.target);
    case "personality": {
      const act = owner.personality;

      return act === undefined
        ? capabilityUnavailable("this process has no personality verb.")
        : act(request.target, request.preset);
    }
    case "system": {
      const act = owner.system;

      return act === undefined
        ? capabilityUnavailable("this process has no system-prompt verb.")
        : act(request.target, request.prompt);
    }
    case "toolset": {
      const act = owner.toolset;

      return act === undefined
        ? capabilityUnavailable("this process has no toolset verb.")
        : act(request.target, request.conversationId, request.preference);
    }
  }
}

/** One capability failure, in the shared extension vocabulary. */
function capabilityUnavailable(detail: string): unknown {
  return { ok: false, code: "CAPABILITY_UNAVAILABLE", detail, sent: false };
}

/** @param verb one accepted verb @returns whether it changes a row or a preference */
function isWrite(verb: AgentCommandVerb | AgentExtensionVerb): boolean {
  return (
    verb === "rename" ||
    verb === "describe" ||
    verb === "pin" ||
    verb === "unpin" ||
    verb === "saveProfile" ||
    verb === "deleteProfile" ||
    verb === "personality" ||
    verb === "system" ||
    verb === "toolset"
  );
}

/**
 * Register the renderer route, and return the unregister.
 *
 * @param deps the `ipcMain` pair, the owner, the claim registry and the ledger
 * @returns the function that removes the handler
 */
export function registerAgentCommandIpc(deps: AgentCommandIpcDeps): () => void {
  const channel = deps.channel ?? AGENT_COMMAND_CHANNEL;
  const log = deps.log ?? ((): void => undefined);

  deps.ipc.handle(channel, async (event, raw): Promise<unknown> => {
    const sender = isRecord(event) ? event["sender"] : null;
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      log("agent.command.sender-refused");

      return paneRefused("the request did not come from a window this process tracks");
    }

    if (!isRecord(raw)) return badRequest("the request is not an object");

    const claim = idOf(raw["claim"]);

    if (claim === null) {
      log("agent.command.claim-missing");

      return paneRefused("the request presents no pane claim");
    }

    const generation = deps.ledger.generationOf(sender);
    const pane = deps.bindings.resolve(senderKey, generation, claim);

    if (pane === null) {
      log("agent.command.claim-refused");

      return paneRefused("the pane claim is not current in this window");
    }

    const decoded = decodeRequest(raw);

    if ("ok" in decoded) {
      log("agent.command.bad-request", { detail: decoded.detail });

      return decoded;
    }

    if ("target" in decoded && decoded.target.agentId !== pane.agentId) {
      log("agent.command.target-not-claimed");

      return {
        ok: false,
        code: AGENT_COMMAND_TARGET_NOT_CLAIMED,
        detail: "the claim belongs to another agent",
      } satisfies AgentCommandRouteRefusal;
    }

    try {
      const result = await answer(deps.owner, decoded);

      // The write may have outlived the claim that asked for it. Its effect is
      // still the owner's answer, but the surface must re-read rather than
      // confirm it against the pane now on screen.
      if (isWrite(decoded.verb)) {
        const held = deps.bindings.resolve(senderKey, generation, claim);

        if (held === null || held.agentId !== pane.agentId) {
          log("agent.command.claim-lost", { verb: decoded.verb });

          return {
            ok: false,
            code: "STALE_TARGET",
            detail: "the pane claim ended before the command answered",
            sent: true,
          };
        }
      }

      return result;
    } catch {
      // No request body and no thrown text is put in the log; the verb is
      // enough to locate the failing call.
      log("agent.command.failed", { verb: decoded.verb });

      return {
        ok: false,
        code: "UNREADABLE",
        detail: "the agent command failed before it could answer",
        sent: isWrite(decoded.verb),
      };
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(channel);
  };
}
