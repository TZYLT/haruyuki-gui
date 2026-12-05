/**
 * The control frame that carries one device update's process view to the
 * extension host.
 *
 * Why this frame exists
 *   The engine's `update_device_status` event is folded inside the core child
 *   (`apps/vscode/src/core/command-service.ts` runs the merger), so the raw
 *   change never reaches the extension host. The host-side maintenance route
 *   projects a background-process list from exactly that change
 *   (`readBackgroundProcesses` in `@haruyuki/core`), and it may not invent one.
 *   The child therefore forwards the one view that route reads, on the control
 *   channel, and this module is the single spelling of its type and body.
 *
 * Why the body is narrowed rather than forwarded whole
 *   A device status payload carries settings the host route has no business
 *   reading (permission mode, working directory, rules). The frame carries the
 *   fields the projection actually reads -- the runtime pair, the event
 *   sequence, and the `background_processes` array verbatim -- so the frame is
 *   not a second, wider device view. The array's rows keep the engine's own
 *   fields, which is what lets the projection report running and finished
 *   processes with their real facts.
 *
 * Why a string constant rather than a new wire or capability
 *   The frame travels the pipe that already carries control frames; no
 *   capability, contract or selector is added, and no document reads this
 *   type. A page that receives it ignores it like any other name it does not
 *   know.
 */

/** The control frame's own type name; the child sends it and the host matches it. */
export const DEVICE_PROCESSES_FRAME_TYPE = "device.processes" as const;

/** The two ids that name the runtime one device update belongs to. */
export interface DeviceProcessesFrameRuntime {
  readonly agent_id: string;
  readonly conversation_id: string;
}

/** The body of one process-view control frame. */
export interface DeviceProcessesFrameBody {
  /** The runtime pair the device update named. */
  readonly runtime: DeviceProcessesFrameRuntime;
  /** The engine's monotonic event number, when the payload carried one. */
  readonly event_seq: number | null;
  /** The device status, narrowed to the one list the projection reads. */
  readonly device_status: { readonly background_processes: readonly unknown[] };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string when it is one, otherwise `null` */
function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Read one engine device payload as the frame's body.
 *
 * `null` is the honest answer for anything this frame cannot carry: a payload
 * with no runtime pair, no device status or no `background_processes` array is
 * not a process view, and the child then sends nothing rather than a frame the
 * host projection would have to refuse.
 *
 * @param value the engine event payload (`MergerChange.value`)
 * @returns the narrowed body, or `null`
 */
export function deviceProcessesBodyOf(value: unknown): DeviceProcessesFrameBody | null {
  if (!isRecord(value)) return null;

  const runtime = value["runtime"];

  if (!isRecord(runtime)) return null;

  const agentId = textOf(runtime["agent_id"]);
  const conversationId = textOf(runtime["conversation_id"]);

  if (agentId === null || agentId === "" || conversationId === null) return null;

  const device = value["device_status"];

  if (!isRecord(device)) return null;

  const processes = device["background_processes"];

  if (!Array.isArray(processes)) return null;

  const eventSeq = value["event_seq"];

  return {
    runtime: { agent_id: agentId, conversation_id: conversationId },
    event_seq: typeof eventSeq === "number" && Number.isSafeInteger(eventSeq) ? eventSeq : null,
    device_status: { background_processes: processes },
  };
}
