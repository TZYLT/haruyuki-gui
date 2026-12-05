/**
 * check-i18n.mjs - gate: the catalogues are complete, valid and consistent.
 *
 * Usage:
 *   node scripts/i18n/check.mjs                 # scan this repository
 *   node scripts/i18n/check.mjs --root <dir>    # scan another tree (self-tests)
 *
 * Three checks, each with its own rule id:
 *
 *   I1 key-set        the two catalogues declare exactly the same keys
 *   I2 valid-icu      every message parses as ICU MessageFormat
 *   I3 placeholder    a key's interpolation argument set is identical in both
 *                     catalogues -- the failure mode that turns "Hello {name}"
 *                     into a silently missing name
 *   I4 key-format     keys match the frozen pattern and use a frozen namespace
 *   I5 no-key-value   no value equals its own key, the classic untranslated stub
 *   I6 reference      every key a component asks `t()` for exists in the
 *                     catalogue, and every catalogue key is used by something.
 *                     A dangling reference renders as an error at runtime; an
 *                     unused key rots silently and the next translator copies it.
 *                     "Component" includes the main process: the Help menu and the
 *                     diagnostics wiring resolve catalogue keys with `t()` there.
 *                     A page that draws its copy through an injected translator
 *                     can keep the keys in one table instead of a `t("...")`
 *                     literal; the tables named in KEY_TABLE_SOURCES are read, so
 *                     their keys count as references and a key that table names
 *                     but the catalogue lacks is still a violation. A page
 *                     definition names its tab title in a typed field and a
 *                     sidebar row names a refusal in one; the files and field
 *                     names in STRUCTURED_KEY_FIELDS are read the same way.
 *   I7 duplicate      a key is declared once per catalogue. The catalogue is
 *                     assembled from one module per surface by spreading them into
 *                     its entry module, so two parts declaring the same key would
 *                     silently keep one message and the key comparison above
 *                     would not notice: it sees the survivor, not the collision.
 *                     Membership is checked across every part of one locale.
 *
 * The catalogue sources are read, not imported. Importing would tie the gate to
 * the package compiling, so a tree with a type error could not be linted -- and a
 * translation key set is exactly the kind of thing worth checking while the code
 * is half-finished. Reading also lets the gate run before any build exists.
 *
 * The table reader parses its file with the TypeScript parser (`ts.createSourceFile`,
 * the same text-only parse the other gates in `scripts/` use), so a brace inside a
 * message or a comment cannot end a table early. The registration lists and the
 * extraction they drive live in `key-tables.mjs`, so this file stays about the
 * rules. The catalogue reader understands the literal object shape the catalogues
 * use, and it reads a locale's entry module together with the parts that module
 * spreads. That is a real constraint, and I1's "no keys found" error is what makes
 * it safe: a shapes change makes the gate fail loudly instead of reporting an
 * empty, passing set.
 *
 * Exit codes follow scripts/lib/gate-cli.mjs: 0 clean, 1 violations, 2 broken.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { TYPE, parse } from "@formatjs/icu-messageformat-parser";
import ts from "typescript";

import { runGate } from "../lib/gate-cli.mjs";
import { KEY_PATTERN } from "./key-syntax.mjs";
import { registeredFieldKeys, registeredTableKeys } from "./key-tables.mjs";

/** Where the catalogues live, repo-relative. */
const LOCALES_DIR = "packages/ui/src/i18n/locales";

