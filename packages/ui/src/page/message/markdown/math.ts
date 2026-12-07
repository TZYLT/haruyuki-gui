/**
 * Formulas in Markdown prose, as React elements.
 *
 * ## Why KaTeX
 *
 * A transcript carries LaTeX because that is what an author can type and what
 * the block contract can carry as text. Typesetting it needs a TeX engine in the
 * renderer, and KaTeX is the one this build takes: it is a parser and a layout
 * engine in one package, it renders without a network request or a font it
 * cannot find locally, and its `htmlAndMathml` output carries a semantic MathML
 * tree beside the visual one, so a formula is readable to a screen reader rather
 * than being a picture of characters.
 *
 * ## Why the tree, not `renderToString`
 *
 * KaTeX's public string entry points produce markup, and markup can only reach
 * React through `dangerouslySetInnerHTML`. The Markdown renderer next door keeps
 * that door shut on purpose: its output is a React element chosen from a closed
 * table, so no token can become a tag the table does not name. A formula must
 * not reopen the door. `__renderToDomTree` returns the tree the string renderer
 * would serialise, one step earlier; walking it to React elements keeps the
 * element set closed, and escaping stays a property of React's text nodes
 * instead of one more thing that must have happened to one more string.
 *
 * ## Why an error degrades to the author's own text
 *
 * A formula can refuse to typeset: the TeX is malformed, the source exceeds the
 * length cap below, or the build does not expose the tree entry point. None of
 * those is the reader's fault and none is a reason for a blank gap. The caller
 * draws the source it parsed, delimiters included, so the reader still sees the
 * characters the author wrote -- and the author can still see what to fix. A
 * generic "invalid formula" sentence would say that something failed without
 * saying what, and an empty box would lose the only record of what was meant.
 *
 * ## The one exception that needs a DOM
 *
 * KaTeX keeps the geometry of a `PathNode` in a module-private table and offers
 * no accessor for it; the node's own `toNode()` is the supported way to read the
 * `d` attribute, and it materialises exactly one `<path>` element. That single
 * node is the only place this module touches DOM APIs, and it exists for
 * geometry only: the element is read and discarded, never inserted, and the
 * rest of the walk stays on plain objects. With no ambient `document` (a server
 * render, a unit test without a DOM) the geometry cannot be read, so the figure
 * is withheld and the caller falls back to literal text.
 *
 * ## The switch
 *
 * `mathPlugin` installs the delimiters into a Markdown-It instance. The
 * renderer keeps two instances -- one with the plugin, one without -- and picks
 * between them from the page's render-math preference, so turning formulas off
 * removes the rules rather than carrying a flag through every token.
 *
 * ## Caps and caching
 *
 * A formula longer than {@link MAX_FORMULA_LENGTH} is not parsed: the engines
 * are fast, but a message is untrusted text and unbounded work belongs nowhere
 * near a render. Parsed figures are kept in a small LRU keyed by mode and source;
 * a streamed answer repaints the same formula on every frame, and returning the
 * same element object lets React's memoisation short-circuit it.
 */

import MarkdownIt from "markdown-it";
import type { StateBlock, StateInline } from "markdown-it";
import { createElement, type ReactElement, type ReactNode } from "react";
import * as katex from "katex";
import type { KatexOptions } from "katex";

import { installTokens } from "../../../tokens/index.js";

import "katex/dist/katex.min.css";

/**
 * The Markdown-It instance type.
 *
 * The package declares its constructor as a `const`, so the default export is a
 * value and cannot be named directly in a type position. Deriving the instance
 * type from the constructor it does export keeps this module on the package's
 * public surface instead of naming an internal declaration.
 */
type MathParser = InstanceType<typeof MarkdownIt>;

