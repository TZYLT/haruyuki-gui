/**
 * The approval bar: the one place a waiting request can be answered.
 *
 * A run that is paused on approval is not a failure and not a notice. It is a
 * question with a fixed lifetime, and it has exactly three things a reader needs
 * before they can answer it: which action is being asked about, what that action
 * would do, and which answers exist. This component draws those three things and
 * nothing else.
 *
 * Five rules shape the implementation rather than the copy:
 *
 * - **The buttons are the engine's.** `suggestions` carries the answers the engine
 *   itself offered, in its own order and its own wording. They are rendered as
 *   given -- id, text, order -- because a page that composed its own allow/deny
 *   pair would be answering a question the engine did not ask: the engine decides
 *   which answers exist ("always allow this path", "allow once", "allow and
 *   remember"), and a pair invented here would silently answer a different one.
 *   An empty list is a fact, not a gap: the engine offered nothing, so there is no
 *   suggestion button at all rather than a disabled placeholder.
 * - **Refusing is not one of the offers.** The reader must always be able to say
 *   no, and that is a different act from picking one of the engine's offers: it
 *   answers "not this", not any of the options on the table. So it is a control of
 *   its own, in its own class, at the far end of the row, carrying no suggestion id
 *   -- the answer type below has no way to express "deny with an id", which is the
 *   point.
 * - **The action is visible.** A tool name plus the arguments it would run with is
 *   what makes an approval answerable rather than a guess. Long input is cut to a
 *   bounded preview, and the cut is *stated* with both counts underneath: a
 *   truncated view the reader cannot tell is truncated is a decision made on
 *   missing evidence, and CSS overflow does not state anything.
 * - **The request says which call it belongs to, or that it does not know.** The
 *   engine names the call (`toolCallId`), but the card for that call may have
 *   scrolled out of view or never arrived. Three cases are drawn as three
 *   sentences: it belongs to a call the page holds, it names a call the page does
 *   not hold, or it names none. Only the first is presented as a relationship; the
 *   other two say plainly that the relationship is unknown, because a bar standing
 *   next to an unrelated card while implying it belongs to it is worse than one
 *   that admits it does not know.
 * - **One request, one bar.** Everything rendered is keyed off `requestId`, and
 *   every answer carries it back. Two requests are two bars; a component instance
 *   never answers for another, and the answer cannot be applied to the wrong one
 *   even if two clicks land in the same tick.
 *
 * The bar does not own the request's lifetime. `state` is the engine's, and this
 * component draws a live bar only for `pending`: a `decided` or `expired` request
 * is history, and rendering it with live buttons would offer an answer the engine
 * is no longer waiting for. It also keeps no local "answered" flag -- the engine
 * acknowledges idempotently per request id, and a local flag would make the bar
 * look decided while the entity still said pending, which is the same lie in the
 * other direction.
 *
 * It imports an {@link ApprovalEntity} and two callbacks, and no engine
 * vocabulary: no wire names, no transport, no status codes. Whatever turns an
 * answer into a request lives above this module.
 */

import type { ApprovalEntity } from "@haruyuki/protocol";
import { useId, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureApprovalBarStyles } from "./approval-bar-styles.js";

/**
 * How much of the arguments a preview shows, in characters.
 *
 * One number, exported so a test can prove the boundary rather than restate it:
 * a preview limit duplicated in a test drifts from the component the first time
 * the component changes, and the test then proves nothing about the component.
 */
export const APPROVAL_INPUT_PREVIEW_LIMIT = 600;

/**
 * An answer to one approval request.
 *
 * A discriminated union rather than a nullable id: an id-shaped field would let a
 * caller pass `null` for "refuse" and a string for "accept", and nothing in the
 * type system would stop an engine suggestion id from being `"deny"`. The `kind`
 * keeps the two acts apart at every call site.
 *
 * `requestId` is carried on the answer rather than passed beside it so the
 * recipient cannot pair an answer with the wrong request -- the failure mode that
 * two bars answered in one tick would otherwise invite.
 */
