/**
 * Syntax highlighting for fenced code, as React elements.
 *
 * Two decisions shape this module.
 *
 * **The language is the author's word, not a guess.** A fenced block carries the
 * raw text after its opening fence (`ts`, `ts title=a.ts`, or nothing). The first
 * word is the only part that names a grammar; the rest is per-editor metadata
 * this renderer does not understand, so it is dropped rather than passed on. When
 * the word names no registered grammar the code is drawn as plain monospace: a
 * guess would colour identifiers by a rule the author never asked for, and a
 * wrong grammar is worse than none because it looks authoritative.
 *
 * **The output is a tree of spans, never markup.** `highlight.js` can emit an
 * HTML string, but a string would have to travel through `innerHTML` to reach the
 * page, and that is the one door this package keeps shut: the token-tree emitter
 * below receives the same open/close/text events the HTML renderer would get and
 * turns them into React elements instead. Nothing in the page holds a string of
 * markup, so there is no second place where escaping could be forgotten.
 *
 * The grammar set is an explicit list. The package's default entry imports every
 * grammar it has, which is hundreds of kilobytes for the dozen a transcript
 * actually contains, so each one is imported and registered by name here, where a
 * reviewer can see the whole supported set in one screen.
 */

import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import type { Emitter, LanguageFn } from "highlight.js";
import { createElement, type ReactElement, type ReactNode } from "react";

import { installTokens } from "../../../tokens/index.js";

/**
 * The grammars this renderer carries, and nothing else.
 *
 * Registration under a canonical name brings the grammar's own aliases with it:
 * `bash` answers to `sh` and `zsh`, `xml` to `html`, `yaml` to `yml`, `markdown`
 * to `md`, `python` to `py`, and `typescript` to `ts`/`tsx`. A fence naming any
 * of those resolves here without a second table that could drift from the first.
 */
const GRAMMARS: readonly (readonly [name: string, grammar: LanguageFn])[] = [
  ["bash", bash],
  ["css", css],
  ["diff", diff],
  ["go", go],
  ["java", java],
  ["javascript", javascript],
  ["json", json],
  ["markdown", markdown],
  ["python", python],
  ["rust", rust],
  ["sql", sql],
  ["typescript", typescript],
  ["xml", xml],
  ["yaml", yaml],
];

/** One node of the highlighted tree: literal text, or a run with a scope. */
type TreeNode = string | { readonly scope: string; readonly children: readonly TreeNode[] };

/**
 * The emitter `highlight.js` walks.
 *
 * It mirrors the shipped token-tree emitter. The mode machinery calls
 * `openNode`/`closeNode` while the compiled rules run, and the `startScope`/
 * `endScope` pair is what a language plugin uses instead; both spellings are
 * implemented because either can arrive, and a missing one is a `TypeError` in
 * the middle of a highlight rather than a fallback. `toHTML` exists because the
 * emitter interface requires it and returns the empty string on purpose: markup
 * is the representation this module exists to avoid, so nothing may read it back.
 */
class TreeEmitter implements Emitter {
  /** The tree the caller reads after highlighting finishes. */
  readonly root: { children: TreeNode[] } = { children: [] };

  /** Nodes currently open, innermost last. */
  private readonly open: { children: TreeNode[] }[] = [this.root];

  /**
   * Open a run with a scope.
   *
   * @param scope the scope name `highlight.js` reported
   */
  openNode(scope: string): void {
    const node: { scope: string; children: TreeNode[] } = { scope, children: [] };

    this.current().children.push(node);
    this.open.push(node);
  }

  /** Close the innermost run. */
  closeNode(): void {
    this.endScope();
  }

  /**
   * Open a run with a scope.
   *
   * @param name the scope name
   */
  startScope(name: string): void {
    this.openNode(name);
  }

  /** Close the innermost run. */
  endScope(): void {
    if (this.open.length > 1) this.open.pop();
  }

  /**
   * Append literal code.
   *
   * @param text the characters
   */
  addText(text: string): void {
    if (text === "") return;

    this.current().children.push(text);
  }

  /** Close whatever the grammar left open. */
  finalize(): void {
    this.open.length = 1;
  }

  /**
   * Return the markup form, which this emitter does not produce.
   *
   * @returns an empty string, always
   */
  toHTML(): string {
    return "";
  }

  /**
   * Merge a sub-language's tree (a `<script>` body inside XML, say).
   *
   * @param emitter the sub-language emitter
   * @param name the sub-language name
   */
  __addSublanguage(emitter: Emitter, name: string): void {
    const sub = (emitter as TreeEmitter).root.children;

    if (name === "") {
      this.current().children.push(...sub);

      return;
    }

    this.current().children.push({ scope: `language:${name}`, children: [...sub] });
  }

