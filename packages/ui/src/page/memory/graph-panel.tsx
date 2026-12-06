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
 * ## Why plain SVG
 *
 * The repository carries no graph library, and adding one is a maintainer's
 * decision rather than a step in this page. A deterministic ring layout needs no
 * dependency, no measurement and no animation: the same answer always draws the
 * same picture, which is what makes it reviewable in a test.
 *
 * ## Why no second scroll axis
 *
 * The page owns one scroll surface. The drawing scales to its column through the
 * SVG's own `viewBox`, so a large store makes the picture smaller rather than
 * introducing another `overflow-y` (`styles.test.ts` asserts this module declares
 * none).
 */

import type { ReactElement } from "react";

import { Alert, EmptyState, Tag } from "../../components/index.js";
import type { MemoryGraphState } from "./graph-state.js";
import type { MemoryCopyKey, MemoryTranslator } from "./copy.js";
import type { MemoryGraph, MemoryGraphNode, MemoryReadActions } from "./types.js";

/** Drawing surface, in SVG user units. The SVG scales it to its column. */
const VIEW_WIDTH = 420;
const VIEW_HEIGHT = 320;
const CENTER_X = VIEW_WIDTH / 2;
const CENTER_Y = VIEW_HEIGHT / 2;
/** Ring radius, in user units, for a small and a large store. */
const NARROW_RADIUS = 96;
const WIDE_RADIUS = 132;
/** How many nodes a ring can hold before it stops being readable. */
const WIDE_RING_AT = 10;
/** Node radius and label size, in user units. */
const NODE_RADIUS = 7;
const LABEL_SIZE = 9;
/** Longest label a node draws; the full path is its accessible name. */
const LABEL_MAX_CHARS = 24;

/** @param value a path @returns its last segment, which is what a node is called */
function labelOf(path: string): string {
  const segments = path.split("/");
  const last = segments[segments.length - 1];
  const name = last === undefined || last === "" ? path : last;
  return name.length <= LABEL_MAX_CHARS ? name : `${name.slice(0, LABEL_MAX_CHARS - 1)}…`;
}

/** One placed node. */
interface PlacedNode {
  readonly node: MemoryGraphNode;
  readonly x: number;
  readonly y: number;
}

/**
 * Place every node on one ring, in the listing's order.
 *
 * The layout is a function of the node count and the index alone, so an answer
 * always draws the same picture and a test can name a coordinate.
 *
 * @param graph the graph
 * @returns the placed nodes, in the same order as `graph.nodes`
 */
function placeNodes(graph: MemoryGraph): readonly PlacedNode[] {
  const count = graph.nodes.length;
  if (count === 0) return [];

  if (count === 1) {
    return [{ node: graph.nodes[0] as MemoryGraphNode, x: CENTER_X, y: CENTER_Y }];
  }

  const radius = count >= WIDE_RING_AT ? WIDE_RADIUS : NARROW_RADIUS;

  return graph.nodes.map((node, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
    return {
      node,
      x: CENTER_X + radius * Math.cos(angle),
      y: CENTER_Y + radius * Math.sin(angle),
    };
  });
}

/**
 * Draw one graph: its links, then its nodes.
 *
 * @param graph the graph
 * @param actions the read verbs, or `undefined` when the page cannot open a file
 * @param t the injected translator
 * @param label the section's accessible name
 * @returns the drawing
 */
function graphDrawing(
  graph: MemoryGraph,
  actions: MemoryReadActions | undefined,
  t: MemoryTranslator,
  label: string,
): ReactElement {
  const placed = placeNodes(graph);
  const byPath = new Map(placed.map((entry) => [entry.node.path, entry]));
  const open = actions?.openFile;

  return (
    <svg
      className="hz-memory__graph-drawing"
      viewBox={`0 0 ${String(VIEW_WIDTH)} ${String(VIEW_HEIGHT)}`}
      role="group"
      aria-label={label}
      data-testid="memory-graph-drawing"
      data-nodes={String(graph.nodes.length)}
      data-links={String(graph.links.length)}
    >
      {graph.links.map((link) => {
        const from = byPath.get(link.from);
        const to = byPath.get(link.to);
        if (from === undefined || to === undefined) return null;

        return (
          <line
            key={`${link.from}\u0000${link.to}`}
            className="hz-memory__graph-link"
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            data-from={link.from}
            data-to={link.to}
          />
        );
      })}
      {placed.map((entry) => {
        const node = entry.node;
        const system = node.isSystem ? t("page.memory.systemTag") : null;
        const accessible = system === null ? node.path : `${node.path} (${system})`;
        const content = (
          <>
            <circle
              className="hz-memory__graph-node-dot"
              cx={entry.x}
              cy={entry.y}
              r={NODE_RADIUS}
              data-system={node.isSystem ? "true" : undefined}
            />
            <text
              className="hz-memory__graph-node-label"
              x={entry.x}
              y={entry.y + NODE_RADIUS + LABEL_SIZE}
              fontSize={LABEL_SIZE}
              textAnchor="middle"
            >
              {labelOf(node.path)}
            </text>
          </>
        );

        return open === undefined ? (
          <g
            key={node.path}
            className="hz-memory__graph-node hz-memory__graph-node--static"
            data-testid="memory-graph-node"
            data-path={node.path}
            aria-label={accessible}
          >
            {content}
          </g>
        ) : (
          <g
            key={node.path}
            className="hz-memory__graph-node"
            role="button"
            tabIndex={0}
            aria-label={accessible}
            data-testid="memory-graph-node"
            data-path={node.path}
            onClick={() => {
              open(node.path);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              open(node.path);
            }}
          >
            {content}
          </g>
        );
      })}
    </svg>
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
          {graphDrawing(graph, actions, t, t("page.memory.graphTitle"))}
          <p className="hz-memory__working" data-testid="memory-graph-counts">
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
