/**
 * The causal judgement the release case makes about the engine double's log.
 *
 * Why this is not a count comparison
 *   The case used to compare a total sync count taken before the release with one
 *   taken after a fixed wait. A total is the wrong instrument for the question,
 *   because two different facts produce the same +1: a request the child had
 *   already issued before the baseline was sampled lands after it, and a request
 *   the child issues on a replacement connection after the release is a new one.
 *   The remote log that motivated this change recorded only totals and no
 *   connection ids, so it cannot say which of the two happened; it is not
 *   evidence for either. What it does establish is that a total cannot answer the
 *   question, which is why the log now carries connections and this module reads
 *   them.
 *
 *   What can tell the two apart is the connection. The double logs which socket
 *   carried each frame, which connections it opened, when it decided to close
 *   them, and when each close finished. That is enough to ask the precise
 *   question: *after the marker closed a generation of connections, did the child
 *   open a replacement and ask again?* A queued frame on the old connection is
 *   not a replacement, and a frame the child issued before the close is not an
 *   answer to the loss.
 *
 * Why a marker batch and not the last closed line
 *   One marker observation closes every socket open at that moment, and the double
 *   writes one `closed` line per socket. Those consecutive lines are one event,
 *   so they are read as a batch; taking only the final line of the batch would
 *   leave its other connections out of the closed set and a frame still in flight
 *   on one of them would be misread as a new request.
 *
 *   Which batch is the release boundary is decided by the marker content, not by
 *   position. The case rewrites the marker more than once, and each rewrite is its
 *   own batch with its own value; the value the case wrote is what identifies the
 *   rewrite under test. Selecting by position would pick up whichever batch
 *   happened to be last in the log, which is not necessarily the one this
 *   assertion is about.
 *
 * Why line order and not timestamps
 *   Every line is appended by the same process with `appendFileSync`, one call per
 *   line, in the order the events happened. That makes the file's line order the
 *   causal order. Two lines can share a millisecond, and a comparison on `at`
 *   would then be unable to order them; a comparison on the line index cannot
 *   fail that way. The `at` field is kept for humans reading the log, and nothing
 *   in this module compares it.
 */

/** One parsed line of the double's log. */
export type LogLine = Readonly<Record<string, unknown>>;

/** What the log says about one marker batch and the frames after it. */
export interface LogFacts {
  /** One line per parsed entry, in file order. */
  readonly lines: readonly LogLine[];
  /**
   * The index of the last line of the batch that observed {@link closedMarker},
   * or `-1` when no batch recorded that value.
   */
  readonly lastCloseIndex: number;
  /** Every connection that batch closed. */
  readonly closedConnections: ReadonlySet<number>;
  /** The marker content the batch recorded, or `null` when no batch matched. */
  readonly closedMarker: string | null;
  /** Frames received after that batch's boundary lines. */
  readonly framesAfterBoundary: readonly { readonly index: number; readonly line: LogLine }[];
}