  /** @returns the node new children belong to */
  private current(): { children: TreeNode[] } {
    return this.open[this.open.length - 1] ?? this.root;
  }
}

/**
 * The highlighter instance.
 *
 * A private instance rather than the package singleton: `configure` writes
 * process-wide state on the singleton, and this package is linked into two hosts
 * that may each want their own configuration later. Registering here also keeps
 * the grammar registry from becoming a global another module could append to.
 */
const highlighter = hljs.newInstance();

for (const [name, grammar] of GRAMMARS) {
  highlighter.registerLanguage(name, grammar);
}

highlighter.configure({ __emitter: TreeEmitter });

/** Marks the style element holding the scope rules, so injection stays idempotent. */
export const HIGHLIGHT_STYLE_ELEMENT_ID = "haruyuki-ui-page-message-highlight";

/**
 * The scope rules.
 *
 * There is no syntax palette in the token layer, and this change may not add one:
 * a new colour family is a requirement-level decision. The eight normal ANSI
 * steps are the nearest existing slots that fit, and they fit for a specific
 * reason rather than by resemblance -- they are the only colours whose contrast
 * is measured against the code-block surface at body-text ratio in all four
 * themes, which is exactly the pair a highlighted span renders. The bright steps
 * are deliberately unused: they are only held to the non-text threshold, so a
 * bright colour would be emphasis that fails as text.
 *
 * The mapping is semantic, not a designed syntax theme: keywords and types carry
 * the declaration colour, strings and additions the string colour, comments and
 * metadata the quiet colour, and numbers the numeric one. A real syntax palette
 * belongs to whoever adds the slots, and this table is then the one place that
 * changes.
 *
 * Class names are `hljs-` plus the scope with dots turned into dashes. The
 * upstream HTML renderer emits a second, unprefixed class for compound scopes
 * (`hljs-title function_`); a single normalised class keeps the selector set
 * finite, which is what lets every rule below correspond to a scope this build can
 * actually produce.
 */
export const HIGHLIGHT_CSS = `
.hz-message-code__text .hljs-comment,
.hz-message-code__text .hljs-quote,
.hz-message-code__text .hljs-meta,
.hz-message-code__text .hljs-doctag {
  color: var(--ui-terminal-ansi-cyan);
}

.hz-message-code__text .hljs-keyword,
.hz-message-code__text .hljs-selector-tag,
.hz-message-code__text .hljs-template-tag,
.hz-message-code__text .hljs-literal {
  color: var(--ui-terminal-ansi-magenta);
}

.hz-message-code__text .hljs-string,
.hz-message-code__text .hljs-regexp,
.hz-message-code__text .hljs-addition,
.hz-message-code__text .hljs-bullet {
  color: var(--ui-terminal-ansi-green);
}

.hz-message-code__text .hljs-number,
.hz-message-code__text .hljs-symbol,
.hz-message-code__text .hljs-built_in,
.hz-message-code__text .hljs-type {
  color: var(--ui-terminal-ansi-blue);
}

.hz-message-code__text .hljs-title,
.hz-message-code__text .hljs-title-class_,
.hz-message-code__text .hljs-title-function_,
.hz-message-code__text .hljs-title-function_-invoker_,
.hz-message-code__text .hljs-section,
.hz-message-code__text .hljs-class,
.hz-message-code__text .hljs-attr,
.hz-message-code__text .hljs-attribute,
.hz-message-code__text .hljs-property {
  color: var(--ui-terminal-ansi-yellow);
}

.hz-message-code__text .hljs-variable,
.hz-message-code__text .hljs-template-variable,
.hz-message-code__text .hljs-params,
.hz-message-code__text .hljs-name,
.hz-message-code__text .hljs-tag,
.hz-message-code__text .hljs-selector-id,
.hz-message-code__text .hljs-selector-class,
.hz-message-code__text .hljs-selector-attr,
.hz-message-code__text .hljs-selector-pseudo {
  color: var(--ui-terminal-ansi-red);
}

.hz-message-code__text .hljs-deletion,
.hz-message-code__text .hljs-subst {
  color: var(--ui-terminal-ansi-red);
}

.hz-message-code__text .hljs-emphasis {
  font-style: italic;
}

.hz-message-code__text .hljs-strong {
  font-weight: var(--ui-font-weight-4);
}
`;

