/**
 * The hooks half of `/config hooks`: its usage line, the stored-layer receipts
 * and the change summary the page's confirmation is asked about.
 *
 * Why the change summary is computed here
 *   The page's own `hooksChangeSummary` reads an editor draft, and it is not part
 *   of the package's exported surface. A command line compares two stored layers
 *   instead, so it derives the same three numbers from the same rule: flatten
 *   each layer to its `{event, matcher, hooks}` entries and count the multiset
 *   difference. Only those numbers reach the confirmation sentence; nothing here
 *   decides what a hook means or may run.
 *
 * Why a receipt prints the stored object
 *   A layer is configuration the reader came to inspect. A count alone would make
 *   the command line unable to show what is stored, and the terminal's editor
 *   shows the entries. The object printed is the engine's read-back, never the
 *   request, so a receipt that says "saved" and a layer that differs would be
 *   visible to the reader immediately.
 */

import type {
  HooksChangeSummary,
  HooksLayer,
  HooksLayerConfig,
} from "./settings-mcp-hooks-contract.js";

/** The hooks word's usage line. */
export const SETTINGS_HOOKS_USAGE = [
  "usage: /config hooks",
  "       /config hooks list",
  "       /config hooks get <user|project|project-local>",
  "       /config hooks save <user|project|project-local> <json object>",
  "       /config hooks help",
].join("\n");

/**
 * How many event entries and hooks one stored layer holds.
 *
 * @param config one stored layer
 * @returns the counts and whether the layer is disabled
 */
function hooksCountsOf(config: HooksLayerConfig): {
  readonly events: number;
  readonly hooks: number;
} {
  let events = 0;
  let hooks = 0;

  for (const value of Object.values(config)) {
    if (!Array.isArray(value)) continue;

    events += value.length;

    for (const entry of value) {
      if (typeof entry === "object" && entry !== null && Array.isArray(entry.hooks)) {
        hooks += entry.hooks.length;
      }
    }
  }

  return { events, hooks };
}

/**
 * One layer's stored state, without the layer name.
 *
 * @param config one stored layer
 * @returns the state sentence the layer receipts share
 */
function hooksStateLine(config: HooksLayerConfig): string {
  const { events, hooks } = hooksCountsOf(config);
  const state = config.disabled === true ? "disabled" : "enabled";

  return `${String(events)} event entr${events === 1 ? "y" : "ies"}, ${String(hooks)} hook${hooks === 1 ? "" : "s"}, ${state}`;
}

/**
 * The three layers as one receipt.
 *
 * A layer the engine could not read keeps its own sentence; the other two are
 * still printed, because a partial answer is what the engine gave.
 *
 * @param readings each layer's settled read, in selector order
 * @returns the receipt
 */
export function hooksLayersReceipt(
  readings: readonly {
    readonly layer: HooksLayer;
    readonly answer:
      | { readonly ok: true; readonly value: HooksLayerConfig }
      | { readonly ok: false; readonly failure: { readonly detail: string | null } };
  }[],
): string {
  const lines = readings.map(({ layer, answer }) =>
    answer.ok
      ? `  ${layer}: ${hooksStateLine(answer.value)}`
      : `  ${layer}: not read: ${answer.failure.detail ?? "the engine gave no reason"}`,
  );

  return ["hooks configuration layers, read from the engine:", ...lines, SETTINGS_HOOKS_USAGE].join(
    "\n",
  );
}

/**
 * One whole layer as the reader can inspect and re-save it.
 *
 * @param layer the layer named
 * @param config the layer the engine read
 * @returns the receipt
 */
export function hooksLayerReceipt(layer: HooksLayer, config: HooksLayerConfig): string {
  return [
    `hooks layer ${layer}: ${hooksStateLine(config)}`,
    "stored layer, as the engine reads it:",
    JSON.stringify(config, null, 2),
  ].join("\n");
}

/**
 * A layer the store read back after a save.
 *
 * @param layer the layer written
 * @param config the layer the store holds afterwards
 * @param changes what the save changed, as the confirmation stated it
 * @returns the receipt
 */
export function hooksSaveReceipt(
  layer: HooksLayer,
  config: HooksLayerConfig,
  changes: HooksChangeSummary,
): string {
  const change = [`${String(changes.added)} added`, `${String(changes.removed)} removed`];

  if (changes.disabledChanged) change.push("the layer switch flipped");

  return [
    `hooks layer ${layer} saved: ${change.join(", ")}`,
    "read back from the engine:",
    `  ${hooksStateLine(config)}`,
    JSON.stringify(config, null, 2),
  ].join("\n");
}

/**
 * One value with its object keys sorted, so two spellings of one entry compare
 * equal.
 *
 * The layer arrives as reader-typed JSON on the save path and as the engine's
 * reading on the read path; the same entry may carry its fields in a different
 * order, and an order difference is not a change the reader made.
 *
 * @param value any JSON value
 * @returns its canonical text
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;

  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, member]) => member !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`);

    return `{${entries.join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

/**
 * Compare two stored layers the way the page's change summary does.
 *
 * A saved entry's identity is its event, matcher and hook list, so editing any
 * of the three counts as one entry removed and one added -- the same accounting
 * the page's own summary uses when it asks its host to confirm a draft.
 *
 * @param baseline the layer the store held before the save
 * @param next the layer the reader asked to store
 * @returns the added, removed and switch counts the confirmation is asked about
 */
export function hooksLayerChanges(
  baseline: HooksLayerConfig,
  next: HooksLayerConfig,
): HooksChangeSummary {
  /** One entry's identity: its event, matcher and hooks, in a stable order. */
  const signatures = (config: HooksLayerConfig): readonly string[] => {
    const rows: string[] = [];

    for (const [event, value] of Object.entries(config)) {
      if (!Array.isArray(value)) continue;

      for (const entry of value) {
        if (typeof entry !== "object" || entry === null) continue;

        const record = entry as { readonly matcher?: unknown; readonly hooks?: unknown };

        rows.push(
          canonicalJson([
            event,
            typeof record.matcher === "string" ? record.matcher : "",
            Array.isArray(record.hooks) ? record.hooks : [],
          ]),
        );
      }
    }

    return rows;
  };

  const remaining = new Map<string, number>();

  for (const signature of signatures(baseline)) {
    remaining.set(signature, (remaining.get(signature) ?? 0) + 1);
  }

  let added = 0;

  for (const signature of signatures(next)) {
    const count = remaining.get(signature) ?? 0;

    if (count > 0) remaining.set(signature, count - 1);
    else added += 1;
  }

  let removed = 0;

  for (const count of remaining.values()) removed += count;

  return {
    added,
    removed,
    disabledChanged: (baseline.disabled === true) !== (next.disabled === true),
  };
}
