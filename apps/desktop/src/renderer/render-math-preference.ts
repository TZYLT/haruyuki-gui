/**
 * The desktop shell's render-math preference: whether a Markdown answer's
 * formulas are typeset, and what the window asks the host to store.
 *
 * Why the host owns the value
 *   Typing formulas is a display choice, but where it is remembered is not a
 *   page's business: the window can reload, several windows share one profile,
 *   and the only process that can write the preferences file is the main
 *   process. This module therefore never touches storage. It reads through a port
 *   at page open, writes through the same port when the reader toggles, and
 *   reports what the host said it stored.
 *
 * Why a toggle is not painted at once
 *   The write may be refused -- the preferences subsystem is not assembled, the
 *   file is read-only, the request never reached a handler. A window that flipped
 *   the switch on the click and repaired itself afterwards would show a state
 *   that was never stored, and the reader would reasonably believe it. So the
 *   requested value is sent and the painted value stays as it was until the host
 *   reads back what it actually holds. A failure keeps the previous state and
 *   carries the host's own sentence, because only the host can say which refusal
 *   happened.
 *
 * Why a late answer is dropped
 *   Two things can be in flight for one preference: the read that opened the
 *   page, and a change the reader made before that read landed. Both carry a
 *   sequence; an answer whose sequence is no longer the newest belongs to a state
 *   that has already been replaced, so applying it would flip the page back to a
 *   value nobody is looking at any more.
 *
 * Why the port is injected rather than imported
 *   The IPC pair this preference rides is the shell's own channel table, and that
 *   table is closed by design: only the main process may widen it. Keeping the
 *   transport out of this module means the preference's semantics -- default,
 *   readback, refusal, staleness -- are testable without Electron, and
 *   {@link createPrefsRenderMathPort} is the one place that names the channel, so
 *   the composition root binds a real bridge and nothing else.
 */

import { DEFAULT_RENDER_MATH } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/**
 * The sentence shown when a write was refused without one of its own.
 *
 * A host that answers with a message wins: its sentence can name the file, the
 * channel or the permission that failed. This fallback exists for the arm that
 * carries no text at all, and it says only what is certainly true -- the setting
 * was not stored.
 */
export const RENDER_MATH_SAVE_FAILED = "Your formula setting could not be saved.";

/** What one read or write answer may carry; anything else is ignored. */
interface PreferenceReply {
  readonly ok?: unknown;
  readonly render?: unknown;
  readonly message?: unknown;
}

/**
 * The persistence seam the shell supplies.
 *
 * `read` answers the stored value (the host's reply shape, unvalidated);
 * `write` asks for one. A rejection is treated exactly like a refusal, so a port
 * built over a transport that throws needs no special handling here.
 */
export interface RenderMathPreferencePort {
  /** Read the stored preference; `{ ok: true, render: boolean }` is the answer shape. */
  read(): Promise<unknown>;
  /** Ask the host to store `render`; `{ ok: true }` or `{ ok: false, message }` answers. */
  write(render: boolean): Promise<unknown>;
}

/** What {@link createRenderMathPreference} needs. */
export interface RenderMathPreferenceOptions {
  /** Where the host stores the value and what it answers. */
  readonly port: RenderMathPreferencePort;
  /**
   * The value the boot URL carried, or `undefined` when it carried none.
   *
   * The main process reads the preferences file before the window loads, so a
   * stored choice already exists when the first frame is painted. Handing it in
   * means that first frame is the reader's choice rather than the build default,
   * and the read at page open becomes a confirmation. `undefined` means nothing
   * is stored yet, which is a different fact from a stored `false`.
   */
  readonly initial?: boolean | null;
  /** Diagnostic sink for a failed read; receives a code, never a value. */
  readonly log?: (code: string, detail?: string) => void;
}

