/**
 * The renderer route over the shell's autostart seam.
 *
 * `createAutostartHost` owns what a login item is: deriving the task name from a
 * home, reading Task Scheduler back, and quoting every refusal the machine
 * produced. What it cannot own is the caller: a settings page reaches the main
 * process over one channel, and the payload on that channel is untrusted. This
 * module is the seam: it decodes the request, asks the injected host, and
 * forwards the host's answer without rewriting a word of it.
 *
 * ## What this module does not do
 *
 * It never spawns `schtasks`, never writes a launcher, never reads Electron and
 * never chooses a home. The host is injected; the composition root builds it
 * with a real runner, and tests pass a fake. That is also why the route can be
 * tested without a machine: a case that would register a login item answers from
 * a fake host that records the call instead.
 *
 * ## Why the two absent-capability answers are refusals
 *
 * The host answers "this platform has no login item" and "no engine home is
 * open" as readings, because the settings page draws them differently from a
 * failed read. On the wire they travel as classified failures so the route's
 * failure vocabulary names them; the renderer transport rebuilds exactly the
 * reading the host produced, and the page therefore still draws the host's own
 * sentence without a switch. The reason is forwarded verbatim in both arms.
 *
 * ## Why a refused host call is still a value
 *
 * A host that throws broke its own port contract (a wiring defect), not a
 * machine state. The rejection message is returned unchanged as a `refused`
 * answer, so the page shows the defect's own sentence instead of an opaque
 * rejected promise, and no machine call is retried behind its back.
 *
 * ## Why the budget lives here
 *
 * A Task Scheduler query can hang on a machine whose service is wedged, and an
 * unbounded `invoke` would leave the settings section spinning forever. The
 * route races the host call against a fixed budget and answers `timeout` with a
 * sentence that says the state is unknown; the host's late settlement is not
 * delivered anywhere.
 */

import {
  AUTOSTART_RUN_CHANNEL,
  type AutostartReading,
  type AutostartRunFailureReply,
  type AutostartRunOperation,
  type AutostartRunReply,
  decodeAutostartRunRequest,
} from "../../shared/channels/autostart.js";
import type { AutostartHost, AutostartView } from "../supervision/autostart-host.js";

/** The default budget one host call gets before the route reports it unknown. */
export const AUTOSTART_IPC_TIMEOUT_MS = 20_000;

/** The sentence the route adds when a reading carries no reason of its own. */
const UNSUPPORTED_DETAIL = "Autostart is not implemented on this platform.";

/** The sentence the route adds when an empty-home reading carries no reason. */
const NO_HOME_DETAIL = "No engine home is open, so there is no autostart entry to read or change.";

/** The slice of `ipcMain` this route needs, so a test can pass a fake. */
export interface AutostartIpcMain {
  handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** What the composition supplies. */
export interface AutostartIpcOptions {
  /** Diagnostic sink; codes only, never a home path or a task name. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Override the host-call budget; tests shorten it instead of hanging. */
  readonly timeoutMs?: number;
}

/** The host call and the moment the route stopped waiting for it. */
type HostOutcome =
  { readonly kind: "answered"; readonly view: AutostartView } | { readonly kind: "timeout" };

/**
 * Race one host call against the budget.
 *
 * @param call the promise the host returned
 * @param timeoutMs how long the route waits
 * @returns the answer, or the timeout arm
 */
async function withinBudget(call: Promise<AutostartView>, timeoutMs: number): Promise<HostOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<HostOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });

  try {
    return await Promise.race([
      call.then((view): HostOutcome => ({ kind: "answered", view })),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Human-readable text for a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One refusal with the route's own code. */
function refusal(code: AutostartRunFailureReply["code"], detail: string): AutostartRunFailureReply {
  return { ok: false, code, detail };
}

/** The host's reason, or the route's own sentence when the host wrote none. */
function reasonOr(view: AutostartView, fallback: string): string {
  const reason = view.reason;

  return reason === undefined || reason.trim() === "" ? fallback : reason;
}

/**
 * Turn one host answer into the wire's answer.
 *
 * A reading that names a home is the success arm. The two readings that name no
 * operable home are refused with the host's own sentence, because there is
 * nothing for the page to toggle.
 *
 * @param operation the operation the request asked for
 * @param view the host's answer
 * @returns the reply to send
 */
function answerOf(operation: AutostartRunOperation, view: AutostartView): AutostartRunReply {
  if (!view.supported) return refusal("unsupported", reasonOr(view, UNSUPPORTED_DETAIL));
  if (view.home.trim() === "") return refusal("no-home", reasonOr(view, NO_HOME_DETAIL));

  const reading: AutostartReading = {
    enabled: view.enabled,
    home: view.home,
    supported: true,
    ...(view.state === undefined ? {} : { state: view.state }),
    ...(view.reason === undefined || view.reason.length === 0 ? {} : { reason: view.reason }),
  };

  return { ok: true, operation, reading };
}

/**
 * Register the autostart route.
 *
 * The handler answers every failure as a value and never throws across IPC: a
 * rejected `invoke` arrives in the renderer as an opaque promise rejection,
 * which is the least useful form of "the switch did nothing".
 *
 * @param ipc the process's `ipcMain`, or a fake with the same pair
 * @param host the injected autostart host; the composition root owns the runner
 * @param options the diagnostic sink and the host-call budget
 * @returns the disposer; a second call removes nothing
 */
export function registerAutostartIpc(
  ipc: AutostartIpcMain,
  host: AutostartHost,
  options: AutostartIpcOptions = {},
): () => void {
  const timeoutMs = options.timeoutMs ?? AUTOSTART_IPC_TIMEOUT_MS;
  const log = options.log ?? ((): void => undefined);

  ipc.handle(AUTOSTART_RUN_CHANNEL, async (_event, payload) => {
    const decoded = decodeAutostartRunRequest(payload);

    if (!decoded.ok) {
      log("autostart.route.invalid", { operation: null });

      return refusal("invalid-request", decoded.detail);
    }

    const { request } = decoded;
    log("autostart.route.begin", { operation: request.operation });

    let call: Promise<AutostartView>;

    try {
      call = Promise.resolve(
        request.operation === "read"
          ? host.readAutostartState()
          : host.setAutostart(request.enabled),
      );
    } catch (error) {
      log("autostart.route.refused", { operation: request.operation });

      return refusal("refused", messageOf(error));
    }

    let settled: HostOutcome;

    try {
      settled = await withinBudget(call, timeoutMs);
    } catch (error) {
      // A host that rejects broke its own port contract; its own sentence is the
      // answer a reader needs, and no machine call is retried behind its back.
      log("autostart.route.refused", { operation: request.operation });

      return refusal("refused", messageOf(error));
    }

    if (settled.kind === "timeout") {
      log("autostart.route.timeout", { operation: request.operation, budgetMs: timeoutMs });

      return refusal(
        "timeout",
        `The autostart request did not settle within ${String(timeoutMs)} ms, so the machine state is unknown.`,
      );
    }

    log("autostart.route.answered", {
      operation: request.operation,
      supported: settled.view.supported,
      home: settled.view.home === "",
    });

    return answerOf(request.operation, settled.view);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    ipc.removeHandler(AUTOSTART_RUN_CHANNEL);
  };
}