/**
 * The options every figure is built with.
 *
 * `htmlAndMathml` is what makes the result accessible: the HTML half paints the
 * formula and the MathML half states it. `throwOnError` is what lets this module
 * own the failure instead of KaTeX's fallback span, `strict: "ignore"` accepts
 * the convenient TeX a chat can contain, `trust: false` refuses commands that
 * would load or link anything, and the two caps bound macro expansion and
 * explicit sizes. No macros are supplied: a formula must mean what its own
 * source says, not what an earlier formula in the same page defined.
 *
 * `displayMode` is supplied per call and is deliberately absent here.
 */
const MATH_OPTIONS = {
  output: "htmlAndMathml",
  throwOnError: true,
  strict: "ignore",
  trust: false,
  maxExpand: 1000,
  maxSize: 20,
} satisfies Omit<KatexOptions, "displayMode">;

/** A formula longer than this many characters is not parsed. */
const MAX_FORMULA_LENGTH = 2000;

/** How many parsed figures the LRU keeps before evicting its oldest entry. */
const MAX_CACHE_ENTRIES = 200;

/**
 * The part of KaTeX's runtime surface its type declarations do not describe.
 *
 * `__renderToDomTree` is exported by the package and documented only as an
 * internal tool for custom outputs; the shipped `.d.ts` omits it, so the cast is
 * the price of using the tree instead of the markup string. The guard below is
 * evaluated once at module load: a future release that removes the export makes
 * every formula degrade to literal text instead of failing at render time.
 */
interface KatexInternals {
  readonly __renderToDomTree?: (expression: string, options: KatexOptions) => unknown;
}

const KATEX_INTERNALS = katex as unknown as KatexInternals;

const renderToDomTree =
  typeof KATEX_INTERNALS.__renderToDomTree === "function"
    ? KATEX_INTERNALS.__renderToDomTree
    : null;

/**
 * One node of the tree `__renderToDomTree` returns.
 *
 * KaTeX does not declare a shared interface for these nodes, so the walk reads a
 * closed set of fields and refuses anything that does not fit one of the shapes
 * below. The fields are optional because the node classes differ; the shape is
 * decided once, in {@link nodeKind}.
 */
interface MathNode {
  /** Child nodes, on every container form. */
  readonly children?: readonly MathNode[];
  /** CSS classes, on spans, anchors, symbols and MathML elements. */
  readonly classes?: readonly string[];
  /** Element attributes, on spans, anchors, SVG, line and MathML elements. */
  readonly attributes?: Readonly<Record<string, string>>;
  /** Inline style object, on spans, anchors and symbols. */
  readonly style?: Readonly<Record<string, string>>;
  /** The character a text or symbol node draws. */
  readonly text?: string;
  /** The MathML tag name, on a MathML element. */
  readonly type?: string;
  /** Space width in ems, on a space node. */
  readonly width?: number;
  /** The character a space node uses when it has one. */
  readonly character?: string | null;
  /** The private path-table key, on a path node. */
  readonly pathName?: string;
  /** The path geometry, when the node carries its own rather than a table key. */
  readonly alternate?: string;
  /** Image source, on the defensive image shape. */
  readonly src?: string;
  /** Image description, on the defensive image shape. */
  readonly alt?: string;
  /** Italic correction in ems, on a symbol node. */
  readonly italic?: number;
  /**
   * Materialise this one node as a DOM element.
   *
   * Only the path-geometry exception calls it; see the module header.
   *
   * @returns the element, belonging to the document it was created in
   */
  readonly toNode?: () => Element;
}

/** The structural shapes the walk knows how to draw. */
type NodeKind =
  | "anchor"
  | "fragment"
  | "image"
  | "line"
  | "math"
  | "path"
  | "space"
  | "span"
  | "svg"
  | "symbol"
  | "text";

/**
 * Decode one node's structural shape.
 *
 * The order matters, because the shapes overlap on purpose: a symbol carries
 * `text`, a MathML text node carries `text` and nothing else, a space carries a
 * width, a MathML element carries `type`, and a container is whichever of
 * span/anchor/fragment/SVG its fields say it is. Returning `null` for an
 * unknown shape is deliberate: the figure is withheld rather than drawn wrong.
 *
 * @param node the node to classify
 * @returns the shape, or `null` when this walk does not know it
 */
