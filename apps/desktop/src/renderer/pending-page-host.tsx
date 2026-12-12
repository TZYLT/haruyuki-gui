/**
 * The desktop placement table for the shared domain pages.
 *
 * Why a desktop module at all
 *   A page never names its container: the shared definitions carry no zone, so the
 *   dock supplies the placement. The frame's sample table answers for the shared
 *   samples only, and it lives in the UI package where the panel host reads it
 *   too. A tab that belongs in the desktop's main area therefore states its own
 *   placement here, the same way the conversation and context hosts do.
 *
 * Why the main area, at the frame's own floor
 *   Each of these is a whole page rather than a rail: a side column would draw a
 *   result list, a schedule table or a file reader at a width it was not written
 *   for. `480` is the frame's main-area minimum, so the page cannot be laid out
 *   narrower than the area it is meant for; no second floor is invented for it.
 *
 * Why every page mounts a real container
 *   Search, schedule, memory, topics and dream each have a main-process route, a
 *   renderer transport and a container that drives it, so every definition points
 *   at a mount in `./domain-page-mounts.tsx`: a page that opened the shared
 *   not-wired body while a working route sat behind it would be telling the reader
 *   the feature is missing. The status list this build reports therefore says five
 *   pages are wired, and none say they are not.
 *
 * Why the host facts are read here
 *   A page definition is handed nothing but `PageProps`, and a domain page's
 *   scope is the window's, not the tab's: which agent and conversation the reader
 *   is looking at, the activation generation, and whether an engine is reachable.
 *   This module is the composition root that reads those stores once per mount and
 *   passes them into the mount, so the mount itself never reaches for a global.
 *   The claim presented by the page is issued here, from the same verified pair,
 *   for the same reason: a claim is a fact of the pane, and this table is where
 *   this shell says what the pane is.
 *
 * The file name is historical: it used to hold the two placeholder pages. It now
 * holds the same placement rule for every domain page a host registers, so a new
 * page adds one entry here rather than a new host module.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";

import {
  dreamPage,
  memoryPage,
  schedulePage,
  searchPage,
  topicsPage,
  useT,
  type DockPageDefinition,
  type PageProps,
  type SearchPageHit,
} from "@haruyuki/ui";

import { shellBridge } from "./boot.js";
import {
  DreamDomainPageMount,
  MemoryDomainPageMount,
  ScheduleDomainPageMount,
  SearchDomainPageMount,
  TopicsDomainPageMount,
  projectedSnippetOf,
  type DomainPageBridgeSurface,
  type DomainPageClaim,
  type DomainPagePane,
} from "./domain-page-mounts.js";
import { holdMessageAnchor, openAtMessage, type SearchHitOpenOutcome } from "./open-at-message.js";
import { pinnedPairOf, type PageParams } from "./page-pins.js";
import { claimPane, releasePane } from "./reload-command.js";
import { engineReady } from "./runtime-wiring.js";
import { createScheduleRunOpen } from "./schedule-run-open.js";
import { resolveActiveConversationPair } from "./search-page-open.js";
import { readSettingsContext } from "./settings-actions.js";
import { readWorkspaceSelection, useWorkspaceSelection } from "./workspace-selection.js";
import { readConversationHistory } from "./workspace-session-command-transport.js";
import { workspaceAgentLayoutFence } from "./stores.js";

/* ------------------------------------------------------------------------- */
/* The host facts one domain page instance draws for                         */
/* ------------------------------------------------------------------------- */

/** What the mount is handed: the bridge, the pane facts and the claim provider. */
interface DesktopDomainHost {
  readonly bridge: DomainPageBridgeSurface | null;
  readonly pane: DomainPagePane;
  readonly claimOf: () => DomainPageClaim | null;
}

/**
 * The claim one page instance holds, or `null` while it holds none.
 *
 * The pair is the one {@link useDesktopDomainHost} resolved -- a pair the tab
 * pinned, or the window's verified selection when it pinned none -- but it is
 * never a value taken on trust: the main process issues the token only for a
 * pair it can bind, so a page opened for a conversation that has since gone
 * holds no claim and draws the reason rather than another scope's files. An
 * engine restart revokes every claim the main process recorded without moving the
 * pane, so the readiness flag is a dependency: a pane that kept a dead token
 * would refuse work it could still do.
 *
 * A claim that answers after the instance moved on is released instead of
 * becoming the current binding, which is the same race the conversation pane
 * closes from the other side.
 *
 * @param options the instance, the pair, the generation and the readiness flag
 * @returns the verified claim, or `null`
 */
