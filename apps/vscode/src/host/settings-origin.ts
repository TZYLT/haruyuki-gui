/**
 * Where the settings page's scope comes from: the conversation pane it was
 * opened from, as the panel host confirmed that pane.
 *
 * Why the page cannot answer this itself
 *   A VS Code settings document is a sibling of the conversation, not its child.
 *   It holds no conversation feed, so the pair it draws has to be the host's
 *   fact. The host has two facts available: the window's own conversation, and
 *   the pane a page was requested from. The second is the one that matters when
 *   a document asks for the settings page -- the reader is looking at that
 *   conversation -- and it is the one this module keeps.
 *
 * Why the home and generation are part of the capture
 *   A pair alone can outlive the home it was confirmed in: an adopted home reuses
 *   agent ids for different agents, and a page bound to the old one would read
 *   another engine's record. The pane's home is therefore captured beside the
 *   pair, and the capture is only good while the shell still serves that home and
 *   the connection has not gone back behind the moment of capture. A home change
 *   revokes it outright: the page then draws its "open a conversation" state
 *   until a pane is followed again, rather than falling back to a scope nobody
 *   asked for.
 *
 *   The generation is not an equality test. A child restart moves it while the
 *   pane stays exactly what it was, and the repository's own behaviour is to
 *   repeat the verified pair across a restart. It is a floor instead: a
 *   connection that reports a generation behind the capture is not the one the
 *   pane was confirmed against, and the capture is revoked.
 *
 * Why "no pane followed" is not an error
 *   The settings command can open the page with no conversation tab in front
 *   (the command palette, the status bar). There is no originating pane, so the
 *   controller's own verified conversation answers instead; that is a different
 *   state from a capture that went stale, and the two are distinguished here so
 *   only the stale one revokes the page's scope.
 */

/** The conversation pane a settings page was opened from, as the panel host confirmed it. */
export interface SettingsOriginPane {
  /**
   * The engine home the pane was opened in, when that was already known.
   *
   * A conversation tab can be asked for before the persisted home has been read
   * (a restored window opens its pages first). The pair is still the pane's; the
   * home is simply not yet a fact, and claiming the default home here would make
   * every such pane stale the moment the stored one loads.
   */
  readonly home?: string;
  /** The agent the pane's conversation belongs to. */
  readonly agentId: string;
  /** The conversation the pane shows. */
  readonly conversationId: string;
}

/** The live connection an origin is checked against. */
export interface SettingsOriginFacts {
  /** The home, generation and phase the shell is serving right now. */
  connection(): { readonly home: string; readonly generation: number; readonly phase: string };
  /** Normalize a home the way the connection's own token does. */
  canonicalHome(home: string): string;
  /** Diagnostic sink; never handed a path or an id. */
  log?(code: string): void;
}

/**
 * What the settings document may draw right now.
 *
 * `none` is the no-originating-pane case and leaves the answer to the
 * controller's verified conversation. `stale` is a capture that no longer names
 * the live connection: it is a revocation, not a fallback.
 */
export type SettingsOriginReading =
  | { readonly state: "none" }
  | { readonly state: "current"; readonly scope: SettingsOriginPane }
  | { readonly state: "stale" };

/** The settings scope cell the controller reads at each context answer. */
export interface SettingsOrigin {
  /**
   * Follow one originating pane, or clear the capture when there is none.
   *
   * @param pane the pane the page was requested from, or `null` for none
   * @returns whether the subject changed, so the caller knows to push context
   */
  follow(pane: SettingsOriginPane | null): boolean;
  /** Forget the capture; a home change owns a new verification. */
  clear(): boolean;
  /** The capture as the live connection sees it, at call time. */
  reading(): SettingsOriginReading;
  /**
   * The engine home and generation a compaction request may be stamped with.
   *
   * The live connection's own token while this scope still names its home, so
   * the request and the host's fence cannot disagree about which activation is
   * being served. `null` when no engine is connected or the capture is stale:
   * the pair can outlive a restart, an engine to read cannot.
   */
  compactionScope(): { readonly home: string; readonly generation: number } | null;
}

/** A captured pane and the connection moment it was captured in. */
interface Capture {
  readonly pane: SettingsOriginPane;
  readonly generation: number;
}

/** A non-negative safe integer generation, or `null`. */
function generationOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Build the settings scope cell.
 *
 * @param facts the live connection and the home normalization the shell uses
 * @returns the cell the settings link and the compaction verbs read
 */
