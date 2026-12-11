/**
 * The entry leg of the shell: when a start may run, and what the window says
 * while none is running.
 *
 * The composition root builds a controller lazily: the first entry point -- a
 * view becoming visible, a panel opening, a command asking -- starts the child,
 * and every concurrent entry joins that one start. Re-opening a failed or
 * disconnected engine retries it; anything else that arrives during a start waits
 * on it. This module owns that gate and the connection snapshot read from it, so
 * the assembly keeps only the construction order.
 *
 * The start leg itself (`resolveEngine`, the fork, the action path) lives in
 * `./controller-start.js`. This module adds the assembly's own rule -- one start
 * at a time, joined by later entries -- and reads the two cells the rest of the
 * assembly shares: whether a child is running and whether a start is in flight.
 */

import { homedir } from "node:os";

import type { ControllerOptions, WorkspaceConnection } from "./controller-contract.js";
import type { HomeSelection } from "./controller-home-selection.js";
import { createControllerStart, type ControllerStart } from "./controller-start.js";
import type { ConversationFeed } from "./conversation-feed.js";
import type { CoreHost } from "./core-host.js";
import type { VSCodeHostCapabilities, VSCodeHostPaths } from "./host-port.js";
import { waitForHomeRelease } from "./home-claim.js";
import type { ShellLog } from "./log.js";
import type { StatusMessage } from "./panel-messages.js";
import { canonicalHomeKey } from "./settings-first-tier.js";

/** Where the assembly is in its own lifecycle. */
export type ControllerPhase = "idle" | "started" | "closed";

/**
 * The lifecycle cells the entry gate reads and writes.
 *
 * They stay in the composition root, because teardown and the home trial move
 * them too; the gate reaches them through this interface rather than keeping a
 * copy that could disagree.
 */
export interface EntryStartRuntime {
  phase(): ControllerPhase;
  setPhase(phase: ControllerPhase): void;
  starting(): Promise<void> | null;
  setStarting(value: Promise<void> | null): void;
  coreStarted(): boolean;
  setCoreStarted(value: boolean): void;
}

/** What the entry gate needs from the assembly. */
export interface EntryStartDeps {
  /** The diagnostic sink every start reports itself to. */
  readonly log: ShellLog;
  /** The injected shell answers, as the editor handed them in. */
  readonly options: ControllerOptions;
  /** The child this assembly starts and stops. */
  readonly core: CoreHost;
  /** The conversation feed, asked once per ready child. */
  readonly conversation: Pick<ConversationFeed, "resolve">;
  /** The four roots the child reads. */
  readonly paths: VSCodeHostPaths;
  /** The host's own capability table, carried into the child. */
  readonly capabilities: VSCodeHostCapabilities;
  /** The home cursor, read at every start and never captured. */
  readonly home: HomeSelection;
  /** The lifecycle cells the gate reads and writes. */
  readonly runtime: EntryStartRuntime;
  /** The one monotonic settings generation, issued before each actual start. */
  readonly nextGeneration: () => number;
  /** The current settings generation, read into the connection snapshot. */
  readonly generation: () => number;
  /** Tell every open page's document. */
  readonly postStatus: (message: StatusMessage) => void;
  /** The last status any panel was told. */
  readonly lastStatus: () => StatusMessage | null;
  /** Whether teardown has run, asked on each side of a fork. */
  readonly isClosed: () => boolean;
  /** A started or stopped child changes what the window shows. */
  readonly notifyWorkspace: () => void;
  /**
   * Read the claim of the home a start is about to use, before it is used.
   *
   * The stale-recovery notice needs the claim the start replaces, and the start
   * path cannot see it afterwards. Absent when this build has no takeover flow;
   * a rejection is logged by the caller and never refuses the start.
   */
  readonly noteStart?: (home: string) => Promise<void>;
}

/** The two entry points and the snapshot built over them. */
export interface EntryStart {
  /** The start leg, for the discovery the settings page and the home trial ask. */
  readonly start: ControllerStart;
  /** Start the child once, joining a start that is already running. */
  startForEntry(retry?: boolean): Promise<void>;
  /** The window's answer to "where am I connected", read on every ask. */
  workspaceConnection(): WorkspaceConnection;
}

/**
 * Build the entry gate over the assembly's ports.
 *
 * @param deps the assembly's collaborators and lifecycle cells
 * @returns the start leg, the joined start and the connection snapshot
 */
export function createEntryStart(deps: EntryStartDeps): EntryStart {
  const { log, options } = deps;

  const start = createControllerStart({
    options: {
      ...options,
      onStarted(host, dir) {
        deps.runtime.setCoreStarted(true);
        options.onStarted?.(host, dir);
        deps.notifyWorkspace();
      },
    },
    core: deps.core,
    conversation: deps.conversation,
    paths: deps.paths,
    home: deps.home.served,
    env: options.env ?? process.env,
    osHomeDir: options.homeDir ?? homedir(),
    capabilities: deps.capabilities,
    log,
    isClosed: deps.isClosed,
    nextGeneration: deps.nextGeneration,
    postStatus: deps.postStatus,
    lastStatus: deps.lastStatus,
    // The fault page's two home answers are the cursor's own verbs: a takeover
    // waits for the running start, refuses a home this window would not serve and
    // starts the child, and a picked home is trialled and adopted or rolled back.
    takeOverHome: (target: string) => deps.home.takeOver(target),
    selectHome: (target: string) => deps.home.select(target),
    ...(deps.noteStart === undefined ? {} : { noteStart: deps.noteStart }),
  });

  function startForEntry(retry = false): Promise<void> {
    if (deps.runtime.phase() === "closed") return Promise.resolve();

    const pending = deps.runtime.starting();

    if (pending !== null) return pending;

    const state = options.status.state;

    if (
      deps.runtime.phase() === "started" &&
      (!retry || (state !== "failed" && state !== "disconnected"))
    ) {
      return Promise.resolve();
    }

    deps.runtime.setPhase("started");
    log.event("HOST_START_BEGIN", {});

    const attempt = deps.home
      .ensureLoaded()
      .then(() => (state === "disconnected" ? deps.core.stop() : undefined))
      .then(() => start.startOnce())
      .then(async (started) => {
        const heldHome = deps.lastStatus()?.failure?.homeInUse?.homeDir;

        if (
          !started &&
          heldHome !== undefined &&
          (await waitForHomeRelease(
            heldHome,
            () => !deps.isClosed() && !deps.home.transitioning() && heldHome === deps.home.served(),
          ))
        )
          started = await start.startOnce();

        deps.runtime.setCoreStarted(started);
      })
      .finally(() => {
        deps.runtime.setStarting(null);
      });

    deps.runtime.setStarting(attempt);

    return attempt;
  }

  function workspaceConnection(): WorkspaceConnection {
    const detail = deps.lastStatus()?.failure?.detail;
    const state = options.status.state;

    return {
      home: canonicalHomeKey(deps.home.path()),
      generation: deps.generation(),
      phase:
        deps.home.transitioning() || (state === "connected" && !deps.runtime.coreStarted())
          ? "starting"
          : state,
      ...(deps.home.transitioning() || detail === undefined ? {} : { detail }),
    };
  }

  return { start, startForEntry, workspaceConnection };
}