function nodeKind(node: MathNode): NodeKind | null {
  if (typeof node.text === "string") {
    return Array.isArray(node.classes) ? "symbol" : "text";
  }

  if (typeof node.width === "number" && "character" in node) return "space";

  if (typeof node.pathName === "string") return "path";

  // An image would be a request to load a remote resource. Nothing this build
  // draws may do that, so the shape is recognised only to be skipped.
  if (typeof node.src === "string" && typeof node.alt === "string") return "image";

  if (typeof node.type === "string") return "math";

  if (Array.isArray(node.children)) {
    // A fragment has classes but no attribute bag; span and anchor always carry
    // one, and an anchor is the form whose attribute bag names its target.
    if (!Array.isArray(node.classes)) return "svg";
    if (node.attributes === undefined) return "fragment";
    return "href" in node.attributes ? "anchor" : "span";
  }

  return node.attributes === undefined ? null : "line";
}

/**
 * Format a length the way KaTeX's own nodes do.
 *
 * @param value length in ems
 * @returns the CSS length
 */
function em(value: number): string {
  return `${Number(value.toFixed(4))}em`;
}

/**
 * Attributes that never become React props.
 *
 * `href` and `src` are dropped even inside a formula: a TeX `\href` is a link
 * the author asked for, but the renderer's link policy lives in one place and a
 * formula is not allowed to route around it. A string `style` attribute cannot
 * become a React style object without parsing it, and every visual style this
 * walk needs is copied from the node's own style object instead.
 */
const BLOCKED_ATTRIBUTES: ReadonlySet<string> = new Set([
  "action",
  "background",
  "cite",
  "formaction",
  "href",
  "poster",
  "src",
  "style",
  "xlink:href",
]);

/**
 * Build the props shared by every element form.
 *
 * @param node the node being drawn
 * @returns class name, style object and the safe subset of attributes
 */
function elementProps(node: MathNode): Record<string, unknown> {
  const props: Record<string, unknown> = {};

  if (Array.isArray(node.classes) && node.classes.length > 0) {
    props.className = node.classes.join(" ");
  }

  if (node.style !== undefined) {
    const style: Record<string, string> = { ...node.style };

    if (Object.keys(style).length > 0) props.style = style;
  }

  for (const [name, value] of Object.entries(node.attributes ?? {})) {
    if (BLOCKED_ATTRIBUTES.has(name.toLowerCase())) continue;

    props[name] = String(value);
  }

  return props;
}

/**
 * Read the geometry of one path node.
 *
 * When the node carries an `alternate` the geometry is public. Otherwise KaTeX
 * keeps it in a module-private table, and `toNode()` is the only way to read it:
 * one `<path>` element is created for the duration of the read and never
 * inserted anywhere.
 *
 * @param node the path node
 * @returns the `d` attribute, or `null` when it cannot be read here
 */
function pathGeometry(node: MathNode): string | null {
  if (typeof node.alternate === "string" && node.alternate !== "") return node.alternate;

  // The read needs a document. A server render or a DOM-less test has none, so
  // the figure is withheld and the caller draws the source instead.
  if (typeof document === "undefined") return null;

  if (typeof node.toNode !== "function") return null;

  const element = node.toNode.call(node);

  return element.getAttribute("d");
}

/**
 * Draw one node as React nodes.
 *
 * A node may produce several nodes (a fragment contributes its children and no
 * element of its own), which is why the result is an array.
 *
 * @param node the node to draw
 * @param key the React key prefix for this position
 * @returns the React nodes, in document order
 */