export function createSettingsOrigin(facts: SettingsOriginFacts): SettingsOrigin {
  let capture: Capture | null = null;
  /** Whether the current stale capture was already reported, so it logs once. */
  let reported = false;
  /** Whether `follow` ever saw a pane, for the same one-line report. */
  let followed = false;

  /**
   * Capture a pane with the connection it was confirmed in.
   *
   * A pane is captured even when the shell is not connected yet: the capture is
   * only read through {@link reading}, which reports it stale until the live
   * connection names the same home and generation.
   */
  function follow(pane: SettingsOriginPane | null): boolean {
    if (pane === null) return clear();

    const generation = generationOf(facts.connection().generation) ?? -1;
    const next: Capture = { pane, generation };
    const changed =
      capture === null ||
      capture.pane.home !== pane.home ||
      capture.pane.agentId !== pane.agentId ||
      capture.pane.conversationId !== pane.conversationId ||
      capture.generation !== generation;

    capture = next;
    reported = false;
    followed = true;

    return changed;
  }

  function clear(): boolean {
    if (capture === null) return false;

    capture = null;
    reported = false;

    return true;
  }

  /**
   * Whether the captured pane still names the home this shell serves.
   *
   * @param live the connection read at call time
   * @param captured the capture being checked
   * @returns whether the known home is the same and the generation has not rewound
   */
  function stillLive(
    live: { readonly home: string; readonly generation: number; readonly phase: string },
    captured: Capture,
  ): boolean {
    if (live.home === "") return false;

    const generation = generationOf(live.generation);

    if (generation === null || generation < captured.generation) return false;

    const home = captured.pane.home;

    return home === undefined || facts.canonicalHome(home) === live.home;
  }

  function reading(): SettingsOriginReading {
    if (capture === null) return { state: "none" };

    let live: { readonly home: string; readonly generation: number; readonly phase: string };

    try {
      live = facts.connection();
    } catch {
      return { state: "stale" };
    }

    if (stillLive(live, capture)) return { state: "current", scope: capture.pane };

    // One line per capture, not one per read: a stale capture is read on every
    // context answer, and a settings page left open must not become a log tap.
    if (!reported && followed) {
      reported = true;

      try {
        facts.log?.("SETTINGS_ORIGIN_STALE");
      } catch {
        // A diagnostic sink is not allowed to fail the scope answer.
      }
    }

    return { state: "stale" };
  }

  function compactionScope(): { readonly home: string; readonly generation: number } | null {
    const state = reading();

    if (state.state === "stale") return null;

    let live: { readonly home: string; readonly generation: number; readonly phase: string };

    try {
      live = facts.connection();
    } catch {
      return null;
    }

    if (live.phase !== "connected" || live.home === "") return null;

    const generation = generationOf(live.generation);

    return generation === null ? null : { home: live.home, generation };
  }

  return { follow, clear, reading, compactionScope };
}

/** The pair the settings coordinator reports to an open document. */
export interface SettingsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** Everything the session cell reads from the controller. */
export interface SettingsSessionDeps {
  /** The connection the shell is serving, read at call time. */
  connection(): { readonly home: string; readonly generation: number; readonly phase: string };
  /** Normalize a home the way the connection's token does. */
  canonicalHome(home: string): string;
  /** The window's own verified conversation, when no pane was followed. */
  windowIdentity(): SettingsScope | null;
  /** Whether a home change or a dead core makes every scope unavailable. */
  unavailable(): boolean;
  /** Tell every open settings document that the subject moved. */
  notify(): void;
  /** Diagnostic sink; never handed a path or an id. */
  log?(code: string): void;
}

/** The settings page's subject, as the controller reads it. */
export interface SettingsSession {
  /** The pair the settings coordinator should report right now. */
  identity(): SettingsScope | null;
  /** Follow one originating pane, telling open documents when it moved. */
  follow(pane: SettingsOriginPane | null): void;
  /** Forget the capture; a home change owns a new verification. */
  clear(): void;
  /** The live engine home and generation a compaction request may carry. */
  compactionScope(): { readonly home: string; readonly generation: number } | null;
}

/**
 * Build the session cell the controller wires into the settings coordinator.
 *
 * Why this is beside the origin rather than in the composition root
 *   The controller is at its file-size limit and this record is one concern: the
 *   subject a settings document draws, and when it is revoked. Keeping the rule
 *   -- a followed pane answers while it names the live connection, otherwise the
 *   window's own conversation does -- in the module that captures the pane is
 *   what makes the revocation readable in one place.
 *
 * @param deps the live connection, the window's pair and the push
 * @returns the identity, capture and compaction-scope readings
 */
export function createSettingsSession(deps: SettingsSessionDeps): SettingsSession {
  const origin = createSettingsOrigin({
    connection: deps.connection,
    canonicalHome: deps.canonicalHome,
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  return {
    identity() {
      if (deps.unavailable()) return null;

      const reading = origin.reading();

      if (reading.state === "stale") return null;

      return reading.state === "current"
        ? { agentId: reading.scope.agentId, conversationId: reading.scope.conversationId }
        : deps.windowIdentity();
    },
    follow(pane) {
      if (origin.follow(pane)) deps.notify();
    },
    clear() {
      if (origin.clear()) deps.notify();
    },
    compactionScope: () => origin.compactionScope(),
  };
}
