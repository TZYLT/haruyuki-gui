/**
 * The one sentence the panel's command surface shows for a proved agent answer.
 *
 * Why this adapter exists
 *   The panel's command channel classifies every reply with the shared result
 *   reader, and that reader keeps `data.output` as the only words a page draws.
 *   The agent dispatcher answers with structured payloads (a listing, a written
 *   record, a run table), so without this adapter a proved answer would render as
 *   a completion with nothing said. The structured fields stay in the reply,
 *   exactly as the dispatcher sent them; this module adds the sentence beside
 *   them and changes no other branch.
 *
 * Why the sentences are built from the payload and not assumed
 *   A personality answer carries `changed`, `applied` and `requiresRecompile`
 *   separately. This module states only the facts the payload holds: a recompile
 *   the answer asks for is said plainly, and "applied" is never claimed from a
 *   flag that is absent or false.
 *
 * Why failures are untouched
 *   The result reader already turns a proven refusal into its own sentence from
 *   `engineText` and `detail`, and a transport-shaped failure into "unknown".
 *   Adding words to a failure arm would be a second opinion about what may have
 *   run, which is the one claim this shell must not guess at.
 */

import type { CommandReply } from "@haruyuki/core";

import type { PanelCommandScope } from "../shared/panel-command-messages.js";
import { AGENT_COMMAND_PATHS, type AgentCommandDispatch } from "./agent-command-dispatch.js";
import { recordOf, textOf } from "./agent-command-wire.js";

/**
 * @param value the agent rows a listing or pin answer carried
 * @returns one readable label per row, in the order the rows arrived
 */
function agentNamesOf(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];

  const names: string[] = [];

  for (const entry of value) {
    const row = recordOf(entry);

    if (row === null) continue;

    const label = textOf(row["name"]) ?? textOf(row["id"]);

    if (label !== null) names.push(label);
  }

  return names;
}

/**
 * @param names the labels to state @returns a bounded, comma-separated phrase
 */
function listPhrase(names: readonly string[]): string {
  const shown = names.slice(0, 5);
  const rest = names.length - shown.length;

  return rest > 0 ? `${shown.join(", ")} and ${String(rest)} more` : shown.join(", ");
}

/**
 * @param count the number @param singular the singular noun @param plural the plural noun
 * @returns the count with the agreeing noun
 */
function countPhrase(count: number, singular: string, plural: string): string {
  return `${String(count)} ${count === 1 ? singular : plural}`;
}

/**
 * @param data one answered payload @returns the written name, when it carries one
 */
function agentNameOf(data: Readonly<Record<string, unknown>>): string | null {
  const agent = recordOf(data["agent"]);

  return agent === null ? null : textOf(agent["name"]);
}

/**
 * @param args the raw arguments after a profile path
 * @returns the profile name the verb addressed, when it named one
 */
function profileNameOf(args: string): string | null {
  const text = args.trim();
  const split = text.search(/\s/);
  const name = split === -1 ? "" : text.slice(split + 1).trim();

  return name === "" ? null : name;
}

/**
 * @param toolsets a settled catalogue @param preference the recorded preference
 * @returns the catalogue's label for that preference, when it lists one
 */
function toolsetLabelOf(toolsets: unknown, preference: string): string | null {
  const record = recordOf(toolsets);

  if (record === null || record["state"] !== "listed" || !Array.isArray(record["choices"])) {
    return null;
  }

  for (const entry of record["choices"]) {
    const row = recordOf(entry);

    if (row !== null && row["id"] === preference) return textOf(row["label"]);
  }

  return null;
}

/** The subagent status counters one runs answer states. */
interface SubagentCounts {
  readonly running: number;
  readonly completed: number;
  readonly failed: number;
  readonly pending: number;
}

/**
 * @param value one runs answer @returns the counters, or `null` when not a list
 */
function subagentCountsOf(value: unknown): SubagentCounts | null {
  if (!Array.isArray(value)) return null;

  let running = 0;
  let completed = 0;
  let failed = 0;
  let pending = 0;

  for (const entry of value) {
    const row = recordOf(entry);
    const status = row === null ? null : row["status"];

    if (status === "running") running += 1;
    else if (status === "completed") completed += 1;
    else if (status === "error") failed += 1;
    else if (status === "pending") pending += 1;
  }

  return { running, completed, failed, pending };
}

/**
 * Build the sentence a reader sees for one proved answer.
 *
 * @param path the canonical path that ran
 * @param args the raw arguments after it
 * @param data the answered payload, when it is a record
 * @returns the sentence, or `null` when this path carries nothing to show
 */
