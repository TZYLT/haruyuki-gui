/**
 * The graph section: one agent's memory files and the links the engine resolved
 * between them, drawn inside the existing memory page.
 *
 * ## What it draws, and what it refuses to draw
 *
 * A node exists only because the listing carried an entry for it, and a link
 * only because an entry's `references` stated it. Nothing here parses a file
 * body, guesses a target or adds a synthetic root: the placement is this
 * module's, the facts are the answer's. Clicking a node calls the injected
 * `openFile`, so the reader's existing read path and its existing permission
 * check are the only way from a node to a file.
 *
 * The viewport scrolls over a pixel-sized SVG. Reflowing cells at column
 * boundaries keeps the same type size in narrow panes and large collections.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";

import { Alert, EmptyState, Tag } from "../../components/index.js";
import type { MemoryGraphState } from "./graph-state.js";
import type { MemoryTranslator } from "./copy.js";
import {
  graphColumns,
  graphSize,
  MAX_SIMULATION_TICKS,
  SETTLE_ENERGY_THRESHOLD,
  clampGraphCoordinate,
  createInitialSimulationNodes,
  stepForceSimulation,
  type SimulatedNode,
} from "./graph-simulation.js";
import type { MemoryGraph, MemoryReadActions } from "./types.js";

/** Node radius and label size, in user units. */
const NODE_RADIUS = 12;
/** Longest label a node draws; the full path is its accessible name. */
const LABEL_MAX_CHARS = 15;
/** Pointer movement in client pixels before a click is treated as a drag. */
const DRAG_THRESHOLD_PX = 4;

/** @param value a path @returns its last segment, which is what a node is called */
function labelOf(path: string): string {
  const segments = path.split("/");
  const last = segments[segments.length - 1];
  const name = last === undefined || last === "" ? path : last;
  // Count wide characters twice and keep surrogate pairs intact.
  let label = "";
  let width = 0;
  for (const char of name) {
    width += char.charCodeAt(0) > 127 ? 2 : 1;
    if (width > LABEL_MAX_CHARS) return label + "…";
    label += char;
  }
  return label;
}

/** A small bend separates reciprocal references. A self-reference draws a loop. */
function linkPath(from: SimulatedNode, to: SimulatedNode): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const start = `M ${from.x} ${from.y}`;
  const length = Math.hypot(dx, dy);
  if (length === 0) return start + " c -44 -30 44 -30 0 0";
  const bend = Math.min(42, length / 7) / length;
  const x = from.x + dx / 2 - dy * bend;
  const y = from.y + dy / 2 + dx * bend;
  return `${start} Q ${x} ${y} ${to.x} ${to.y}`;
}

interface DragState {
  readonly path: string;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startNodeX: number;
  readonly startNodeY: number;
  moved: boolean;
}

/**
 * Interactive force-directed SVG drawing for one graph.
 */