function useDesktopDomainClaim(options: {
  readonly instanceId: string;
  readonly agentId: string | null;
  readonly conversationId: string | null;
  readonly generation: number;
  readonly ready: boolean;
}): DomainPageClaim | null {
  const { agentId, conversationId, generation, instanceId, ready } = options;
  const bridge = shellBridge ?? null;

  const key =
    ready && agentId !== null && conversationId !== null
      ? JSON.stringify([instanceId, generation, agentId, conversationId])
      : null;

  const [verified, setVerified] = useState<{
    readonly key: string;
    readonly claim: DomainPageClaim;
  } | null>(null);

  useEffect(() => {
    if (bridge === null || key === null || agentId === null || conversationId === null) {
      return undefined;
    }

    let live = true;
    let token: string | null = null;

    void claimPane(bridge, {
      // One claim per page instance, so two open pages do not fight over one
      // record and a re-opened tab starts from a fresh bind.
      tabId: `domain-${instanceId}`,
      agentId,
      conversationId,
    }).then((outcome) => {
      if (outcome.kind !== "claimed") return;

      if (!live) {
        releasePane(bridge, outcome.token);

        return;
      }

      token = outcome.token;
      setVerified({ key, claim: { token: outcome.token, agentId, conversationId } });
    });

    return () => {
      live = false;

      if (token !== null) releasePane(bridge, token);
    };
  }, [agentId, bridge, conversationId, instanceId, key]);

  return verified !== null && verified.key === key ? verified.claim : null;
}

/**
 * Read the window facts one domain page instance draws for.
 *
 * The layout fence answers the activation generation a read belongs to and the
 * engine store answers whether a link is up at all. A page with no verified claim
 * is told the link is down and given its reason, so the container draws that fact
 * instead of an empty surface.
 *
 * ## Which pair the page presents
 *
 * A domain page can be opened from a conversation -- the memory page's graph word
 * is one such entry -- and such a tab carries the pair it was opened for. While
 * that tab is the active one the window names no conversation, because the active
 * tab is not a conversation tab; a page that read only the window would then hold
 * no claim and draw its disconnected surface for a conversation that is open and
 * readable. So a tab that pins both halves is presented, and only a tab that pins
 * neither follows the window.
 *
 * Pinning is not trusting. The pinned pair is what the page *asks* to present; the
 * main process still issues the claim from a real bind, and a pair that no longer
 * binds leaves the page claim-less and drawing the reason. Nothing here invents a
 * conversation, borrows the window's pair for a pinned tab, or promotes half a
 * pair into a whole one.
 *
 * @param instanceId the page instance's identity
 * @param params the params the page pinned, when this host reads them; a host
 *   that omits them follows the window's selection exactly as before
 * @returns the bridge, the pane facts and the claim provider
 */
function useDesktopDomainHost(instanceId: string, params?: PageParams): DesktopDomainHost {
  const t = useT();
  const selection = useWorkspaceSelection();
  const fence = workspaceAgentLayoutFence();
  const ready = useSyncExternalStore(engineReady.subscribe, engineReady.get, engineReady.get);

  const pinned = params === undefined ? null : pinnedPairOf(params);
  const fallback =
    pinned === null && selection.conversationId === null ? resolveActiveConversationPair() : null;

  const agentId = pinned?.agentId ?? selection.agentId ?? fallback?.agentId ?? fence.agentId;
  const conversationId =
    pinned?.conversationId ?? selection.conversationId ?? fallback?.conversationId ?? null;

  const claim = useDesktopDomainClaim({
    instanceId,
    agentId,
    conversationId,
    generation: fence.generation,
    ready,
  });

  const pane = useMemo<DomainPagePane>(
    () => ({
      homeId: selection.home ?? fence.home,
      agentId,
      conversationId,
      generation: fence.generation,
      link:
        claim === null
          ? { status: "disconnected", reason: t("page.workspace.restore.connection") }
          : { status: "connected" },
    }),
    [agentId, claim, conversationId, fence.generation, fence.home, selection.home, t],
  );

  const claimOf = useCallback(() => claim, [claim]);

  return { bridge: shellBridge ?? null, pane, claimOf };
}

/* ------------------------------------------------------------------------- */
/* The mounted pages                                                         */
/* ------------------------------------------------------------------------- */

