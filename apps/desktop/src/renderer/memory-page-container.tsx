/**
 * The desktop container for the shared memory page.
 *
 * ## What this module owns
 *
 * The page body in `packages/ui/src/page/memory` draws one
 * `MemoryPageInjection`: a scope, a link, three readings and the verbs a host
 * can perform. This module is the half that produces that injection on the
 * desktop: it starts the reads a pane needs, keeps the readings stamped with the
 * scope they were read for, drops an answer that belongs to another scope, and
 * turns the page's confirmed verbs into transport calls. The mapping from an
 * answer to a drawable state lives beside this file in `./memory-page-state.js`.
 *
 * ## Why the transport is injected
 *
 * `createMemoryTransport` is built once per pane from the claim that pane's bind
 * issued, and it never re-reads a claim it was not given. A container that built
 * its own transport would need the claim, the bridge and the retry policy, all of
 * which are the host's. So this module takes the transport as a value and tests
 * it with a fake; the real bridge never appears here.
 *
 * ## Why a reading keeps its own scope
 *
 * A scope switch and a reconnect both arrive as a render where the pane names a
 * new scope while the readings still describe the previous one. Drawing them
 * under the new scope would present one home's, one agent's or one connection's
 * files as another's. The container therefore never re-stamps an existing
 * reading: it clears the data, keeps the old stamp, and lets the page name the
 * reason. When the answer for the new scope lands, the reading is stamped with
 * the scope it was actually read under. Late answers from a scope the pane has
 * left are dropped rather than applied to the scope now on screen.
 *
 * ## Why a mutation is sent only from the page's confirmed act
 *
 * The route requires the page's own `confirm: true` for a write and for a
 * delete, and the shared page asks for that confirmation in place: arming one of
 * those verbs opens a second block, and only "confirm" in that block reaches
 * `writes.saveFile` / `writes.deleteFile`. Those two functions are the only
 * mutation paths in this module, and the flag they send is the in-place second
 * confirmation that has just happened -- never a default, and never anything a
 * read, a reload or a render can reach. A test pins that nothing is sent before
 * the second click.
 *
 * ## Where the body comes from
 *
 * The shared body and its injection come from the `@haruyuki/ui` page entry, not
 * from a source-relative path into the renderer package. A shell that mounts this
 * page therefore depends on what the package publishes rather than on where the
 * page's directory happens to sit.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { MemoryPage, memoryScopeKeyOf } from "@haruyuki/ui";
import type {
  MemoryAck,
  MemoryLink,
  MemoryPageInjection,
  MemoryReadActions,
  MemoryScope,
  MemoryTranslator,
  MemoryVersionReader,
  MemoryWriteActions,
} from "@haruyuki/ui";
import { memoryLifecycleActionsOf } from "./memory-lifecycle-actions.js";
import {
  fileStateOf,
  hasReadings,
  historyStateOf,
  idleState,
  listStateOf,
  memoryDeleteAckOf,
  memoryFailureOf,
  memoryFileAtRefOf,
  memoryPaneIsReadable,
  memoryScopeOf,
  memoryTransportFailure,
  memoryUnreadableFailure,
  memoryWriteAckOf,
  type MemoryFileAtRefResult,
  type MemoryPageState,
  type MemoryPaneFacts,
} from "./memory-page-state.js";
import type { MemoryTransport } from "./memory-transport.js";

export type { MemoryPaneFacts } from "./memory-page-state.js";

/* ------------------------------------------------------------------------- */
/* The hook                                                                  */
/* ------------------------------------------------------------------------- */

/** What the container needs from its host. */
export interface MemoryPageContainerOptions {
  /** The one transport this pane's claim was built for. */
  readonly transport: MemoryTransport;
  /** The home, agent, generation and link the pane is drawing for. */
  readonly pane: MemoryPaneFacts;
  /** The copy the page draws, injected so no sentence is hard-coded here. */
  readonly t: MemoryTranslator;
}

/**
 * The page's injection plus the read the page has no surface for.
 *
 * A ref read is not drawn by the memory body: it exists for a host's compare
 * view. The controller keeps it beside the injection so the host does not build
 * a second transport, and so the six transport operations live in one module.
 */
export interface MemoryPageController {
  /** Everything the page body needs, including the history truncation flag. */
  readonly injection: MemoryPageInjection;
  /** Read one file at one revision; never rejects for a foreseeable failure. */
  readonly readFileAtRef: (request: {
    readonly path: string;
    readonly ref: string;
  }) => Promise<MemoryFileAtRefResult>;
}

