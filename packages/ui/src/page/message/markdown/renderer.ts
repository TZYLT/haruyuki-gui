/**
 * Markdown prose as React elements.
 *
 * The block contract promises the text is Markdown **as written**: it was never
 * sanitised into HTML on the way in, so whatever turns it into markup here is the
 * only thing standing between a message and the document. Three decisions follow
 * from that, and all three are about keeping the answer in one place.
 *
 * **`html: false`.** Raw HTML in a message is not markup, it is text the author
 * typed. With the option off, markdown-it emits it as a text token and a reader
 * sees `<script>` the way they see every other character. Turning it on would
 * hand the document whatever arrived on the wire.
 *
 * **The token stream is the output, not an intermediate.** markdown-it can also
 * produce an HTML string, but that string could only reach React through
 * `dangerouslySetInnerHTML`, and then every guarantee above would rest on one
 * string having been escaped correctly in one place. Walking the tokens instead
 * means the page never holds markup: each token becomes a React element chosen
 * from a closed table below, and a tag this table does not name cannot appear,
 * whatever a future grammar or plugin produces.
 *
 * **Links are filtered by protocol.** A `javascript:` URL is a script with a
 * friendly name, and the set of schemes a browser acts on keeps growing. The
 * allow list is the schemes worth following from a transcript; anything else
 * keeps its text and loses its target, so nothing is hidden and nothing is
 * navigable.
 *
 * Sizing lives in the stylesheet at the bottom of this file, not in the
 * elements. Every rule takes a `--ui-*` token, which is what keeps prose in the
 * same typographic system as the rest of the page instead of introducing a
 * second scale beside it.
 */

import MarkdownIt from "markdown-it";
import type { Token } from "markdown-it";
import { createElement, type ReactElement, type ReactNode } from "react";

import { useT, type Translator } from "../../../i18n/index.js";
import { useRenderMath } from "../../render-math.js";
import { ensureMessageStyles } from "../styles.js";

import { codeFigure, ensureHighlightStyles } from "./highlight.js";
import { mathFigure, mathPlugin } from "./math.js";

/**
 * The protocols a link may carry.
 *
 * An allow list rather than a deny list: the set of schemes a browser will act on
 * grows (`javascript:`, `data:`, `vbscript:`, and whatever a host adds next),
 * while the set worth following from a transcript is fixed.
 */
const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", "mailto:"]);

/**
 * The parser options both instances share.
 *
 * `linkify` and `typographer` are off because both invent structure from prose:
 * linkify turns bare words into links the author did not write, and typographer
 * replaces characters, a poor trade in a transcript that may be read for exact
 * strings. `breaks` is off so a single newline stays a line break of the source
 * rather than of the layout -- Markdown's own rule, and the one a person writing
 * Markdown expects.
 */
const PARSER_OPTIONS = {
  html: false,
  linkify: false,
  breaks: false,
  typographer: false,
} as const;

/**
 * The two parser configurations this package uses.
 *
 * They differ in exactly one way: the second also carries the formula rules of
 * `math.ts`. Two instances rather than one instance with a flag is the point --
 * the render-math preference is a reader's decision about whether a parser may
 * interpret formulas at all, and the cheapest honest way to say "off" is a
 * parser that never learned the delimiters. A runtime flag would leave the rules
 * installed and make every token producer remember to consult it.
 *
 * Every other option is shared, so turning formulas on cannot change how
 * headings, lists, links or fences are read.
 */
const markdown = new MarkdownIt(PARSER_OPTIONS);
const markdownWithMath = new MarkdownIt(PARSER_OPTIONS).use(mathPlugin);

/** Everything a token may become, and the class its rule is written against. */
const TAGS: Readonly<Record<string, { readonly tag: string; readonly className?: string }>> = {
  heading_open: { tag: "h2", className: "hz-message-md__heading" },
  paragraph_open: { tag: "p", className: "hz-message-md__paragraph" },
  blockquote_open: { tag: "blockquote", className: "hz-message-md__quote" },
  bullet_list_open: { tag: "ul", className: "hz-message-md__list" },
  ordered_list_open: { tag: "ol", className: "hz-message-md__list" },
  list_item_open: { tag: "li", className: "hz-message-md__item" },
  table_open: { tag: "table", className: "hz-message-md__table" },
  thead_open: { tag: "thead" },
  tbody_open: { tag: "tbody" },
  tr_open: { tag: "tr" },
  th_open: { tag: "th", className: "hz-message-md__cell" },
  td_open: { tag: "td", className: "hz-message-md__cell" },
  strong_open: { tag: "strong" },
  em_open: { tag: "em" },
  s_open: { tag: "s" },
  link_open: { tag: "a", className: "hz-message-md__link" },
  code_inline: { tag: "code", className: "hz-message-md__code" },
};