export type ApprovalAnswer =
  /** One of the engine's own offers, named by the engine's id. */
  | { readonly kind: "suggestion"; readonly requestId: string; readonly suggestionId: string }
  /**
   * Approval for this one request, accepting none of the engine's standing offers.
   *
   * This is not a fallback for an empty list; it is the ordinary answer for a
   * request the engine offered no standing option for - and the engine accepts it
   * explicitly, as an allow with no suggestion ids. Without it, a request whose
   * offers are empty could only be refused, which would force a reader to reject
   * the very tool call they meant to permit.
   */
  | { readonly kind: "allow"; readonly requestId: string }
  /** The reader refused: not one of the offers, so it carries no suggestion id. */
  | { readonly kind: "deny"; readonly requestId: string };

/** Props of {@link ApprovalBar}. */
export interface ApprovalBarProps {
  /** The request to draw. Only a `pending` one draws a bar. */
  readonly approval: ApprovalEntity;
  /**
   * Called with the answer the reader chose.
   *
   * Called exactly once per click and never with a value this bar made up: a
   * suggestion answer carries the engine's own id from `approval.suggestions`.
   */
  readonly onAnswer: (answer: ApprovalAnswer) => void;
  /**
   * Whether the page is currently drawing a card for this tool call.
   *
   * Required rather than optional on purpose. An optional one would let a host
   * that forgot to pass it render every request as "belongs to the call above",
   * which is the exact claim that must never be invented; making the host answer
   * the question keeps the third sentence honest. It is only consulted for a
   * non-null `toolCallId`.
   */
  readonly isToolCallVisible: (toolCallId: string) => boolean;
}

/**
 * Read the arguments back as text for display.
 *
 * Shape-agnostic for the same reason the tool card's payload reader is: the
 * arguments are the engine's data, and naming their keys here would be a second
 * copy of a vocabulary this layer does not own. `JSON.stringify` is used because
 * that is how the values were written, and a pretty-printed record is what a
 * reader can check against the action they are approving.
 *
 * A value that cannot be serialised (a cycle, a bigint) must not take the page
 * down with it: an approval the reader cannot read is bad, but an approval bar
 * that throws while rendering is worse, because then the request cannot be
 * answered at all. The fallback is the best-effort rendering of the top level.
 *
 * @param input the request's arguments
 * @returns the text to show, or an empty string when there is nothing to show
 */
export function approvalInputText(input: Readonly<Record<string, unknown>>): string {
  try {
    const text = JSON.stringify(input, null, 2);

    return typeof text === "string" ? text : "";
  } catch {
    // The keys are known even when the values are not serialisable, and their
    // names are what the reader needs in order to recognise the action.
    return Object.keys(input).join("\n");
  }
}

/**
 * Cut a preview to a bounded length.
 *
 * @param text the full text
 * @param limit maximum number of characters to keep
 * @returns the preview and whether anything was dropped
 */
export function previewOf(
  text: string,
  limit: number = APPROVAL_INPUT_PREVIEW_LIMIT,
): { readonly text: string; readonly truncated: boolean } {
  // A limit of zero or less would render an empty preview and claim the input was
  // cut, which is true but useless; treating it as "no preview" is the behaviour a
  // caller passing that value is asking for.
  if (limit <= 0) return { text: "", truncated: text.length > 0 };

  if (text.length <= limit) return { text, truncated: false };

  return { text: text.slice(0, limit), truncated: true };
}

/**
 * The sentence that says how this request relates to a call card on screen.
 *
 * @param approval the request
 * @param visible whether the page drew a card for the named call
 * @param t the translator
 * @returns the sentence to show
 */
function contextSentence(
  approval: ApprovalEntity,
  visible: boolean,
  t: ReturnType<typeof useT>,
): string {
  if (approval.toolCallId === null || approval.toolCallId.trim().length === 0) {
    return t("component.message.approvalContextUnnamed");
  }

  if (visible) return t("component.message.approvalContextVisible");

  return t("component.message.approvalContextMissing", { toolCallId: approval.toolCallId });
}

/**
 * Render one approval request.
 *
 * @param props the request, the answer callback and the card lookup
 * @returns the bar, or `null` when the request is not waiting for an answer
 */