/** Where the code that consumes keys lives. */
const COMPONENT_DIRS = [
  "packages/ui/src/components",
  "packages/ui/src/frame",
  // The pages. They were inside `frame` until the page contract moved into its
  // own module; a page names its title key in its definition, so leaving this
  // directory out would report every shipped page title as "declared but never
  // referenced" -- which is how this entry got here.
  "packages/ui/src/page",
  "packages/ui/src/examples",
  "packages/ui/src/icons",
  // The terminal panel. Added here in the same change as its first `t()` call,
  // because until this line existed the whole directory was invisible to I6: a
  // key the panel asked for but nobody declared, and a key declared for the panel
  // but no longer read, both reported PASS. That is the exact failure the rule
  // exists for, so the consumer list is part of the change that introduces the
  // consumer rather than a follow-up.
  "packages/ui/src/terminal",
  // The desktop shell renders catalogue keys too, and was outside this scan
  // until the review found it. `apps/desktop/src/renderer/error-page.tsx` calls
  // `t()` for real; a renamed key there would have been a runtime hole that this
  // gate reported as clean. The I6 rule is only as good as its consumer list.
  "apps/desktop/src/renderer",
  "apps/desktop/src/shared",
  // The main process resolves catalogue keys as well: the Help menu's labels and
  // the diagnostics export's failure text. It started as a single-file exception
  // (`menu.ts`); the whole tree is scanned now because a second file
  // (`diagnostics/wiring.ts`) had begun calling `t()` and the narrow rule would
  // have reported its keys as unused.
  //
  // The whole tree is safe only because the reference pattern below requires a
  // word boundary before `t(`. Main-process code passes log event identifiers
  // such as `failBoot("shell.boot.failed")` around, and a bare `t\(` reads that
  // trailing `t(` as a translation call -- which is exactly the "any string that
  // looks like a key" hole this rule exists to avoid. With the boundary, those
  // identifiers are not references, and this directory adds only real ones.
  "apps/desktop/src/main",
  // The editor shell's webview renders the fault pages. Added in the same change
  // as its first `t()` call, for the reason the rule documents above: a consumer
  // that is not listed makes both "asked for but undeclared" and "declared but
  // unread" report clean.
  "apps/vscode/src/webview",
  // The extension host writes catalogue keys too: the status-bar item's five
  // states and its tooltip. Listed as the one directory rather than the whole
  // `apps/vscode` tree, because widening the scan is a separate decision from
  // giving the one screen that translates a consumer entry.
  "apps/vscode/src/host",
];

/** The catalogues under comparison. English is the reference. */
const REFERENCE_LOCALE = "en";
const OTHER_LOCALES = ["zh-CN"];

/** Frozen namespace set. */
const NAMESPACES = new Set(["common", "component", "page", "error", "a11y"]);

/**
 * The shell's code-to-key table, which counts as a reference for I6.
 *
 * Named here rather than discovered, so moving the table breaks this gate loudly
 * instead of silently turning five live keys into five "unused" reports.
 */
const SHELL_ERROR_TABLE = "apps/desktop/src/shared/shell-error.ts";

/**
 * Files that build catalogue keys from a table instead of calling `t()` with a
 * literal. Their keys are generated (`page.command.<familyAction>.label`), so
 * I6's literal scan cannot see them; the gate expands the declared prefix.
 *
 * Named rather than discovered: if the table moves, this gate must say so
 * instead of turning 152 live keys into 152 `declared but never referenced`
 * reports -- which is exactly what it did when the command surface landed.
 */
const DYNAMIC_KEY_SOURCES = [
  { file: "packages/ui/src/command/descriptors.ts", prefix: "page.command." },
];

/** The two characters a template literal opens an interpolation with. */
const DOLLAR_BRACE = "$" + "{";

/**
 * Patterns for the keys a declared dynamic source builds.
 *
 * A key counts as referenced when it matches the shape the table produces, so
 * a hand-written key under the same namespace still needs an explicit `t()`.
 *
 * @param {string} root absolute posix repo root
 * @returns {RegExp[]} patterns that count as references
 */
function dynamicKeyPatterns(root) {
  /** @type {RegExp[]} */
  const patterns = [];

  for (const source of DYNAMIC_KEY_SOURCES) {
    const absolute = path.join(root, ...source.file.split("/"));

    if (!existsSync(absolute)) {
      continue;
    }

    if (!read(absolute).includes(source.prefix + DOLLAR_BRACE)) {
      continue;
    }

    patterns.push(new RegExp("^" + source.prefix + "[a-z][A-Za-z0-9]*[.](label|desc|name)$"));
  }

  return patterns;
}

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
 * List source files below a directory.
 *
 * Only `.ts` and `.tsx` are considered, and test files are filtered by the caller
 * because a test legitimately references keys the app does not.
 *
 * @param {string} root absolute posix repo root
 * @param {string} relative repo-relative directory
 * @returns {string[]} repo-relative posix paths
 */