/** The two facts a surface draws, as one value. */
export interface RenderMathSnapshot {
  /** The state the host last read back. */
  readonly render: boolean;
  /** The host's sentence for the last refused write, or `null`. */
  readonly failure: string | null;
}

/**
 * The preference as the page draws it.
 *
 * `subscribe` plus `snapshot` is exactly the pair a React host hands to
 * `useSyncExternalStore`: the snapshot object changes only when one of the two
 * facts does, so a render is never triggered by a read of the same value.
 * `set` resolves with the state the host read back, which is what a caller may
 * paint -- not `next`.
 */
export interface RenderMathPreference extends RenderMathSnapshot {
  /** Whether the drawn value is one the host stated. */
  readonly known: boolean;
  /** Be told when `render` or `failure` changes; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** The drawn pair, stable until one of the two facts changes. */
  snapshot(): RenderMathSnapshot;
  /** Read the stored value once, at page open. Never rejects. */
  open(): Promise<void>;
  /**
   * Ask the host to store one value.
   *
   * @param render the requested state
   * @returns the state the host read back: unchanged on a refusal, the stored
   *   value on success
   */
  set(render: boolean): Promise<boolean>;
  /** Drop the replies still travelling. Idempotent. */
  dispose(): void;
}

/** @param reply an untrusted answer @returns the boolean it states, or `null` */
function storedRender(reply: unknown): boolean | null {
  if (typeof reply !== "object" || reply === null) return null;

  const record = reply as PreferenceReply;

  return record.ok === true && typeof record.render === "boolean" ? record.render : null;
}

/** @param reply an untrusted answer @returns whether it reports success */
function accepted(reply: unknown): boolean {
  return typeof reply === "object" && reply !== null && (reply as PreferenceReply).ok === true;
}

/** @param reply an untrusted answer @returns the host's sentence, if it carried one */
function refusalSentence(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return null;

  const message = (reply as PreferenceReply).message;

  return typeof message === "string" && message.trim().length > 0 ? message : null;
}

/**
 * Create one window's view of the preference.
 *
 * @param options the host port, the boot value and the diagnostic sink
 * @returns the handle a React host keeps for the window's lifetime
 */
