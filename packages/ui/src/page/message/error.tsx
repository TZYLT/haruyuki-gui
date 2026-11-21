/**
 * An error block.
 *
 * The engine's own text is what gets displayed. This renderer does not translate
 * a failure into a friendly sentence and does not drop the class or the detail:
 * the original wording is the only version that can be matched against a log, a
 * user report or the engine's documentation, and a rewritten message would be a
 * second, less accurate source of truth.
 *
 * The only text this module owns is the label that says the block is an error.
 */

import type { ErrorBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link ErrorBlockView}. */
export interface ErrorBlockViewProps {
  /** The error block to draw. */
  readonly block: ErrorBlock;
}

/**
 * Render one error block.
 *
 * @param props block props
 * @returns the error element
 */
export function ErrorBlockView({ block }: ErrorBlockViewProps): ReactElement {
  ensureMessageStyles();

  const t = useT();
  const message = typeof block.message === "string" ? block.message : "";
  const errorType =
    typeof block.errorType === "string" && block.errorType.length > 0 ? block.errorType : null;
  const detail = typeof block.detail === "string" && block.detail.length > 0 ? block.detail : null;

  return (
    <div className="hz-message-error" data-testid="message-block-error">
      <p className="hz-message-error__label">{t("component.message.errorLabel")}</p>
      {/* The original text, verbatim. An empty message is left empty rather than
          filled with a sentence this renderer invented. */}
      {message.length > 0 ? <p className="hz-message-error__text">{message}</p> : null}
      {errorType === null ? null : (
        <p className="hz-message-error__type">
          {t("component.message.errorType", { type: errorType })}
        </p>
      )}
      {detail === null ? null : (
        <>
          <p className="hz-message-error__type">{t("component.message.errorDetail")}</p>
          <pre className="hz-message-error__detail">
            <code>{detail}</code>
          </pre>
        </>
      )}
    </div>
  );
}