export function ApprovalBar({
  approval,
  onAnswer,
  isToolCallVisible,
}: ApprovalBarProps): ReactElement | null {
  // The hooks run before the state check, not after it: a component that called
  // them conditionally would break the hook order the moment a request changed
  // from pending to decided, and React reports that as a crash rather than as a
  // stale bar. The state check below is therefore a plain early return *after*
  // every hook, which is the only shape that is safe across that transition.
  const t = useT();
  const titleId = useId();

  // Only a request still awaiting an answer is a bar. A decided or expired one is
  // history: the engine is no longer listening, so a live control would offer an
  // answer that goes nowhere. Returning nothing -- rather than a disabled copy --
  // also keeps a stale request from looking like an outstanding one.
  if (approval.state !== "pending") return null;

  ensureApprovalBarStyles();

  const toolName =
    approval.toolName.trim().length > 0 ? approval.toolName : t("component.message.toolUnnamed");
  const inputText = approvalInputText(approval.input);
  const preview = previewOf(inputText);
  const blockedPath =
    approval.blockedPath !== null && approval.blockedPath.trim().length > 0
      ? approval.blockedPath
      : null;
  const visible =
    approval.toolCallId !== null && approval.toolCallId.trim().length > 0
      ? isToolCallVisible(approval.toolCallId)
      : false;

  return (
    <div
      className="hz-approval-bar"
      data-testid="approval-bar"
      data-request-id={approval.requestId}
      data-state={approval.state}
      role="group"
      aria-labelledby={titleId}
    >
      <p className="hz-approval-bar__title" id={titleId}>
        {t("component.message.toolAwaitingApproval")}
      </p>
      <p className="hz-approval-bar__tool" data-testid="approval-bar-tool">
        {toolName}
      </p>
      {preview.text.length > 0 ? (
        <>
          <p className="hz-approval-bar__label">{t("component.message.toolArguments")}</p>
          <pre
            className="hz-approval-bar__input"
            data-testid="approval-bar-input"
            data-truncated={preview.truncated ? "true" : "false"}
          >
            <code>{preview.text}</code>
          </pre>
          {/* The cut is stated, with both counts: the reader is deciding whether to
              let this run, and a preview they believe is whole is a decision made
              on evidence that is not there. */}
          {preview.truncated ? (
            <p className="hz-approval-bar__note" data-testid="approval-bar-input-note">
              {t("component.message.approvalInputTruncated", {
                shown: preview.text.length,
                total: inputText.length,
              })}
            </p>
          ) : null}
        </>
      ) : null}
      {/* The engine's own reason for asking. Absent when it said nothing: an empty
          row would claim it said something and then fail to show it. */}
      {blockedPath === null ? null : (
        <p className="hz-approval-bar__blocked" data-testid="approval-bar-blocked-path">
          {t("component.message.approvalBlockedPath", { path: blockedPath })}
        </p>
      )}
      <p className="hz-approval-bar__context" data-testid="approval-bar-context">
        {contextSentence(approval, visible, t)}
      </p>
      <div className="hz-approval-bar__actions">
        {/* The engine's offers, in the engine's order, with the engine's words. No
            button is invented here and none is added when the list is empty. */}
        {approval.suggestions.length > 0 ? (
          <div className="hz-approval-bar__offers" data-testid="approval-bar-suggestions">
            {approval.suggestions.map((suggestion) => (
              <button
                key={suggestion.id}
                type="button"
                className="hz-approval-bar__suggestion"
                data-suggestion-id={suggestion.id}
                onClick={() =>
                  onAnswer({
                    kind: "suggestion",
                    requestId: approval.requestId,
                    suggestionId: suggestion.id,
                  })
                }
              >
                {suggestion.text}
              </button>
            ))}
          </div>
        ) : (
          <>
            <p className="hz-approval-bar__note">{t("component.message.approvalNoSuggestions")}</p>
            {/* The engine has a standing offer this bar can carry: allow this one
                request and accept nothing further. It is drawn here rather than
                among the offers because it is not one of them. */}
            <button
              type="button"
              className="hz-approval-bar__allow-once"
              data-testid="approval-bar-allow-once"
              onClick={() => onAnswer({ kind: "allow", requestId: approval.requestId })}
            >
              {t("component.message.approvalAllowOnce")}
            </button>
          </>
        )}
        {/* Refusing, always available and never one of the offers. */}
        <button
          type="button"
          className="hz-approval-bar__deny"
          data-testid="approval-bar-deny"
          onClick={() => onAnswer({ kind: "deny", requestId: approval.requestId })}
        >
          {t("component.message.approvalDeny")}
        </button>
      </div>
    </div>
  );
}
