/**
 * Whether the panel a document lives in is on screen, and whether it is in front.
 *
 * Both flags are properties of the editor's tab, and the document cannot see
 * them: inside a webview `document.visibilityState` stays `"visible"` even while
 * the tab is hidden. The host therefore pushes them, and this module is the one
 * place that says what that push looks like.
 *
 * It lives on its own rather than beside the page that reads it because two
 * readers need it: the routing seam in `transport.ts`, which must recognise the
 * message *before* the frame bridge sees it, and the page host, which stores the
 * pair. Keeping one definition is what stops the two from disagreeing about the
 * spelling — and a spelling the router does not know is counted as a malformed
 * frame, which would make every visibility change look like a defect in a
 * diagnostic counter nobody reads until something else breaks.
 */

/** The two flags, as the host reports them. */
export interface PanelVisibility {
  /** This panel is the front one in its editor group. */
  readonly active: boolean;
  /** This panel is on screen: its tab is neither hidden nor in a background group. */
  readonly visible: boolean;
}

/** The message kind the host posts these two flags under. */
export const PANEL_VISIBILITY_KIND = "page.visibility";

/**
 * Read one pushed visibility message.
 *
 * Structural, and strict on purpose: a message missing a flag is unreadable
 * rather than `false`, because guessing a value would leave the page drawing a
 * state the host never reported. The writer is `../host/panel.ts`.
 *
 * @param raw one message event's data
 * @returns the two flags, or `null` when this message does not carry them
 */
export function readPanelVisibility(raw: unknown): PanelVisibility | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as {
    readonly kind?: unknown;
    readonly active?: unknown;
    readonly visible?: unknown;
  };

  if (record.kind !== PANEL_VISIBILITY_KIND) return null;
  if (typeof record.active !== "boolean" || typeof record.visible !== "boolean") return null;

  return { active: record.active, visible: record.visible };
}