/**
 * The heading element for one heading token.
 *
 * `h1` is deliberately not produced: a message is not a document, and letting a
 * paragraph arrive at the page title's size would make two turns able to look
 * like the page itself. Level one shifts to level two, and the scale below keeps
 * the remaining levels distinct.
 *
 * @param level the heading level markdown-it reported
 * @returns the tag name
 */
function headingTag(level: number): string {
  return `h${Math.min(Math.max(level, 2), 6)}`;
}

/** One node of the tree built from the token stream. */
type TreeNode = string | ElementNode | RenderedNode;

/**
 * An element waiting for, or already carrying, its children.
 *
 * `transparent` marks a frame that contributes no element of its own and splices
 * its children into the parent instead. Markdown uses that for a paragraph inside
 * a tight list: the text is a list item, not a paragraph with margins, and the
 * parser says so by marking the token hidden rather than by leaving it out.
 */
interface ElementNode {
  readonly tag: string;
  readonly props: Record<string, unknown>;
  readonly children: TreeNode[];
  readonly transparent?: boolean;
}

/**
 * An element another renderer already built.
 *
 * A fence is drawn by the highlighter, which returns a finished element rather
 * than a tag and props. Wrapping it keeps one node type in the tree and lets the
 * key be attached at the point where the tree becomes React nodes.
 */
interface RenderedNode {
  readonly element: ReactElement;
}

/**
 * Read a token attribute as a string.
 *
 * `attrGet` is typed `string | number | null` because some attributes are
 * numeric. Every attribute this module reads is textual, so a number is turned
 * into its string form rather than leaking a non-string into a prop the DOM would
 * serialise differently.
 *
 * @param token the token
 * @param name the attribute name
 * @returns the value, or `undefined` when absent
 */
function stringAttr(token: Token, name: string): string | undefined {
  const value = token.attrGet(name);

  return value === null ? undefined : String(value);
}

/** Props of {@link MarkdownContent}. */
export interface MarkdownContentProps {
  /** The Markdown source, exactly as the block carried it. */
  readonly source: string;
}

/**
 * Whether a URL may become a link.
 *
 * Relative URLs are allowed: they are the shape a message uses to point at
 * something beside it, and they cannot carry a scheme. A scheme is compared
 * case-insensitively, because a browser reads `JaVaScRiPt:` as `javascript:`.
 *
 * @param href the candidate URL
 * @returns whether it may be navigated to
 */
export function isAllowedLink(href: string): boolean {
  // Control characters and whitespace are removed first. A browser deletes tabs
  // and newlines before it parses a scheme, so `java\nscript:` is a working
  // `javascript:` URL that a naive prefix test would call relative.
  const cleaned = href.replace(/[\u0000-\u0020\u007f]/g, "");

  if (cleaned === "") return false;

  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned)?.[1];

  if (scheme === undefined) return true;

  return ALLOWED_PROTOCOLS.has(`${scheme.toLowerCase()}:`);
}

/**
 * Build the element a token opens.
 *
 * @param token the opening token
 * @returns the element node, or `null` when the token has no element form
 */
