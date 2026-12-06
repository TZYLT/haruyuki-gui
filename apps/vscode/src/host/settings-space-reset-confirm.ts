/**
 * The editor's consent question before stored vector spaces are deleted.
 *
 * ## Why the host owns this and the page does not
 *
 * Deleting stored spaces is irreversible from the page: the spaces have to be
 * rebuilt from the recorded messages, and nothing in this page can do that. The
 * page asks its host before it confirms, and this module is the host side of that
 * ask: one native modal, a boolean answer, and nothing deleted by the modal.
 *
 * ## What the question names
 *
 * The matched spaces travel from the page exactly as they were drawn, so the
 * question lists the same ids the table showed. It never re-derives them from the
 * target: the reader is deciding about the set in front of them.
 *
 * ## What a refusal is
 *
 * Declining, dismissing the modal, a loader that cannot find the editor module
 * and a question that throws are all the same answer: no consent. Only the
 * affirmative label approves a call, and the request it describes carries ids and
 * no path.
 */

import {
  SPACE_RESET_CONFIRM_SETTINGS_ACTION,
  isSpaceResetConfirmationAction,
  type SettingsActionName,
} from "../shared/settings-panel.js";

/** The editor module's name, kept in one constant so a test never resolves it. */
const VSCODE_MODULE = "vscode";

/** The affirmative label of the confirmation; the only answer that deletes. */
const RESET_LABEL = "Delete the spaces";

/** Longest space id a confirmation request may name. */
const MAX_ID = 256;

/** Most spaces one confirmation may list; the contract's own boundary. */
const MAX_MATCHED = 100;

/** The reset targets the host knows. */
const TARGETS: ReadonlySet<string> = new Set(["current", "model", "all"]);

/** One matched space the page drew. */
export interface SpaceResetFact {
  readonly spaceId: string;
  readonly model: string | null;
}

/** One reset the host is asked to confirm. */
export interface SpaceResetConfirmation {
  readonly target: "current" | "model" | "all";
  readonly model: string | null;
  readonly matched: readonly SpaceResetFact[];
}

/** One answer to the consent question: a modal, or a test seam. */
export type SpaceResetConfirmer = (request: SpaceResetConfirmation) => Promise<boolean>;

/** What the link does with one consent request. */
export type SpaceResetConfirmationAnswer =
  | { readonly kind: "unowned" }
  | { readonly kind: "malformed" }
  | { readonly kind: "answered"; readonly approved: boolean };

/** A plain record, or `null`. */
function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** One bounded non-empty id, or `null`. */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= MAX_ID
    ? value.trim()
    : null;
}

/** Read one matched fact, or `null` when it is not one this host can ask about. */
function factOf(value: unknown): SpaceResetFact | null {
  const record = objectOf(value);

  if (record === null) return null;

  const spaceId = idOf(record["spaceId"]);

  if (spaceId === null) return null;

  const model = record["model"];

  if (model !== null && model !== undefined && typeof model !== "string") return null;

  return { spaceId, model: typeof model === "string" ? model : null };
}

/**
 * Read one confirmation request out of the page's parameters.
 *
 * @param params the unread action parameters
 * @returns the request, or `null` when it is not one this host can ask about
 */
export function readSpaceResetConfirmation(params: unknown): SpaceResetConfirmation | null {
  const record = objectOf(params);

  if (record === null) return null;

  const target = record["target"];

  if (typeof target !== "string" || !TARGETS.has(target)) return null;

  const model = record["model"];

  if (target === "model") {
    const typed = idOf(model);

    if (typed === null) return null;
  } else if (model !== null && model !== undefined) {
    return null;
  }

  const raw = record["matched"];

  if (!Array.isArray(raw) || raw.length > MAX_MATCHED) return null;

  const matched: SpaceResetFact[] = [];

  for (const entry of raw) {
    const fact = factOf(entry);

    if (fact === null) return null;

    matched.push(fact);
  }

  return {
    target: target as SpaceResetConfirmation["target"],
    model: typeof model === "string" ? idOf(model) : null,
    matched,
  };
}

