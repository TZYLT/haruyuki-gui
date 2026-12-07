/**
 * The desktop shell's binding between the render-math preference and the page
 * layer's provider.
 *
 * The state machine lives in `./render-math-preference.ts` and the context lives
 * in `@haruyuki/ui`; this module is the one place they meet. It creates one store
 * per window from the preload bridge, paints the reading the host has stated
 * (never a requested one), and hands the page layer's provider a value or
 * `undefined`.
 *
 * Why `undefined` is a whole case
 *   A window with no preload bridge cannot read, write or confirm anything. The
 *   page layer draws the build default and no switch for `undefined`, which is
 *   the honest answer for a shell that has no preference store; an inert switch
 *   would claim a setting exists and do nothing when used.
 *
 * Why the boot value is handed to the store rather than painted here
 *   The main process already read the preferences file, so its value is a stated
 *   fact from the first frame. Putting it in the store keeps one answer to "what
 *   is known", and the read at open confirms it instead of replacing it.
 */

import { useEffect, useState, type ReactElement, type ReactNode } from "react";

import { RenderMathProvider, type RenderMathReading } from "@haruyuki/ui";

import { reportDiagnostic } from "./diagnostics.js";
import {
  createPrefsRenderMathPort,
  createRenderMathPreference,
  type RenderMathPreference,
} from "./render-math-preference.js";

/** The one member of the preload surface this module uses. */
export interface RenderMathBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** Props of {@link RenderMathHost}. */
export interface RenderMathHostProps {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: RenderMathBridge | null;
  /**
   * The value the boot URL carried, or `null` when it carried none.
   *
   * `null` rather than `undefined` because the caller reads a query parameter:
   * "the URL had no `math` parameter" is a fact the caller states, while
   * `undefined` would be the absence of a decision.
   */
  readonly initial: boolean | null;
  /** The subtree that may read the preference. */
  readonly children: ReactNode;
}

/**
 * Create one window's store over the preload bridge.
 *
 * @param bridge the preload bridge
 * @param initial the boot value, or `null` when the URL carried none
 * @returns the store, already subscribed to nothing and not yet opened
 */
function createStore(bridge: RenderMathBridge, initial: boolean | null): RenderMathPreference {
  return createRenderMathPreference({
    port: createPrefsRenderMathPort({
      invoke: (channel, payload) => bridge.invoke(channel, payload),
    }),
    // The preference's sink carries a string detail; the diagnostic sink here
    // takes a structured record, so the message travels as one field.
    log: (code, detail) => {
      reportDiagnostic(code, detail === undefined ? undefined : { message: detail });
    },
    ...(initial === null ? {} : { initial }),
  });
}

/**
 * Own one store for the window and offer it to every route.
 *
 * @param props the bridge, the boot value and the subtree
 * @returns the provider element
 */
export function RenderMathHost({ bridge, initial, children }: RenderMathHostProps): ReactElement {
  const [reading, setReading] = useState<RenderMathReading | undefined>(undefined);

  useEffect(() => {
    if (bridge === null) {
      setReading(undefined);

      return;
    }

    const created = createStore(bridge, initial);

    /** Paint what the host has said, never what a click asked for. */
    const paint = (): void => {
      setReading({
        render: created.render,
        known: created.known,
        failure: created.failure,
        onChange: (next) => {
          void created.set(next);
        },
      });
    };

    const unsubscribe = created.subscribe(paint);

    paint();
    void created.open();

    return () => {
      unsubscribe();
      created.dispose();
      setReading(undefined);
    };
  }, [bridge, initial]);

  return (
    <RenderMathProvider value={bridge === null ? undefined : reading}>
      {children}
    </RenderMathProvider>
  );
}
