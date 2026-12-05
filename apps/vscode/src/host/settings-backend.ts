/**
 * The settings link's engine port, assembled from the controller's seams.
 *
 * The link needs one text request in, one correlated answer out, the current
 * context, and the composer's host action. None of that is controller state;
 * keeping it here leaves the controller to wire the collaborators and keeps the
 * frame filter beside the message shape it understands.
 */

import type { SettingsOriginPane } from "./settings-origin.js";
import type { SettingsPanelBackend } from "./settings-panel.js";

/** The narrow parts of the child pipe this port uses. */
export interface SettingsBackendSource {
  readonly request: (payload: string) => boolean;
  readonly onFrame: (listener: (frame: { readonly payload: string }) => void) => () => void;
  readonly ready: () => Promise<boolean>;
}

/**
 * The port plus the one follow a conversation document's pane may ask for.
 *
 * Why this is separate from the page contract
 *   The settings page's backend is one record per window, but the conversation
 *   documents are one per panel and each may belong to a different pane. Exposing
 *   the follow here is what lets a document move the window's verified pair to
 *   its own pane before an action, without every link re-deriving the capture.
 */
export interface SettingsPanelBackendWithPane extends SettingsPanelBackend {
  /** Make the window follow one conversation document's pane. */
  followPane?(pane: SettingsOriginPane): void;
}

/**
 * Build the port.
 *
 * @param source the child pipe plus the controller's ready and context answers
 * @param context the pair and generation an open document draws
 * @param onContextChange the controller's subscription for context pushes
 * @param openComposer the host-owned conversation hand-off
 * @param followPane the window's follow for one document's own pane, when wired
 */
export function createSettingsBackend(
  source: SettingsBackendSource,
  context: SettingsPanelBackend["context"],
  onContextChange: NonNullable<SettingsPanelBackend["onContextChange"]>,
  openComposer: SettingsPanelBackend["openComposer"],
  followPane?: (pane: SettingsOriginPane) => void,
): SettingsPanelBackendWithPane {
  return {
    request: source.request,
    onReply: (listener) =>
      source.onFrame((frame) => {
        let parsed: unknown;

        try {
          parsed = JSON.parse(frame.payload);
        } catch {
          return;
        }

        if (typeof parsed !== "object" || parsed === null) return;

        const message = parsed as { t?: unknown; body?: unknown };

        // `session.result` is the existing correlated answer frame. This link
        // takes only the settings body out of it; a selector answer that also
        // uses the frame is left for its own reader.
        if (message.t !== "session.result") return;

        const body = message.body as { kind?: unknown } | null;

        if (body?.kind !== "settings.action.result" && body?.kind !== "settings.action.failed") {
          return;
        }

        listener(body as never);
      }),
    ready: source.ready,
    context,
    onContextChange,
    openComposer,
    ...(followPane === undefined ? {} : { followPane }),
  };
}
