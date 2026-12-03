import { useCallback, useEffect, useRef, useState } from "react";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import {
  DEFAULT_RAIL_VISIBILITY,
  readRailVisibility,
  type RailVisibility,
} from "../shared/channels/settings.js";

/**
 * The rails' visibility preference: the value the window renders, and the writes
 * that change it.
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
 */

interface RailPreferencesBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

type RailSide = "left" | "right";
type RailSaveStatus = "idle" | "saving" | "failed";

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

export function useRailPreferences(bridge: RailPreferencesBridge | undefined) {
  const [visibility, setVisibility] = useState(DEFAULT_RAIL_VISIBILITY);
  const [status, setStatus] = useState<RailSaveStatus>("idle");
  const latest = useRef(visibility);
  const generation = useRef(0);
  const [beforeRead] = useState<BeforeRead>(() => ({ done: false, waiting: [] }));

  const show = useCallback((value: RailVisibility) => {
    latest.current = value;
    setVisibility(value);
  }, []);

  const write = useCallback(
    (value: RailVisibility): Promise<boolean> => {
      const requestGeneration = ++generation.current;
      show(value);
      if (bridge === undefined) {
        setStatus("failed");
        return Promise.resolve(false);
      }

      setStatus("saving");
      const settle = (ok: boolean): boolean => {
        if (generation.current === requestGeneration) setStatus(ok ? "idle" : "failed");
        return ok;
      };
      return bridge.invoke(BRIDGE_CHANNEL_NAMES.prefsSave, { rails: value }).then(
        (reply) => settle(saved(reply)),
        () => settle(false),
      );
    },
    [bridge, show],
  );

  useEffect(() => {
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
      if (beforeRead.done) return;
      beforeRead.done = true;
      const waiting = beforeRead.waiting.splice(0);
      if (waiting.length === 0) return;

      void write(
        replay(
          value ?? latest.current,
          waiting.map((entry) => entry.choice),
        ),
      ).then((ok) => {
        for (const entry of waiting) entry.settle(ok);
      });
    };

    if (bridge === undefined) {
      land(null);
      return;
    }

    const readGeneration = generation.current;
    void bridge.invoke(BRIDGE_CHANNEL_NAMES.prefsState, { rails: true }).then(
      (reply) => {
        const value = railsOf(reply);
        const current = generation.current === readGeneration;
        if (value !== null && current) show(value);
        land(value !== null && current ? value : null);
      },
      () => land(null),
    );
    return () => {
      generation.current += 1;
      // Whatever the bridge holds now is not what this read was about: choices
      // parked against it are answered from the local value so their promises
      // cannot be left pending by an unmount or a bridge swap.
      land(null);
    };
  }, [bridge, show, write]);

  const choose = useCallback(
    (choice: RailChoice): Promise<boolean> => {
      if (beforeRead.done) {
        const base = choice.kind === "reset" ? DEFAULT_RAIL_VISIBILITY : latest.current;
        return write(choice.kind === "reset" ? base : flipped(base, choice.side));
      }

      return new Promise<boolean>((settle) => {
        beforeRead.waiting.push({ choice, settle });
      });
    },
    [beforeRead, write],
  );

  return {
    visibility,
    status,
    toggle: (side: RailSide): Promise<boolean> => choose({ kind: "toggle", side }),
    reset: (): Promise<boolean> => choose({ kind: "reset" }),
    retry: (): Promise<boolean> => write(latest.current),
  };
}
