import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import {
  DEFAULT_RAIL_VISIBILITY,
  readRailVisibility,
  type RailPreferenceScope,
  type RailVisibility,
} from "../shared/channels/settings.js";

/**
 * The rails' visibility preference: the value the window renders, and the writes
 * that change it.
 *
 * Why the home and agent are part of every request
 *   Two agents in one engine home have two rail arrangements, and the same agent
 *   id can exist in two homes -- two homes are independent installations, so
 *   "agent-a" in one is not "agent-a" in the other. The preference is therefore
 *   stored per pair: the canonical home token the main process activated, beside
 *   the agent id. A request without the home half is the legacy global pair a
 *   build before either split wrote -- which is the right migration fallback but
 *   the wrong answer once a pair has its own arrangement, so the window always
 *   names the pair its layout is keyed by.
 *
 * Why a choice made before the first read waits for it
 *   A write carries both sides, and the main process stores both fields. A toggle
 *   answered from the defaults while `prefs.state` is still in flight would
 *   therefore also send the default of the side the person did not touch -- over
 *   the value already stored for it. The first read is the one thing that says
 *   what that other side is, so a choice made before it lands is held, replayed
 *   over what the read reported, and written once. When the read fails or reports
 *   nothing usable there is no stored value to preserve, and the defaults are the
 *   base the choice is applied to.
 *
 * Why a reset is held too rather than written at once
 *   A reset is not "flip to defaults and let the read catch up": it is the last
 *   choice, so it must be the one that survives. Held like any other choice, the
 *   order the person asked in is the order the replay applies.
 *
 * Why a switch is a new read, not a new copy
 *   Changing the selected agent or the activated home changes the scope of every
 *   request, and the same agent id in two homes is two different scopes. The
 *   previous scope's read may still be travelling, and its answer must not paint
 *   the new pair's rails. The renderer keeps one cached value per scope so
 *   switching back shows the arrangement it had while the stored read confirms
 *   it, and a reply is applied only when its pair is still the current one -- by
 *   both halves, because an agent-only comparison would accept the other home's
 *   answer.
 */

interface RailPreferencesBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

type RailSide = "left" | "right";
type RailSaveStatus = "idle" | "saving" | "failed";

/** The pair a rail request belongs to, or null for the legacy global value. */
type RailScope = RailPreferenceScope | null;

/**
 * One visibility choice, as a step the read value is replayed through.
 *
 * A toggle names its side rather than carrying the value it produced: two toggles
 * on the same side are "back where it started", which replaying values would have
 * to detect and which replaying steps states for free.
 */
type RailChoice = { readonly kind: "toggle"; readonly side: RailSide } | { readonly kind: "reset" };

/** A choice parked until the stored visibility arrives. */
interface WaitingChoice {
  readonly choice: RailChoice;
  readonly settle: (saved: boolean) => void;
}

/** The first read's state: whether it landed, and the choices waiting for it. */
interface BeforeRead {
  done: boolean;
  readonly waiting: WaitingChoice[];
}

/** @param reply a preference write's answer @returns whether it landed */
function saved(reply: unknown): boolean {
  return typeof reply === "object" && reply !== null && "ok" in reply && reply.ok === true;
}

/**
 * Flip one side of a visibility, leaving the other exactly as it was.
 *
 * @param value the visibility to change
 * @param side the side to flip
 * @returns the changed visibility
 */
function flipped(value: RailVisibility, side: RailSide): RailVisibility {
  return side === "left"
    ? { ...value, leftHidden: !value.leftHidden }
    : { ...value, rightHidden: !value.rightHidden };
}

/**
 * Apply the choices made before the read, in the order they were made.
 *
 * @param base the visibility the read reported, or the local one when it had none
 * @param choices the parked choices, oldest first
 * @returns the visibility the person asked for
 */
function replay(base: RailVisibility, choices: readonly RailChoice[]): RailVisibility {
  return choices.reduce(
    (value, choice) =>
      choice.kind === "reset" ? DEFAULT_RAIL_VISIBILITY : flipped(value, choice.side),
    base,
  );
}