/** Read one log line's numeric field, or `null`. */
function numberOf(line: LogLine, field: string): number | null {
  const value = line[field];

  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** One batch: the `closed` lines one marker observation wrote, as [start, end]. */
interface Batch {
  readonly start: number;
  readonly end: number;
  readonly marker: string | null;
}

/**
 * Group the `closed` lines into the batches they were written in.
 *
 * The double writes one line per observation, listing the connections it closed,
 * so a batch is one line. The grouping is by marker content and adjacency: two
 * `closed` lines next to each other are one observation, and the value they
 * record is what tells the case's rewrites apart.
 *
 * @param lines the parsed log, in file order
 * @returns the batches, in file order
 */
function batchesOf(lines: readonly LogLine[]): Batch[] {
  const batches: Batch[] = [];

  for (const [index, line] of lines.entries()) {
    if (line["event"] !== "closed") continue;

    const previous = batches.at(-1);

    if (previous !== undefined && previous.end === index - 1) {
      batches[batches.length - 1] = { ...previous, end: index };

      continue;
    }

    const marker = line["marker"];

    batches.push({
      start: index,
      end: index,
      marker: typeof marker === "string" ? marker : null,
    });
  }

  return batches;
}

/** The connection ids one `closed` line reports, whatever shape it used. */
function connectionsOf(line: LogLine): readonly number[] {
  // The current shape: one line per observation carrying the whole batch.
  const listed = line["connections"];

  if (Array.isArray(listed)) {
    return listed.filter((value): value is number => typeof value === "number");
  }

  // The per-socket shape, kept so a log written by an older double still reads.
  const single = numberOf(line, "connection");

  return single === null ? [] : [single];
}

/**
 * Parse the double's log and locate the batch that observed `expectedMarker`.
 *
 * @param lines the parsed log, in file order
 * @param expectedMarker the marker content the case wrote for this step
 * @returns the facts the release case needs
 */
export function readLogFacts(lines: readonly LogLine[], expectedMarker: string): LogFacts {
  // The FIRST batch that observed this marker value, not the last.
  //
  // The double creates its marker poll per connection, and each poll starts from
  // "nothing observed yet", so a connection opened after a rewrite immediately
  // records a boundary of its own for that same value. The genuine observation is
  // the one made on the connection that was open when the case wrote the marker;
  // a later boundary belongs to a connection the child opened in response to it.
  // Taking the last would let a replacement connection's own boundary hide the
  // very retry this judgement is looking for, because the frames that came before
  // it would fall above the chosen boundary.
  const batch = batchesOf(lines).find((candidate) => candidate.marker === expectedMarker);

  if (batch === undefined) {
    return {
      lines,
      lastCloseIndex: -1,
      closedConnections: new Set(),
      closedMarker: null,
      framesAfterBoundary: [],
    };
  }

  const closedConnections = new Set<number>();

  for (let index = batch.start; index <= batch.end; index += 1) {
    for (const connection of connectionsOf(lines[index] as LogLine)) {
      closedConnections.add(connection);
    }
  }

  const framesAfterBoundary: { index: number; line: LogLine }[] = [];

  for (let index = batch.end + 1; index < lines.length; index += 1) {
    const line = lines[index] as LogLine;

    // An event line has no `type`; only a logged wire frame does, and only a
    // frame can be a request.
    if (typeof line["type"] !== "string") continue;

    framesAfterBoundary.push({ index, line });
  }

  return {
    lines,
    lastCloseIndex: batch.end,
    closedConnections,
    closedMarker: batch.marker,
    framesAfterBoundary,
  };
}

/**
 * Reload syncs the child issued on a connection the marker had already closed.
 *
 * That is the whole judgement: a frame on a connection that is in the closed set
 * was already in flight on the connection the loss happened on, which is not a
 * new request; a frame on any other connection is the child answering the loss,
 * which is exactly what the release is supposed to stop.
 *
 * @param facts the parsed log
 * @returns the offending lines, in file order
 */
export function reloadSyncsOnNewConnections(facts: LogFacts): readonly LogLine[] {
  return facts.framesAfterBoundary
    .map((entry) => entry.line)
    .filter((line) => line["type"] === "sync")
    .filter((line) => {
      const connection = numberOf(line, "connection");

      // A frame with no connection id cannot be attributed. Treating it as new
      // is the conservative reading: the case must not go green on a line it
      // cannot place.
      return connection === null || !facts.closedConnections.has(connection);
    });
}

/**
 * Why the empty result above must be earned rather than assumed.
 *
 * A log with no matching batch, or a batch whose closes never completed, would
 * satisfy "no sync on a new connection" for the wrong reason: nothing was ever
 * closed for this rewrite, so there was nothing for the child to react to. These
 * checks are the preconditions a release case states explicitly, so a vacuous
 * pass is a failure with a message that names the missing fact.
 *
 * @param facts the parsed log
 * @param expectedMarker the marker content the case wrote
 * @returns one message per missing precondition; empty when all hold
 */
export function preconditionsMissing(facts: LogFacts, expectedMarker: string): readonly string[] {
  const problems: string[] = [];

  if (facts.lastCloseIndex < 0) {
    problems.push(
      `no close batch recorded marker ${JSON.stringify(
        expectedMarker,
      )}: the marker rewrite was never observed, so nothing was released`,
    );

    return problems;
  }

  if (facts.closedMarker !== expectedMarker) {
    problems.push(
      `the close batch records marker ${JSON.stringify(
        facts.closedMarker,
      )}, not ${JSON.stringify(expectedMarker)}`,
    );
  }

  // Every connection the batch covered has to have finished closing. Until then
  // a frame on it may still arrive, and it would be indistinguishable from a
  // frame the child issued on a new connection.
  const completed = new Set<number>();

  for (let index = facts.lastCloseIndex + 1; index < facts.lines.length; index += 1) {
    const line = facts.lines[index] as LogLine;

    if (line["event"] !== "close-complete") continue;

    const connection = numberOf(line, "connection");

    if (connection !== null) completed.add(connection);
  }

  for (const connection of facts.closedConnections) {
    if (completed.has(connection)) continue;

    problems.push(
      `connection ${String(connection)} was closed by the batch but never reported close-complete`,
    );
  }

  return problems;
}

/**
 * Connections seen after the boundary that the batch did not close.
 *
 * Not an assertion on its own: a release case may legitimately see the child open
 * a fresh connection for reasons of its own. It is reported so a failure's message
 * can say whether a replacement connection existed at all.
 *
 * @param facts the parsed log
 * @returns the connection ids seen after the boundary that are not closed ones
 */
export function newConnectionsAfterBoundary(facts: LogFacts): readonly number[] {
  const seen = new Set<number>();

  for (const entry of facts.framesAfterBoundary) {
    const connection = numberOf(entry.line, "connection");

    if (connection === null) continue;
    if (facts.closedConnections.has(connection)) continue;

    seen.add(connection);
  }

  return [...seen];
}
