/**
 * The webview entry: the React application that runs inside the panel.
 *
 * This module mounts and nothing else. It has no `require`, no `process` and no
 * Node builtins, because it is served into a VS Code webview and runs in a
 * browser context: the only things it can reach are the DOM and whatever the
 * shared UI package hands it. Talking to the extension host is therefore not
 * here -- a bridge module owns that seam -- and this file only decides which
 * tree is drawn over a document it keeps in memory.
 *
 * The provider order follows the desktop shell (`LocaleProvider` outermost, the
 * frame inside it) so the two shells render the same shared components under
 * the same contexts. What is deliberately absent is the desktop's error
 * boundary and its runtime gate: neither is exported by the shared UI package,
 * and a private copy here would be a second implementation of behaviour the
 * frame already answers for (`AppFrame` falls back to a two-column frame when
 * its dock does not mount). A shell-level boundary is the right thing to add
 * once the UI package owns one.
 */

import {
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";

import {
  AppFrame,
  ConversationFeedProvider,
  DisplayPrefsProvider,
  LocaleProvider,
  type ConversationFeedValue,
  type DisplayPrefs,
} from "@haruyuki/ui";

// Before the frame's own stylesheet, so the shell's fill rules are in place for
// the first layout the dock measures. See the file for why a webview needs them.
import "./shell.css";
import { applyElementLocale } from "../shared/i18n.js";
import { createRegistry } from "./registry.js";
import { applyShellTheme } from "./theme.js";
import { ShellFault } from "./errors/ShellFault.js";
import {
  sendShellFaultAction,
  useBridgeNotice,
  useDisplayPrefsState,
  useLayout,
  useShellFault,
  webviewTransport,
  type ConversationFeedState,
  type WebviewTransport,
} from "./transport.js";

/**
 * The locale this panel renders in comes from the document.
 *
 * The extension host writes the editor's language tag onto the document root
 * when it produces the HTML, which is the one moment the panel's language is
 * decided: a panel reload is produced from the same place, so there is nothing
 * to poll and no message to keep in sync. Resolution and the `lang` mirror live
 * in `../shared/i18n.js`, shared with the host side so both spell a locale the
 * same way.
 */

/** The id the HTML template has to provide, and the only thing it provides. */
export const WEBVIEW_ROOT_ID = "root";

/**
 * Paint a pair on the document and keep it there.
 *
 * The theme binding is the module that owns the document's theme, and asking it
 * again hands back the binding already installed for this document: no second
 * observer and no second stylesheet. What this adds is the decision the binding
 * cannot make on its own -- that a pair a page's control produced is the user's
 * and outranks whatever combination the editor's `body` class implies.
 *
 * @param prefs the pair to show
 */
function paintDisplayPrefs(prefs: DisplayPrefs): void {
  applyShellTheme().show(prefs);
}

/** Props of {@link DisplayPrefsShell}. */
export interface DisplayPrefsShellProps {
  /**
   * The session this shell talks through.
   *
   * A prop rather than the shared singleton so a test can mount this one seam
   * over a transport of its own; the entry passes the shared session.
   */
  readonly session: WebviewTransport;
  /** The subtree whose display controls read and change the pair. */
  readonly children: ReactNode;
}

/**
 * Provide the display preference to the pages in the frame.
 *
 * The pair is controlled because the shell is where "apply it" and "remember it"
 * live: a change is painted before it is posted, so the user's next frame is
 * theirs even when the host is slow, and a pair that arrives from the host is
 * painted the same way, because it is a choice made in an earlier session.
 *
 * @param props the session and the subtree
 * @returns the provider the frame is drawn inside
 */
export function DisplayPrefsShell({ session, children }: DisplayPrefsShellProps): ReactElement {
  const prefs = useDisplayPrefsState(session);

  const onChange = useCallback(
    (next: DisplayPrefs) => {
      // The document first: a failed or slow write must not be able to take the
      // visible pair back with it.
      paintDisplayPrefs(next);
      session.displayPrefs.choose(next);
    },
    [session],
  );

  useEffect(() => {
    // A published pair is painted here rather than by the provider: the provider
    // hands its value to React, and this has to reach the document. Painting
    // twice for one click is deliberate and harmless -- the notification runs
    // after the explicit paint above and the same attributes are written again.
    return session.displayPrefs.subscribe(paintDisplayPrefs);
  }, [session]);

  useEffect(() => {
    // The host publishes the remembered pair as soon as the panel announces
    // itself, which can be before this component's effects run. Relying on the
    // subscription alone then leaves the document in the editor's own theme
    // while the controls already say otherwise -- a light gallery drawn on a
    // dark surface, or the reverse. Painting the value React holds closes that
    // gap whichever order the two arrive in.
    paintDisplayPrefs(prefs);
  }, [prefs]);

  return (
    <DisplayPrefsProvider theme={prefs.theme} fontScale={prefs.fontScale} onChange={onChange}>
      {children}
    </DisplayPrefsProvider>
  );
}

/** Props of {@link ConversationFeedShell}. */
export interface ConversationFeedShellProps {
  /**
   * The session this shell talks through.
   *
   * A prop rather than the shared singleton so a test can mount this seam over a
   * transport of its own; the entry passes the shared session.
   */
  readonly session: WebviewTransport;
  /** The subtree whose pages may read the conversation feed. */
  readonly children: ReactNode;
}

/**
 * Provide the conversation history to the pages in the frame.
 *
 * The host owns the state: this shell only hands on what the store says and binds
 * the one verb a page has -- asking for the older page, which the store tracks as
 * a pending request. A page outside this provider still renders: the page layer's
 * hook falls back to an explicit unavailable feed rather than throwing, because
 * "this build cannot load a conversation" is a state the page draws.
 *
 * @param props the session and the subtree
 * @returns the provider the frame is drawn inside
 */
export function ConversationFeedShell({
  session,
  children,
}: ConversationFeedShellProps): ReactElement {
  const store = session.conversation;
  const state = useSyncExternalStore<ConversationFeedState>(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );

  const loadOlder = useCallback((): Promise<void> => store.loadOlder(), [store]);

  // A new value object only when the state or the verb moved: the provider hands
  // its value straight to every page that reads it, so a fresh object per render
  // would re-render the conversation page for unrelated frames.
  const value = useMemo<ConversationFeedValue>(() => ({ ...state, loadOlder }), [state, loadOlder]);

  return <ConversationFeedProvider value={value}>{children}</ConversationFeedProvider>;
}

/** What the tree needs from the document it is drawn into. */
export interface WebviewAppProps {
  /**
   * The document's language tag.
   *
   * The raw tag the host wrote (`zh-cn`) or the resolved locale the mount
   * mirrored onto it (`zh-CN`); resolution is idempotent, so the provider may
   * be handed either and both sides still read one table.
   */
  readonly locale: string;
}

/**
 * The frame, wired to the layout store.
 *
 * The document lives in an external store rather than in React state, because
 * two readers need the same answer at different times: the frame compares the
 * document it was handed by reference against the one it applied, and a change
 * that lands between a render and its effect must still repaint. Both are what
 * `useSyncExternalStore` guarantees and what a state pair updated from a
 * callback does not.
 *
 * The revision only ever moves locally: it exists because the frame treats a
 * `doc` prop as foreign until it is told something changed. No save path is
 * wired in this build, so a change is not persisted -- see `transport.ts` for
 * why that is stated rather than approximated.
 *
 * @param props the document's locale tag
 * @returns the frame inside its locale provider
 */
export function WebviewApp({ locale }: WebviewAppProps): ReactElement {
  const layout = useLayout();
  const banner = useBridgeNotice();
  const fault = useShellFault();
  const registry = createRegistry();

  return (
    <LocaleProvider locale={locale}>
      <DisplayPrefsShell session={webviewTransport()}>
        {/*
          The fault page and the frame are composed, not substituted. The frame is
          rendered either way and its document is never touched here: a fault owns
          the state area and leaves the user's arrangement exactly as it was, so a
          reconnect finds it intact. That is the whole difference between this and
          an error screen that replaces the workspace.
        */}
        {fault === undefined ? null : (
          <ShellFault failure={fault} onAction={(action) => sendShellFaultAction(action)} />
        )}
        <ConversationFeedShell session={webviewTransport()}>
          <AppFrame
            registry={registry}
            doc={layout.doc}
            revision={layout.revision}
            {...(banner === undefined ? {} : { banner })}
            onLayoutChange={(doc) => {
              webviewTransport().layout.setDoc(doc);
            }}
          />
        </ConversationFeedShell>
      </DisplayPrefsShell>
    </LocaleProvider>
  );
}

/**
 * Mount the application into a container.
 *
 * The locale is read once, from the document the container belongs to, and the
 * resolved value is mirrored onto `lang` before the tree renders: the attribute
 * has to describe the language the components behind it are drawn in, and the
 * host writes the editor's raw tag rather than a resolved one.
 *
 * @param container the element the tree is drawn into
 * @returns a function that unmounts the tree
 */
export function mountWebview(container: HTMLElement): () => void {
  const documentElement = container.ownerDocument.documentElement;
  const locale = applyElementLocale(documentElement);
  const root = createRoot(container);

  root.render(
    <StrictMode>
      <WebviewApp locale={locale} />
    </StrictMode>,
  );

  return () => root.unmount();
}

/**
 * Mount into the template's `#root`.
 *
 * A missing container is a broken template rather than a recoverable state: the
 * page would render nothing, and a silent no-op would make that look like a
 * rendering bug instead of a build one.
 */
function bootstrap(): void {
  const container = document.getElementById(WEBVIEW_ROOT_ID);

  if (container === null) {
    throw new Error(`the webview document needs a #${WEBVIEW_ROOT_ID} element`);
  }

  // The theme seam: before the first paint, so the panel never flashes the
  // palette while the editor's already says otherwise.
  applyShellTheme();

  mountWebview(container);
}

bootstrap();
