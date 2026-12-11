/**
 * The disposers the shell's teardown runs, in the order the routes need.
 *
 * The command lifecycle is the shell's only guaranteed teardown call, so the
 * session's subscriptions and every IPC channel are released from there. Three
 * of those channels are registered after the lifecycle exists -- they answer
 * requests whose authorisation hook the lifecycle owns -- so their disposers
 * are filed into cells that the lifecycle's teardown reads rather than captured
 * when it is built.
 *
 * The order is split in two on purpose: the two route registrars have to be
 * released before the session they write into, and the IPC channels after it.
 * One call for both halves would let a route unregister after the store it
 * serves has already gone quiet, which is the ordering this file exists to keep
 * visible.
 */

/** One route's teardown, filled once the route has registered. */
export interface ChannelDisposer {
  current: (() => void) | null;
}

/** Every IPC channel and route registrar this shell can release. */
export interface ChannelDisposers {
  readonly claim: ChannelDisposer;
  readonly settings: ChannelDisposer;
  readonly usage: ChannelDisposer;
  readonly quota: ChannelDisposer;
  readonly workspaceTree: ChannelDisposer;
  readonly queueRemove: ChannelDisposer;
  readonly contextLimit: ChannelDisposer;
  readonly conversationWrite: ChannelDisposer;
  readonly conversationModel: ChannelDisposer;
  readonly contextPending: ChannelDisposer;
  readonly conversationCommands: ChannelDisposer;
  readonly messageSearch: ChannelDisposer;
  /** Release the registrar-backed routes; runs before the session is disposed. */
  disposeRoutes(): void;
  /** Release the IPC channels; runs after the session is disposed. */
  disposeChannels(): void;
}

/** @returns a cell whose teardown nothing has filed yet */
function createDisposer(): ChannelDisposer {
  return { current: null };
}

/**
 * Run one cell's teardown, once.
 *
 * Cleared after the call: a second teardown of the same channel is a no-op, and
 * a disposer that kept its function would run an unregister twice.
 *
 * @param cell the cell to empty
 */
function dispose(cell: ChannelDisposer): void {
  cell.current?.();
  cell.current = null;
}

/** @returns the shells' channel disposers, none of them filled yet */
export function createChannelDisposers(): ChannelDisposers {
  const claim = createDisposer();
  const settings = createDisposer();
  const usage = createDisposer();
  const quota = createDisposer();
  const workspaceTree = createDisposer();
  const queueRemove = createDisposer();
  const contextLimit = createDisposer();
  const conversationWrite = createDisposer();
  const conversationModel = createDisposer();
  const contextPending = createDisposer();
  const conversationCommands = createDisposer();
  const messageSearch = createDisposer();

  return {
    claim,
    settings,
    usage,
    quota,
    workspaceTree,
    queueRemove,
    contextLimit,
    conversationWrite,
    conversationModel,
    contextPending,
    conversationCommands,
    messageSearch,
    disposeRoutes(): void {
      dispose(conversationCommands);
      dispose(messageSearch);
    },
    disposeChannels(): void {
      dispose(claim);
      dispose(settings);
      dispose(usage);
      dispose(quota);
      dispose(workspaceTree);
      dispose(queueRemove);
      dispose(contextLimit);
      dispose(conversationWrite);
      dispose(conversationModel);
      dispose(contextPending);
    },
  };
}
