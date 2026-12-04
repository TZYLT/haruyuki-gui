/**
 * One field inside the settings page, addressable by a command.
 *
 * ## Why a field needs an anchor at all
 *
 * A command that means "put the reader on the working-directory input" needs
 * something stable to address. A settings route is too coarse: the route draws a
 * whole section, and landing a reader at the top of it leaves them to find the
 * field. This component wraps one field's existing markup with an id and a
 * focusable container, so the caller can move focus and scroll to that exact
 * row without knowing what the row renders or how it is laid out.
 *
 * ## Why it wraps instead of reimplementing
 *
 * The working-directory row already exists and already draws its confirmed
 * reading. Duplicating the control here would create a second input that could
 * disagree with the first, and a command that focused the copy would leave the
 * real control without the cursor. The anchor therefore contributes an id, a
 * scroll margin and a focus ring, and nothing else: the wrapped row keeps its own
 * value, its own read and its own write. The wrapper is `display: contents` so a
 * host can wrap a row without changing the page's layout.
 *
 * ## Why the anchor is focusable
 *
 * A region that can be scrolled to but not focused gives a keyboard reader no
 * landing point. The wrapper is a `tabIndex={-1}` container, so a programmatic
 * command can move the cursor into the row while the tab order stays exactly as
 * the wrapped row defines it.
 *
 * ## Why the anchor set is closed
 *
 * The names are part of a command's contract: a command emits one of them, and a
 * host resolves it. A free string would make a typo a silent no-op, so the set is
 * a union and {@link isSettingsFieldAnchor} is the guard a host uses on a value
 * that arrived from outside the type system.
 */

import { type ReactElement, type ReactNode } from "react";

import { ensureSettingsGapStyles } from "./settings-gap-styles.js";

/** Every field this module can put a reader on. */
export const SETTINGS_FIELD_ANCHOR_NAMES = ["cwd", "toolset", "secrets", "experiments"] as const;

/** One addressable field. */
export type SettingsFieldAnchorName = (typeof SETTINGS_FIELD_ANCHOR_NAMES)[number];

/**
 * Whether a value is one of the anchors this module defines.
 *
 * @param value a value that may have arrived from outside the type system
 * @returns whether it names one anchor
 */
export function isSettingsFieldAnchor(value: unknown): value is SettingsFieldAnchorName {
  return (
    typeof value === "string" && (SETTINGS_FIELD_ANCHOR_NAMES as readonly string[]).includes(value)
  );
}

/**
 * The DOM id one anchor uses.
 *
 * One function owns the pattern so the component and a caller that links to the
 * field cannot disagree about the id.
 *
 * @param anchor the field
 * @returns the element id
 */
export function settingsFieldAnchorId(anchor: SettingsFieldAnchorName): string {
  return `hz-settings-field-${anchor}`;
}

/** Props of {@link SettingsFieldAnchor}. */
export interface SettingsFieldAnchorProps {
  /** The field this wrapper makes addressable. */
  readonly anchor: SettingsFieldAnchorName;
  /**
   * An accessible name for the wrapped group, when the caller wants one.
   *
   * Omitted, the wrapper is a plain focus container and adds no second label to
   * a row that already has one.
   */
  readonly label?: string;
  /** The field's existing markup, unchanged. */
  readonly children: ReactNode;
  /** Test hook. */
  readonly "data-testid"?: string;
}

/**
 * Wrap one field so a command can address it.
 *
 * @param props the anchor name, an optional label and the field's markup
 * @returns the wrapper element
 */
export function SettingsFieldAnchor({
  anchor,
  label,
  children,
  "data-testid": testId,
}: SettingsFieldAnchorProps): ReactElement {
  ensureSettingsGapStyles();

  const grouped = label !== undefined;

  return (
    <div
      id={settingsFieldAnchorId(anchor)}
      className="hz-gap-anchor hz-gap-anchor__target"
      data-settings-field={anchor}
      tabIndex={-1}
      role={grouped ? "group" : undefined}
      aria-label={label}
      data-testid={testId ?? `settings-field-${anchor}`}
    >
      {children}
    </div>
  );
}

/**
 * Put focus on one anchored field, scrolling it into view.
 *
 * The search is by attribute rather than by id so a host that renders the anchor
 * inside a shadow root, or more than one settings pane, can scope it with `root`.
 *
 * @param anchor the field to focus
 * @param root the tree to search; defaults to the document
 * @returns whether a matching field was found and focused
 */
export function focusSettingsField(
  anchor: SettingsFieldAnchorName,
  root?: ParentNode | null,
): boolean {
  const scope = root ?? (typeof document === "undefined" ? null : document);

  if (scope === null) return false;

  const element = scope.querySelector<HTMLElement>(`[data-settings-field="${anchor}"]`);

  if (element === null) return false;

  element.focus({ preventScroll: true });

  if (typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ block: "center" });
  }

  return true;
}