function ForceGraphDrawing({
  graph,
  actions,
  t,
  label,
}: {
  readonly graph: MemoryGraph;
  readonly actions: MemoryReadActions | undefined;
  readonly t: MemoryTranslator;
  readonly label: string;
}): ReactElement {
  const arrowId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(3);
  const size = useMemo(() => graphSize(graph.nodes.length, columns), [graph.nodes.length, columns]);
  useEffect(() => {
    const element = viewport.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setColumns(graphColumns(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const [nodes, setNodes] = useState<readonly SimulatedNode[]>(() =>
    createInitialSimulationNodes(graph, size),
  );
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);

  const nodesRef = useRef<readonly SimulatedNode[]>(nodes);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const ticksRef = useRef(0);

  const stopSimulation = useCallback((): void => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const scheduleSimulation = useCallback((): void => {
    if (graph.links.length === 0 || nodesRef.current.length > 64) return;
    if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof requestAnimationFrame !== "function") return;
    if (rafRef.current !== null) return;

    const tick = (): void => {
      rafRef.current = null;
      const pinned = dragRef.current?.path ?? null;
      const result = stepForceSimulation(nodesRef.current, graph.links, pinned);
      nodesRef.current = result.nodes;
      setNodes(result.nodes);
      ticksRef.current += 1;

      const shouldContinue =
        result.energy >= SETTLE_ENERGY_THRESHOLD && ticksRef.current < MAX_SIMULATION_TICKS;

      if (shouldContinue) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [graph.links]);

  useEffect(() => {
    const initial = createInitialSimulationNodes(graph, size);
    nodesRef.current = initial;
    setNodes(initial);
    ticksRef.current = 0;
    dragRef.current = null;
    setDraggingPath(null);
    stopSimulation();

    if (initial.length > 1) {
      scheduleSimulation();
    }

    return stopSimulation;
  }, [graph, size, scheduleSimulation, stopSimulation]);

  const byPath = useMemo(() => new Map(nodes.map((entry) => [entry.node.path, entry])), [nodes]);

  const connectedPaths = useMemo(() => {
    if (hoveredPath === null) return null;
    const connected = new Set<string>([hoveredPath]);
    for (const link of graph.links) {
      if (link.from === hoveredPath) connected.add(link.to);
      if (link.to === hoveredPath) connected.add(link.from);
    }
    return connected;
  }, [graph.links, hoveredPath]);

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<SVGSVGElement>): void => {
      const drag = dragRef.current;
      if (drag === null) return;

      const dxClient = event.clientX - drag.startClientX;
      const dyClient = event.clientY - drag.startClientY;
      if (!drag.moved && Math.hypot(dxClient, dyClient) > DRAG_THRESHOLD_PX) {
        drag.moved = true;
      }

      if (!drag.moved) return;
      const clamped = clampGraphCoordinate(
        drag.startNodeX + dxClient,
        drag.startNodeY + dyClient,
        size,
      );

      const updated = nodesRef.current.map((entry) =>
        entry.node.path === drag.path
          ? { ...entry, ...clamped, anchorX: clamped.x, anchorY: clamped.y, vx: 0, vy: 0 }
          : entry,
      );
      nodesRef.current = updated;
      setNodes(updated);
      ticksRef.current = 0;
      scheduleSimulation();
    },
    [scheduleSimulation, size],
  );

  const finishDrag = useCallback((): void => {
    const drag = dragRef.current;
    if (drag === null) return;

    suppressClickRef.current = drag.moved;
    dragRef.current = null;
    setDraggingPath(null);
    ticksRef.current = 0;
    if (nodesRef.current.length > 1) {
      scheduleSimulation();
    }
  }, [scheduleSimulation]);

  const open = actions?.openFile;

  return (
    <div ref={viewport} className="hz-memory__graph-viewport">
      <svg
        className="hz-memory__graph-drawing"
        width={size.width}
        height={size.height}
        role="group"
        aria-label={label}
        data-testid="memory-graph-drawing"
        data-nodes={String(graph.nodes.length)}
        data-links={String(graph.links.length)}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <defs>
          <marker
            id={arrowId}
            markerWidth="8"
            markerHeight="8"
            refX="24"
            refY="4"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0 0 L8 4 L0 8 Z" fill="context-stroke" />
          </marker>
        </defs>
        {graph.links.map((link) => {
          const from = byPath.get(link.from);
          const to = byPath.get(link.to);
          if (from === undefined || to === undefined) return null;

          const highlighted =
            hoveredPath !== null && (link.from === hoveredPath || link.to === hoveredPath);
          const dimmed = hoveredPath !== null && !highlighted;

          return (
            <path
              key={`${link.from}\u0000${link.to}`}
              className="hz-memory__graph-link"
              d={linkPath(from, to)}
              markerEnd={`url(#${arrowId})`}
              data-from={link.from}
              data-to={link.to}
              data-highlighted={highlighted ? "true" : undefined}
              data-dimmed={dimmed ? "true" : undefined}
            />
          );
        })}
        {nodes.map((entry) => {
          const node = entry.node;
          const system = node.isSystem ? t("page.memory.systemTag") : null;
          const accessible = system === null ? node.path : `${node.path} (${system})`;
          const highlighted = connectedPaths !== null && connectedPaths.has(node.path);
          const dimmed = connectedPaths !== null && !highlighted;
          const dragging = draggingPath === node.path;

          const startDrag = (event: React.PointerEvent<SVGGElement>): void => {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragRef.current = {
              path: node.path,
              startClientX: event.clientX,
              startClientY: event.clientY,
              startNodeX: entry.x,
              startNodeY: entry.y,
              moved: false,
            };
            suppressClickRef.current = false;
            setDraggingPath(node.path);
            ticksRef.current = 0;
            scheduleSimulation();
          };

          const content = (
            <>
              <title>{node.description ? `${accessible} — ${node.description}` : accessible}</title>
              <circle className="hz-memory__graph-node-halo" cx={entry.x} cy={entry.y} r={16} />
              <circle
                className="hz-memory__graph-node-dot"
                cx={entry.x}
                cy={entry.y}
                r={NODE_RADIUS}
              />
              <path
                className="hz-memory__graph-node-icon"
                transform={`translate(${entry.x} ${entry.y})`}
                d={
                  node.kind === "image"
                    ? "M-6 -5h12v10h-12z M-6 3l4 -4 3 3 2 -2 3 3 M2 -3h1"
                    : "M-5 -6h6l4 4v8h-10z M1 -6v4h4 M-2 1h4 M-2 3.5h3"
                }
              />
              <text
                className="hz-memory__graph-node-label"
                x={entry.x}
                y={entry.y + NODE_RADIUS + 15}
                textAnchor="middle"
              >
                {labelOf(node.path)}
              </text>
            </>
          );

          return (
            <g
              key={node.path}
              className="hz-memory__graph-node"
              role={open ? "button" : undefined}
              tabIndex={open ? 0 : undefined}
              onFocus={() => setHoveredPath(node.path)}
              onBlur={() => setHoveredPath(null)}
              aria-label={accessible}
              data-testid="memory-graph-node"
              data-system={node.isSystem ? "true" : undefined}
              data-path={node.path}
              data-highlighted={highlighted ? "true" : undefined}
              data-dimmed={dimmed ? "true" : undefined}
              data-dragging={dragging ? "true" : undefined}
              onPointerDown={startDrag}
              onMouseEnter={() => setHoveredPath(node.path)}
              onMouseLeave={() => setHoveredPath((prev) => (prev === node.path ? null : prev))}
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                open?.(node.path);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                open?.(node.path);
              }}
            >
              {content}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Draw the notes a graph carries beside it.
 *
 * @param graph the graph
 * @param t the injected translator
 * @returns the notes, or `null` when it carries none
 */
function graphNotes(graph: MemoryGraph, t: MemoryTranslator): ReactElement | null {
  const notes: ReactElement[] = [];

  if (graph.partial) {
    notes.push(
      <Alert key="partial" tone="info" data-testid="memory-graph-partial">
        <p className="hz-memory__engine-text">{t("page.memory.graphPartial")}</p>
      </Alert>,
    );
  }

  if (graph.refused.length > 0) {
    notes.push(
      <Alert key="refused" tone="warning" data-testid="memory-graph-refused">
        <p className="hz-memory__engine-text">{t("page.memory.graphRefusedBody")}</p>
        <ul className="hz-memory__graph-note-rows">
          {graph.refused.map((refusal) => (
            <li key={refusal.path}>
              <code className="hz-memory__graph-path">{refusal.path}</code>
              <span className="hz-memory__graph-note">{refusal.message}</span>
            </li>
          ))}
        </ul>
      </Alert>,
    );
  }

  if (graph.missing.length > 0) {
    notes.push(
      <Alert key="missing" tone="warning" data-testid="memory-graph-missing">
        <p className="hz-memory__engine-text">{t("page.memory.graphMissingBody")}</p>
        <ul className="hz-memory__graph-note-rows">
          {graph.missing.map((entry) => (
            <li key={`${entry.from}\u0000${entry.path}`}>
              <code className="hz-memory__graph-path">{entry.path}</code>
              <span className="hz-memory__graph-note">{entry.from}</span>
            </li>
          ))}
        </ul>
      </Alert>,
    );
  }

  return notes.length === 0 ? null : <>{notes}</>;
}

/**
 * Draw the graph section for one state.
 *
 * @param state the section's state
 * @param actions the read verbs, or `undefined` when the page cannot open a file
 * @param t the injected translator
 * @returns the section
 */
export function MemoryGraphPanel({
  state,
  actions,
  agentId,
  t,
}: {
  readonly state: MemoryGraphState;
  readonly actions: MemoryReadActions | undefined;
  /**
   * The agent this graph belongs to, or the empty string when the pane has none.
   *
   * Named in the section's own heading rather than only in the page toolbar: a
   * reader who arrived from `/memory palace` is looking at one agent's memory,
   * and the section has to say whose. It is never a default and never a wildcard
   * -- the page's scope is the pane's own bound agent, so an unknown agent draws
   * no graph at all rather than somebody else's.
   */
  readonly agentId: string;
  readonly t: MemoryTranslator;
}): ReactElement | null {
  // No bound agent means no graph: this page draws one agent's memory, and an
  // unbound pane has no agent whose memory it could be.
  if (agentId === "") return null;

  const heading = t("page.memory.graphAgentTitle");

  return (
    <section
      className="hz-memory__graph"
      aria-label={`${heading} ${agentId}`}
      data-testid="memory-graph"
      data-state={state.kind}
      data-agent={agentId}
    >
      <h2 className="hz-memory__section-title">{heading}</h2>
      <p className="hz-memory__graph-agent" data-testid="memory-graph-agent">
        {t("page.memory.agentLabel")}
        <span className="hz-memory__agent-id">{agentId}</span>
      </p>
      {graphBody(state, actions, t)}
    </section>
  );
}

/**
 * Draw one state's body.
 *
 * @param state the section's state
 * @param actions the read verbs, or `undefined`
 * @param t the injected translator
 * @returns the body
 */
function graphBody(
  state: MemoryGraphState,
  actions: MemoryReadActions | undefined,
  t: MemoryTranslator,
): ReactElement {
  switch (state.kind) {
    case "idle":
      return (
        <p className="hz-memory__working" data-testid="memory-graph-idle">
          {t("page.memory.graphIdle")}
        </p>
      );
    case "loading":
      return (
        <p className="hz-memory__working" role="status" data-testid="memory-graph-loading">
          {t("page.memory.graphLoading")}
        </p>
      );
    case "error":
      // One sentence, not the folder's failure repeated: the folder section
      // names the reason with the host's own words, and the same sentence twice
      // on one page reads as two failures. This says the graph did not arrive
      // and sends the reader to the one place the reason is stated.
      return (
        <Alert tone="warning" data-testid="memory-graph-error">
          <p className="hz-memory__engine-text">{t("page.memory.graphFailed")}</p>
        </Alert>
      );
    case "empty":
      // Says the section has nothing to draw, and offers no way to change the
      // store: enabling is a lifecycle verb with its own confirmation path, and
      // the folder column beside this section names why the store is empty.
      return (
        <p className="hz-memory__working" data-testid="memory-graph-empty">
          {t("page.memory.graphEmpty")}
        </p>
      );
    case "unreadable":
      return (
        <EmptyState
          icon="lock"
          title={t("page.memory.graphUnreadableTitle")}
          description={t("page.memory.graphUnreadableBody")}
          data-testid="memory-graph-unreadable"
        />
      );
    case "no-links":
    case "ready": {
      const graph = state.graph;
      const links = graph.links.length;

      return (
        <>
          {links === 0 ? (
            <p className="hz-memory__working" data-testid="memory-graph-no-links">
              {t("page.memory.graphNoLinks")}
            </p>
          ) : null}
          <ForceGraphDrawing
            graph={graph}
            actions={actions}
            t={t}
            label={t("page.memory.graphTitle")}
          />
          <p
            className="hz-memory__working hz-memory__graph-counts"
            data-testid="memory-graph-counts"
          >
            <Tag text={t("page.memory.graphFilesLabel")} tone="neutral" />
            <span>{graph.nodes.length}</span>
            <Tag text={t("page.memory.graphLinksLabel")} tone="neutral" />
            <span>{links}</span>
          </p>
          {graphNotes(graph, t)}
        </>
      );
    }
  }
}
