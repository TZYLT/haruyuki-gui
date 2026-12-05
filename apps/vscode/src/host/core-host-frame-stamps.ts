/**
 * The value frames are stamped with when they arrive.
 *
 * A frame listener runs when the frame reaches it, which is not necessarily the
 * moment the host took the frame off the pipe. A consumer that needs to know
 * which connection a frame arrived on registers a supplier here; the host reads
 * it once per accepted frame and carries the value to every listener. Keeping
 * the registry in its own module leaves the pipe class to the pipe, and the host
 * never reads the value: it is opaque to this module.
 */

/** One host's frame stamp registrations. */
export interface FrameStamps {
  /**
   * Register the supplier that answers for each accepted frame.
   *
   * A later registration replaces an earlier one.
   *
   * @param stamp what to read for each accepted frame
   * @returns a release that clears this registration; idempotent
   */
  register(stamp: () => unknown): () => void;
  /** @returns the value for one accepted frame, or `undefined` when none is registered */
  read(): unknown;
}

/** @returns an empty registry */
export function createFrameStamps(): FrameStamps {
  let stamp: (() => unknown) | null = null;

  return {
    register(next) {
      stamp = next;

      return () => {
        if (stamp === next) stamp = null;
      };
    },
    read() {
      try {
        return stamp?.() ?? undefined;
      } catch {
        // A supplier that cannot answer costs this frame, never the pipe: the
        // listener sees no stamp and its consumer drops the frame.
        return undefined;
      }
    },
  };
}