function openElement(token: Token): ElementNode | null {
  if (token.type === "link_open") {
    const href = stringAttr(token, "href");

    // An unsafe or absent target keeps the anchor so the closing token still
    // matches, but carries no href: the text stays readable and inert rather
    // than the reader being offered a control that goes somewhere unexpected.
    if (href === undefined || !isAllowedLink(href)) {
      return { tag: "a", props: { className: "hz-message-md__link" }, children: [] };
    }

    return {
      tag: "a",
      props: {
        className: "hz-message-md__link",
        href: href.replace(/[\u0000-\u0020\u007f]/g, ""),
        target: "_blank",
        rel: "noopener noreferrer",
        title: stringAttr(token, "title"),
      },
      children: [],
    };
  }

  if (token.type === "heading_open") {
    const level = Number.parseInt(token.tag.slice(1), 10);

    return {
      tag: headingTag(Number.isNaN(level) ? 2 : level),
      props: { className: TAGS.heading_open?.className },
      children: [],
    };
  }

  const entry = TAGS[token.type];

  if (entry === undefined) {
    // A container this table does not name. Its children still render one level
    // flatter, because dropping them would lose the author's words.
    return { tag: "div", props: {}, children: [] };
  }

  // A paragraph inside a tight list is marked hidden: Markdown's own way of
  // saying the text belongs to the item rather than to a paragraph of its own.
  // Rendering it would put block margins between two consecutive bullets.
  if (token.type === "paragraph_open" && token.hidden) {
    return { tag: "div", props: {}, children: [], transparent: true };
  }

  const props: Record<string, unknown> = {};

  if (entry.className !== undefined) props.className = entry.className;

  if (token.type === "ordered_list_open") {
    const start = stringAttr(token, "start");

    if (start !== undefined) props.start = Number.parseInt(start, 10);
  }

  return { tag: entry.tag, props, children: [] };
}

/**
 * Build the nodes one token contributes on its own, outside any element.
 *
 * @param token the token
 * @param key the React key
 * @param t the active translator
 * @returns the nodes, empty when the token only opens or closes something
 */
function leafNodes(token: Token, key: string, t: Translator): TreeNode[] {
  switch (token.type) {
    case "text":
      return [token.content];

    case "softbreak":
      return ["\n"];

    case "hardbreak":
      return [{ tag: "br", props: { key }, children: [] }];

    case "hr":
      return [{ tag: "hr", props: { key, className: "hz-message-md__rule" }, children: [] }];

    case "code_inline":
      return [
        {
          tag: "code",
          props: { key, className: "hz-message-md__code" },
          children: [token.content],
        },
      ];

    case "math_inline":
    case "math_block": {
      const display = token.type === "math_block" || token.markup === "$$";
      const figure = mathFigure(token.content, display);

      // The figure could not be built: malformed TeX, the length cap, a build
      // without KaTeX's tree entry point, or a tree this walker does not know.
      // The source is the only record of what the author meant, so it is drawn
      // as written -- delimiters included -- rather than as a blank gap.
      if (figure === null) {
        return [
          {
            tag: display ? "div" : "span",
            props: {
              key,
              className: display
                ? "hz-message-md__math hz-message-md__math--block hz-message-md__math--error"
                : "hz-message-md__math hz-message-md__math--error",
            },
            children: [`${token.markup}${token.content}${token.markup}`],
          },
        ];
      }

      if (!display) return [{ element: figure }];

      // Display math is a block: the wrapper owns the block rhythm and the
      // horizontal scroll region, so a wide formula scrolls instead of widening
      // the page.
      return [
        {
          tag: "div",
          props: { key, className: "hz-message-md__math hz-message-md__math--block" },
          children: [{ element: figure }],
        },
      ];
    }

    case "image":
      return [imagePlaceholder(token, key, t)];

    case "html_inline":
    case "html_block":
      // Unreachable with `html: false`; mapped to text rather than dropped so a
      // future option change degrades into visible characters, not silence.
      return token.content === "" ? [] : [token.content];

    default:
      return token.content === "" ? [] : [token.content];
  }
}

/**
 * Build the placeholder an image token becomes.
 *
 * This build loads no remote image, so `![]()` cannot become a picture. A blank
 * gap would be the one outcome worse than a placeholder: the author meant to show
 * something, and the description is what they asked a reader without the image to
 * read. The address is used when there is no description, because it is at least
 * something a reader can act on.
 *
 * The wording comes from a message key, not from a literal in this file, so a
 * reader in either locale gets a sentence rather than a bracketed code. That is
 * why the translator is threaded down to here: a placeholder is user-facing copy,
 * and this module draws it in the page's locale like everything else it renders.
 *
 * @param token the image token
 * @param key the React key
 * @param t the active translator
 * @returns the placeholder node
 */
function imagePlaceholder(token: Token, key: string, t: Translator): TreeNode {
  const alt = token.content.trim();
  // The author's description is what a reader without the image is meant to read,
  // so it wins. The address is the fallback, because a reader can at least act on
  // it -- and an image with neither still says something, rather than leaving a
  // gap where a picture was.
  const described = alt === "" ? (stringAttr(token, "src") ?? "") : alt;

  return {
    tag: "span",
    props: { key, className: "hz-message-md__image" },
    children: [t("component.message.imagePlaceholder", { description: described.trim() })],
  };
}

