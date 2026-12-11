/**
 * The terminal page: the desktop frame's entry for one shell session.
 *
 * Why the page is a thin adapter
 *   The panel, the phase machine and the four commands belong to the terminal
 *   layer; this file only joins them to the shell's transport. It supplies the
 *   bridge-backed sender, the frame subscription, the readiness flag and the
 *   session's target directory, and it gives each tab its own stable terminal
 *   id. None of those decisions belong in the panel, which has to stay mountable
 *   without a preload.
 *
 * Why the wiring is module scope
 *   A page definition is a component reference the registry holds for the app's
 *   lifetime, and the layout document cannot carry functions. The shell therefore
 *   installs its transport once, before the first render, and every terminal tab
 *   reads it. The terminal id is the tab's instance id: two tabs of the same page
 *   are two sessions, and reopening a tab reuses the id the engine already knows.
 *
 * Why the working directory is resolved before the first spawn
 *   A PTY that starts in the engine's own boot directory is a shell the user has
 *   to `cd` out of before it is useful, and the boot directory is the engine's
 *   application data, not the workspace. The directory is a property of the
 *   session the tab belongs to, so the page asks the shell for it once, when the
 *   tab opens, and hands it to the panel: the panel's `autoStart` waits for that
 *   answer, so the first spawn request already carries the directory instead of
 *   starting one process and replacing it. A shell that cannot name a
 *   directory mounts the panel without one, which is the engine's default and
 *   still a usable terminal; the failure a user sees for a directory the engine
 *   refused is the engine's own text, through the panel's failed phase.
 *
 * Why the page tags its instances with a session
 *   A terminal belongs to the conversation it was opened for: the requirement is
 *   one terminal per session, and a later restore has to know which session a
 *   saved tab belonged to. `params` is the only part of a tab that the layout
 *   document keeps, so the pair travels there. It is also the instance key, so
 *   asking for the same saved terminal again focuses it rather than opening a
 *   second copy -- while "new terminal" mints a fresh key, which is what makes a
 *   second terminal for the same session a new tab.
 *
 * Why there is a placeholder instead of throwing
 *   The page can be registered before the shell has finished wiring (a test, or a
 *   direct load with no preload). A missing bridge is a state the user can read,
 *   not an import-time crash that takes the whole window down.
 *
 * Why the page keeps the scroll
 *   A terminal is a fixed grid that fits itself and scrolls its own buffer, so
 *   the surface must not wrap it in a second scroller. `scroll="page"` leaves
 *   that decision here and still gives the page a bounded body; the section below
 *   fills that box so the terminal has a measured height instead of collapsing
 *   to its content, which is nothing.
 */

import { useEffect, useState, useSyncExternalStore, type ReactElement } from "react";

import {
  Button,
  PageSurface,
  TERMINAL_STYLESHEET,
  TerminalPanel,
  useT,
  type CommandSender,
  type DockPageDefinition,
  type PageProps,
  type TerminalRouter,
  type TerminalSignal,
} from "@haruyuki/ui";