/**
 * The reason one history read carried, or `null` when it named none.
 *
 * The history reader throws only when the shell answered something it cannot
 * read, and its message is the only account of that. An error carrying no text
 * answers `null`, which every surface draws with its own sentence.
 *
 * @param error the thrown value
 * @returns the text, or `null`
 */
function reasonOf(error: unknown): string | null {
  if (error instanceof Error && error.message.trim() !== "") return error.message;

  return null;
}

/**
 * The desktop search page: the shared body over the message-search route.
 *
 * Activating a result is composed here because only this layer holds the three
 * facts it needs: the pane's verified identity (to drop an answer for a pane the
 * reader left), the window's open verb (to show the conversation), and the shell
 * bridge (to read the conversation's pages before anything is opened).
 *
 * @param props the frame's page props
 * @returns the mounted page
 */
function DesktopSearchPage(props: PageProps): ReactElement {
  const host = useDesktopDomainHost(props.instanceId, props.params);
  const bridge = host.bridge;
  const pane = host.pane;
  const claimOf = host.claimOf;
  // The live pane and claim, read at answer time: a switch of agent, conversation
  // or binding while the pages are being read is exactly the case that must not
  // be moved.
  const paneRef = useRef(pane);
  paneRef.current = pane;
  const claimRef = useRef(claimOf());
  claimRef.current = claimOf();
  const aliveRef = useRef(true);
  /** One read at a time per message: a second press on the same row joins it. */
  const inFlight = useRef<{
    readonly key: string;
    readonly run: Promise<SearchHitOpenOutcome>;
  } | null>(null);

  useEffect(() => {
    aliveRef.current = true;

    return () => {
      aliveRef.current = false;
    };
  }, []);

  const openPage = props.openPage;

  const openAt = useCallback(
    (hit: SearchPageHit) => {
      const key = JSON.stringify([hit.agentId, hit.conversationId, hit.messageId]);
      const running = inFlight.current;

      if (running !== null && running.key === key) return running.run;

      const started = {
        generation: paneRef.current.generation,
        agentId: paneRef.current.agentId,
        conversationId: paneRef.current.conversationId,
        claimToken: claimRef.current?.token ?? null,
      };

      const run = openAtMessage(hit, {
        // The page reader is the conversation-history route: it parses the
        // engine's message page in the main process and hands back blocks, so
        // this renderer still imports the content model as a type.
        readPage: async (target, before) => {
          if (bridge === null) throw new Error("the shell bridge is not available");

          try {
            return await readConversationHistory(bridge, target, before);
          } catch (error) {
            return { blocks: [], hasMore: false, cursor: null, error: reasonOf(error) };
          }
        },
        // The hit names its own owner, and the pane pins that pair: the
        // conversation opens under the agent it belongs to, and a window that
        // follows another agent is not re-bound by opening it. The title states
        // the owner and the conversation, because a pinned pane is not the
        // window's conversation and a tab that read like one would hide that.
        openConversation: (target) =>
          openPage("conversation", {
            agentId: target.agentId,
            conversationId: target.conversationId,
            followsWindow: false,
            title: `${target.conversationId} (${target.agentId})`,
          }),
        holdAnchor: (request) => holdMessageAnchor({ ...request, generation: started.generation }),
        generation: () => started.generation,
        isCurrent: () => {
          const claim = claimRef.current;
          const bound =
            started.claimToken === null
              ? claim === null
              : claim !== null && claim.token === started.claimToken;

          return (
            aliveRef.current &&
            bound &&
            paneRef.current.generation === started.generation &&
            paneRef.current.agentId === started.agentId &&
            paneRef.current.conversationId === started.conversationId
          );
        },
      });

      inFlight.current = { key, run };

      const settle = (): void => {
        if (inFlight.current?.run === run) inFlight.current = null;
      };

      void run.then(settle, settle);

      return run;
    },
    [bridge, openPage],
  );

  return (
    <SearchDomainPageMount
      bridge={host.bridge}
      pane={host.pane}
      claimOf={host.claimOf}
      // The route projects each hit's visible text in the process that may
      // import the projection; this reads the projected record. Withheld text and
      // a cut at the length ceiling travel with the row instead of being drawn as
      // a complete match.
      snippetOf={projectedSnippetOf}
      {...(bridge === null ? {} : { onOpenHit: openAt })}
    />
  );
}

