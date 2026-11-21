/**
 * Reading and writing the message families a panel sends and answers.
 *
 * A panel sends three kinds of its own: an announcement after every `boot`, an
 * action from a button on a failure page, and the display preference a page's
 * control chose. None names another, and a reader for one has no business
 * guessing at another, so each gets its own reader here rather than a single
 * dispatch that has to agree with itself about what an unreadable message meant.
 *
 * The display preference also has a writer, because the three keys it lives in
 * belong to this vocabulary: a reader here and a key name somewhere else would
 * be two spellings of one file, and the desktop shell already owns the other
 * file with the same names.
 *
 * Carved out of the controller when that file reached its line budget. The
 * readers are total: any value at all is either the shape they know or `null`.
 */

import {
  FONT_SCALES,
  THEME_COMBINATIONS,
  type DisplayPrefs,
  type FontScale,
  type ThemeAttrs,
} from "@haruyuki/ui";

import type { PanelPrefsStore } from "./prefs.js";

/** The announcement a panel makes, in the two versions the core compares. */
export type BridgeAnnouncement = {
  readonly appVersion: string;
  readonly bridgeVersion: string;
};

/**
 * The three keys a display choice is stored under.
 *
 * The same open namespace the desktop shell's file uses, so a preference written
 * by one shell can be read by the other if the two ever share a profile. Not a
 * nested object: each axis is one key, which is what lets a file written by a
 * build that knows only some of them stay readable.
 */
export const DISPLAY_PREF_KEYS = {
  fontScale: "ui.fontScale",
  themeMode: "ui.theme.mode",
  themeContrast: "ui.theme.contrast",
} as const;

/**
 * The message this host posts to a panel when it knows the stored preference.
 *
 * Both axes are optional because the host publishes what the file holds. Filling
 * an absent axis with a default here would be this file deciding a theme the
 * user never chose, and it would override the editor's own theme in a panel that
 * has never been configured.
 */
export interface DisplayPrefsPublished {
  readonly kind: "display.prefs";
  /** The stored combination, when both of its keys are stored and usable. */
  readonly theme?: ThemeAttrs;
  /** The stored density, when it is one of the three steps. */
  readonly fontScale?: FontScale;
}

/** One diagnostic sink, as the readers below take it. */
export type PanelMessageLog = (code: string, detail?: Record<string, unknown>) => void;

/**
 * Read the panel's announcement out of one message.
 *
 * Both versions are required and non-empty. An announcement that carries
 * neither has nothing to compare, and reading it as "the versions match" is the
 * one answer that must never be inferred from silence.
 *
 * @param raw one message from the panel
 * @returns the two versions, or `null` when the message is not an announcement
 */
export function bridgeAnnouncementOf(raw: unknown): BridgeAnnouncement | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "ready") return null;

  const appVersion = record["appVersion"];
  const bridgeVersion = record["bridgeVersion"];

  if (typeof appVersion !== "string" || appVersion === "") return null;
  if (typeof bridgeVersion !== "string" || bridgeVersion === "") return null;

  return { appVersion, bridgeVersion };
}

/**
 * Read the action one message names.
 *
 * @param raw one message from the panel
 * @returns the action it names, or `null` when it names none
 */
export function actionOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "action") return null;

  const action = record["action"];

  return typeof action === "string" && action.length > 0 ? action : null;
}

/**
 * Read one theme combination out of two axis values.
 *
 * The comparison is against the token layer's own grid rather than against the
 * two unions separately: a mode string this build cannot paint and a contrast it
 * can do not add up to a combination, and accepting them one at a time is how a
 * half-valid pair reaches the renderer.
 *
 * @param mode one untrusted mode value
 * @param contrast one untrusted contrast value
 * @returns the combination, or `null` when the token layer has no such pair
 */
function combinationOf(mode: unknown, contrast: unknown): ThemeAttrs | null {
  for (const combination of THEME_COMBINATIONS) {
    if (combination.mode === mode && combination.contrast === contrast) return combination;
  }

  return null;
}

