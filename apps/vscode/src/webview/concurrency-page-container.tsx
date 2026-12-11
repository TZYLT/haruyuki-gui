/**
 * The concurrent-work page's webview half: the shared page over this document's
 * channel.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/concurrency` draws a queue, a run
 * list and a read-only transcript overlay from one injected port. This module is
 * the mount the panel draws: it builds (or accepts) the document's channel, asks
 * the transport next door for the port, resolves the sentences the catalogue
 * carries, and hands all three to the shared page. Nothing about a queued turn, a
 * delegation or a transcript is decided here.
 *
 * ## Why the page is keyed on the conversation
 *
 * A binding change is a different conversation's queue and run list. The
 * transport reports each change as a new generation, and the page is keyed on
 * it: a remount is what makes the page read again under the pair the host
 * confirmed, and it is also what closes a transcript overlay that belonged to
 * the conversation the reader has left. Calls that were out when the pair
 * changed were settled as stale by the transport, so no answer from the previous
 * conversation can paint the new one.
 *
 * ## Why the catalogues are read here and not in the shared page
 *
 * This page's copy keys are catalogue messages, and the catalogue is the `ui`
 * package's. The container therefore resolves them through the active
 * translator, which is the only place a panel document can reach the catalogue;
 * a shared page that read the catalogue itself would couple the body to one
 * host's i18n setup.
 *
 * ## Where the body comes from
 *
 * From the `@haruyuki/ui` page entry, the same place the page definitions come
 * from. A deep import into the renderer package's source would couple this panel
 * to a file layout rather than to a contract.
 */

import { useCallback, useMemo, type ReactElement } from "react";

import {
  ConcurrencyPage,
  ConcurrencyPageProvider,
  useT,
  type ConcurrencyTranslator,
  type MessageKey,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import {
  createWebviewConcurrencyPageChannel,
  useConcurrencyPageInjection,
  type ConcurrencyPageChannel,
} from "./concurrency-page-transport.js";

export {
  createWebviewConcurrencyPageChannel,
  type ConcurrencyPageChannel,
} from "./concurrency-page-transport.js";

/**
 * Build the page's translator from the active catalogue.
 *
 * The translation happens per call rather than once per key: several of this
 * page's sentences are templates with placeholders, and a catalogue formatter
 * given no value for one of them answers with an error instead of a sentence.
 * The values therefore travel with each call, exactly as the page built them.
 *
 * @returns a translator that resolves every sentence this page draws
 */
function useConcurrencyTranslator(): ConcurrencyTranslator {
  const t = useT();

  return useCallback<ConcurrencyTranslator>(
    (key, values) => {
      // Every copy key this page draws is a catalogue message now, including the
      // four run statuses, so one lookup resolves all of them.
      const messageKey = key as MessageKey;

      return values === undefined ? t(messageKey) : t(messageKey, values);
    },
    [t],
  );
}

/** The container's props. */
export interface ConcurrencyPageContainerProps extends PageProps {
  /** The channel to use, when a document or a test supplies its own. */
  readonly channel?: ConcurrencyPageChannel;
}

/**
 * The concurrent-work page inside a panel document.
 *
 * @param props the page props and the optional channel a test supplies
 * @returns the shared page drawing this document's readings
 */
export function ConcurrencyPageContainer(props: ConcurrencyPageContainerProps): ReactElement {
  const { channel, ...pageProps } = props;
  const copy = useConcurrencyTranslator();

  const live = useMemo<ConcurrencyPageChannel>(
    () => channel ?? createWebviewConcurrencyPageChannel(),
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

  const { injection, generation } = useConcurrencyPageInjection(live, connected, copy);

  return (
    <ConcurrencyPageProvider key={generation} value={injection}>
      <ConcurrencyPage {...pageProps} />
    </ConcurrencyPageProvider>
  );
}

/**
 * Wrap the shared page definition so the panel draws this document's container.
 *
 * The shared definition still supplies the id, title, icon and instance rule, so
 * a page added to the declaration list cannot point at a body that is not this
 * one.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component is the panel's container
 */
export function withConcurrencyPageContainer(shared: PageDefinition): PageDefinition {
  function ConcurrencyPageHost(props: PageProps): ReactElement {
    return <ConcurrencyPageContainer {...props} />;
  }

  return { ...shared, component: ConcurrencyPageHost };
}
