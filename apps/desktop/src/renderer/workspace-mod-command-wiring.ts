/**
 * The desktop window's half of the runtime-declared mod commands.
 *
 * Why this module exists beside the surface it wraps
 *   The surface module owns what a page draws: it subscribes to `view.modCommands`,
 *   keeps the current declarations, and answers one run with a receipt, a refusal
 *   or an unknown result. What it cannot own is the window's lifetime: which pair
 *   this pane follows, when the engine connection behind it was replaced, and how a
 *   declaration becomes one entry in the shared command tree. Those are the
 *   composition root's facts, and this module is the one place they meet the
 *   surface.
 *
 * Why nothing is decided twice
 *   The surface's `run` already refuses an unwatched pair, a missing pane claim, a
 *   declaration that moved between drawing and pressing, and a second request for
 *   the same target. This module must not restate any of those rules: it supplies
 *   the pair and the claim, and it translates the answer into the two arms the
 *   page's command transport already draws. The only local check is the one that
 *   has to exist to build the argument at all -- whether the surface currently
 *   holds a declaration for the word -- and even that is reported as the surface's
 *   own "not declared" shape rather than a new decision.
 *
 * Why a reconnect is a clear plus a re-subscribe
 *   The declarations were stated on the connection that ended. Waiting for the
 *   next frame would keep offering commands the runtime no longer declares, and
 *   merely clearing would keep drawing a subscription that the main process may
 *   have dropped with the link. The surface keeps the subscription open across
 *   `clear`, so this module drops the projection, drops the old subscription and
 *   asks once for the pair again; the first frame for it refills the view. Nothing
 *   is retried or replayed: a run in flight is the surface's to report as unknown,
 *   and this module never re-issues it.
 *
 * Why the command tree entry is built here
 *   The shared tree accepts runtime words from the host and hands a chosen word
 *   back to the same host for execution. A page cannot name the pair or the claim,
 *   and must not learn which channel the run takes, so both directions are built
 *   from the window's facts on this side. {@link appendModCommands} is the whole
 *   merge, kept out of the transport host so that file gains one call rather than
 *   a second copy of the command plumbing.
 */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import type { ConversationCommandTransport, ReloadCommandResult } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { MOD_COMMAND_RUN_CHANNEL } from "../shared/channels/mod-command.js";
import {
  createWorkspaceModCommands,
  type ModCommandView,
  type WorkspaceModCommands,
} from "./workspace-mod-commands.js";

/** One word the shared command tree may offer, as the tree reads it. */
type RuntimeWord = NonNullable<ConversationCommandTransport["runtimeWords"]>[number];

