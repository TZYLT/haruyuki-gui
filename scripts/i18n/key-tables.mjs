/**
 * Explicitly registered sources of catalogue-key references.
 *
 * I6's literal scan only sees a translation call or a labelKey prop. A page
 * that draws its copy through an injected translator keeps its keys in an
 * exported table, and a page definition or a sidebar row names a key in a typed
 * field (titleKey, reasonKey, ...). Neither shape has a call around the literal,
 * so those keys would be reported as dead weight.
 *
 * Both lists are explicit -- one registered file plus the declarations or field
 * names it may use -- and the literals are read with the TypeScript parser
 * (ts.createSourceFile), the same text-only parse the other gates in scripts/
 * use. Registering nothing here means nothing is exempt: a key in an
 * unregistered file, or under an unregistered field, is still dead.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

import { KEY_PATTERN } from "./key-syntax.mjs";

/**
 * Read a file as UTF-8.
 *
 * @param {string} absolute absolute path
 * @returns {string}
 */
function read(absolute) {
  return readFileSync(absolute, "utf8");
}

/**
 * Message-key tables a page exports and draws through an injected translator.
 *
 * Those pages never name a catalogue key in a `t("...")` literal: the keys live
 * in one exported table and the component addresses them through it, so I6's
 * literal scan cannot see them and would report every one as an unused key -- a
 * wall of false reports that teaches people to ignore the rule.
 *
 * Each entry is one explicitly registered file plus the exported bindings that
 * own its keys, and `shape` says where a key sits in that declaration:
 *
 *   values      the table's values are catalogue keys (`{ label: "page.x.y" }`)
 *   properties  the table's property names are catalogue keys (`{ "page.x.y": … }`)
 *   elements    the table is an array of catalogue keys
 *
 * Only the string literals inside those declarations are read, and only when
 * they have the catalogue's key shape (`properties` reads the property name
 * rather than its value, so a message value is never read as a key). That keeps the
 * exception from becoming "every key-shaped string in this file counts" or,
 * worse, "every key in this namespace counts". The registering file is named
 * rather than discovered: renaming a table or moving it makes its keys come out
 * unreferenced, which the rule then reports, instead of quietly following the
 * file to a new meaning.
 *
 * The dream body is deliberately absent below. Its own table keys sentences its
 * own way (`status.heading`), so they are not catalogue keys and naming a
 * prefix here would invent references. The page's catalogue mapping lives in
 * `DREAM_MESSAGE_KEYS`, which is registered instead: its values are the keys the
 * catalogue actually declares.
 */