/**
 * The desktop schedule page: the shared body over the scheduled-task route.
 *
 * @param props the frame's page props
 * @returns the mounted page
 */
function DesktopSchedulePage(props: PageProps): ReactElement {
  const host = useDesktopDomainHost(props.instanceId, props.params);
  const openPage = props.openPage;

  /**
   * The run-history panel's "open that run" verb.
   *
   * The transcript destination is the host's: an ordinary conversation opens as a
   * conversation tab pinned to its pair, and a hidden record -- which the history
   * route refuses by design -- opens the settings page's read-only reader. The
   * read-only decision is not this file's: the opener asks the engine's hidden
   * reader whether the record is one, and states which destination it reached.
   */
  const openRun = useMemo(() => {
    let token = 0;

    return createScheduleRunOpen({
      bridge: shellBridge ?? null,
      currentAgentId: () => readWorkspaceSelection().agentId,
      generation: async () => {
        const context = await readSettingsContext(shellBridge);
        return context.generation > 0 ? context.generation : null;
      },
      openConversation: (target) => {
        openPage("conversation", {
          agentId: target.agentId,
          conversationId: target.conversationId,
          followsWindow: false,
          title: target.runId === null ? target.conversationId : target.runId,
        });
      },
      openHiddenRecords: () => {
        token += 1;
        const id = openPage("settings", {
          section: "records",
          request: `schedule-run-${String(token)}`,
        });

        return typeof id === "string" && id !== "";
      },
    });
  }, [openPage]);

  return (
    <ScheduleDomainPageMount
      bridge={host.bridge}
      pane={host.pane}
      claimOf={host.claimOf}
      onOpenRun={openRun}
    />
  );
}

/**
 * The desktop memory page: the shared body over the memory route.
 *
 * @param props the frame's page props
 * @returns the mounted page
 */
function DesktopMemoryPage(props: PageProps): ReactElement {
  const host = useDesktopDomainHost(props.instanceId, props.params);

  return <MemoryDomainPageMount bridge={host.bridge} pane={host.pane} claimOf={host.claimOf} />;
}

/**
 * The desktop topics page: the shared body over the topic routes.
 *
 * @param props the frame's page props
 * @returns the mounted page
 */
function DesktopTopicsPage(props: PageProps): ReactElement {
  const host = useDesktopDomainHost(props.instanceId, props.params);

  return <TopicsDomainPageMount bridge={host.bridge} pane={host.pane} claimOf={host.claimOf} />;
}

/**
 * The desktop dream page: the shared body over the dream route.
 *
 * @param props the frame's page props
 * @returns the mounted page
 */
function DesktopDreamPage(props: PageProps): ReactElement {
  const host = useDesktopDomainHost(props.instanceId, props.params);

  return <DreamDomainPageMount bridge={host.bridge} pane={host.pane} claimOf={host.claimOf} />;
}

/* ------------------------------------------------------------------------- */
/* The placement table                                                       */
/* ------------------------------------------------------------------------- */

/** One shared domain page, placed in the desktop's main area. */
export const desktopSearchPage: DockPageDefinition = {
  ...searchPage,
  component: DesktopSearchPage,
  zone: "main",
  minWidth: 480,
};

/** The schedule page, placed the same way for the same reason. */
export const desktopSchedulePage: DockPageDefinition = {
  ...schedulePage,
  component: DesktopSchedulePage,
  zone: "main",
  minWidth: 480,
};

/** The memory page, placed the same way for the same reason. */
export const desktopMemoryPage: DockPageDefinition = {
  ...memoryPage,
  component: DesktopMemoryPage,
  zone: "main",
  minWidth: 480,
};

/** The topics page, placed the same way for the same reason. */
export const desktopTopicsPage: DockPageDefinition = {
  ...topicsPage,
  component: DesktopTopicsPage,
  zone: "main",
  minWidth: 480,
};

/** The dream page, placed the same way for the same reason. */
export const desktopDreamPage: DockPageDefinition = {
  ...dreamPage,
  component: DesktopDreamPage,
  zone: "main",
  minWidth: 480,
};

/**
 * Every domain page this shell places, in reading order.
 *
 * A list as well as the named exports, so the frame registry cannot register one
 * page twice or forget the newest one while a test can still name a single page.
 */
export const DESKTOP_DOMAIN_PAGES = [
  desktopSearchPage,
  desktopSchedulePage,
  desktopMemoryPage,
  desktopTopicsPage,
  desktopDreamPage,
] as const;
