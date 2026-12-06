/**
 * The `/dream config` word: the record's one reading and its one-key writes.
 *
 * ## What the word is
 *
 * A bare word reads the agent's resolved dream settings and prints every knob
 * the engine answered with. A word that names a knob and a value writes that
 * one value into this agent's layer and then prints the value the engine holds
 * after the write. It opens no settings page: there is no dream section to open,
 * and a command that said it had opened one would be claiming a surface this
 * build does not draw.
 *
 * ## Why the wording lives here
 *
 * The desktop renderer and the VS Code host both run this word. What a receipt
 * may say is a decision about the answer, not about the shell: which values a
 * record prints, that a write's read-back is compared with what was written, and
 * that a value the read did not report is never drawn as a value that took
 * effect. One module states those decisions once, so the two shells cannot
 * disagree about what the engine reported.
 *
 * ## Why the line reading lives here too
 *
 * A shell hands this module the words after the path and gets back what they
 * asked for. The typed value is only *shaped* here — `on` becomes `true`, a run
 * of digits becomes a number, `none` becomes `null` — and anything this module
 * cannot shape is passed through unchanged, so the core validator states what was
 * wrong in its own sentence. Bounds, unknown knobs and an empty patch stay the
 * validator's to refuse; this module never repeats those sentences.
 *
 * ## Why the written-layer choice is the agent's
 *
 * A read answers the snapshot resolved for one agent, and an agent's override
 * wins over the global defaults. The word therefore writes the agent's layer, so
 * the value it reads back is the value it wrote; a global write could be masked
 * by an override that was already stored, and the receipt would then have to
 * explain a disagreement the reader never asked for.
 */

import type { DreamIdleWindow, DreamSettings, DreamSettingsPatch } from "@haruyuki/core/dream";

/** The canonical path, in the spelling the command tree declares. */
export const DREAM_CONFIG_PATH = "dream config" as const;

/**
 * The line a malformed write is refused with.
 *
 * The list is the engine's own patch vocabulary, so a reader typing against the
 * usage line names a knob the validator will also recognise.
 */
export const DREAM_CONFIG_USAGE =
  "usage: /dream config [enabled <on|off> | permissionMode <standard|acceptEdits|unrestricted> | idleWindows <HH:MM-HH:MM[,HH:MM-HH:MM]> | silenceMinutes <minutes> | pressureThreshold <tokens> | budgetFactor <factor> | maxPerRun <tokens> | maxPerDay <tokens|none> | timeLimitMinutes <minutes|none> | tiers <tidy|think|task|wander> <on|off> | autoTrigger <on|off> | overBudgetApprovals <count>]";

/** The one key whose value is two words; every other key takes one. */
const TIER_KEY = "tiers";

/** How many words a knob's value takes. */
const VALUE_WORDS: Readonly<Record<string, number>> = {
  enabled: 1,
  permissionMode: 1,
  idleWindows: 1,
  silenceMinutes: 1,
  pressureThreshold: 1,
  budgetFactor: 1,
  maxPerRun: 1,
  maxPerDay: 1,
  timeLimitMinutes: 1,
  [TIER_KEY]: 2,
  autoTrigger: 1,
  overBudgetApprovals: 1,
};

/** What one typed line asked for, or the line it is refused with. */
export type DreamConfigPlan =
  | { readonly kind: "read" }
  | {
      readonly kind: "write";
      /** The knob the reader named, as they spelled it. */
      readonly key: string;
      /** The value as the receipt quotes it back. */
      readonly typedValue: string;
      /**
       * The candidate patch, shaped from the typed words and not yet validated.
       *
       * A shell hands this to the core validator: an unknown knob, an empty
       * patch and an out-of-bounds value are refused there, with the sentences
       * the engine's own request decoder would have used.
       */
      readonly draft: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: "refused"; readonly reason: string };

/** @param raw the line after the path @returns its words, empty included */
function wordsOf(raw: string): readonly string[] {
  const trimmed = raw.trim();

  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}

/** @param text one word @returns whether it spells a switch this word accepts */
function flagOf(text: string): boolean | null {
  if (text === "on" || text === "true") return true;
  if (text === "off" || text === "false") return false;

  return null;
}