const KEY_TABLE_SOURCES = [
  // The search body keeps the catalogue keys as the table's values. Two tables
  // are registered: the keys both catalogues already carried, and the ones the
  // body drew from its English defaults until they were merged.
  {
    file: "packages/ui/src/page/search/copy.ts",
    shape: "values",
    tables: ["SEARCH_MESSAGE_KEYS", "SEARCH_DEFAULT_ONLY_KEYS"],
  },
  // The schedule body's English table uses the keys as its property names.
  {
    file: "packages/ui/src/page/schedule/copy.ts",
    shape: "properties",
    tables: ["SCHEDULE_PAGE_COPY"],
  },
  // The memory body lists its keys as an array.
  {
    file: "packages/ui/src/page/memory/copy.ts",
    shape: "elements",
    tables: ["MEMORY_COPY_KEYS"],
  },
  // The memory page's commit browser keys its own sentences by name; the values
  // are the catalogue keys the host resolves, so the same file registers twice.
  {
    file: "packages/ui/src/page/memory/copy.ts",
    shape: "values",
    tables: ["MEMORY_VERSION_MESSAGE_KEYS"],
  },
  // The topic body's defaults use the keys as property names.
  {
    file: "packages/ui/src/page/topic/copy.ts",
    shape: "properties",
    tables: ["TOPIC_COPY_DEFAULTS"],
  },
  // The viewer body's defaults use the keys as property names.
  {
    file: "packages/ui/src/page/viewer/copy.ts",
    shape: "properties",
    tables: ["DEFAULT_VIEWER_COPY"],
  },
  // The concurrent-work page's defaults use the keys as property names.
  {
    file: "packages/ui/src/page/concurrency/copy.ts",
    shape: "properties",
    tables: ["CONCURRENCY_COPY_DEFAULTS"],
  },
  // The shared file tree's defaults use the keys as property names.
  {
    file: "packages/ui/src/page/files/copy.ts",
    shape: "properties",
    tables: ["DEFAULT_FILES_COPY"],
  },
  // The desktop shell's file-surface sentences share the `page.files` namespace
  // with the tree above; this table holds only the four the shell adds.
  {
    file: "apps/desktop/src/renderer/files-tree-copy.ts",
    shape: "properties",
    tables: ["DEFAULT_FILES_SURFACE_COPY"],
  },
  // The context page's injected quota/pending sections use the keys as property
  // names.
  {
    file: "packages/ui/src/page/context/copy.ts",
    shape: "properties",
    tables: ["CONTEXT_COPY_DEFAULTS"],
  },
  // The recall settings bodies' defaults use the keys as property names; the
  // `page.hidden` entries of the hidden-records reader live in the same table.
  {
    file: "packages/ui/src/page/settings-recall/copy.ts",
    shape: "properties",
    tables: ["DEFAULT_RECALL_COPY"],
  },
  // The dream page's page-relative keys, addressed in the shared catalogue.
  {
    file: "packages/ui/src/page/pages/domain-copy.ts",
    shape: "values",
    tables: ["DREAM_MESSAGE_KEYS"],
  },
  // The conversation footer's workflow-run strip: the section addresses every
  // sentence through this array, so the keys reach the translator without a
  // `t("...")` literal at each call site.
  {
    file: "packages/ui/src/page/pages/conversation-workflow-runs-copy.ts",
    shape: "elements",
    tables: ["WORKFLOW_RUNS_COPY_KEYS"],
  },
  // The conflict screen and the native takeover dialog say the same sentences, so
  // each keeps the catalogue keys as the property names of the English defaults it
  // falls back to. A host resolves them through a projection (`catalogueCopyOf`,
  // an injected translator) rather than a `t("...")` literal, which is exactly the
  // shape I6 cannot see; the keys are registered here so the sentences the two
  // surfaces share are not reported dead.
  {
    file: "apps/desktop/src/renderer/home-conflict-page.tsx",
    shape: "properties",
    tables: ["HOME_CONFLICT_COPY_EN"],
  },
  {
    file: "apps/desktop/src/main/supervision/takeover-dialog.ts",
    shape: "properties",
    tables: ["TAKEOVER_DIALOG_COPY_EN"],
  },
  // The shell chrome those apps draw -- native notifications, the takeover
  // dialog's own labels and pre-flight answers, and the reasons a scheduled
  // run's record cannot be opened -- declares its keys here rather than in the
  // app modules that draw them, because the app modules are not this gate's
  // owners. The list is what a host resolves; see the file for why it holds keys
  // rather than default sentences.
  {
    file: "packages/ui/src/i18n/host-keys.ts",
    shape: "elements",
    tables: [
      "NOTIFICATION_MESSAGE_KEYS",
      "TAKEOVER_MESSAGE_KEYS",
      "SCHEDULE_RUN_OPEN_MESSAGE_KEYS",
    ],
  },
  // The VS Code notification host now keeps its English fallbacks keyed by the
  // catalogue's own keys, so the table is a real reference and registering it
  // means a key it draws but no locale declares is reported here rather than
  // reaching the reader as a raw id. Its labels are property names for the same
  // reason the desktop conflict screen's are.
  {
    file: "apps/vscode/src/host/notifications.ts",
    shape: "properties",
    tables: ["NOTIFICATION_EN"],
  },
];

/**
 * Files that name catalogue keys in a typed structural field.
 *
 * A page definition carries its tab title in `titleKey` and a sidebar row carries
 * a refusal in `reasonKey`. Those are real references, but I6's literal scan looks
 * for a `t("...")` call or a registered table declaration and does not read a
 * field, so without this list the gate reports live keys as dead weight --
 * `page.memory.title`, `page.topic.title` and `page.memory.unavailable` were
 * exactly that.
 *
 * Each entry is one explicitly registered file plus the field names that may
 * carry a key *in that file*. The registration is narrow in three directions at
 * once, and each direction is what keeps it from becoming a blanket exemption:
 *
 *   - a file that is not listed contributes nothing, so the same field shape in
 *     another module is still reported as dead;
 *   - a field that is not listed for a file contributes nothing, so
 *     `subtitleKey: "page.x.y"` in a registered file is still reported;
 *   - the value has to be a literal of the catalogue's key shape, and it is
 *     checked against the catalogue like every other reference, so a misspelled
 *     value is reported as "referenced but not declared".
 *
 * The files are named rather than discovered for the reason KEY_TABLE_SOURCES
 * gives: a field that moves has to make the gate speak, not follow silently. A
 * registered file that no longer declares a registered field is reported too, so
 * a stale entry cannot make a dead key look used.
 */