/** Result of highlighting one block. */
export interface HighlightedCode {
  /**
   * The grammar actually applied, or `null` when the block was drawn plain.
   *
   * Callers expose this rather than the raw fence info because it answers the
   * question a reader of the page or a support bundle actually has: was this
   * block interpreted, and as what.
   */
  readonly language: string | null;
  /** The code as React nodes, in document order. */
  readonly nodes: readonly ReactNode[];
}

/**
 * Read the language word out of a fence's info string.
 *
 * `ts title=a.ts` names one language and one piece of editor metadata; only the
 * first word can be a grammar, so the rest is ignored rather than rejected -- a
 * block with metadata must still be highlighted.
 *
 * @param info the raw text after the opening fence
 * @returns the lower-cased first word, or an empty string when there is none
 */
export function fenceLanguage(info: string): string {
  const first = info.trim().split(/\s+/)[0] ?? "";

  return first.toLowerCase();
}

/**
 * Draw one highlighted node tree as React elements.
 *
 * @param nodes tree nodes to convert
 * @param path key prefix, so siblings stay distinguishable across renders
 * @returns the elements
 */
function toElements(nodes: readonly TreeNode[], path: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${path}.${index}`;

    if (typeof node === "string") return node;

    return createElement(
      "span",
      { key, className: scopeClass(node.scope) },
      toElements(node.children, key),
    );
  });
}

/**
 * Turn a scope into the one class name this stylesheet uses.
 *
 * @param scope the scope `highlight.js` reported
 * @returns the class name
 */
function scopeClass(scope: string): string {
  return `hljs-${scope.replaceAll(".", "-")}`;
}

/**
 * Highlight one block of code.
 *
 * A block whose info names no registered grammar, or whose grammar gives up
 * part-way, is returned as one plain text node. That keeps the promise the block
 * makes -- the characters are the author's, in order -- and makes the degraded
 * case indistinguishable from a code block nobody asked to colour.
 *
 * @param text the code, without the fence lines
 * @param info the raw text after the opening fence
 * @returns the language applied and the nodes to draw
 */
export function highlightCode(text: string, info: string): HighlightedCode {
  const requested = fenceLanguage(info);

  if (requested === "" || highlighter.getLanguage(requested) === undefined) {
    return { language: null, nodes: [text] };
  }

  // `ignoreIllegals` keeps a grammar from abandoning the block over one token it
  // does not expect, which happens with dialects and snippets more often than
  // with files this highlighter was tuned on.
  const result = highlighter.highlight(text, { language: requested, ignoreIllegals: true });

  if (result.illegal || result.errorRaised !== undefined) {
    return { language: null, nodes: [text] };
  }

  return {
    language: requested,
    nodes: toElements((result._emitter as TreeEmitter).root.children, "hljs"),
  };
}

/**
 * Install the token sheet and the scope rules, once each.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the scope rules
 */
export function ensureHighlightStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureHighlightStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(HIGHLIGHT_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = HIGHLIGHT_STYLE_ELEMENT_ID;
  style.textContent = HIGHLIGHT_CSS;
  target.head.appendChild(style);

  return style;
}

/**
 * Render a highlighted block as the figure the code renderer uses.
 *
 * Both callers -- a fenced block split out of prose, and a fence that survived
 * inside a prose block -- draw through this one function, so the two look alike
 * and the highlighting path is not written twice.
 *
 * The label is a parameter rather than something derived from `info` here: a
 * split-out block falls back to a translated word when the fence named no
 * language, which is a decision the caller owns because it needs a translation
 * function this module does not have.
 *
 * @param text the code, without the fence lines
 * @param info the raw text after the opening fence
 * @param testId the test id the figure carries
 * @param label the caption text, or an empty string for no caption
 * @param closed whether the source fence was closed, when the caller knows
 * @returns the figure element
 */
export function codeFigure(
  text: string,
  info: string,
  testId: string,
  label: string,
  closed?: boolean,
): ReactElement {
  const highlighted = highlightCode(text, info);
  const states: Record<string, unknown> = { "data-testid": testId };

  if (highlighted.language !== null) states["data-language"] = highlighted.language;
  if (closed !== undefined) states["data-closed"] = closed ? "true" : "false";

  return createElement(
    "figure",
    { className: "hz-message-code", ...states },
    label === ""
      ? null
      : createElement("figcaption", { className: "hz-message-code__info" }, label),
    createElement(
      "pre",
      { className: "hz-message-code__pre" },
      createElement("code", { className: "hz-message-code__text" }, ...highlighted.nodes),
    ),
  );
}
