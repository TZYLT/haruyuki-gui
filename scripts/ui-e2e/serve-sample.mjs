/**
 * serve-sample.mjs - build a browser entry and serve it for the ui checks.
 *
 * The real-browser checks need a real page at a real URL. Rather than ask a human
 * to run a dev server first -- which makes a check something people skip -- this
 * script builds an entry once with Vite and serves the output from memory.
 *
 * Vite is used only as a build tool here, not as a dev server: a production build
 * is what the checks should measure, because a dev build injects HMR client code
 * and its own overlay, and neither belongs in a measurement or a screenshot.
 *
 * Usage:
 *   node scripts/ui-e2e/serve-sample.mjs                 # serve the sample page on 5173
 *   node scripts/ui-e2e/serve-sample.mjs --port 5180
 *   node scripts/ui-e2e/serve-sample.mjs --entry packages/ui/src/examples/patterns.html
 *
 * Prints `<url>` on stdout once listening, so a caller can wait for it.
 *
 * The build and the in-memory server are exported because the screenshot harness
 * needs exactly the same two things -- on an ephemeral port, inside its own
 * process -- and a second copy of either would be a second thing to keep working
 * when the build moves. The command line above behaves as it always has; only the
 * `--entry` option is new, and without it the same document is built.
 */

import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fail, toPosix } from "../lib/gate-cli.mjs";

/** The entry the command line serves when no `--entry` is given. */
export const DEFAULT_ENTRY = "packages/ui/src/examples/index.html";

/**
 * Build one entry document and return the compiled assets keyed by request path.
 *
 * @param entry repo-relative path of the entry document
 * @returns the assets and the built name of the entry document
 */
export async function buildEntry(entry = DEFAULT_ENTRY) {
  let vite;

  try {
    vite = await import("vite");
  } catch {
    throw new Error("vite is not installed; it is a root devDependency of this repository");
  }

  // Resolved off the module namespace rather than destructured into a bare name:
  // an undeclared assignment target throws a ReferenceError inside the try above,
  // which the catch then reported as "vite is not installed" -- a wrong message for
  // a script whose actual problem was its own syntax.
  const result = await vite.build({
    // Posix throughout: the config reports paths, and a backslash here would name
    // a directory that exists on this machine and nowhere else.
    root: path.posix.dirname(toPosix(entry)),
    logLevel: "silent",
    build: {
      write: false,
      // A single HTML entry: each page is one document, and code splitting would
      // make a measurement or a capture depend on which chunk happened to load
      // first.
      rollupOptions: { input: entry },
    },
  });

  const outputs = Array.isArray(result) ? result[0].output : result.output;
  const assets = new Map();

  for (const output of outputs) {
    // A chunk carries its text in `code`; a static asset carries it in `source`.
    // Reading only `source` silently produced undefined for every chunk.
    const text = typeof output.code === "string" ? output.code : output.source;
    const body = typeof text === "string" ? Buffer.from(text) : text;

    assets.set(`/${output.fileName}`, {
      body,
      type: output.fileName.endsWith(".html") ? "text/html" : "text/javascript",
    });
  }

  return { assets, entryName: `/${path.posix.basename(toPosix(entry))}` };
}

/**
 * Serve a built asset map.
 *
 * @param assets the built assets
 * @param port port to listen on; 0 asks the OS for a free one
 * @param entryName the built entry document, served for a path that has no asset
 * @returns the listening server and the port it actually bound
 */
export function serveAssets(assets, port, entryName) {
  const server = createServer((request, response) => {
    const pathname = (request.url ?? "/").split("?")[0] ?? "/";
    // Anything unknown falls back to the entry document: each build is a single
    // page, and a client-side route should still render.
    const asset = assets.get(pathname) ?? assets.get(entryName);

    if (asset === undefined) {
      response.writeHead(404).end("not found");

      return;
    }

    response.writeHead(200, { "content-type": asset.type }).end(asset.body);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const bound = typeof address === "object" && address !== null ? address.port : port;

      resolve({ server, port: bound });
    });
  });
}

/**
 * Run the command line: build one entry, serve it and print its URL.
 *
 * @returns never; the listening server keeps the process alive
 */
async function main() {
  // Not `parseArgs` from gate-cli: that helper understands only boolean switches
  // and `--root`, which is deliberate -- it is the contract every gate shares.
  // This script is a development tool that needs value options, so it parses its
  // own.
  const portIndex = process.argv.indexOf("--port");
  const port = portIndex === -1 ? 5173 : Number(process.argv[portIndex + 1]);

  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("--port expects a positive integer");
  }

  const entryIndex = process.argv.indexOf("--entry");
  const entry = entryIndex === -1 ? DEFAULT_ENTRY : process.argv[entryIndex + 1];

  if (entry === undefined || entry === "") {
    throw new Error("--entry expects the path of an entry document");
  }

  const { assets, entryName } = await buildEntry(entry);

  const { port: bound } = await serveAssets(assets, port, entryName);

  // The entry's own name is not printed: the server answers the root path with
  // the document that was built, so one URL shape serves either entry.
  console.log(`http://127.0.0.1:${bound}/`);
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main().catch((error) => fail(error));
}