/**
 * The page's own confirmation of a dangerous verb, as the transport requires it.
 *
 * The only callers of the two mutation paths below are `writes.saveFile` and
 * `writes.deleteFile`, and the shared page calls those only from its in-place
 * second confirmation. The value therefore states the act that has just
 * happened; it is not a default, and no read, reload or render path can reach
 * it.
 */
const MEMORY_CONFIRMED = true;

/**
 * Build the page injection for one pane and keep it current.
 *
 * @param options the transport, the pane facts and the copy
 * @returns the injection and the ref read
 */
export function useMemoryPageController(options: MemoryPageContainerOptions): MemoryPageController {
  const { transport, pane, t } = options;

  const scope = useMemo(() => memoryScopeOf(pane), [pane.homeId, pane.agentId, pane.generation]);
  const scopeKey = memoryScopeKeyOf(scope);
  const readable = memoryPaneIsReadable(pane);

  const [state, setState] = useState<MemoryPageState>(() => idleState(scope));

  const stateRef = useRef(state);
  const scopeRef = useRef(scope);
  const readableRef = useRef(readable);

  stateRef.current = state;
  scopeRef.current = scope;
  readableRef.current = readable;

  const listToken = useRef(0);
  const fileToken = useRef(0);
  const historyToken = useRef(0);

  /**
   * Read the folder listing for one scope; the answer is stamped with it.
   *
   * @param target the scope the pane is drawing
   */
  const startListRead = useCallback(
    (target: MemoryScope): void => {
      const key = memoryScopeKeyOf(target);
      const token = listToken.current + 1;

      listToken.current = token;
      setState((previous) =>
        memoryScopeKeyOf(previous.scope) === key
          ? { ...previous, list: { kind: "loading" } }
          : previous,
      );

      // Ask for the resolved references: the graph section is derived from
      // this answer, and without the flag the answer states no file's links at
      // all -- which the page draws as "unreadable", never as "no links".
      void transport.list({ include_references: true }).then(
        (reply) => {
          if (token !== listToken.current) return;
          if (memoryScopeKeyOf(scopeRef.current) !== key) return;

          const list = listStateOf(reply);

          setState((previous) =>
            memoryScopeKeyOf(previous.scope) === key
              ? { ...previous, list }
              : {
                  scope: target,
                  list,
                  file: { kind: "idle" },
                  history: { kind: "idle" },
                  selectedPath: null,
                },
          );
        },
        () => {
          if (token !== listToken.current) return;

          setState((previous) => ({
            ...previous,
            list: { kind: "error", failure: memoryTransportFailure() },
          }));
        },
      );
    },
    [transport],
  );

  /**
   * Read one file for one scope; the answer is dropped if either moved.
   *
   * @param path the file to read
   * @param target the scope the pane is drawing
   */
  const startFileRead = useCallback(
    (path: string, target: MemoryScope): void => {
      const key = memoryScopeKeyOf(target);
      const token = fileToken.current + 1;

      fileToken.current = token;
      setState((previous) =>
        memoryScopeKeyOf(previous.scope) === key && previous.selectedPath === path
          ? { ...previous, file: { kind: "loading", path } }
          : previous,
      );

      void transport.read({ path }).then(
        (reply) => {
          if (token !== fileToken.current) return;

          setState((previous) =>
            memoryScopeKeyOf(previous.scope) === key && previous.selectedPath === path
              ? { ...previous, file: fileStateOf(path, reply) }
              : previous,
          );
        },
        () => {
          if (token !== fileToken.current) return;

          setState((previous) =>
            memoryScopeKeyOf(previous.scope) === key && previous.selectedPath === path
              ? { ...previous, file: { kind: "error", failure: memoryTransportFailure() } }
              : previous,
          );
        },
      );
    },
    [transport],
  );

  /**
   * Read one file's history for one scope; the answer is dropped if either moved.
   *
   * @param path the file whose history is read
   * @param target the scope the pane is drawing
   */
  const startHistoryRead = useCallback(
    (path: string, target: MemoryScope): void => {
      const key = memoryScopeKeyOf(target);
      const token = historyToken.current + 1;

      historyToken.current = token;
      setState((previous) =>
        memoryScopeKeyOf(previous.scope) === key && previous.selectedPath === path
          ? { ...previous, history: { kind: "loading", path } }
          : previous,
      );

      void transport.history({ file_path: path }).then(
        (reply) => {
          if (token !== historyToken.current) return;

          setState((previous) =>
            memoryScopeKeyOf(previous.scope) === key && previous.selectedPath === path
              ? { ...previous, history: historyStateOf(path, reply) }
              : previous,
          );
        },
        () => {
          if (token !== historyToken.current) return;

          setState((previous) =>
            memoryScopeKeyOf(previous.scope) === key && previous.selectedPath === path
              ? { ...previous, history: { kind: "error", failure: memoryTransportFailure() } }
              : previous,
          );
        },
      );
    },
    [transport],
  );

  /**
   * Select one file and read it with its history.
   *
   * The selection is state rather than a read because the two reads that follow
   * it belong to this container's adapter, not to the page.
   *
   * @param path the folder-relative path
   */
  const openFile = useCallback(
    (path: string): void => {
      const target = scopeRef.current;
      const key = memoryScopeKeyOf(target);

      setState((previous) =>
        memoryScopeKeyOf(previous.scope) === key
          ? {
              ...previous,
              selectedPath: path,
              file: { kind: "loading", path },
              history: { kind: "loading", path },
            }
          : previous,
      );

      startFileRead(path, target);
      startHistoryRead(path, target);
    },
    [startFileRead, startHistoryRead],
  );

  /** Re-read the folder listing for the scope on screen. */
  const reloadList = useCallback((): void => {
    if (!readableRef.current) return;

    startListRead(scopeRef.current);
  }, [startListRead]);

  /** Re-read the selected file for the scope on screen. */
  const reloadFile = useCallback((): void => {
    const path = stateRef.current.selectedPath;

    if (!readableRef.current || path === null) return;

    startFileRead(path, scopeRef.current);
  }, [startFileRead]);

  /** Re-read the selected file's history for the scope on screen. */
  const reloadHistory = useCallback((): void => {
    const path = stateRef.current.selectedPath;

    if (!readableRef.current || path === null) return;

    startHistoryRead(path, scopeRef.current);
  }, [startHistoryRead]);

  /**
   * Write one file, after the page's own in-place confirmation.
   *
   * @param input the path and the content the reader confirmed
   * @returns the acknowledgement; never rejects
   */
  const saveFile = useCallback(
    async (input: { readonly path: string; readonly content: string }): Promise<MemoryAck> => {
      try {
        const reply = await transport.write({
          path: input.path,
          content: input.content,
          confirm: MEMORY_CONFIRMED,
        });

        if (!reply.ok) return { ok: false, failure: memoryFailureOf(reply) };

        return memoryWriteAckOf(reply.reading) ?? { ok: false, failure: memoryUnreadableFailure() };
      } catch {
        return { ok: false, failure: memoryTransportFailure() };
      }
    },
    [transport],
  );

  /**
   * Delete one file, after the page's own in-place confirmation.
   *
   * A successful delete of the selected file clears the reader rather than
   * leaving the deleted content on screen; the page's own re-list then draws
   * the folder without it.
   *
   * @param input the path the reader confirmed
   * @returns the acknowledgement; never rejects
   */
  const deleteFile = useCallback(
    async (input: { readonly path: string }): Promise<MemoryAck> => {
      try {
        const reply = await transport.delete({
          path: input.path,
          confirm: MEMORY_CONFIRMED,
        });

        if (!reply.ok) return { ok: false, failure: memoryFailureOf(reply) };

        const ack = memoryDeleteAckOf(reply.reading);

        if (ack === null) return { ok: false, failure: memoryUnreadableFailure() };

        setState((previous) =>
          previous.selectedPath === input.path
            ? {
                ...previous,
                selectedPath: null,
                file: { kind: "idle" },
                history: { kind: "idle" },
              }
            : previous,
        );

        return ack;
      } catch {
        return { ok: false, failure: memoryTransportFailure() };
      }
    },
    [transport],
  );

  /**
   * Read one file at one revision.
   *
   * @param request the path and the ref
   * @returns the content, or the classified failure; never rejects
   */
  const readFileAtRef = useCallback(
    async (request: {
      readonly path: string;
      readonly ref: string;
    }): Promise<MemoryFileAtRefResult> => {
      try {
        const reply = await transport.fileAtRef(request);

        if (!reply.ok) return { ok: false, failure: memoryFailureOf(reply) };

        const file = memoryFileAtRefOf(reply.reading);

        return file === null
          ? { ok: false, failure: memoryUnreadableFailure() }
          : { ok: true, file };
      } catch {
        return { ok: false, failure: memoryTransportFailure() };
      }
    },
    [transport],
  );

  const versions = useMemo<MemoryVersionReader>(
    () => ({
      fileAtRef: async (request) => {
        try {
          const reply = await transport.fileAtRef({ path: request.path, ref: request.ref });

          if (!reply.ok) return { ok: false, failure: memoryFailureOf(reply) };

          const file = memoryFileAtRefOf(reply.reading);

          return file === null
            ? { ok: false, failure: memoryUnreadableFailure() }
            : { ok: true, path: file.path, ref: file.ref, content: file.content };
        } catch {
          return { ok: false, failure: memoryTransportFailure() };
        }
      },
      commitDiff: async (request) => {
        try {
          const readDiff = transport.commitDiff;

          if (readDiff === undefined) {
            return { ok: false, failure: memoryTransportFailure() };
          }

          const reply = await readDiff({ sha: request.sha });

          if (!reply.ok) return { ok: false, failure: memoryFailureOf(reply) };

          const sha = reply.reading["sha"];
          const diff = reply.reading["diff"];

          return typeof sha === "string" && typeof diff === "string"
            ? { ok: true, sha, diff }
            : { ok: false, failure: memoryUnreadableFailure() };
        } catch {
          return { ok: false, failure: memoryTransportFailure() };
        }
      },
    }),
    [transport],
  );

  /*
   * The pane moved, the link changed or the transport was rebuilt.
   *
   * Every pending answer is invalidated here before anything new is read. The
   * data is cleared but the old scope stays stamped when there was something to
   * clear, so the page can name home/agent/connection instead of showing an
   * empty folder. Only then does the new scope's listing start.
   */
  useEffect(() => {
    listToken.current += 1;
    fileToken.current += 1;
    historyToken.current += 1;

    setState((previous) => {
      const previousKey = memoryScopeKeyOf(previous.scope);

      if (previousKey === scopeKey) {
        return readable ? previous : idleState(previous.scope);
      }

      return hasReadings(previous) ? idleState(previous.scope) : idleState(scope);
    });

    if (readable) {
      startListRead(scope);
    }
  }, [scopeKey, readable, transport, startListRead, scope]);

  const actions = useMemo<MemoryReadActions>(
    () => ({ openFile, reloadList, reloadFile, reloadHistory }),
    [openFile, reloadList, reloadFile, reloadHistory],
  );

  const writes = useMemo<MemoryWriteActions>(
    () => ({ saveFile, deleteFile }),
    [saveFile, deleteFile],
  );

  // The lifecycle verbs are injected for the page to use; this container reads
  // nothing on open. The page's contract is one folder read per claim, and the
  // remote's state is read when the reader asks for it (or after a write settles),
  // so opening the page adds no engine round trip.
  const lifecycle = useMemo(() => memoryLifecycleActionsOf(transport), [transport]);

  const link = useMemo<MemoryLink>(
    () =>
      pane.link.status === "disconnected"
        ? { status: "disconnected", reason: pane.link.reason }
        : { status: "connected" },
    [pane.link.status, pane.link.status === "disconnected" ? pane.link.reason : null],
  );

  const injection = useMemo<MemoryPageInjection>(
    () => ({
      scope,
      link,
      readings: {
        scope: state.scope,
        // The list reading carries the route's forwarded `memfsEnabled` and
        // `memfsInitialized` flags, so the page can tell an empty folder from a
        // store that is off or not initialized.
        list: state.list,
        file: state.file,
        // The history state carries the route's forwarded `truncated` flag on
        // the answered arms; it travels with the reading rather than being
        // inferred from the commit count, and the page draws its notice from it.
        history: state.history,
      },
      t,
      actions,
      writes,
      // The two capability readers behind a selectable history row. They are the
      // transport's own verbs, so a row opens the file as it stood at that commit
      // and the commit's diff through the same claim every other read uses.
      versions,
      // The store-lifecycle verbs exist only when this build's route carries
      // them; the page draws its section only then.
      ...(lifecycle === undefined ? {} : { lifecycle }),
    }),
    [scope, link, state, t, actions, writes, lifecycle, versions],
  );

  return { injection, readFileAtRef };
}

/** Props of {@link MemoryPageContainer}. */
export type MemoryPageContainerProps = MemoryPageContainerOptions;

/**
 * Draw the shared memory page for one desktop pane.
 *
 * @param props the transport, the pane facts and the copy
 * @returns the page body
 */
export function MemoryPageContainer(props: MemoryPageContainerProps): ReactElement {
  const controller = useMemoryPageController(props);

  return <MemoryPage injection={controller.injection} />;
}