/** @param text one word @returns its whole number, or `null` */
function integerOf(text: string): number | null {
  if (!/^\d+$/u.test(text)) return null;
  const parsed = Number.parseInt(text, 10);

  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** @param text one word @returns its number above zero, or `null` */
function positiveOf(text: string): number | null {
  if (!/^\d+(?:\.\d+)?$/u.test(text)) return null;
  const parsed = Number(text);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** One `HH:MM-HH:MM` bound pair, with each side captured whole. */
const WINDOW_BOUNDS = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/u;

/**
 * Read one idle-window list.
 *
 * `22:00-07:00` is one window and a comma-separated list is several. A part
 * this reader cannot split is answered with the word unchanged so the validator
 * refuses it, rather than with a list built from the parts it did understand.
 *
 * @param text the typed value
 * @returns the windows, or `null` when a part is not one
 */
function windowsOf(text: string): readonly DreamIdleWindow[] | null {
  const windows: { readonly start: string; readonly end: string }[] = [];

  for (const part of text.split(",")) {
    const bounds = WINDOW_BOUNDS.exec(part.trim());
    if (bounds === null) return null;
    windows.push({ start: bounds[1] ?? "", end: bounds[2] ?? "" });
  }

  return windows.length === 0 ? null : windows;
}

/** The keys whose value is a switch. */
const FLAGS: ReadonlySet<string> = new Set(["enabled", "autoTrigger"]);

/** The keys whose value is a whole number of minutes or tokens. */
const INTEGERS: ReadonlySet<string> = new Set([
  "silenceMinutes",
  "pressureThreshold",
  "maxPerRun",
  "overBudgetApprovals",
]);

/** The two keys where `none` is the value "no cap". */
const NULLABLE: ReadonlySet<string> = new Set(["maxPerDay", "timeLimitMinutes"]);

/**
 * Shape one typed value into the patch member the validator reads.
 *
 * A value this reader cannot shape is handed over as the text that was typed:
 * the validator then refuses it with the sentence it uses for its own requests,
 * which is the only wording that names what to change.
 *
 * @param key the knob the reader named
 * @param text everything they typed after it
 * @returns the candidate member, or `null` when the key takes two words
 */
function memberOf(key: string, text: string): unknown {
  if (FLAGS.has(key)) return flagOf(text) ?? text;
  if (INTEGERS.has(key)) return integerOf(text) ?? text;
  if (key === "budgetFactor") return positiveOf(text) ?? text;
  if (NULLABLE.has(key)) {
    if (text === "none") return null;

    return integerOf(text) ?? text;
  }
  if (key === "idleWindows") return windowsOf(text) ?? text;

  return text;
}

/**
 * Read the words a `/dream config` line was given.
 *
 * @param raw everything the reader typed after the path
 * @returns the plan, or the line the words are refused with
 */
export function readDreamConfigArguments(raw: string): DreamConfigPlan {
  const words = wordsOf(raw);
  const [key] = words;

  if (key === undefined) return { kind: "read" };

  const arity = VALUE_WORDS[key];

  // A knob this module has no value grammar for is still handed to the
  // validator: it owns the set of knobs, and its unknown-knob sentence is the
  // one a reader should see. A one-word line carries no value, so the patch it
  // would build is empty and the validator's empty-patch sentence is the answer.
  if (arity === undefined) {
    return words.length === 1
      ? { kind: "write", key, typedValue: "", draft: { [key]: undefined } }
      : {
          kind: "write",
          key,
          typedValue: words.slice(1).join(" "),
          draft: { [key]: words.slice(1).join(" ") },
        };
  }

  if (words.length === 1) {
    return { kind: "write", key, typedValue: "", draft: {} };
  }

  if (words.length !== arity + 1) return { kind: "refused", reason: DREAM_CONFIG_USAGE };

  if (key === TIER_KEY) {
    const [tier, flag, ...rest] = words.slice(1);
    if (tier === undefined || flag === undefined || rest.length > 0) {
      return { kind: "refused", reason: DREAM_CONFIG_USAGE };
    }

    return {
      kind: "write",
      key,
      typedValue: `${tier}=${flag}`,
      draft: { [TIER_KEY]: { [tier]: flagOf(flag) ?? flag } },
    };
  }

  const value = words[1] ?? "";

  return { kind: "write", key, typedValue: value, draft: { [key]: memberOf(key, value) } };
}

/* ------------------------------------------------------------------------- */
/* The record, as a receipt prints it                                        */
/* ------------------------------------------------------------------------- */

/** @param enabled a switch @returns the word a receipt prints for it */
function switchText(enabled: boolean): string {
  return enabled ? "on" : "off";
}

/** @param count a reported count, or the absence of one @returns its text */
function countText(count: number | null): string {
  return count === null ? "none" : String(count);
}

/** @param windows an idle-window list @returns its text */
function windowsText(windows: readonly DreamIdleWindow[]): string {
  return windows.length === 0
    ? "none"
    : windows.map((window) => `${window.start}-${window.end}`).join(", ");
}

/** @param tiers a tier-switch reading @returns its text, in a stable order */
function tiersText(tiers: Readonly<Record<string, boolean>>): string {
  const names = Object.keys(tiers).sort();

  return names.length === 0
    ? "none reported"
    : names.map((tier) => `${tier}=${switchText(tiers[tier] === true)}`).join(", ");
}

/**
 * The two headings every receipt starts with.
 *
 * @param scope the agent and conversation the request was filed under
 * @returns the receipt's first line
 */
function headingOf(scope: string): string {
  return `dream settings for ${scope}`;
}

/**
 * One resolved record, one line per knob.
 *
 * Every value is printed from the reading unchanged: a number the engine
 * reported is printed as that number, and a cap it reported as absent is
 * printed as "none" rather than as a zero this word invented.
 *
 * @param settings the resolved snapshot the engine answered with
 * @param scope the agent and conversation the request was filed under
 * @returns the receipt's lines
 */
export function dreamConfigRecordLines(settings: DreamSettings, scope: string): readonly string[] {
  return [
    headingOf(scope),
    `  enabled: ${switchText(settings.enabled)}`,
    `  permission mode: ${settings.permissionMode}`,
    `  idle windows: ${windowsText(settings.idleWindows)}`,
    `  silence required: ${String(settings.silenceMinutes)} minutes`,
    `  pressure threshold: ${String(settings.pressureThreshold)} tokens`,
    `  budget factor: ${String(settings.budgetFactor)}`,
    `  tokens per run: ${String(settings.maxPerRun)}`,
    `  tokens per day: ${countText(settings.maxPerDay)}`,
    `  time limit: ${countText(settings.timeLimitMinutes)}`,
    `  tiers: ${tiersText(settings.tiers)}`,
    `  automatic trigger: ${switchText(settings.autoTrigger)}`,
    `  over-budget approvals: ${String(settings.overBudgetApprovals)}`,
  ];
}

/**
 * The receipt for one read.
 *
 * @param settings the resolved snapshot the engine answered with
 * @param scope the agent and conversation the request was filed under
 * @returns the text the input area draws
 */
export function dreamConfigReadReceipt(settings: DreamSettings, scope: string): string {
  return dreamConfigRecordLines(settings, scope).join("\n");
}

/* ------------------------------------------------------------------------- */
/* The read-back                                                             */
/* ------------------------------------------------------------------------- */

/** The value one settings reading holds for the keys a patch names. */
export interface DreamConfigHeldValue {
  /** The held value, in the patch's own shape. */
  readonly value: unknown;
  /** That value as a receipt prints it. */
  readonly text: string;
}

/** @param windows an idle-window list @returns it as a comparable key */
function windowsKey(windows: readonly DreamIdleWindow[]): string {
  return windows
    .map((window) => `${window.start}-${window.end}`)
    .sort()
    .join(",");
}

/**
 * Read what one resolved record holds for a patch's keys.
 *
 * The patch names one knob (or one tier switch), so the reading is that knob's
 * value only. The comparison treats an idle-window list as a set: the engine may
 * store the same windows in another order, and a reordered list is the same
 * windows rather than a value that did not take.
 *
 * @param patch the validated patch that was sent
 * @param settings the resolved snapshot read after the write
 * @returns the held value and its text
 */
export function dreamConfigHeldValue(
  patch: DreamSettingsPatch,
  settings: DreamSettings,
): DreamConfigHeldValue {
  if (patch.enabled !== undefined) {
    return { value: settings.enabled, text: switchText(settings.enabled) };
  }
  if (patch.autoTrigger !== undefined) {
    return { value: settings.autoTrigger, text: switchText(settings.autoTrigger) };
  }
  if (patch.permissionMode !== undefined) {
    return { value: settings.permissionMode, text: settings.permissionMode };
  }
  if (patch.idleWindows !== undefined) {
    return {
      value: settings.idleWindows,
      text: windowsText(settings.idleWindows),
    };
  }
  if (patch.silenceMinutes !== undefined) {
    return { value: settings.silenceMinutes, text: String(settings.silenceMinutes) };
  }
  if (patch.pressureThreshold !== undefined) {
    return { value: settings.pressureThreshold, text: String(settings.pressureThreshold) };
  }
  if (patch.budgetFactor !== undefined) {
    return { value: settings.budgetFactor, text: String(settings.budgetFactor) };
  }
  if (patch.maxPerRun !== undefined) {
    return { value: settings.maxPerRun, text: String(settings.maxPerRun) };
  }
  if (patch.maxPerDay !== undefined) {
    return { value: settings.maxPerDay, text: countText(settings.maxPerDay) };
  }
  if (patch.timeLimitMinutes !== undefined) {
    return { value: settings.timeLimitMinutes, text: countText(settings.timeLimitMinutes) };
  }
  if (patch.overBudgetApprovals !== undefined) {
    return { value: settings.overBudgetApprovals, text: String(settings.overBudgetApprovals) };
  }
  if (patch.tiers !== undefined) {
    const named = Object.keys(patch.tiers);
    const held: Record<string, boolean> = {};

    for (const tier of named)
      held[tier] = settings.tiers[tier as keyof typeof settings.tiers] === true;

    return { value: held, text: tiersText(held) };
  }

  return { value: null, text: "none" };
}

/**
 * Whether one reading holds what the patch asked for.
 *
 * @param patch the validated patch that was sent
 * @param settings the resolved snapshot read after the write
 * @returns whether the held value equals the written one
 */
export function dreamConfigReadBackAgrees(
  patch: DreamSettingsPatch,
  settings: DreamSettings,
): boolean {
  const held = dreamConfigHeldValue(patch, settings);

  if (patch.idleWindows !== undefined) {
    return (
      windowsKey((held.value as readonly DreamIdleWindow[]) ?? []) === windowsKey(patch.idleWindows)
    );
  }

  if (patch.tiers !== undefined) {
    const written = patch.tiers;

    return Object.keys(written).every(
      (tier) =>
        (held.value as Record<string, boolean>)[tier] === written[tier as keyof typeof written],
    );
  }

  return Object.is(held.value, writtenValueOf(patch));
}

/** @param patch a validated single-knob patch @returns the value it asked for */
function writtenValueOf(patch: DreamSettingsPatch): unknown {
  if (patch.enabled !== undefined) return patch.enabled;
  if (patch.autoTrigger !== undefined) return patch.autoTrigger;
  if (patch.permissionMode !== undefined) return patch.permissionMode;
  if (patch.silenceMinutes !== undefined) return patch.silenceMinutes;
  if (patch.pressureThreshold !== undefined) return patch.pressureThreshold;
  if (patch.budgetFactor !== undefined) return patch.budgetFactor;
  if (patch.maxPerRun !== undefined) return patch.maxPerRun;
  if (patch.maxPerDay !== undefined) return patch.maxPerDay;
  if (patch.timeLimitMinutes !== undefined) return patch.timeLimitMinutes;
  if (patch.overBudgetApprovals !== undefined) return patch.overBudgetApprovals;

  return undefined;
}

/* ------------------------------------------------------------------------- */
/* The write's receipt                                                       */
/* ------------------------------------------------------------------------- */

/** What the read after a write came to. */
export type DreamConfigReadBack =
  | { readonly ok: true; readonly settings: DreamSettings }
  | { readonly ok: false; readonly detail: string };

/** Everything one write's receipt states. */
export interface DreamConfigWriteReceiptInput {
  /** The knob the reader named. */
  readonly key: string;
  /** The value as the reader typed it. */
  readonly typedValue: string;
  /** The validated patch that was sent. */
  readonly patch: DreamSettingsPatch;
  /** The agent and conversation the write was filed under. */
  readonly scope: string;
  /** What the write's own answer reported, before the read. */
  readonly answered: DreamSettings;
  /** The read made after the write. */
  readonly readBack: DreamConfigReadBack;
}

/**
 * The receipt for one accepted write.
 *
 * The first line is what was asked for, the second is the value the read after
 * the write holds. A read that disagrees is stated as a disagreement rather than
 * as a save, and a read that never answered says so and prints the write's own
 * answer as unanswered rather than as the state of the record.
 *
 * @param input the write, its answer and its read-back
 * @returns the text the input area draws
 */
export function dreamConfigWriteReceipt(input: DreamConfigWriteReceiptInput): string {
  const lines = [
    `dream config for ${input.scope}: wrote ${input.key} = ${input.typedValue} into this agent's dream settings`,
  ];

  if (!input.readBack.ok) {
    lines.push(
      `written, not read back: the read after the write did not answer (${input.readBack.detail}). This is what the write's own answer reported, and a later read is what confirms it.`,
    );
    lines.push(...dreamConfigRecordLines(input.answered, input.scope).slice(1));

    return lines.join("\n");
  }

  const held = dreamConfigHeldValue(input.patch, input.readBack.settings);

  lines.push(
    dreamConfigReadBackAgrees(input.patch, input.readBack.settings)
      ? `${input.key}: the engine now holds ${held.text}`
      : `${input.key}: the engine now holds ${held.text}, which is not the ${input.typedValue} that was written`,
  );
  lines.push(...dreamConfigRecordLines(input.readBack.settings, input.scope).slice(1));

  return lines.join("\n");
}