/**
 * Read one visibility reply's rails field.
 *
 * @param reply the main process's answer to `prefs.state`
 * @returns the stored visibility, or null when the reply carries none this build
 *   can use
 */
function railsOf(reply: unknown): RailVisibility | null {
  if (!saved(reply) || typeof reply !== "object" || reply === null) return null;
  if (!("rails" in reply)) return null;

  return readRailVisibility((reply as { readonly rails?: unknown }).rails);
}

/**
 * One pair as a comparable string.
 *
 * The two halves are opaque engine strings, so the separator is a character
 * neither can carry in a form that collides with the other half's spelling: the
 * key only has to be unique and stable within one render, and NUL (which a JSON
 * id cannot hold) is neither in a home token nor in an agent id.
 *
 * @param scope the pair, or null for the legacy value
 * @returns a string that names exactly that pair
 */
function scopeKey(scope: RailScope): string {
  return scope === null ? "" : `${scope.home ?? ""}\u0000${scope.agentId ?? ""}`;
}

/**
 * Whether two scopes are the same pair.
 *
 * Compared by {@link scopeKey} rather than by reference: the hook rebuilds its
 * scope object from props, and an object identity check would treat every render
 * as a switch and re-read the stored value in a loop.
 *
 * @param left one scope
 * @param right the other
 * @returns whether they name the same pair
 */
function sameScope(left: RailScope, right: RailScope): boolean {
  return scopeKey(left) === scopeKey(right);
}

/**
 * @param scope a pair, or null for the legacy value
 * @returns the fields every rail request carries; an absent half is omitted so
 *   the main process falls back to the legacy key for it
 */
function scoped(scope: RailScope): Record<string, unknown> {
  if (scope === null) return {};

  return {
    ...(scope.home === undefined ? {} : { home: scope.home }),
    ...(scope.agentId === undefined ? {} : { agentId: scope.agentId }),
  };
}

/**
 * Observe one pair's rail visibility.
 *
 * @param bridge the preference pair's channel, when this build has one
 * @param agentId the agent whose rails are shown, or null before one is chosen
 * @param home the canonical home the layout is keyed under, or null before one is
 *   active; both halves are what the value is stored against
 * @returns the visibility, the save status, and the verbs that change it
 */