export function createRenderMathPreference(
  options: RenderMathPreferenceOptions,
): RenderMathPreference {
  const { port, log } = options;
  const listeners = new Set<() => void>();

  // The boot URL is a fact the main process already read, so it counts as stated
  // rather than as the default. A window loaded without one starts from the page
  // layer's default, which is also the value a Markdown block promises.
  const booted = options.initial;
  let render = typeof booted === "boolean" ? booted : DEFAULT_RENDER_MATH;
  let known = typeof booted === "boolean";
  let failure: string | null = null;
  let disposed = false;

  // Every read and every write takes a number. An answer is applied only while
  // its number is still the newest, which is what keeps a late reply from
  // undoing a newer change.
  let sequence = 0;

  /** The object a surface reads; replaced only when one of the facts changes. */
  let cached: RenderMathSnapshot = { render, failure };

  /** Republish the drawn pair and tell every listener. */
  function publish(): void {
    cached = { render, failure };

    for (const listener of listeners) {
      listener();
    }
  }

  /** Apply a state the host read back, if it is still the newest answer. */
  function adopt(reply: unknown, mine: number): void {
    if (disposed || mine !== sequence) return;

    const stored = storedRender(reply);

    // A reply that states nothing usable is not a preference: keeping the value
    // in hand is the only honest reading, and it is what the page already shows.
    // It is also not an answer, so `known` stays as it was.
    if (stored === null) return;

    // The value matched the default, but that is now a stated fact rather than a
    // guess: the surface stops explaining the default even though nothing moved.
    if (stored === render) {
      if (known) return;

      known = true;
      publish();

      return;
    }

    render = stored;
    known = true;
    publish();
  }

  /** Best-effort call that turns a rejection into the same "no answer" shape. */
  async function ask(call: () => Promise<unknown>): Promise<unknown> {
    try {
      return await call();
    } catch (error: unknown) {
      log?.("RENDER_MATH_PREFERENCE_FAILED", error instanceof Error ? error.message : undefined);

      return undefined;
    }
  }

  return {
    get render(): boolean {
      return render;
    },

    get known(): boolean {
      return known;
    },

    get failure(): string | null {
      return failure;
    },

    snapshot(): RenderMathSnapshot {
      return cached;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async open(): Promise<void> {
      const mine = ++sequence;

      adopt(await ask(() => port.read()), mine);
    },

    async set(next: boolean): Promise<boolean> {
      const mine = ++sequence;

      // A new attempt retires the previous sentence: the failure belongs to the
      // write it reported, and leaving it under a fresh attempt would describe a
      // refusal the reader has already moved past.
      if (failure !== null) {
        failure = null;
        publish();
      }

      const reply = await ask(() => port.write(next));

      // A newer request owns the preference now; this write may still have been
      // stored, but reporting it would overwrite a state the reader asked for
      // afterwards.
      if (disposed || mine !== sequence) return render;

      if (!accepted(reply)) {
        failure = refusalSentence(reply) ?? RENDER_MATH_SAVE_FAILED;
        publish();

        return render;
      }

      // The write said yes; only a fresh read says *what* was stored, and the
      // requested value is not evidence. `next` is never painted from here.
      const readMine = ++sequence;
      const stored = await ask(() => port.read());

      if (disposed || readMine !== sequence) return render;

      if (storedRender(stored) === null) {
        // Stored but unreadable is still a setting the reader cannot see: the
        // page keeps its previous state and says so, rather than claiming a
        // change it cannot confirm.
        failure = RENDER_MATH_SAVE_FAILED;
        publish();

        return render;
      }

      adopt(stored, readMine);

      return render;
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** The bridge slice the production port uses. */
export interface RenderMathBridgeLike {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The switch inside a preferences reply, or `null` when it states nothing. */
function replyRenderMath(reply: unknown): boolean | null {
  if (typeof reply !== "object" || reply === null) return null;

  const record = reply as { readonly ok?: unknown; readonly renderMath?: unknown };

  if (record.ok !== true) return null;
  if (typeof record.renderMath !== "object" || record.renderMath === null) return null;

  const render = (record.renderMath as { readonly render?: unknown }).render;

  return typeof render === "boolean" ? render : null;
}

/**
 * The shell's production port: the preferences channel pair, narrowed here.
 *
 * One place translates between the channel's body (`{ renderMath: { render } }`)
 * and the preference's own answer (`{ ok, render }`), so the state machine above
 * stays about readback rather than about a wire shape. A channel that refuses or
 * answers nothing usable becomes `{ ok: false }`, which is exactly what a read
 * that changes nothing and a write that was not stored look like.
 *
 * The read after a successful write goes through the same channel again rather
 * than reusing the write's reply: the store flushed the value, and the state
 * channel is the one route that reports what the *store* holds.
 *
 * @param bridge the preload bridge, or a fake with the same `invoke` in a test
 * @returns the port {@link createRenderMathPreference} takes
 */
export function createPrefsRenderMathPort(bridge: RenderMathBridgeLike): RenderMathPreferencePort {
  return {
    async read(): Promise<unknown> {
      const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.prefsState);
      const render = replyRenderMath(reply);

      return render === null ? { ok: false } : { ok: true, render };
    },

    async write(render: boolean): Promise<unknown> {
      const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.prefsSave, {
        renderMath: { render },
      });

      const stored = replyRenderMath(reply);

      if (stored !== null) return { ok: true, render: stored };

      const message =
        typeof reply === "object" && reply !== null
          ? (reply as { readonly message?: unknown }).message
          : undefined;

      return {
        ok: false,
        ...(typeof message === "string" && message.trim().length > 0 ? { message } : {}),
      };
    },
  };
}