function toNodes(node: MathNode, key: string): ReactNode[] {
  const kind = nodeKind(node);

  switch (kind) {
    case "text":
      return [node.text ?? ""];

    case "space": {
      if (typeof node.character === "string") return [node.character];

      return [createElement("mspace" as "div", { key, width: em(node.width ?? 0) })];
    }

    case "symbol": {
      const classes = node.classes ?? [];
      const style: Record<string, string> = { ...(node.style ?? {}) };
      const italic = node.italic ?? 0;

      // A symbol is a plain text node unless it needs a span for its classes,
      // its style or its italic correction -- the same rule KaTeX's own
      // `SymbolNode.toNode` follows.
      if (italic > 0) style.marginRight = em(italic);

      if (classes.length === 0 && Object.keys(style).length === 0) {
        return [node.text ?? ""];
      }

      return [
        createElement(
          "span",
          {
            key,
            className: classes.length > 0 ? classes.join(" ") : undefined,
            style: Object.keys(style).length > 0 ? style : undefined,
          },
          node.text ?? "",
        ),
      ];
    }

    case "math":
      return [
        createElement(
          node.type as "div",
          { key, ...elementProps(node) },
          ...toChildren(node.children, key),
        ),
      ];

    case "anchor":
      // The href is dropped by `elementProps`; an anchor that survives the walk
      // is a styled wrapper, not a navigation target.
      return [
        createElement("a", { key, ...elementProps(node) }, ...toChildren(node.children, key)),
      ];

    case "span":
      return [
        createElement("span", { key, ...elementProps(node) }, ...toChildren(node.children, key)),
      ];

    case "svg":
      return [
        createElement("svg", { key, ...elementProps(node) }, ...toChildren(node.children, key)),
      ];

    case "path": {
      const geometry = pathGeometry(node);

      if (geometry === null) {
        throw new Error("A KaTeX path node cannot be read without a DOM");
      }

      return [createElement("path", { key, d: geometry })];
    }

    case "line":
      return [createElement("line", { key, ...elementProps(node) })];

    case "fragment":
      return toChildren(node.children, key);

    case "image":
      // Recognised, never drawn: see the module header and the link policy.
      return [];

    case null:
      throw new Error("Unsupported KaTeX tree node");
  }
}

/**
 * Draw every child of a container, keeping keys stable by position.
 *
 * @param children the child nodes, when present
 * @param key the React key prefix for the container
 * @returns the React nodes
 */
function toChildren(children: readonly MathNode[] | undefined, key: string): ReactNode[] {
  const nodes: ReactNode[] = [];

  for (const [index, child] of (children ?? []).entries()) {
    nodes.push(...toNodes(child, `${key}.${index}`));
  }

  return nodes;
}

/** Parsed figures, oldest first: a `Map` iterates in insertion order. */
const cache = new Map<string, ReactElement>();

/**
 * Read a cached figure and mark it recent.
 *
 * @param key the cache key
 * @returns the element, or `undefined` when the formula has not been parsed
 */
function cachedFigure(key: string): ReactElement | undefined {
  const cached = cache.get(key);

  if (cached === undefined) return undefined;

  // Re-inserting is what makes the eviction order least-recently-used rather
  // than least-recently-inserted.
  cache.delete(key);
  cache.set(key, cached);

  return cached;
}

/**
 * Remember one parsed figure, evicting the oldest when full.
 *
 * @param key the cache key
 * @param element the element to keep
 */
function rememberFigure(key: string, element: ReactElement): void {
  cache.set(key, element);

  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;

    if (oldest === undefined) break;

    cache.delete(oldest);
  }
}

/**
 * Typeset one formula, or return `null` when this build cannot.
 *
 * Returning `null` is the whole failure contract: the caller then draws the
 * source it parsed. The same source and mode always return the same element
 * object (until it falls out of the LRU), which is what lets a streamed answer
 * reuse the previous frame's subtree.
 *
 * @param tex the formula source, without its delimiters
 * @param display whether the formula is display math
 * @returns the figure, or `null` when it cannot be drawn here
 */