/**
 * Build the tree for a token stream.
 *
 * Block and inline tokens share this walk because they share a shape: a
 * properly nested sequence of `_open`/`_close` pairs with leaves in between.
 * Pairing is a stack rather than a table of matching close tokens, so the only
 * grammar this module writes down is the one in `TAGS`.
 *
 * @param tokens the tokens to walk
 * @param path key prefix, so siblings stay distinguishable across renders
 * @param t the active translator, for the one token type that carries copy
 * @returns the nodes
 */
function buildTree(tokens: readonly Token[], path: string, t: Translator): TreeNode[] {
  const root: ElementNode = { tag: "", props: {}, children: [] };
  const stack: ElementNode[] = [root];

  for (const [index, token] of tokens.entries()) {
    const current = stack[stack.length - 1] ?? root;
    const key = `${path}.${index}`;

    if (token.type === "inline") {
      current.children.push(...buildTree(token.children ?? [], key, t));
      continue;
    }

    if (token.type === "fence" || token.type === "code_block") {
      // A fence inside prose is the same object as a split-out code block, so it
      // is drawn by the same renderer. It carries no caption: the prose already
      // reads as prose, and a label row inside a sentence would break the flow
      // for a reader scanning the answer.
      current.children.push({
        element: codeFigure(
          token.content.replace(/\n$/, ""),
          token.info,
          "message-block-code-inline",
          "",
        ),
      });
      continue;
    }

    if (token.type.endsWith("_open")) {
      const opened = openElement(token);

      if (opened !== null) stack.push(opened);
      continue;
    }

    if (token.type.endsWith("_close")) {
      const closed = stack.pop();

      if (closed !== undefined && stack.length > 0) {
        const parent = stack[stack.length - 1] ?? root;

        // A transparent frame contributes its children and no element, which is
        // what a tight list item's paragraph is: the text belongs to the item,
        // and a paragraph there would put block margins between two bullets.
        if (closed.transparent === true) parent.children.push(...closed.children);
        else parent.children.push(closed);
      }

      continue;
    }

    current.children.push(...leafNodes(token, key, t));
  }

  // Anything the stream left open is closed here rather than dropped. A message
  // being streamed ends mid-paragraph on most frames, and half a paragraph is
  // what a reader expects to see; a message whose source ended inside a list gets
  // the list it opened, truncated where the text stopped.
  while (stack.length > 1) {
    const closed = stack.pop();
    const parent = stack[stack.length - 1];

    if (closed === undefined || parent === undefined) break;

    if (closed.transparent === true) parent.children.push(...closed.children);
    else parent.children.push(closed);
  }

  return root.children;
}

/**
 * Convert a tree to React nodes.
 *
 * @param nodes the tree nodes
 * @param path key prefix for the produced elements
 * @returns the elements
 */
function toElements(nodes: readonly TreeNode[], path: string): ReactNode[] {
  return nodes.map((node, index) => {
    if (typeof node === "string") return node;

    const key = `${path}.${index}`;

    if ("element" in node) return cloneWithKey(node.element, key);

    // A transparent node that never met its closing token still contributes
    // nothing of its own; its children were already spliced or are empty.
    if (node.transparent === true) return toElements(node.children, key);

    return createElement(
      node.tag as "div",
      { key, ...node.props },
      ...toElements(node.children, key),
    );
  });
}

/**
 * Re-key an element another renderer produced.
 *
 * The highlighter does not know where in the document its figure will sit, so it
 * cannot supply a stable key. Rebuilding the element here is how the key is
 * attached without asking the highlighter to take a position it has no view of.
 *
 * @param element the element to re-key
 * @param key the React key
 * @returns the keyed element
 */
function cloneWithKey(element: ReactElement, key: string): ReactElement {
  const { children, ...props } = element.props as { children?: ReactNode };

  return createElement(element.type, { ...props, key }, children);
}

/**
 * Render Markdown source as React elements.
 *
 * @param props component props
 * @returns the rendered prose
 */
