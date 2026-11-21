/**
 * The sample file-tree page.
 *
 * The hierarchy is written as nested lists rather than flattened with depth
 * numbers: the nesting is what a tree looks like to a screen reader, and a depth
 * attribute on a plain list would announce structure the markup does not carry.
 *
 * The entries are invented and need no file-tree service: this page renders
 * static text, so it declares no requirement and can register where no file
 * system is reachable.
 */

import { useT } from "../../i18n/index.js";
import type { PageDefinition, PageProps } from "../types.js";

/**
 * Render the sample tree.
 *
 * @returns the file tree element
 */
function TreePage(_props: PageProps) {
  const t = useT();

  return (
    <section aria-label={t("page.tree.title")}>
      <ul>
        <li>
          docs/
          <ul>
            <li>architecture.md</li>
            <li>notes.md</li>
          </ul>
        </li>
        <li>
          src/
          <ul>
            <li>main.ts</li>
          </ul>
        </li>
        <li>README.md</li>
      </ul>
    </section>
  );
}

/** Registration for the right-hand file sample. */
export const treePage: PageDefinition = {
  id: "tree",
  titleKey: "page.tree.title",
  icon: "file",
  component: TreePage,
};