const STRUCTURED_KEY_FIELDS = [
  // A page definition names the catalogue key its tab title comes from.
  { file: "packages/ui/src/page/pages/domain-pages.tsx", fields: ["titleKey"] },
  // The panel's page declarations: the same title, read by the extension host.
  { file: "apps/vscode/src/shared/panel-pages.ts", fields: ["titleKey"] },
  // The workspace command layer names page titles and refusal reasons.
  { file: "apps/vscode/src/host/workspace-commands.ts", fields: ["titleKey", "reasonKey"] },
];

/**
 * The first table literal an initializer builds, or null.
 *
 * A table is declared through wrappers -- `Object.freeze({...})`, `as const`,
 * `satisfies T`, a helper call around the literal -- and the wrapper differs per
 * page. Unwrapping them here keeps every registered table readable without the
 * caller knowing which wrapper its page chose. The TypeScript parser does the
 * tokenising, so a brace inside a message or a comment cannot end the literal
 * early the way a hand-written brace counter can.
 *
 * @param {import("typescript").Expression | undefined} node initializer
 * @returns {import("typescript").ObjectLiteralExpression | import("typescript").ArrayLiteralExpression | null}
 */
function tableLiteral(node) {
  let current = node;

  while (current !== undefined) {
    if (ts.isObjectLiteralExpression(current) || ts.isArrayLiteralExpression(current)) {
      return current;
    }

    if (ts.isCallExpression(current)) {
      current = current.arguments[0];
    } else if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
    } else {
      return null;
    }
  }

  return null;
}

/**
 * The text of a property name, when it is a plain name.
 *
 * @param {import("typescript").PropertyName} name
 * @returns {string | null}
 */
function propertyName(name) {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
    ? name.text
    : null;
}

/**
 * The text of a string literal, or null for any other expression.
 *
 * A template literal with substitutions is an expression, not a key: the
 * catalogue is addressed by fixed strings, so a computed key is not a reference.
 *
 * @param {import("typescript").Expression} node
 * @returns {string | null}
 */
function stringLiteral(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null;
}

/**
 * The catalogue keys one table literal names, in declaration order.
 *
 * `shape` decides which literal in the declaration is a key, because the same
 * two strings (`"page.topic.modeLabel"` and `"Topic list shape"`) appear as key
 * and as message across the tables. The key-shape filter runs after that, so a
 * table's message that happens to look like a key cannot pad the reference set.
 * Only direct properties are read: a nested object's string is not a key.
 *
 * @param {import("typescript").ObjectLiteralExpression | import("typescript").ArrayLiteralExpression} literal
 * @param {"values" | "properties" | "elements"} shape where keys sit
 * @returns {string[]} keys
 */
function tableKeys(literal, shape) {
  const keys = [];

  if (shape === "elements") {
    if (!ts.isArrayLiteralExpression(literal)) return keys;

    for (const element of literal.elements) {
      const value = stringLiteral(element);

      if (value !== null && KEY_PATTERN.test(value)) keys.push(value);
    }

    return keys;
  }

  if (!ts.isObjectLiteralExpression(literal)) return keys;

  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property)) continue;

    const value =
      shape === "properties" ? propertyName(property.name) : stringLiteral(property.initializer);

    if (value !== null && KEY_PATTERN.test(value)) keys.push(value);
  }

  return keys;
}

/**
 * Parse one source file with the TypeScript parser.
 *
 * The gate reads text and never imports, so the parser gets the text and the
 * file name only: a half-finished tree still parses, which is the property the
 * top of this file is about.
 *
 * @param {string} file repo-relative posix path, for the script kind
 * @param {string} text file source
 * @returns {import("typescript").SourceFile}
 */