/** The session a terminal page instance belongs to, when the shell knows one. */
export interface TerminalSessionRef {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The page's own params, as the layout document hands them back.
 *
 * Every field is `unknown` because a document written by an older or newer build
 * may carry a value this component no longer writes; the page has to render
 * anyway. The pair is the session the tab belongs to, and `terminal` is the token
 * that makes one terminal distinct from another terminal of the same session.
 */
export interface TerminalPageParams {
  readonly agentId?: unknown;
  readonly conversationId?: unknown;
  readonly terminal?: unknown;
}

/** What the shell supplies once, before the frame mounts. */
export interface TerminalPageWiring {
  /** The terminal command sender, backed by the bridge's command channel. */
  readonly send: CommandSender;
  /** The router `createRendererBridge` already delivers output through, if any. */
  readonly router: TerminalRouter | null;
  /** Registers a receiver for terminal frames; the return value unsubscribes. */
  readonly subscribe: (receive: (signal: TerminalSignal) => void) => () => void;
  /** Whether the bridge handshake has been accepted. */
  readonly isReady: () => boolean;
  /** Observe readiness changes. */
  readonly subscribeReady: (listener: () => void) => () => void;
  /**
   * The engine the terminal id belongs to, as one opaque token.
   *
   * The panel keys a kill owed by an unmounted tab with the terminal id plus this
   * token, because the same id under another engine is a different session. The
   * page does not interpret it; the shell is the only layer that knows which engine
   * a window is talking to.
   */
  readonly engineScope: () => string;
  /**
   * The directory a new terminal of the current session must start in.
   *
   * `null` means the shell cannot name one right now -- no bridge, or no session
   * bound yet -- and the panel then asks the engine for its own start directory.
   */
  readonly readWorkspaceDirectory: () => Promise<string | null>;
  /** The session the window is showing, or `null` before one is resolved. */
  readonly session: () => TerminalSessionRef | null;
}

let wiring: TerminalPageWiring | null = null;

/**
 * Install the transport every terminal tab shares.
 *
 * Called by the renderer entry before `createRoot`. A second call replaces the
 * wiring rather than merging it: there is one shell per renderer, and a merge
 * would leave a stale sender reachable.
 *
 * @param next the bridge-backed transport
 */
export function wireTerminalPage(next: TerminalPageWiring): void {
  wiring = next;
}

/** The readiness a panel starts from before the store has been read. */
const NEVER_READY = (): boolean => false;

/** The subscription used when no shell has wired the page. */
const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * The style of the wired terminal section.
 *
 * The surface hands the page a bounded body; a terminal is not a scroll area and
 * does not size itself from its content, so the section has to claim that height.
 * It is a layout dimension rather than spacing or type, which is why it is not a
 * token: the box is "the body", whatever the host made it.
 */
const TERMINAL_BOX = { height: "100%" } as const;

/** One minted instance token per "new terminal", unique across restarts. */
let minted = 0;

/**
 * Mint the token that makes one terminal tab distinct from another.
 *
 * `crypto.randomUUID` where the renderer has it, and a time-and-counter token
 * otherwise. The fallback must not repeat across a restart: two documents that
 * carried the same token would be read as one instance by the frame's dedupe, and
 * a "new terminal" would silently focus the previously saved tab instead.
 *
 * @returns a token no other terminal tab of this document carries
 */
function mintTerminalToken(): string {
  const uuid = globalThis.crypto?.randomUUID?.();

  if (uuid !== undefined) return uuid;

  minted += 1;

  return `${String(Date.now())}-${String(minted)}`;
}

/**
 * Read the session a page's params name.
 *
 * @param params the tab's persisted params
 * @returns the pair, or `null` when the tab did not record one
 */
function sessionOf(params: Readonly<Partial<TerminalPageParams>>): TerminalSessionRef | null {
  const agentId = params.agentId;
  const conversationId = params.conversationId;

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { agentId, conversationId };
}

/**
 * The identity one saved terminal has for the frame's "open it or focus it" rule.
 *
 * A tab that carries no token names no instance: it was opened by a launcher that
 * has no identity to give (the tray opens "a terminal", not "this terminal"), and
 * each such click is a new tab. A tab with a token is the one a saved document
 * will restore, so asking for the same terminal again focuses it.
 *
 * @param params the tab's persisted params
 * @returns the key, or `null` when these params name no instance
 */
function instanceKeyOf(params: Partial<TerminalPageParams>): string | null {
  const token = params.terminal;

  if (typeof token !== "string" || token === "") return null;

  const session = sessionOf(params);

  return session === null
    ? `\u0000\u0000${token}`
    : `${session.agentId}\u0000${session.conversationId}\u0000${token}`;
}

/**
 * Render one terminal tab.
 *
 * `instanceId` is the tab id, which is stable for the life of the tab and unique
 * among tabs; using it as the engine's `terminal_id` keeps the panel's sink and
 * the engine's session keyed by the same value without the panel inventing one.
 *
 * @param props the page instance contract
 * @returns the panel, or a readable placeholder when no bridge is available
 */
function TerminalPage({
  instanceId,
  params,
  active,
  openPage,
}: PageProps<TerminalPageParams>): ReactElement {
  const t = useT();
  const current = wiring;
  const ready = useSyncExternalStore(
    current?.subscribeReady ?? NO_SUBSCRIPTION,
    current?.isReady ?? NEVER_READY,
    NEVER_READY,
  );

  /**
   * The directory the next spawn will use.
   *
   * `undefined` is "not answered yet": the panel mounts immediately so its
   * emulator is ready, but it does not start a shell until the directory is
   * known, so the first spawn cannot be replaced by a second one.
   */
  const [cwd, setCwd] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (current === null) {
      setCwd(null);

      return;
    }

    let live = true;

    void current.readWorkspaceDirectory().then(
      (directory) => {
        if (live) setCwd(directory);
      },
      () => {
        // A read the shell could not complete is not a session failure: the
        // terminal still works, it just starts in the engine's own directory.
        if (live) setCwd(null);
      },
    );

    return () => {
      live = false;
    };
  }, [current]);

  /**
   * Open another terminal for this tab's session.
   *
   * The new tab is saved with the same session and a fresh token: the session is
   * what a restore needs, and the token is what keeps this terminal and the new
   * one from being read as the same instance.
   */
  const openNewTerminal = (): void => {
    if (current === null) return;

    const session = sessionOf(params) ?? current.session();

    openPage("terminal", {
      ...(session === null ? {} : session),
      terminal: mintTerminalToken(),
    });
  };

  if (current === null) {
    return (
      <PageSurface title={t("page.terminal.title")} scroll="page">
        <section
          className="hz-terminal-page hz-terminal-page--unwired"
          aria-label={t("page.terminal.title")}
        >
          <p>{t("page.terminal.unavailable")}</p>
        </section>
      </PageSurface>
    );
  }

  return (
    <PageSurface
      title={t("page.terminal.title")}
      scroll="page"
      toolbar={
        <Button
          variant="secondary"
          size="sm"
          onClick={openNewTerminal}
          title={t("page.command.terminalSpawn.desc")}
        >
          {t("page.command.terminalSpawn.label")}
        </Button>
      }
    >
      <section
        className="hz-terminal-page"
        aria-label={t("page.terminal.title")}
        style={TERMINAL_BOX}
      >
        <TerminalPanel
          terminalId={instanceId}
          engineScope={current.engineScope}
          css={TERMINAL_STYLESHEET}
          send={current.send}
          engineReady={ready}
          active={active}
          autoStart={cwd !== undefined}
          subscribe={current.subscribe}
          {...(cwd === undefined || cwd === null ? {} : { cwd })}
          {...(current.router === null ? {} : { router: current.router })}
        />
      </section>
    </PageSurface>
  );
}

/**
 * The same page with its capability requirement withheld.
 *
 * The dock registry this build constructs advertises no `terminal` capability, so
 * it filters a definition that declares `requires: ["terminal"]` out of the page
 * list -- and the terminal entry point would disappear from a shell that ships a
 * working terminal. Registering this variant keeps the page reachable until the
 * registry's capability table says what the shell can do; a host whose table does
 * say so registers {@link terminalPage} and never needs this.
 *
 * @returns the definition with an empty requirement list
 */
export function terminalPageWithoutRequirement(): DockPageDefinition<TerminalPageParams> {
  return { ...terminalPage, requires: [] };
}

/** Registration for the terminal page. */
export const terminalPage: DockPageDefinition<TerminalPageParams> = {
  id: "terminal",
  titleKey: "page.terminal.title",
  icon: "refresh",
  zone: "main",
  minWidth: 480,
  allowMultiple: true,
  instanceKey: instanceKeyOf,
  requires: ["terminal"],
  component: TerminalPage,
};
