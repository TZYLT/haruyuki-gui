/**
 * What a caller of the core pipe compiles against, and the budgets it runs on.
 *
 * The process that owns the child is `./core-host.ts`; this module is everything
 * around it that is not a process: the closed set of host-side failures, the
 * options a host is built with, the three subscriptions, the interface itself and
 * the per-call budgets. Splitting here is a split by responsibility rather than
 * by size -- none of this runs, and a reader asking "what can I call?" has one
 * file to read instead of scanning a forking implementation for its surface.
 *
 * The budgets live here with the interface because they are the contract's timing:
 * a caller whose command is slow needs to know which number the pipe will hold it
 * to, and that answer must not depend on reading the timer's call site.
 */

import {
  isCapabilityName,
  defaultTimeoutMs,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";

import type { CoreFrame, CoreInit, CoreLog, CoreStatusSnapshot, SecureOp } from "../core/ipc.js";
import type { ModCommandAsk } from "./core-host-mod-commands.js";
import type { ModCommandReply } from "../core/mod-command-messages.js";
import type { SecureInboundAnswerer } from "./secrets.js";

/** Fork budget for `start`: the core boots, validates `init` and answers `ready`. */
export const DEFAULT_START_TIMEOUT_MS = 30_000;

/**
 * The floor for one command sent through the pipe to the core.
 *
 * A floor rather than the answer for every capability: {@link commandBudgetMs}
 * gives a capability its own family ceiling when that is larger. A pipeline that
 * gives up before the engine does turns a slow answer into a `TIMEOUT` the caller
 * cannot tell from a broken pipe -- which is what used to happen to the
 * summarizer's three commands, whose ceiling is three minutes.
 */
export const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

/** Budget for one secret-store operation. */
export const DEFAULT_SECURE_TIMEOUT_MS = 10_000;

/** Budget for a graceful shutdown before the child is killed. */
export const DEFAULT_STOP_TIMEOUT_MS = 8_000;

/** Budget for the child to finish dying after it was killed. */
export const KILLED_EXIT_GRACE_MS = 2_000;

/**
 * The budget one call gets, in milliseconds.
 *
 * The pipe's own figure is a floor, and a capability whose family ceiling is
 * larger than it gets that ceiling instead: the engine already anoints each
 * capability with a family (a handshake, a fast answer, a normal one, a slow one),
 * and a pipe that ignores the family cuts slow work short while reporting it as a
 * dead connection.
 *
 * An unknown name keeps the floor rather than mapping onto a guess: a name the
 * table does not hold will be refused by the command layer in milliseconds, so a
 * generous budget would only delay the refusal.
 *
 * A budget the constructor was given explicitly differs in kind from the default:
 * a caller who names a number means it, including when it is smaller than the
 * family ceiling, so it is used as-is. Only the default is raised for a slow
 * family -- it is a stand-in for "however long this takes", and the engine's own
 * ceiling is a better statement of that than a constant chosen for the pipe.
 *
 * @param call the command about to be sent
 * @param floorMs the pipe's configured budget
 * @param explicit whether that budget came from the caller or from the default
 * @returns the budget to arm the timer with
 */
export function commandBudgetMs(call: CommandCall, floorMs: number, explicit: boolean): number {
  if (explicit) return floorMs;
  if (!isCapabilityName(call.capability)) return floorMs;
  return Math.max(floorMs, defaultTimeoutMs(call.capability));
}

/**
 * What `start` needs, minus the tag.
 *
 * `cwd` is the child's working directory and is also what the child is told to
 * give the engine, so the two can never disagree.
 */
export type CoreHostInit = Omit<CoreInit, "kind">;

/** The closed set of host-side failures. */
export const CORE_HOST_ERROR_CODES = [
  "ALREADY_STARTED",
  "NOT_STARTED",
  "START_TIMEOUT",
  "START_FAILED",
  "SPAWN_FAILED",
  "STOPPED",
  "DISCONNECTED",
  "SECURE_TIMEOUT",
  "BAD_REQUEST",
] as const;

/** One kind of host-side failure. */
export type CoreHostErrorCode = (typeof CORE_HOST_ERROR_CODES)[number];

/** A host-side failure, carrying a code so a caller never parses the message. */
export class CoreHostError extends Error {
  readonly code: CoreHostErrorCode;

  /**
   * @param code the failure this instance represents
   * @param detail an English ASCII sentence for the log, never for branching
   */
  constructor(code: CoreHostErrorCode, detail: string) {
    super(detail);
    this.name = "CoreHostError";
    this.code = code;
  }
}

/** Options of the core process host. */
export type CoreHostOptions = {
  /** Absolute path of the core child entry. Must be ESM (`.mjs` when bundled). */
  readonly entryPath: string;
  /** Binary to fork. Defaults to `process.execPath`. */
  readonly execPath?: string;
  /** Extra environment on top of this process's own. */
  readonly env?: Record<string, string>;
  /** Boot budget; see {@link DEFAULT_START_TIMEOUT_MS}. */
  readonly startTimeoutMs?: number;
  /** Per-command budget; see {@link DEFAULT_COMMAND_TIMEOUT_MS}. */
  readonly commandTimeoutMs?: number;
  /** Per-request budget for the secret store. */
  readonly secureTimeoutMs?: number;
  /**
   * The handler for secret requests the child sends.
   *
   * Absent means no such handler is wired in, and then a request from the child
   * has nothing to answer it. It is injected rather than constructed here so
   * the pipe stays a pipe: `./secrets.ts` owns the store, and the message loop
   * must not grow a second reader of the secret message family.
   */
  readonly secureInbound?: SecureInboundAnswerer;
  /** Graceful-shutdown budget. */
  readonly stopTimeoutMs?: number;
};

/**
 * One frame subscriber.
 *
 * The optional second argument is the value a consumer registered through
 * `stampFrames` for the acceptance moment; it is `undefined` when no consumer
 * registered one, and a frame-only listener ignores it.
 */
export type FrameListener = (frame: CoreFrame, stamp?: unknown) => void;

/** One status subscriber. */
export type StatusListener = (status: CoreStatusSnapshot) => void;

/** One log subscriber. */
export type LogListener = (log: CoreLog) => void;

/** The host side of the pipe to the core child. */
export interface CoreHost {
  /** Fork the child, send `init`, and resolve once it answers `ready`. */
  start(init: CoreHostInit): Promise<void>;
  /** Send one command. A failure is a `CommandReply` failure arm, never a throw. */
  invoke(call: CommandCall): Promise<CommandReply>;
  /**
   * Ask the child to read or run one runtime-declared mod command.
   *
   * Its own request family, not a capability: the declaration and the connection
   * generation the ask names are narrowed by the child's own message family, and
   * its answer is the shared outcome rather than a `CommandReply`. A failure is a
   * reply arm, never a rejection -- the same policy `invoke` keeps, for the same
   * reason: every caller branches on `ok`.
   *
   * @param ask the target, operation and payload, without the kind
   * @returns the child's answer, addressed to the call id the ask named
   */
  modCommand?(ask: ModCommandAsk): Promise<ModCommandReply>;
  /** Perform one secret-store operation. Rejects with {@link CoreHostError}. */
  secure(op: SecureOp, key: string, value?: string): Promise<string | undefined>;
  /** Ask the child to shut down, then kill it if it does not. Idempotent. */
  stop(): Promise<void>;
  /**
   * Carry the panel's announcement to the child.
   *
   * @returns whether the child was there to receive it
   */
  announce(appVersion: string, bridgeVersion: string): boolean;
  /**
   * Carry one session request from the panel to the child.
   *
   * The text is the panel's own frame JSON, forwarded unparsed: the frame schema
   * belongs to the protocol, and the process that answers session frames is the
   * child, not this one.
   *
   * @param payload the panel's request text
   * @returns whether the child was there to receive it
   */
  sessionRequest(payload: string): boolean;
  /**
   * Tell the child which pair this host has verified as active.
   *
   * Settings writes are checked against this, not against whichever agent
   * emitted the latest background frame; a child restart must be told again.
   *
   * @returns whether the child was there to receive it
   */
  bindScope?(agentId: string | null, conversationId: string | null): boolean;
  /** @returns an unsubscribe function */
  onFrame(callback: FrameListener): () => void;
  /**
   * Stamp every frame with the value `stamp` answers when it is accepted.
   *
   * The value is read once per accepted frame, before any listener runs, so a
   * listener that runs later still sees the connection the frame arrived on. The
   * host only carries it and never reads a field; one stamp serves every
   * listener, and a later registration replaces an earlier one.
   *
   * @param stamp what to read for each accepted frame
   * @returns a release that clears this registration; idempotent
   */
  stampFrames?(stamp: () => unknown): () => void;
  /** @returns an unsubscribe function */
  onStatus(callback: StatusListener): () => void;
  /** @returns an unsubscribe function */
  onLog(callback: LogListener): () => void;
  /**
   * The pid of the current child, or of the last one when it is gone.
   *
   * The engine-home claim names the process that wrote it and keeps it fresh,
   * and that process is this child -- so a window asking "is this claim mine?"
   * has to compare against this value rather than against its own pid. Retained
   * after an exit on purpose: the claim a crashed child left behind still names
   * it, and that claim is this window's own.
   */
  pid?(): number | null;
}