export function MarkdownContent({ source }: MarkdownContentProps): ReactElement {
  const t = useT();
  const renderMath = useRenderMath();
  const parser = renderMath ? markdownWithMath : markdown;
  const children = toElements(buildTree(parser.parse(source, {}), "md", t), "md");

  return createElement("div", { className: "hz-message-md" }, ...children);
}

/** Marks the style element the prose rules live in, so injection stays idempotent. */
export const MARKDOWN_STYLE_ELEMENT_ID = "haruyuki-ui-page-message-markdown";

/**
 * The prose rules.
 *
 * Every size, space and colour names an existing slot. Paragraph spacing is the
 * `12` step, which is what the visual contract asks between paragraphs; the
 * heading steps stop at `--ui-font-size-4` because a message is not a document
 * and a turn must not be able to take on the page title's size.
 *
 * The block rhythm is set with `margin-block` on each element and a zero on the
 * last child, rather than with a container gap: a gap cannot collapse against a
 * nested list's own spacing, and the last-child reset is what stops a turn from
 * ending in dead space before the next block.
 */
export const MARKDOWN_CSS = `
/* The plain-text rule preserves whitespace, because for that path a newline in the
   string is a line the author meant. Markdown is the opposite: one newline is a
   soft wrap that joins its neighbouring line, which is why the parser can only
   express a forced break as a hardbreak token. Resetting here is what lets the
   shared scale be reused without also inheriting that rule's line handling. */
.hz-message-md {
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  white-space: normal;
  overflow-wrap: anywhere;
}

.hz-message-md__paragraph,
.hz-message-md__heading,
.hz-message-md__quote,
.hz-message-md__list,
.hz-message-md__table,
.hz-message-md__rule {
  margin-block: var(--ui-space-0) var(--ui-space-5);
}

.hz-message-md > :last-child {
  margin-block-end: var(--ui-space-0);
}

.hz-message-md__heading {
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-1);
}

.hz-message-md__heading + .hz-message-md__heading {
  margin-block-start: var(--ui-space-5);
}

.hz-message-md__list {
  padding-inline-start: var(--ui-space-7);
}

.hz-message-md__item + .hz-message-md__item {
  margin-block-start: var(--ui-space-2);
}

.hz-message-md__item > .hz-message-md__paragraph {
  margin-block-end: var(--ui-space-0);
}

.hz-message-md__quote {
  margin-inline: var(--ui-space-0);
  padding-inline-start: var(--ui-space-4);
  border-inline-start: 1px solid var(--ui-color-neutral-3);
  background-color: transparent;
  color: var(--ui-color-neutral-2);
}

.hz-message-md__link {
  color: var(--ui-color-accent-1);
  text-decoration: underline;
}

.hz-message-md__link:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

/* Inline code is a mark, not a block: it must not introduce a line box of its own
   or a fence inside a sentence would read as a paragraph break. Its spaces are
   the author's, though, so it restores the whitespace the prose reset above
   removed -- "a  =  b" is not the same snippet as "a = b". */
.hz-message-md__code {
  padding-inline: var(--ui-space-1);
  border-radius: var(--ui-radius-1);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  white-space: pre-wrap;
}

.hz-message-md__table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-message-md__cell {
  padding: var(--ui-space-2) var(--ui-space-4);
  border: 1px solid var(--ui-color-neutral-3);
  text-align: start;
  vertical-align: top;
}

.hz-message-md__rule {
  height: 0;
  border: none;
  border-block-start: 1px solid var(--ui-color-neutral-3);
}

.hz-message-md__image {
  color: var(--ui-color-neutral-2);
}

.hz-message-md .hz-message-code {
  margin-block: var(--ui-space-0) var(--ui-space-5);
}
`;

/**
 * Install the token sheet, the message sheet and the prose rules, once each.
 *
 * Called from the renderer's render. Repeating the call is one `getElementById`
 * after the first, which is cheaper than requiring every page to remember a
 * setup call -- and a page that forgot it would draw unstyled prose.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the prose rules
 */
export function ensureMarkdownStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureMarkdownStyles needs a Document; none was passed and none is ambient");
  }

  ensureMessageStyles(target);
  ensureHighlightStyles(target);

  const existing = target.getElementById(MARKDOWN_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = MARKDOWN_STYLE_ELEMENT_ID;
  style.textContent = MARKDOWN_CSS;
  target.head.appendChild(style);

  return style;
}
