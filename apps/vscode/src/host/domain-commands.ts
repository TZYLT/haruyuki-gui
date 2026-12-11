/**
 * Registration of the four domain page commands.
 *
 * Why this file exists
 *   The activation is a composition root with a line budget. The four commands
 *   are built the same way -- one entry reads the window's confirmed place, one
 *   command module turns a refusal into a sentence, and the editor's command API
 *   registers the handler -- so repeating the same five arguments four times
 *   there would spend the budget on a list that only grows. Here the four are
 *   one call, and a fifth domain page is one row.
 *
 * Why the registration call is injected
 *   Registering needs the editor's command API, and this module is reachable
 *   from a plain `node` test. The activation binds the call, so the module that
 *   decides which ids exist is the one module that never imports `vscode`.
 *
 * Why one controller and one opener
 *   The four entries ask the workspace scope the same four questions and end in
 *   the same open-page call. Handing all four the same objects is also their
 *   agreement: the schedule, memory, topics and concurrent-work commands cannot
 *   disagree about which conversation the window is on, because they were given
 *   one answer.
 */

import type { PageId } from "@haruyuki/ui";

import {
  COMMAND_OPEN_CONCURRENCY,
  COMMAND_OPEN_MEMORY,
  COMMAND_OPEN_SCHEDULE,
  COMMAND_OPEN_TOPICS,
} from "../shared/channels.js";
import { createConcurrencyCommand } from "./concurrency-command.js";
import type { ShellLog } from "./log.js";
import { createMemoryCommand } from "./memory-command.js";
import { createScheduleCommand } from "./schedule-command.js";
import { createTopicsCommand } from "./topics-command.js";

/** One confirmed place, as every domain entry names it. */
export interface DomainCommandScope {
  /** The engine home the conversation belongs to, as the scope reported it. */
  readonly home: string;
  /** The Agent the conversation belongs to. */
  readonly agentId: string;
  /** The conversation the reader is looking at. */
  readonly conversationId: string;
}

/** The live connection, as every domain entry checks it. */
export interface DomainCommandConnection {
  /** The canonical home the running child serves, or `""` before one is chosen. */
  readonly home: string;
  /** The shell's connection phase. */
  readonly phase: string;
}

/**
 * The four scope readers every domain entry asks.
 *
 * Structural, not a new scope rule: the workspace scope's own answer is the only
 * decision, and the other three members only explain a `null`.
 */
export interface DomainCommandController {
  focused(): DomainCommandScope | null;
  connection(): DomainCommandConnection;
  selectedAgent(): string | null;
  activeConversation(): DomainCommandScope | null;
}

/** The existing open-page channel. */
export type DomainCommandOpener = (
  pageId: PageId,
  params: Readonly<Record<string, unknown>>,
) => void;

/** One registration the caller owns, narrowed to what a subscription list needs. */
export interface DomainCommandRegistration {
  dispose(): void;
}

/** What the activation hands the registration. */
export interface DomainCommandOptions {
  /** The editor's `registerCommand`, bound by the activation. */
  readonly register: (command: string, handler: () => void) => DomainCommandRegistration;
  /** The workspace scope's own answer, shared by the three commands. */
  readonly controller: DomainCommandController;
  /** The existing open-page channel. */
  readonly openPage: DomainCommandOpener;
  /** Show one sentence to the reader. */
  readonly notify: (message: string) => void;
  /** Diagnostic sink; a refusal is a line, never a thrown error. */
  readonly log?: ShellLog;
}

/**
 * Build and register the schedule, memory, topics and concurrent-work commands.
 *
 * @param options the editor's registration call, the shared scope, the page
 *   opener, the notification surface and the log
 * @returns one registration per command, in the order the commands were built
 */
export function registerDomainCommands(
  options: DomainCommandOptions,
): readonly DomainCommandRegistration[] {
  const { controller, openPage, notify, log } = options;

  return [
    options.register(
      COMMAND_OPEN_SCHEDULE,
      createScheduleCommand(controller, openPage, notify, log),
    ),
    options.register(COMMAND_OPEN_MEMORY, createMemoryCommand(controller, openPage, notify, log)),
    options.register(COMMAND_OPEN_TOPICS, createTopicsCommand(controller, openPage, notify, log)),
    options.register(
      COMMAND_OPEN_CONCURRENCY,
      createConcurrencyCommand(controller, openPage, notify, log),
    ),
  ];
}