function parseSource(file, text) {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/**
 * The variable declaration bound to `name`, anywhere in a parsed file.
 *
 * @param {import("typescript").SourceFile} sourceFile parsed file
 * @param {string} name binding name
 * @returns {import("typescript").VariableDeclaration | undefined}
 */
function declarationNamed(sourceFile, name) {
  /** @type {import("typescript").VariableDeclaration | undefined} */
  let found;

  const visit = (node) => {
    if (found !== undefined) return;

    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      found = node;
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return found;
}

/**
 * The catalogue keys one exported table declaration names, or null.
 *
 * The declaration is found by its `const` binding, then its initializer's first
 * object or array literal is read; a wrapper such as `Object.freeze(...)` or
 * `as const` around it does not matter. A missing binding or an initializer that
 * holds no table literal returns null, and the caller reports the registration
 * as stale rather than pretending the table has no keys.
 *
 * @param {import("typescript").SourceFile} sourceFile parsed file
 * @param {string} identifier exported binding name
 * @param {"values" | "properties" | "elements"} shape where keys sit
 * @returns {string[] | null} keys in declaration order
 */
function keysInTable(sourceFile, identifier, shape) {
  const declaration = declarationNamed(sourceFile, identifier);

  if (declaration === undefined) return null;

  const literal = tableLiteral(declaration.initializer);

  return literal === null ? null : tableKeys(literal, shape);
}

/**
 * The references the explicitly registered page tables contribute.
 *
 * A registered file that is absent is skipped: `--root` runs the gate against
 * fixture trees that carry only the modules a case needs, and a table that is
 * not there contributes nothing while its catalogue keys remain unreferenced --
 * the same verdict an unregistered table gets. A file that is present but no
 * longer contains a registered declaration is a defect in the list above, so it
 * is reported: otherwise the keys would silently become dead entries with no
 * hint that the registration, not the catalogue, went stale.
 *
 * @param {string} root absolute posix repo root
 * @returns {{
 *   references: Map<string, string>,
 *   stale: {file: string, table: string}[],
 * }} key to the file that names it, and registrations with no declaration
 */
export function registeredTableKeys(root) {
  const references = new Map();
  const stale = [];

  for (const source of KEY_TABLE_SOURCES) {
    const absolute = path.join(root, ...source.file.split("/"));

    if (!existsSync(absolute)) continue;

    const sourceFile = parseSource(source.file, read(absolute));

    for (const table of source.tables) {
      const keys = keysInTable(sourceFile, table, source.shape);

      if (keys === null) {
        stale.push({ file: source.file, table });
        continue;
      }

      for (const key of keys) {
        if (!references.has(key)) references.set(key, source.file);
      }
    }
  }

  return { references, stale };
}

/**
 * The catalogue keys the registered structural fields name in one file.
 *
 * Only a property whose name is one of the registered fields is read, and only a
 * string literal value counts. That is what separates the field reference
 * (`titleKey: "page.x.y"`) from a type declaration (`readonly titleKey: string`)
 * and from one field borrowing another (`titleKey: PAGE.titleKey`): neither of
 * those names a catalogue key. A field written as a quoted object key names the
 * same field. Comments cannot match because the parser produces no node for
 * them.
 *
 * @param {import("typescript").SourceFile} sourceFile parsed file
 * @param {string[]} fields the field names this file may use
 * @returns {{ keys: string[], seen: Set<string> }} key literals and the fields found
 */
function fieldKeys(sourceFile, fields) {
  const keys = [];
  const seen = new Set();
  const names = new Set(fields);

  const visit = (node) => {
    if (ts.isPropertyAssignment(node)) {
      const name = propertyName(node.name);
      const value = stringLiteral(node.initializer);

      if (name !== null && names.has(name) && value !== null) {
        seen.add(name);

        if (KEY_PATTERN.test(value)) keys.push(value);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return { keys, seen };
}

/**
 * The references the explicitly registered structural fields contribute.
 *
 * A registered file that is absent is skipped for the reason registeredTableKeys
 * gives: the `--root` fixtures carry only the modules a case needs, and a file
 * that is not there contributes nothing. A registered file that is present but
 * no longer declares a registered field is reported, so a stale entry cannot
 * keep a dead key alive.
 *
 * @param {string} root absolute posix repo root
 * @returns {{
 *   references: Map<string, string>,
 *   stale: {file: string, field: string}[],
 * }} key to the file that names it, and registrations with no literal
 */
export function registeredFieldKeys(root) {
  const references = new Map();
  const stale = [];

  for (const source of STRUCTURED_KEY_FIELDS) {
    const absolute = path.join(root, ...source.file.split("/"));

    if (!existsSync(absolute)) continue;

    const { keys, seen } = fieldKeys(parseSource(source.file, read(absolute)), source.fields);

    for (const field of source.fields) {
      if (!seen.has(field)) stale.push({ file: source.file, field });
    }

    for (const key of keys) {
      if (!references.has(key)) references.set(key, source.file);
    }
  }

  return { references, stale };
}
