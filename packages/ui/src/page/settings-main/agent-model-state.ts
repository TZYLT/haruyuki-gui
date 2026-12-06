/**
 * The model fact one agent row draws.
 *
 * ## What this module is
 *
 * The settings agents route lists each agent and, when the engine's record names
 * one, the model handle that agent runs. The handle is a stored fact, not a
 * draft: this route never writes it, and model editing belongs to the composer,
 * where the reader is already choosing for the conversation in front of them.
 *
 * ## Why the reading is normalised here
 *
 * An absent or empty value is `null` rather than an empty label: a row that names
 * no model draws no handle at all, which is different from a handle that happens
 * to be blank. Normalising in one place keeps that rule from being copied into
 * every renderer that reads a row.
 */

/** Identifies this module in diagnostics. */
export const AGENT_MODEL_STATE_LAYER = "page/settings-main/agent-model-state" as const;

/**
 * The handle a row draws, from the engine's own reading.
 *
 * An absent or empty value is `null` rather than an empty label: a row that names
 * no model draws no handle at all, which is different from a handle that happens
 * to be blank.
 *
 * @param current the handle the agent record carries, if any
 * @returns the handle to show, or `null`
 */
export function shownAgentModel(current: string | null | undefined): string | null {
  return typeof current === "string" && current !== "" ? current : null;
}
