/**
 * The host harness the panel suites share.
 *
 * The editor double lives in `./panel-panels.js`, which the `vi.mock` factory
 * imports; this module is imported normally, after that double exists, and it is
 * the one place `createPanelHost` is built for the panel suites. Keeping the two
 * apart is what stops the mocked editor from reaching the host while it is still
 * being installed.
 */

import { createPanelHost } from "../../panel.js";
import type { PanelHost } from "../../panel.js";
import { EXTENSION_ROOT, TEMPLATE } from "./panel-panels.js";

/** The link a host hands out, with the counters a teardown is asserted on. */
export interface FakeLink {
  readonly disposed: number;
  readonly received: readonly unknown[];
  receive(raw: unknown): void;
  dispose(): void;
}

/** Build the host under test, with an optional link factory. */
export function createHost(withLink = false): {
  readonly host: ReturnType<typeof createPanelHost>;
  readonly lines: string[];
  readonly links: FakeLink[];
} {
  const lines: string[] = [];
  const links: FakeLink[] = [];

  const host = createPanelHost({
    extensionUri: { fsPath: EXTENSION_ROOT } as never,
    language: "zh-cn",
    log: (code) => lines.push(code),
    readTemplate: () => TEMPLATE,
    ...(withLink
      ? {
          createLink: (): FakeLink => {
            const received: unknown[] = [];
            let disposed = 0;

            const link: FakeLink = {
              get disposed(): number {
                return disposed;
              },
              get received(): readonly unknown[] {
                return received;
              },
              receive(raw: unknown): void {
                received.push(raw);
              },
              dispose(): void {
                disposed += 1;
              },
            };

            links.push(link);

            return link;
          },
        }
      : {}),
  });

  return { host, lines, links };
}

/** The host type the suites name, re-exported so they need one import fewer. */
export type { PanelHost };