/**
 * The sentence under the confirmation's question.
 *
 * @param request what the page confirmed
 * @returns one sentence naming the set and what an approval does
 */
export function spaceResetConfirmationDetail(request: SpaceResetConfirmation): string {
  const listed = request.matched.map((fact) => fact.spaceId);
  const target =
    request.target === "current"
      ? "the space the current settings address"
      : request.target === "model"
        ? `every space that recorded ${request.model ?? "an unnamed model"}`
        : "every space stored for this agent";

  return [
    `Target: ${target}.`,
    listed.length === 0
      ? "The engine matched no stored space, so this call deletes nothing."
      : `The engine matched: ${listed.join(", ")}.`,
    "The spaces are deleted from disk and rebuilt from the recorded messages; this cannot be undone here.",
    "The engine refuses the whole call if that set changed since the preview.",
  ].join(" ");
}

/**
 * The default confirmation, over the editor's own modal.
 *
 * The import is lazy so the settings link stays importable by tests with no
 * `vscode` module. A loader failure is a refusal, never an assumption of consent.
 *
 * @param request what the page confirmed
 * @returns whether the reader approved the deletion
 */
export async function nativeSpaceResetConfirmation(
  request: SpaceResetConfirmation,
): Promise<boolean> {
  try {
    const loaded = (await import(/* @vite-ignore */ VSCODE_MODULE)) as typeof import("vscode") & {
      readonly default?: typeof import("vscode");
    };
    const vscode = loaded.default ?? loaded;

    const answer = await vscode.window.showWarningMessage(
      "Delete the stored vector spaces?",
      { modal: true, detail: spaceResetConfirmationDetail(request) },
      RESET_LABEL,
    );

    return answer === RESET_LABEL;
  } catch {
    return false;
  }
}

/**
 * Answer one page action when it is the reset consent question.
 *
 * @param action the closed wire name
 * @param params the action's unread parameters
 * @param confirm the injected confirmer, or `undefined` for the editor's modal
 * @returns whether this module owned the action, and the answer when it did
 */
export async function answerSpaceResetConfirmation(
  action: SettingsActionName,
  params: unknown,
  confirm: SpaceResetConfirmer | undefined,
): Promise<SpaceResetConfirmationAnswer> {
  if (action !== SPACE_RESET_CONFIRM_SETTINGS_ACTION) return { kind: "unowned" };

  const request = readSpaceResetConfirmation(params);

  if (request === null) return { kind: "malformed" };

  let approved = false;

  try {
    approved = await (confirm ?? nativeSpaceResetConfirmation)(request);
  } catch {
    // A consent prompt that throws is not consent.
    approved = false;
  }

  return { kind: "answered", approved };
}

/**
 * Answer one page action when it is the reset consent question, through the
 * host's own reply channels.
 *
 * Returns `null` without awaiting anything for every other action: the settings
 * link answers some actions synchronously, and a stray microtask before them
 * would reorder what the page sees.
 *
 * @param action the closed wire name
 * @param params the action's unread parameters
 * @param confirm the injected confirmer, or `undefined` for the editor's modal
 * @param reply posts the host's answer
 * @param fail reports the one refusal this question can produce
 * @returns the answer's promise when this module owns the action, else `null`
 */
export function spaceResetConsentOf(
  action: SettingsActionName,
  params: unknown,
  confirm: SpaceResetConfirmer | undefined,
  reply: (value: unknown) => void,
  fail: (sentence: string) => void,
): Promise<boolean> | null {
  if (!isSpaceResetConfirmationAction(action)) return null;

  return (async (): Promise<boolean> => {
    const answer = await answerSpaceResetConfirmation(action, params, confirm);

    if (answer.kind === "malformed") {
      fail("That reset could not be read.");

      return true;
    }

    if (answer.kind === "answered") reply({ approved: answer.approved });

    return true;
  })().catch(() => {
    fail("That reset could not be read.");

    return true;
  });
}
