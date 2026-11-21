/**
 * The placeholder for content this version does not understand.
 *
 * This is the failure this family exists to prevent. A newer engine can send a
 * part or message type this renderer has never heard of; if the page silently
 * dropped it, the conversation would look complete while a piece of it was
 * missing, and nobody would be able to tell which. So the block is labelled with
 * the original type and the original payload is shown as JSON. It is ugly on
 * purpose: it is a report that a newer type arrived, not a designed card.
 *
 * The payload may be anything the parser preserved. A value that cannot be
 * serialised falls back to a string instead of throwing; losing the page over a
 * payload this module already does not understand would be the worse failure.
 */

import type { UnknownBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link UnknownBlockView}. */
export interface UnknownBlockViewProps {
  /** The unknown block to draw. */
  readonly block: UnknownBlock;
}

/**
 * Render a payload as readable text.
 *
 * @param raw the preserved payload
 * @returns JSON when it serialises, a string form otherwise
 */
function payloadText(raw: unknown): string {
  if (typeof raw === "string") {
    return raw;
  }

  if (raw === undefined) {
    return "";
  }

  try {
    const json = JSON.stringify(raw, null, 2);

    return json ?? String(raw);
  } catch {
    // A cycle is the one shape JSON.stringify refuses. The block reached this
    // layer through a JSON sanitiser, so this is defensive rather than expected.
    return String(raw);
  }
}

/**
 * Render one unknown block.
 *
 * @param props block props
 * @returns the labelled placeholder
 */
export function UnknownBlockView({ block }: UnknownBlockViewProps): ReactElement {
  ensureMessageStyles();

  const t = useT();
  const rawType =
    typeof block.rawType === "string" && block.rawType.length > 0
      ? block.rawType
      : t("component.message.unknownType");
  const payload = payloadText(block.raw);

  return (
    <div className="hz-message-unknown" data-testid="message-block-unknown">
      <p className="hz-message-unknown__label">
        {t("component.message.unknownLabel", { type: rawType })}
      </p>
      {payload.length > 0 ? (
        <pre className="hz-message-unknown__payload">
          <code>{payload}</code>
        </pre>
      ) : null}
    </div>
  );
}