export function useRailPreferences(
  bridge: RailPreferencesBridge | undefined,
  agentId: string | null = null,
  home: string | null = null,
) {
  const agent = agentId?.trim() ?? "";
  const homeToken = home?.trim() ?? "";
  // The scope is rebuilt from the two props, so it is memoized on them: the
  // effect below re-reads only when the pair actually changes, and a fresh object
  // on every render would restart the read it just made.
  const currentScope = useMemo<RailScope>(
    () =>
      agent === "" && homeToken === ""
        ? null
        : {
            ...(homeToken === "" ? {} : { home: homeToken }),
            ...(agent === "" ? {} : { agentId: agent }),
          },
    [agent, homeToken],
  );
  const [visibility, setVisibility] = useState(DEFAULT_RAIL_VISIBILITY);
  const [status, setStatus] = useState<RailSaveStatus>("idle");
  const latest = useRef(visibility);
  const generation = useRef(0);
  const readGeneration = useRef(0);
  const scopeRef = useRef<RailScope>(currentScope);
  const cache = useRef(new Map<string, RailVisibility>());
  const beforeRead = useRef<BeforeRead>({ done: false, waiting: [] });

  scopeRef.current = currentScope;

  /** Publish one value for one scope, and remember it for a switch back. */
  const show = useCallback((valueScope: RailScope, value: RailVisibility): void => {
    cache.current.set(scopeKey(valueScope), value);

    if (!sameScope(scopeRef.current, valueScope)) return;

    latest.current = value;
    setVisibility(value);
  }, []);

  /** Write one value for one scope; the agent is captured, never re-read later. */
  const writeScoped = useCallback(
    (writeScope: RailScope, value: RailVisibility): Promise<boolean> => {
      const requestGeneration = ++generation.current;
      const forCurrent = sameScope(scopeRef.current, writeScope);

      show(writeScope, value);
      if (bridge === undefined) {
        if (forCurrent) setStatus("failed");

        return Promise.resolve(false);
      }

      if (forCurrent) setStatus("saving");

      const settle = (ok: boolean): boolean => {
        if (
          generation.current === requestGeneration &&
          sameScope(scopeRef.current, writeScope) &&
          forCurrent
        ) {
          setStatus(ok ? "idle" : "failed");
        }

        return ok;
      };

      return bridge
        .invoke(BRIDGE_CHANNEL_NAMES.prefsSave, { rails: value, ...scoped(writeScope) })
        .then(
          (reply) => settle(saved(reply)),
          () => settle(false),
        );
    },
    [bridge, show],
  );

  useEffect(() => {
    const readScope = currentScope;

    scopeRef.current = readScope;
    beforeRead.current = { done: false, waiting: [] };
    const mine = ++readGeneration.current;
    // A switch starts from what this agent had before. The read below confirms
    // or corrects it; until then the previous agent's value must not be shown.
    const remembered = cache.current.get(scopeKey(readScope)) ?? DEFAULT_RAIL_VISIBILITY;

    latest.current = remembered;
    setVisibility(remembered);
    setStatus("idle");

    /**
     * Close the first read: adopt what it reported and land the parked choices.
     *
     * Idempotent, because the read and the cleanup both call it and only the
     * first call owns the parked choices. A read that reports nothing usable
     * leaves the local value as the base -- there is nothing stored to preserve.
     *
     * @param value the stored visibility, or null when the read had none
     */
    const land = (value: RailVisibility | null): void => {
      const state = beforeRead.current;

      if (state.done) return;
      state.done = true;
      const waiting = state.waiting.splice(0);
      if (waiting.length === 0) return;

      void writeScoped(
        readScope,
        replay(
          value ?? latest.current,
          waiting.map((entry) => entry.choice),
        ),
      ).then((ok) => {
        for (const entry of waiting) entry.settle(ok);
      });
    };

    /**
     * Whether this effect's scope, read and write state are still the current
     * ones. A write made while the read was travelling supersedes it: the write
     * carried both sides, so the value on disk is now the one it sent.
     */
    const readWriteGeneration = generation.current;
    const current = (): boolean =>
      readGeneration.current === mine &&
      sameScope(scopeRef.current, readScope) &&
      generation.current === readWriteGeneration;

    if (bridge === undefined) {
      land(null);

      return;
    }

    void bridge.invoke(BRIDGE_CHANNEL_NAMES.prefsState, { rails: true, ...scoped(readScope) }).then(
      (reply) => {
        const value = railsOf(reply);
        const usable = value !== null && current();

        if (usable) show(readScope, value);

        land(usable ? value : null);
      },
      () => {
        if (current()) land(null);
      },
    );

    return () => {
      readGeneration.current += 1;
      generation.current += 1;
      // Whatever the bridge holds now is not what this read was about: choices
      // parked against it are answered from the local value so their promises
      // cannot be left pending by an unmount, a bridge swap or an agent switch.
      land(null);
    };
  }, [bridge, currentScope, show, writeScoped]);

  const choose = useCallback(
    (choice: RailChoice): Promise<boolean> => {
      const currentValue = choice.kind === "reset" ? DEFAULT_RAIL_VISIBILITY : latest.current;

      if (beforeRead.current.done) {
        return writeScoped(
          scopeRef.current,
          choice.kind === "reset" ? currentValue : flipped(currentValue, choice.side),
        );
      }

      return new Promise<boolean>((settle) => {
        beforeRead.current.waiting.push({ choice, settle });
      });
    },
    [writeScoped],
  );

  return {
    visibility,
    status,
    toggle: (side: RailSide): Promise<boolean> => choose({ kind: "toggle", side }),
    reset: (): Promise<boolean> => choose({ kind: "reset" }),
    retry: (): Promise<boolean> => writeScoped(scopeRef.current, latest.current),
  };
}