/** The slice of the preload bridge this module uses. */
export interface ModCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the window supplies; every member is the shell's own fact. */
export interface WorkspaceModCommandWiringOptions {
  /** The preload bridge, or `null` when this window has none. */
  readonly bridge: ModCommandBridge | null;
  /**
   * The instance id this subscription belongs to.
   *
   * The pane's own, not the window's: two panes follow two conversations, and one
   * instance answering for both would let one pane's frame overwrite the other's
   * declarations.
   */
  readonly instanceId: string;
  /** The run channel, when the window's catalogue names it differently. */
  readonly runChannel?: string;
  /** Diagnostic sink: codes only, never argument text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** What a command surface or the transport seam holds. */
export interface WorkspaceModCommandWiring {
  /** The wrapped surface, for a host that needs more than the seam below. */
  readonly surface: WorkspaceModCommands;
  /** Apply one control frame; anything that is not this selector is ignored. */
  receive(payload: string): void;
  /**
   * Subscribe to projection changes.
   *
   * The transport host reads this to recompute the command slot when a frame
   * changes which words are declared; without it a frame would update the surface
   * while the page kept offering the previous list.
   */
  subscribe(listener: () => void): () => void;
  /** Follow one pair, or stop following when `null`. */
  watch(target: { readonly agentId: string; readonly conversationId: string } | null): void;
  /**
   * Report a new connection identity.
   *
   * The first call only records the identity: a mount is not a reconnect. Every
   * later change drops the projection and asks for the watched pair again.
   */
  reconnect(key: string): void;
  /** The words the shared tree may offer right now. */
  runtimeWords(): readonly RuntimeWord[];
  /** Whether the current view declares one word. */
  supports(path: string): boolean;
  /**
   * Run one word the tree accepted.
   *
   * The family's claim is a function because a pane may (re)bind after this object
   * was built; the claim is read at press time, never captured at composition.
   */
  run(path: string, args: string, claim: () => string | null): Promise<ReloadCommandResult>;
}

/** @param view one projection @returns the runnable words it declares */
function wordsOf(view: ModCommandView): readonly RuntimeWord[] {
  return view.phase === "declared" ? view.commands : [];
}

/**
 * Translate one surface answer into the arms a page draws.
 *
 * `completed` carries the runtime's output text, which may legitimately be empty.
 * A refusal keeps the runtime's own words when it wrote any, because that is the
 * reason a reader is looking for; otherwise the host's sentence is shown. Unknown
 * stays unknown and is never turned into a refusal: the request may have run.
 *
 * @param result the surface's settled answer
 * @returns the page-facing arm
 */
function toReloadResult(
  result: Awaited<ReturnType<WorkspaceModCommands["run"]>>,
): ReloadCommandResult {
  if (result.state === "completed") {
    return { kind: "completed", output: result.output };
  }

  if (result.state === "refused") {
    return {
      kind: "refused",
      reason: result.engineText ?? (result.detail === "" ? null : result.detail),
    };
  }

  return { kind: "unknown" };
}

/**
 * Build the window's mod command wiring.
 *
 * @param options the preload bridge, the instance id, the run channel and the log
 * @returns the handle a surface or the transport seam holds
 */
export function createWorkspaceModCommandWiring(
  options: WorkspaceModCommandWiringOptions,
): WorkspaceModCommandWiring {
  const log = options.log ?? ((): void => undefined);
  const bridge = options.bridge;

  const surface = createWorkspaceModCommands({
    invoke: bridge === null ? null : (channel, payload) => bridge.invoke(channel, payload),
    instanceId: options.instanceId,
    runChannel: options.runChannel ?? MOD_COMMAND_RUN_CHANNEL,
    log,
  });

  let watched: { readonly agentId: string; readonly conversationId: string } | null = null;
  /** The last connection identity; `null` until the first mount reports one. */
  let lastReconnect: string | null = null;

  const wiring: WorkspaceModCommandWiring = {
    surface,

    receive(payload: string): void {
      surface.receive(payload);
    },

    subscribe(listener: () => void): () => void {
      return surface.subscribe(listener);
    },

    watch(target): void {
      if (target === null) {
        watched = null;
        surface.unwatch();
        return;
      }

      watched = { agentId: target.agentId, conversationId: target.conversationId };
      surface.watch(watched);
    },

    reconnect(key: string): void {
      if (lastReconnect === null) {
        lastReconnect = key;
        return;
      }

      if (key === lastReconnect) return;

      lastReconnect = key;
      log("modCommands.reconnect", {});

      const target = watched;

      surface.clear();

      if (target !== null) {
        // The surface treats the same pair as "still watching", so the old
        // subscription is dropped explicitly before the new ask. The clear above
        // already withdrew the projection; this is only the route.
        surface.unwatch();
        surface.watch(target);
      }
    },

    runtimeWords(): readonly RuntimeWord[] {
      return wordsOf(surface.view());
    },

    supports(path: string): boolean {
      return wordsOf(surface.view()).some((word) => word.id === path);
    },

    async run(path, args, claim): Promise<ReloadCommandResult> {
      const target = watched;

      if (target === null) {
        return {
          kind: "refused",
          reason: "This window is not following a conversation, so no mod command can run.",
        };
      }

      const declaration = wordsOf(surface.view()).find((word) => word.id === path);

      if (declaration === undefined) {
        // The surface's own local refusal shape is "not declared / declaration
        // gone"; this is the same fact read one step earlier, because the surface
        // needs the declaration it was shown to run the rule again.
        return {
          kind: "refused",
          reason: "The runtime is not declaring this command for the conversation right now.",
        };
      }

      // An unbound pane presents no token; the surface refuses it as not claimed,
      // so this module never invents one.
      const token = claim() ?? "";

      const result = await surface.run(
        { agentId: target.agentId, conversationId: target.conversationId, token },
        declaration,
        args,
      );

      return toReloadResult(result);
    },
  };

  return wiring;
}

/**
 * Merge the mod words into a command transport another builder produced.
 *
 * A window with no mod wiring, or one whose view declares nothing, gets the base
 * transport unchanged, so this seam cannot advertise a word the host cannot run.
 * Nothing about the base transport's own arms is re-decided: a word it supports
 * is handed back to it, and only an unknown word is routed to the mod surface.
 *
 * @param base the transport the session/agent builders produced, when any
 * @param mods the window's mod wiring, when this window has one
 * @param claim the pane claim read at press time
 * @param view the projection the caller is rendering, when it already has one
 * @returns the transport the page should receive
 */
export function appendModCommands(
  base: ConversationCommandTransport | undefined,
  mods: WorkspaceModCommandWiring | null | undefined,
  claim: () => string | null,
  view?: ModCommandView,
): ConversationCommandTransport | undefined {
  if (mods === null || mods === undefined) return base;

  const words = wordsOf(view ?? mods.surface.view());

  if (words.length === 0) return base;

  const baseSupports = base?.supports;

  return {
    ...(base ?? {}),
    scopeKey: base?.scopeKey ?? "mod-commands",
    runtimeWords: [...(base?.runtimeWords ?? []), ...words],
    supports: (path) => baseSupports?.(path) === true || mods.supports(path),
    run: async (path, args) =>
      baseSupports?.(path) === true && base !== undefined
        ? base.run(path, args)
        : mods.run(path, args, claim),
  };
}

/** The wiring a mounted page subtree reads, when the boundary supplied one. */
const ModCommandsContext = createContext<WorkspaceModCommandWiring | null>(null);

/** What {@link WorkspaceModCommandsProvider} takes. */
export interface WorkspaceModCommandsProviderProps {
  readonly wiring: WorkspaceModCommandWiring;
  readonly children: ReactNode;
}

/**
 * Provide the window's mod wiring to the page subtree.
 *
 * A provider rather than a prop on the transport host: the host is shared with the
 * shells that have no mod route, and the page-side consumers read it the same way
 * the other window services are read. A subtree mounted without a provider simply
 * offers no runtime word.
 *
 * @param props the wiring and the subtree
 * @returns the provider element
 */
export function WorkspaceModCommandsProvider(
  props: WorkspaceModCommandsProviderProps,
): ReactElement {
  return createElement(ModCommandsContext.Provider, { value: props.wiring }, props.children);
}

/** @returns the window's mod wiring, or `null` when none was provided */
export function useWorkspaceModCommands(): WorkspaceModCommandWiring | null {
  return useContext(ModCommandsContext);
}

/** One render's reading of the window's mod wiring. */
export interface WorkspaceModCommandReading {
  readonly wiring: WorkspaceModCommandWiring | null;
  /** The projection to build the command slot from, or `null` outside a boundary. */
  readonly view: ModCommandView | null;
}

/**
 * Read the wiring and subscribe to its projection in one call.
 *
 * The transport host needs both: the wiring to run a chosen word, and the view so
 * a frame that changes the declarations recomputes the command slot. Keeping the
 * subscription here means the host gains one hook call rather than its own
 * external-store plumbing, and a consumer that only needs to run a word can keep
 * using {@link useWorkspaceModCommands}.
 *
 * @returns the wiring and the projection this render should draw
 */
export function useWorkspaceModCommandWiring(): WorkspaceModCommandReading {
  const wiring = useContext(ModCommandsContext);

  const view = useSyncExternalStore(
    useCallback(
      (listener: () => void) => wiring?.subscribe(listener) ?? (() => undefined),
      [wiring],
    ),
    () => wiring?.surface.view() ?? null,
    () => null,
  );

  return { wiring, view };
}