function listSourceFiles(root, relative) {
  const absolute = path.join(root, relative);

  if (!existsSync(absolute)) return [];

  const found = [];

  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = `${relative}/${entry.name}`;

    if (entry.isDirectory()) {
      found.push(...listSourceFiles(root, child));
    } else if (/[.]tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      found.push(child);
    }
  }

  return found;
}

/**
 * Extract the `"key": "value"` pairs from a catalogue module.
 *
 * Values are matched with a string literal that may contain escaped quotes, which
 * is what ICU needs (`{count, plural, one {# item} other {# items}}` contains no
 * quotes today, but a message about quoting would).
 *
 * @param {string} source catalogue source
 * @returns {Map<string, string>} key to raw message text
 */
function parseCatalogue(source) {
  const entries = new Map();

  for (const match of source.matchAll(/"([^"\\]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    const [, key, value] = match;

    if (key !== undefined && value !== undefined) {
      entries.set(key, value.replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
    }
  }

  return entries;
}

/**
 * Read one catalogue: its entry module and every part the entry spreads.
 *
 * A catalogue is split by surface, so the entry module (`en.ts`, `zh-CN.ts`) holds
 * the imports and the spread and the key/value pairs live in the per-locale
 * directory beside it (`en/*.ts`, `zh-CN/*.ts`). Reading only the entry would find
 * no keys at all -- which the caller's "no keys found" guard turns into a loud
 * failure rather than a silently empty, passing set -- so the parts are read too.
 *
 * Parts are read in sorted order so a duplicate is reported the same way twice.
 * A duplicate is a defect, not a last-writer-wins detail: spreading would keep one
 * of the two messages, and every rule below would judge the survivor and say
 * nothing about the collision.
 *
 * @param {string} root absolute posix repo root
 * @param {string} locale locale identifier, also the parts directory's name
 * @returns {{
 *   entryFile: string,
 *   entries: Map<string, string>,
 *   files: Map<string, string>,
 *   duplicates: {key: string, files: string[]}[],
 * }}
 */
function readCatalogue(root, locale) {
  const entryFile = `${LOCALES_DIR}/${locale}.ts`;
  const entries = new Map();
  const files = new Map();
  const duplicates = [];

  /** Merge one module's pairs, recording where each key was declared. */
  const merge = (relative) => {
    const absolute = path.join(root, ...relative.split("/"));

    if (!existsSync(absolute)) return;

    for (const [key, message] of parseCatalogue(read(absolute))) {
      const held = files.get(key);

      if (held !== undefined) {
        duplicates.push({ key, files: [held, relative] });
        continue;
      }

      entries.set(key, message);
      files.set(key, relative);
    }
  };

  merge(entryFile);

  for (const relative of listSourceFiles(root, `${LOCALES_DIR}/${locale}`).sort()) {
    merge(relative);
  }

  return { entryFile, entries, files, duplicates };
}

/**
 * Extract the argument names a message uses.
 *
 * Walks braces rather than using a regex over `{name}`: ICU nests, so a naive
 * pattern would report `plural` branch labels as arguments.
 *
 * @param {string} message ICU message
 * @returns {Set<string>} argument names
 */
function argumentsIn(message) {
  const names = new Set();
  let depth = 0;

  for (let index = 0; index < message.length; index += 1) {
    const char = message[index];

    if (char === "{") {
      // At depth 0 the brace opens an argument and the identifier follows it.
      if (depth === 0) {
        const rest = message.slice(index + 1);
        const name = /^\s*([a-zA-Z][a-zA-Z0-9_]*)\s*[,}]/.exec(rest)?.[1];

        if (name !== undefined) names.add(name);
      }

      depth += 1;
    } else if (char === "}") {
      depth = Math.max(0, depth - 1);
    }
  }

  return names;
}

/**
 * Decide whether a message is well-formed ICU.
 *
 * This is a structural check, not a full parser: balanced braces, no empty
 * argument, and every `plural`/`select` carrying an `other` branch (which ICU
 * requires for both). A real parser would be better and would mean importing the
 * package -- the trade documented at the top of this file.
 *
 * @param {string} message ICU message
 * @returns {string | null} a reason when invalid, null when it looks valid
 */