export function mathFigure(tex: string, display: boolean): ReactElement | null {
  if (renderToDomTree === null) return null;

  if (tex.length > MAX_FORMULA_LENGTH) return null;

  const key = `${display ? "block" : "inline"}\u0000${tex}`;
  const cached = cachedFigure(key);

  if (cached !== undefined) return cached;

  try {
    // The tree build and the walk are inside one `try`: either can throw, and
    // both mean the same thing to a reader -- draw the source, not a broken
    // half-figure.
    const tree = renderToDomTree(tex, { ...MATH_OPTIONS, displayMode: display });

    if (tree === null || typeof tree !== "object") return null;

    const element = createElement(
      "span",
      { className: "hz-message-md__math" },
      ...toNodes(tree as MathNode, "math"),
    );

    rememberFigure(key, element);

    return element;
  } catch {
    return null;
  }
}

/** Marks the style element holding the formula rules, so injection stays idempotent. */
export const MATH_STYLE_ELEMENT_ID = "haruyuki-ui-page-message-math";

/**
 * The formula rules.
 *
 * The colours are the three maths slots: the formula's foreground, the surface a
 * display formula sits on, and the colour of a source fallback. A fallback is
 * drawn as the author's characters, so it takes the code family rather than the
 * formula face -- it is source, not typeset mathematics.
 *
 * KaTeX's own stylesheet brings the faces and the metrics; this sheet only
 * scopes the result to the prose container and sets the parts the token layer
 * owns.
 */
export const MATH_CSS = `
.hz-message-md__math {
  color: var(--ui-math-fg);
}

.hz-message-md__math--block {
  display: block;
  margin-block: var(--ui-space-0) var(--ui-space-5);
  padding: var(--ui-space-2) var(--ui-space-4);
  border-radius: var(--ui-radius-1);
  background-color: var(--ui-math-bg);
  overflow-x: auto;
}

.hz-message-md__math--error {
  color: var(--ui-math-error);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  white-space: pre-wrap;
}

.hz-message-md__math .katex-display {
  margin: var(--ui-space-0);
}
`;

/**
 * Install the token sheet and the formula rules, once each.
 *
 * Called from the prose block's render, beside the Markdown sheet: the two are
 * installed together so a page cannot draw typeset formulas with the prose rules
 * missing, or prose with a formula stylesheet nobody uses.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the formula rules
 */
export function ensureMathStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureMathStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(MATH_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = MATH_STYLE_ELEMENT_ID;
  style.textContent = MATH_CSS;
  target.head.appendChild(style);

  return style;
}

/** The dollar sign, as a character code. */
const DOLLAR = 0x24;

/** The backslash, as a character code. */
const BACKSLASH = 0x5c;

/**
 * Whether a character ends the formula text on the opening or closing side.
 *
 * Newlines count: a formula does not start or end with the whitespace of a
 * soft wrap.
 *
 * @param code the character code
 * @returns whether it is whitespace
 */
function isFormulaSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/**
 * The inline `$...$` rule.
 *
 * Two dollars are recognised before one, so `$$` is never read as an empty
 * inline formula; a doubled dollar is left to the block rule (which runs first
 * at a line start) or to literal text. The Pandoc guards keep prose out of the
 * parser: `$5 and $10` has a space before its only candidate closing dollar, so
 * it stays a price list.
 *
 * @param state the inline parser state
 * @param silent whether the rule is only being tested for a match
 * @returns whether a formula token was produced
 */
