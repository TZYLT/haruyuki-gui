/**
 * A tool call.
 *
 * Collapsed, a call is one line: the tool's name and the first line of its
 * arguments, ellipsised when the column is narrow. That one-line height is the
 * reason the family exists -- a conversation with twenty tool calls is still
 * readable when the calls are a scannable list rather than twenty open payloads.
 *
 * Expanding shows the raw assembled argument string, not a parsed or pretty
 * version of it: the block contract says the string is not promised to be valid
 * JSON, so parsing it here would turn a detail into a failure mode. The summary
 * is derived from the same raw string for the same reason.
 *
 * The disclosure is a real button with `aria-expanded`, not a `<details>`
 * element, so the collapsed state is one React value a test can assert and a
 * screen reader hears the control's state.
 */

import type { ToolCallBlock } from "@haruyuki/protocol";
import { useState, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link ToolCallBlockView}. */
export interface ToolCallBlockViewProps {
  /** The tool call to draw. */
  readonly block: ToolCallBlock;
}

/**
 * The first line of the raw arguments, with runs of whitespace collapsed.
 *
 * An empty line is skipped rather than summarised as an empty string: pretty
 * printed arguments usually start after a line break, and a summary that reads
 * "" is indistinguishable from no summary at all.
 *
 * @param argumentsText raw assembled argument string
 * @returns a one-line summary, or an empty string when there is no argument text
 */
function summariseArguments(argumentsText: string): string {
  for (const line of argumentsText.split(/\r?\n/)) {
    const collapsed = line.replace(/\s+/g, " ").trim();

    if (collapsed.length > 0) {
      return collapsed;
    }
  }

  return "";
}

/**
 * Render one tool call.
 *
 * @param props block props
 * @returns the tool-call element
 */
export function ToolCallBlockView({ block }: ToolCallBlockViewProps): ReactElement {
  ensureMessageStyles();

  const t = useT();
  const [expanded, setExpanded] = useState(false);

  const name =
    typeof block.name === "string" && block.name.length > 0
      ? block.name
      : t("component.message.toolUnnamed");
  const argumentsText = typeof block.argumentsText === "string" ? block.argumentsText : "";
  const summary = summariseArguments(argumentsText);
  const status = typeof block.status === "string" ? block.status : undefined;

  return (
    <div className="hz-message-tool" data-status={status} data-testid="message-block-tool_call">
      <button
        type="button"
        className="hz-message-tool__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="hz-message-tool__name">{name}</span>
        <span className="hz-message-tool__summary">
          {summary.length > 0 ? summary : t("component.message.toolNoArguments")}
        </span>
      </button>
      {expanded ? (
        <div className="hz-message-tool__body">
          <p className="hz-message-tool__label">{t("component.message.toolArguments")}</p>
          {argumentsText.length > 0 ? (
            <pre className="hz-message-tool__args">
              <code>{argumentsText}</code>
            </pre>
          ) : (
            <p className="hz-message-tool__args">{t("component.message.toolNoArguments")}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