function icuProblem(message) {
  if (message.trim() === "") return "message is empty";

  // Parsed with the real ICU grammar rather than counted in braces.
  //
  // Brace counting cannot tell an argument from an escaped literal: ICU allows
  // `'{'` and `'}'` to mean the literal characters, so `Use '{' to open a block`
  // is a valid message that a counter reads as an unbalanced opening brace. It
  // also cannot see that `{a, plural, one {x}} {b, plural, other {y}}` is broken
  // -- a scan for `\bother\s*\{` anywhere in the message is satisfied by the
  // second argument's branch, so the first argument's missing `other` goes
  // unreported until runtime, when `IntlMessageFormat` throws in the user's face.
  // The parser is already a devDependency for the runtime format path, so using
  // it here costs nothing and is exact.
  let ast;

  try {
    ast = parse(message);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    // The parser already rejects a missing `other` clause by name. Translated
    // into the vocabulary the rest of this gate uses, so the message reads like
    // the rule it belongs to instead of like a parser stack.
    if (reason.includes("MISSING_OTHER_CLAUSE")) {
      return "plural has no other branch";
    }

    return `invalid ICU: ${reason}`;
  }

  // `plural` / `select` / `selectordinal` must carry an `other` branch. The
  // parser accepts their absence; the formatter throws without it.
  const checkBranches = (nodes) => {
    for (const node of nodes) {
      if (
        node.type === TYPE.plural ||
        node.type === TYPE.select ||
        node.type === TYPE.selectordinal
      ) {
        const hasOther = node.options !== undefined && node.options.other !== undefined;

        if (!hasOther) {
          return `${node.value} has no other branch`;
        }

        for (const option of Object.values(node.options)) {
          const problem = checkBranches(option.value);

          if (problem !== null) return problem;
        }
      }
    }

    return null;
  };

  return checkBranches(ast);
}

/**
 * Collect every violation.
 *
 * @param {{ root: string }} args parsed arguments
 * @returns {object[]} violations
 */
