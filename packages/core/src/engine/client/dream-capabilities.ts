/**
 * The two dream settings capability names, and the bodies they carry.
 *
 * ## Why this module is separate from the dream client
 *
 * The dream client next door (`./dream.ts`) takes an injected transport, so it
 * never has to know which capability a request becomes. A shell that sends over
 * the shared command channel does have to know, and it may not spell the name
 * itself: `scripts/check-capabilities.mjs` refuses a capability-name literal in
 * a shell tree, and the desktop renderer cannot import the package root because
 * that path reaches the engine transport. This module is the browser-safe entry
 * that carries the two names and the request bodies, so the spelling exists
 * once and every caller reads it from here.
 *
 * ## Why the bodies are built here
 *
 * The wire shapes are part of the contract: a settings read carries no member,
 * and a write carries the patch under `settings` and the layer under `scope`.
 * Building them in one place means a shell cannot send a body the engine has to
 * refuse, and the two shells cannot disagree about which key the patch lives
 * under.
 *
 * ## Why the layer defaults to the agent's override
 *
 * The engine answers a read with the resolved snapshot for one agent, and an
 * agent's override wins over the global defaults. The word that prints the
 * record therefore writes the same layer it prints: an agent-scoped write is
 * reflected in the read-back, while a global write could be masked by an
 * override that was already there. A caller that needs the other layer names it.
 */

import type { DreamSettingsLayer, DreamSettingsPatch } from "./dream-protocol.js";

/** The two capability names a dream settings read and write are sent under. */
export const DREAM_SETTINGS_CAPABILITIES = Object.freeze({
  read: "settings.getDream",
  write: "settings.setDream",
} as const);

/** One of the two names above. */
export type DreamSettingsCapability =
  (typeof DREAM_SETTINGS_CAPABILITIES)[keyof typeof DREAM_SETTINGS_CAPABILITIES];

/** One capability call's two halves: the name to send and the body beside it. */
export interface DreamSettingsRequest {
  /** The capability the shared command channel carries. */
  readonly capability: DreamSettingsCapability;
  /** The body, in the spelling the engine's own request decoders read. */
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * The request that reads one agent's resolved dream settings.
 *
 * The agent and conversation are the call's runtime scope, not body members, so
 * the body is empty.
 *
 * @returns the capability and its empty body
 */
export function dreamSettingsReadRequest(): DreamSettingsRequest {
  return { capability: DREAM_SETTINGS_CAPABILITIES.read, body: {} };
}

/**
 * The request that patches dream settings and answers the resolved snapshot.
 *
 * @param patch the validated knobs; omitted keys keep their value
 * @param layer where the patch lands, defaulting to this agent's override
 * @returns the capability and the body it carries
 */
export function dreamSettingsWriteRequest(
  patch: DreamSettingsPatch,
  layer: DreamSettingsLayer = "agent",
): DreamSettingsRequest {
  return {
    capability: DREAM_SETTINGS_CAPABILITIES.write,
    body: { settings: patch, scope: layer },
  };
}
