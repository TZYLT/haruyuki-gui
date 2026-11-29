// @vitest-environment jsdom
/**
 * The page a generated document actually draws.
 *
 * This is the seam the settings command crossed wrongly: the host wrote a
 * document without a page label, the renderer's resolver fell back to the
 * conversation, and a settings tab rendered a blank conversation with a
 * connected status. The test therefore does not hand-write the attribute it
 * wants to read -- it generates the document with the host's own writer and
 * asks the renderer's own resolver what page that document names.
 */

import { describe, expect, it } from "vitest";

import { createWebviewHtml } from "../../host/html.js";
import { PAGE_ID_ATTRIBUTE, resolvePageId } from "../page-host.js";

const CSP_SOURCE = "https://panel.test.vscode-cdn.net";
const TEMPLATE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Haruyuki</title>
    <script type="module" src="./assets/index-abcdef12.js"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

/** Build one document exactly as the panel host does. */
function generated(pageId: string): Document {
  const html = createWebviewHtml({
    template: TEMPLATE,
    cspSource: CSP_SOURCE,
    resolveAsset: (relative) => `${CSP_SOURCE}/dist/webview/${relative}`,
    appVersion: "0.1.0",
    bridgeVersion: "1",
    frameProtocolVersion: 1,
    pageId,
    language: "en",
  });

  return new DOMParser().parseFromString(html, "text/html");
}

describe("the generated document's page id", () => {
  it("makes the renderer resolve the settings page, not the conversation", () => {
    const document = generated("settings");

    expect(document.documentElement.getAttribute(PAGE_ID_ATTRIBUTE)).toBe("settings");
    expect(resolvePageId(document)).toBe("settings");
  });

  it("keeps the conversation only when the host names it", () => {
    expect(resolvePageId(generated("conversation"))).toBe("conversation");
  });
});