function collectViolations(args) {
  const violations = [];
  const referenceFile = `${LOCALES_DIR}/${REFERENCE_LOCALE}.ts`;
  const referencePath = path.join(args.root, referenceFile);

  if (!existsSync(referencePath)) {
    throw new Error(`cannot find ${referenceFile}; is --root a haruyuki-gui checkout?`);
  }

  const reference = readCatalogue(args.root, REFERENCE_LOCALE);

  if (reference.entries.size === 0) {
    throw new Error(
      `no keys found in ${referenceFile} or ${LOCALES_DIR}/${REFERENCE_LOCALE}; the parser and the files disagree`,
    );
  }

  /** @type {Map<string, ReturnType<typeof readCatalogue>>} */
  const catalogues = new Map([[REFERENCE_LOCALE, reference]]);

  for (const locale of OTHER_LOCALES) {
    const file = `${LOCALES_DIR}/${locale}.ts`;
    const absolute = path.join(args.root, file);

    if (!existsSync(absolute)) {
      violations.push({ file, rule: "I1", message: `catalogue for ${locale} is missing` });
      continue;
    }

    const entries = readCatalogue(args.root, locale);

    if (entries.entries.size === 0) {
      throw new Error(
        `no keys found in ${file} or ${LOCALES_DIR}/${locale}; the parser and the files disagree`,
      );
    }

    catalogues.set(locale, entries);
  }

  // ---- I7: one declaration per key, across the entry module and every part.
  for (const [locale, catalogue] of catalogues) {
    for (const duplicate of catalogue.duplicates) {
      violations.push({
        file: catalogue.files.get(duplicate.key) ?? catalogue.entryFile,
        rule: "I7",
        message: `${duplicate.key} (${locale}) is declared more than once: ${duplicate.files.join(", ")}`,
      });
    }
  }

  // ---- I1: identical key sets.
  for (const [locale, catalogue] of catalogues) {
    if (locale === REFERENCE_LOCALE) continue;

    const file = catalogue.entryFile;

    for (const key of reference.entries.keys()) {
      if (!catalogue.entries.has(key)) {
        violations.push({ file, rule: "I1", message: `${key} is missing` });
      }
    }

    for (const key of catalogue.entries.keys()) {
      if (!reference.entries.has(key)) {
        violations.push({
          file,
          rule: "I1",
          message: `${key} does not exist in ${REFERENCE_LOCALE}`,
        });
      }
    }
  }

  // ---- I2 / I4 / I5 / I3.
  const referenceArguments = new Map();

  for (const [locale, catalogue] of catalogues) {
    for (const [key, message] of catalogue.entries) {
      // The part that declares the key, so a violation points at the file a
      // translator has to edit rather than at the aggregate that only spreads it.
      const file = catalogue.files.get(key) ?? catalogue.entryFile;
      // I4: the key format is frozen, in every catalogue.
      if (!KEY_PATTERN.test(key)) {
        violations.push({
          file,
          rule: "I4",
          message: `${key} does not match namespace.seg[.seg] with lowerCamelCase segments`,
        });
      } else {
        const namespace = key.split(".")[0] ?? "";

        if (!NAMESPACES.has(namespace)) {
          violations.push({
            file,
            rule: "I4",
            message: `${key} uses unknown namespace ${namespace}`,
          });
        }
      }

      // I5: a value equal to its key is an untranslated stub that reads like an id.
      if (message === key) {
        violations.push({ file, rule: "I5", message: `${key} has the key as its value` });
      }

      // I2: the message must be valid ICU.
      const problem = icuProblem(message);

      if (problem !== null) {
        violations.push({ file, rule: "I2", message: `${key}: ${problem}` });
        continue;
      }

      const names = argumentsIn(message);

      if (locale === REFERENCE_LOCALE) {
        referenceArguments.set(key, names);
      } else {
        // I3: the argument set must match the reference exactly. A message that
        // dropped {name} renders a sentence with a hole in it, and nothing else
        // in the pipeline notices.
        const expected = referenceArguments.get(key);

        if (expected !== undefined) {
          const missing = [...expected].filter((name) => !names.has(name));
          const extra = [...names].filter((name) => !expected.has(name));

          if (missing.length > 0) {
            violations.push({
              file,
              rule: "I3",
              message: `${key} is missing placeholder(s) ${missing.join(", ")}`,
            });
          }

          if (extra.length > 0) {
            violations.push({
              file,
              rule: "I3",
              message: `${key} has unknown placeholder(s) ${extra.join(", ")}`,
            });
          }
        }
      }
    }
  }

  // ---- I6: references resolve, and every key is used.
  //
  // Both directions matter and for different reasons. A key the code asks for but
  // the catalogue lacks is a runtime error in one locale only -- the English may
  // exist while the Chinese is missing, which is exactly what I1 already catches,
  // but a key missing from *both* is a typo nobody notices until it renders.
  // An unused key is dead weight that the next translator dutifully translates.
  const sources = [];

  for (const directory of COMPONENT_DIRS) {
    for (const relative of listSourceFiles(args.root, directory)) {
      // Tests count as references. A key that only a test names is genuinely in
      // use -- the plural keys are referenced by the plural test precisely to
      // prove the catalogue honours each language's rule -- and excluding them
      // would push those keys into an allowlist for no reason.
      sources.push({ file: relative, text: read(path.join(args.root, relative)) });
    }
  }

  // The menu's labels are catalogue keys used from the main process; the comment
  // on `COMPONENT_DIRS` says why the whole main tree is read and what keeps it
  // from producing false references.

  // An empty consumer set must not read as "nothing is unused".
  //
  // The guard used to be `if (sources.length > 0)`, so a tree with no consumer
  // directory at all skipped I6 entirely and reported PASS. That made the green
  // fixture's green meaningless -- it has no `components/`, so the half of I6
  // that checks "declared but never referenced" never ran -- and it meant a
  // renamed directory silently disabled the rule. Exit 2 says "the gate could
  // not judge", which is the truth.
  if (sources.length === 0) {
    violations.push({
      file: LOCALES_DIR,
      rule: "I6",
      message: `no source files found in ${COMPONENT_DIRS.join(", ")}; cannot tell which keys are unused`,
    });
  } else {
    const referenced = new Map();

    for (const source of sources) {
      // `t("ns.key")` and `labelKey="ns.key"` are the two ways this package names
      // a key in source. Prop-drilled keys are typed, so a typo there would not
      // compile; these string literals are the untyped route.
      //
      // The lookbehind is load-bearing in the main process: `failBoot("shell.boot.failed")`
      // ends in `t(`, and reading that as a translation call would report a log
      // event identifier as an undeclared key. It is not a key rule -- the keys
      // still have to match KEY_PATTERN -- only a check on what a `t(` is.
      for (const match of source.text.matchAll(
        /(?:(?<![A-Za-z0-9_$])t\(|labelKey=|key:)\s*["']([a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*){1,3})["']/g,
      )) {
        const key = match[1];

        if (key === undefined) continue;
        if (!referenced.has(key)) referenced.set(key, source.file);
      }
    }

    // The command surface builds its keys from a table
    // (`page.command.<familyAction>.label`), so no literal exists to match.
    // The declared prefixes are expanded here; a key outside those shapes still
    // needs an explicit reference, which keeps the rule honest.
    for (const pattern of dynamicKeyPatterns(args.root)) {
      for (const key of reference.entries.keys()) {
        if (pattern.test(key) && !referenced.has(key)) {
          referenced.set(key, DYNAMIC_KEY_SOURCES[0].file);
        }
      }
    }

    // The shell's error-code table is a reference mechanism the requirement names
    // explicitly ("this table is the only source for the i18n mapping"), so the
    // gate reads it. Without this, five keys that exist solely to be looked up by
    // code are reported as dead weight -- and the obvious "fix" would be to
    // duplicate them as literals at the call site, which is exactly the second
    // spelling the requirement forbids.
    //
    // Narrow on purpose: one file, one table, one namespace. A general "any string
    // that looks like a key counts as used" rule would let a key in a comment or a
    // docstring keep a dead entry alive forever.
    const shellErrorTable = path.join(args.root, SHELL_ERROR_TABLE);

    if (existsSync(shellErrorTable)) {
      for (const match of read(shellErrorTable).matchAll(/["'](error\.shell\.[a-zA-Z0-9]+)["']/g)) {
        const key = match[1];

        if (key === undefined) continue;
        if (!referenced.has(key)) referenced.set(key, SHELL_ERROR_TABLE);
      }
    }

    // The pages that draw their copy through an injected translator keep the
    // keys in a declared table, so no `t("...")` literal exists for the scan
    // above. The registered tables supply those references; see
    // KEY_TABLE_SOURCES for why the list is explicit and what a typo inside a
    // table still has to do (it is reported, because the catalogue lookup below
    // does not distinguish a typo from an invented key).
    const tables = registeredTableKeys(args.root);

    for (const missing of tables.stale) {
      violations.push({
        file: missing.file,
        rule: "I6",
        message: `the registered key table ${missing.table} is missing; the reference list is stale`,
      });
    }

    for (const [key, file] of tables.references) {
      if (!referenced.has(key)) referenced.set(key, file);
    }

    // The typed structural fields (`titleKey`, `reasonKey`, ...) name a key
    // without a call or a table around it, so the scan above cannot see them.
    // STRUCTURED_KEY_FIELDS registers the files and field names; a misspelled
    // value is checked by the catalogue lookup below like every other reference.
    const fields = registeredFieldKeys(args.root);

    for (const missing of fields.stale) {
      violations.push({
        file: missing.file,
        rule: "I6",
        message: `the registered field ${missing.field} is missing from ${missing.file}; the reference list is stale`,
      });
    }

    for (const [key, file] of fields.references) {
      if (!referenced.has(key)) referenced.set(key, file);
    }

    for (const [key, file] of referenced) {
      if (!reference.entries.has(key)) {
        violations.push({
          file,
          rule: "I6",
          message: `${key} is referenced but not declared in ${REFERENCE_LOCALE}`,
        });
      }
    }

    for (const key of reference.entries.keys()) {
      if (!referenced.has(key)) {
        violations.push({
          file: reference.files.get(key) ?? referenceFile,
          rule: "I6",
          message: `${key} is declared but never referenced`,
        });
      }
    }
  }

  return violations;
}

await runGate(collectViolations, {});