/**
 * @param value one untrusted density
 * @returns the step, or `null` when it is not one of the three the panel paints
 */
function scaleOf(value: unknown): FontScale | null {
  for (const scale of FONT_SCALES) {
    if (scale === value) return scale;
  }

  return null;
}

/**
 * Read the pair a panel's store holds, as the message that publishes it.
 *
 * A field is absent rather than defaulted when nothing usable is stored: the
 * defaults belong to the token layer that decides what a medium density and a
 * light theme are, and a second copy here would be a default that drifts from
 * it. The reader is given as a function so this file stays independent of how
 * the store is built.
 *
 * @param read the store's `get`, for one key
 * @returns the message to post
 */
export function storedDisplayPrefs(read: (key: string) => unknown): DisplayPrefsPublished {
  const theme = combinationOf(
    read(DISPLAY_PREF_KEYS.themeMode),
    read(DISPLAY_PREF_KEYS.themeContrast),
  );
  const fontScale = scaleOf(read(DISPLAY_PREF_KEYS.fontScale));

  return {
    kind: "display.prefs",
    ...(theme === null ? {} : { theme }),
    ...(fontScale === null ? {} : { fontScale }),
  };
}

/**
 * The outcome of reading one message as a display-preference change.
 *
 * `null` means "not this family" and is the answer for every other message a
 * panel sends. A named value this build cannot paint is `refused` rather than
 * `null`, because the difference is the difference between a message that was
 * not addressed to this handler and one that was and is wrong.
 */
export type DisplayPrefsChangeReading =
  { readonly kind: "change"; readonly prefs: DisplayPrefs } | { readonly kind: "refused" } | null;

/**
 * Read one message as the pair a page's display controls produced.
 *
 * @param raw one message from the panel
 * @returns the validated pair, a refusal, or `null` when it is another family
 */
export function displayPrefsChangeOf(raw: unknown): DisplayPrefsChangeReading {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "display.prefs.set") return null;

  const theme = record["theme"];
  const wire =
    typeof theme === "object" && theme !== null ? (theme as Record<string, unknown>) : null;
  const combination = wire === null ? null : combinationOf(wire["mode"], wire["contrast"]);
  const fontScale = scaleOf(record["fontScale"]);

  if (combination === null || fontScale === null) return { kind: "refused" };

  return { kind: "change", prefs: { theme: combination, fontScale } };
}

/**
 * Store the pair one message changed, so the next document starts from it.
 *
 * All three keys are written together. The message carries the pair the user was
 * looking at, and a write that named only the axis that moved would leave a file
 * holding one axis from one moment and another from the next -- the one state no
 * panel ever showed.
 *
 * @param store the panel's preference store; a second one over the same file is
 *   the thing this must never be given
 * @param prefs the validated pair
 */
export function storeDisplayPrefs(store: Pick<PanelPrefsStore, "set">, prefs: DisplayPrefs): void {
  store.set(DISPLAY_PREF_KEYS.themeMode, prefs.theme.mode);
  store.set(DISPLAY_PREF_KEYS.themeContrast, prefs.theme.contrast);
  store.set(DISPLAY_PREF_KEYS.fontScale, prefs.fontScale);
}

/**
 * Apply one panel message as a display-preference change.
 *
 * Total, like the readers: a message from another family changes nothing, and a
 * value the token layer cannot paint is logged rather than stored. Writing it
 * would be worse than dropping it -- the next panel would boot into an
 * appearance no build assembled, and the evidence would be one line in a log
 * that was never written.
 *
 * @param raw one message from the panel
 * @param store the panel's preference store
 * @param log the diagnostic sink
 */
export function applyDisplayPrefsChange(
  raw: unknown,
  store: Pick<PanelPrefsStore, "set">,
  log: PanelMessageLog,
): void {
  const reading = displayPrefsChangeOf(raw);

  if (reading === null) return;

  if (reading.kind === "refused") {
    log("PANEL_DISPLAY_PREFS_REFUSED");

    return;
  }

  storeDisplayPrefs(store, reading.prefs);
}