function mathInline(state: StateInline, silent: boolean): boolean {
  const start = state.pos;

  if (state.src.charCodeAt(start) !== DOLLAR) return false;

  // `$$` is display math and belongs to the block rule; refusing it here is
  // what keeps the two rules from fighting over the same two characters.
  if (state.src.charCodeAt(start + 1) === DOLLAR) return false;

  const contentStart = start + 1;

  if (contentStart >= state.posMax) return false;

  // Pandoc guard: no whitespace may follow the opening dollar.
  if (isFormulaSpace(state.src.charCodeAt(contentStart))) return false;

  let position = contentStart;
  let close = -1;

  while (position < state.posMax) {
    const code = state.src.charCodeAt(position);

    // An escaped character is part of the formula text, not a closer.
    if (code === BACKSLASH) {
      position += 2;
      continue;
    }

    if (code === DOLLAR) {
      close = position;
      break;
    }

    position += 1;
  }

  if (close < 0) return false;

  const content = state.src.slice(contentStart, close);

  if (content.trim() === "") return false;

  // Pandoc guards on the closing side: no whitespace before it, and no digit
  // directly after it, so `$5 and $10` and `$3.50` stay prose.
  if (isFormulaSpace(state.src.charCodeAt(close - 1))) return false;
  if (state.src.charAt(close + 1).match(/[0-9]/) !== null) return false;

  if (silent) return true;

  const token = state.push("math_inline", "math", 0);
  token.markup = "$";
  token.content = content;
  state.pos = close + 1;

  return true;
}

/**
 * The block `$$...$$` rule.
 *
 * A block starts on a line whose first non-space characters are `$$` and ends on
 * a line that is `$$` alone, or on the same line when it closes there
 * (`$$x^2$$`). Without a closing line the rule declines and the source stays
 * literal text, which is the only honest reading of a half-typed formula.
 *
 * @param state the block parser state
 * @param startLine the line the rule starts at
 * @param endLine the line the current container ends at
 * @param silent whether the rule is only being tested for a match
 * @returns whether a formula token was produced
 */
function mathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  // An indented block is code, not mathematics; the code rule owns it.
  if ((state.sCount[startLine] ?? 0) - state.blkIndent >= 4) return false;

  const start = (state.bMarks[startLine] ?? 0) + (state.tShift[startLine] ?? 0);
  const max = state.eMarks[startLine] ?? 0;

  if (start + 2 > max) return false;
  if (state.src.slice(start, start + 2) !== "$$") return false;

  const openRest = state.src.slice(start + 2, max);
  let content: string;
  let nextLine: number;

  if (openRest.trim() !== "") {
    // A one-line block: the rest of this line is the formula and ends with the
    // closing delimiter.
    const trimmed = openRest.trimEnd();

    if (!trimmed.endsWith("$$")) return false;

    content = trimmed.slice(0, -2).trim();
    nextLine = startLine + 1;
  } else {
    let closing = startLine + 1;

    while (closing < endLine) {
      const lineStart = (state.bMarks[closing] ?? 0) + (state.tShift[closing] ?? 0);
      const lineEnd = state.eMarks[closing] ?? 0;

      if (state.src.slice(lineStart, lineEnd).trim() === "$$") break;

      closing += 1;
    }

    if (closing >= endLine) return false;

    const lines: string[] = [];

    for (let line = startLine + 1; line < closing; line += 1) {
      const lineStart = (state.bMarks[line] ?? 0) + (state.tShift[line] ?? 0);

      lines.push(state.src.slice(lineStart, state.eMarks[line] ?? 0));
    }

    content = lines.join("\n").trim();
    nextLine = closing + 1;
  }

  if (content === "") return false;

  if (silent) return true;

  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.markup = "$$";
  token.content = content;
  token.map = [startLine, nextLine];
  state.line = nextLine;

  return true;
}

/**
 * Install the formula delimiters into a Markdown-It instance.
 *
 * Registered after `escape`, so `\$` has already become a literal dollar by the
 * time these rules look at the source, and after `blockquote`, so a formula
 * cannot end a quote it should be nested in. The block rule also takes part in
 * terminating paragraphs, references, blockquotes and list items: a formula line
 * must be able to start a block wherever a fence could.
 *
 * @param md the parser to extend
 */
export function mathPlugin(md: MathParser): void {
  md.inline.ruler.after("escape", "math_inline", mathInline);
  md.block.ruler.after("blockquote", "math_block", mathBlock, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
}