function visibleOutputOf(
  path: string,
  args: string,
  data: Readonly<Record<string, unknown>> | null,
): string | null {
  if (data === null) return null;

  if (path === AGENT_COMMAND_PATHS.list) {
    const names = agentNamesOf(data["agents"]);

    return names.length === 0
      ? "No agents were listed for this home."
      : `${countPhrase(names.length, "agent", "agents")}: ${listPhrase(names)}.`;
  }

  if (path === AGENT_COMMAND_PATHS.pinned) {
    const names = agentNamesOf(data["agents"]);
    const dropped = Array.isArray(data["droppedIds"]) ? data["droppedIds"].length : 0;
    const base =
      names.length === 0
        ? "No agents are pinned in this home."
        : `Pinned agents: ${listPhrase(names)}.`;

    if (dropped === 0) return base;

    const suffix =
      dropped === 1
        ? "1 pinned id no longer resolves to a listed agent; it stays in the preference file."
        : `${String(dropped)} pinned ids no longer resolve to a listed agent; they stay in the preference file.`;

    return `${base} ${suffix}`;
  }

  if (path === AGENT_COMMAND_PATHS.rename) {
    const name = agentNameOf(data);

    return name === null ? "The agent was renamed." : `The agent is now named "${name}".`;
  }

  if (path === AGENT_COMMAND_PATHS.describe) {
    const name = agentNameOf(data);

    return name === null
      ? "The agent's description was saved."
      : `The description of "${name}" was saved.`;
  }

  if (path === AGENT_COMMAND_PATHS.pin) {
    const name = agentNameOf(data);
    const label = name === null ? "The agent" : `"${name}"`;

    if (data["alreadyPinned"] === true) return `${label} was already pinned.`;
    if (data["renamed"] === true) return `${label} was renamed and pinned.`;

    return `${label} is now pinned.`;
  }

  if (path === AGENT_COMMAND_PATHS.unpin) {
    const pinned = Array.isArray(data["pinnedIds"]) ? data["pinnedIds"].length : null;

    return pinned === null
      ? "The agent was unpinned."
      : `The agent was unpinned; ${countPhrase(pinned, "agent remains", "agents remain")} pinned.`;
  }

  if (path === AGENT_COMMAND_PATHS.profile) {
    const verbs = data["verbs"];

    if (Array.isArray(verbs)) {
      const names = verbs.filter((verb): verb is string => typeof verb === "string");

      return names.length === 0
        ? "The profile command has no verbs."
        : `Profile verbs: ${names.join(", ")}.`;
    }

    const profile = profileNameOf(args);
    const name = agentNameOf(data);

    if (profile !== null) {
      return name === null
        ? `The profile "${profile}" was saved.`
        : `The profile "${profile}" resolves to "${name}".`;
    }

    return name === null ? "The profile command finished." : `The agent is "${name}".`;
  }

  if (path === AGENT_COMMAND_PATHS.personality) {
    const changed = data["changed"];
    const applied = data["applied"];
    const parts: string[] = [];

    if (changed === true) parts.push("The agent's memory was rewritten with the chosen preset.");
    else if (changed === false) {
      parts.push("The agent's memory already held the chosen preset, so nothing was rewritten.");
    } else parts.push("The personality command reported no memory change.");

    if (applied === true) parts.push("The preset is in effect for the next turn.");
    else if (applied === false) parts.push("The preset is not yet in effect for the next turn.");

    if (data["requiresRecompile"] === true) {
      parts.push("A recompile is required before it reaches the running conversation.");
    }

    return parts.join(" ");
  }

  if (path === AGENT_COMMAND_PATHS.system) {
    const parts = ["The agent's system prompt was saved."];

    if (data["requiresRecompile"] === true) {
      parts.push("A recompile is required before it reaches the running conversation.");
    }

    if (data["confirmation"] === "readback") {
      parts.push("The engine's reply did not confirm it; the agent record was read back instead.");
    }

    return parts.join(" ");
  }

  if (path === AGENT_COMMAND_PATHS.toolset) {
    const focused = textOf(data["focused"]);

    if (focused !== null) return "The settings page was opened on the toolset control.";

    const preference = textOf(data["preference"]);

    if (preference === null) {
      return "The toolset preference was saved, but the reading carried no preference.";
    }

    const label = toolsetLabelOf(data["toolsets"], preference);

    return label === null
      ? `The toolset preference is now "${preference}".`
      : `The toolset preference is now "${preference}" (${label}).`;
  }

  if (path === AGENT_COMMAND_PATHS.subagents) {
    const counts = subagentCountsOf(data["runs"]);

    if (counts === null) return null;

    const parts: string[] = [];

    if (counts.running > 0) parts.push(`${String(counts.running)} running`);
    if (counts.pending > 0) parts.push(`${String(counts.pending)} pending`);
    if (counts.completed > 0) parts.push(`${String(counts.completed)} completed`);
    if (counts.failed > 0) parts.push(`${String(counts.failed)} failed`);

    const total = counts.running + counts.pending + counts.completed + counts.failed;

    if (total === 0) return "No subagent runs were delegated in this conversation.";

    return parts.length === 0
      ? `${countPhrase(total, "subagent run", "subagent runs")} were reported.`
      : `${countPhrase(total, "subagent run", "subagent runs")}: ${parts.join(", ")}.`;
  }

  return null;
}

/**
 * Add the one sentence the command surface shows to every proved answer.
 *
 * The page's result reader keeps `data.output` and nothing else, so a reply that
 * carries only structure would render as a completion with no words. The
 * original fields are preserved beside the sentence; a payload that already
 * carries an output is left exactly as the dispatcher sent it.
 *
 * @param inner the dispatcher this shell built
 * @returns the same dispatcher, with a visible sentence on proved answers
 */
export function createVisibleAgentDispatch(inner: AgentCommandDispatch): AgentCommandDispatch {
  return {
    handles(path: string): boolean {
      return inner.handles(path);
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      const reply = await inner.run(scope, path, args);

      if (reply.ok !== true || reply.completion !== "answered") return reply;

      const data = recordOf(reply.data);

      if (data !== null && typeof data["output"] === "string") return reply;

      const output = visibleOutputOf(path, args, data);

      if (output === null) return reply;

      return {
        ok: true,
        completion: "answered",
        data: data === null ? { output } : { ...data, output },
      };
    },
  };
}
