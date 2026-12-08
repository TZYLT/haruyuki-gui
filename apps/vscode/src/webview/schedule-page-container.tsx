/**
 * The schedule page's webview half: the shared body over this document's channel.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/schedule` draws a list, a run history,
 * a create line and five verbs from one injected port. This module is the mount
 * the panel draws: it builds (or accepts) the document's channel, asks the
 * transport next door for the port, and hands both to the shared body. Nothing
 * about a task, a run or a receipt is decided here.
 *
 * ## Why the body is keyed on the conversation
 *
 * A binding change is a different conversation's schedule. The transport reports
 * each change as a new generation, and the body is keyed on it: a remount is what
 * makes the page read again under the pair the host confirmed, instead of keeping
 * rows that belong to a conversation the reader has left. Operations that were out
 * when the pair changed were already settled as stale by the transport, so no
 * answer from the previous conversation can paint the new one.
 *
 * ## Why nothing is asked without a host
 *
 * A plain browser has no extension host behind it, so a document mounted there is
 * given `autoLoad: false` and draws its initial state rather than a wait nobody
 * can end. A supplied channel is a host by definition, which is how a test drives
 * the whole page without an editor.
 *
 * ## Where the body comes from
 *
 * The body, its view types and its action contract come from the `@haruyuki/ui`
 * page entry, the same place the page definitions come from. A deep import into
 * the renderer package's source would couple this panel to a file layout rather
 * than to a contract.
 */

import { useMemo, type ReactElement } from "react";

import { SchedulePageBody, useT } from "@haruyuki/ui";
import type { PageDefinition, PageProps } from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import {
  createWebviewSchedulePageChannel,
  useSchedulePageActions,
  type SchedulePageChannel,
} from "./schedule-page-transport.js";

export {
  createWebviewSchedulePageChannel,
  type SchedulePageChannel,
} from "./schedule-page-transport.js";
export {
  readSchedulePageAnswer,
  type SchedulePageOutboundMessage,
  type SchedulePageRequestMessage,
} from "./schedule-page-state.js";

/** The container's props. */
export interface SchedulePageContainerProps {
  /** The channel to use, when a document or a test supplies its own. */
  readonly channel?: SchedulePageChannel;
}

/**
 * The schedule page inside a panel document.
 *
 * @param props the optional channel a test supplies
 * @returns the shared body drawing this document's state
 */
export function SchedulePageContainer({ channel }: SchedulePageContainerProps): ReactElement {
  const t = useT();
  const live = useMemo<SchedulePageChannel>(
    () => channel ?? createWebviewSchedulePageChannel(),
    [channel],
  );

  /**
   * Whether this document has a host to answer it.
   *
   * A supplied channel is a host by definition. The panel's own channel is one
   * only once the editor installed its handle; in a plain browser it posts into
   * nothing, so asking would draw a wait nobody can end.
   */
  const connected = useMemo<boolean>(
    () => channel !== undefined || webviewApi() !== null,
    [channel],
  );

  const { actions, generation } = useSchedulePageActions(live, connected);

  return <SchedulePageBody key={generation} actions={actions} autoLoad={connected} t={t} />;
}

/**
 * Wrap the shared page definition so the panel draws this document's container.
 *
 * The shared definition still supplies the id, title, icon and instance rule, so a
 * page added to the declaration list cannot point at a body that is not this one.
 * The translator is left to the shared body's English defaults: the `@haruyuki/ui`
 * entry publishes no schedule translator factory yet, and a shell that resolved
 * only the keys the catalogue knows would half-translate one page. When that
 * factory exists, this wrapper is the place to pass it.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component is the panel's container
 */
export function withSchedulePageContainer(shared: PageDefinition): PageDefinition {
  function SchedulePageHost(_props: PageProps): ReactElement {
    return <SchedulePageContainer />;
  }

  return { ...shared, component: SchedulePageHost };
}
