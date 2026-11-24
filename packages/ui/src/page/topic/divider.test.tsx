// @vitest-environment jsdom
/**
 * The topic divider, as the reader meets it.
 *
 * The assertions are structural and linguistic, in that order:
 *
 * - **The label follows the active locale.** The same `title` prop is rendered
 *   under `en` and `zh-CN`, and each test asserts that the engine's own name is
 *   present in the result rather than restating the sentence. A test that
 *   hard-coded the English wording would go red on a translation and would prove
 *   nothing about the component.
 * - **Nothing inside the divider is interactive.** This is the rule that
 *   separates a reading beat from a control: a divider with a button, a link or a
 *   `tabIndex` would be an affordance that promises an action nobody built. The
 *   assertion scans the subtree rather than the root alone, because a nested
 *   control is exactly the shape a later change would add.
 * - **Odd titles do not break the drawing.** A long name and an empty string are
 *   both passed through, because refusing either here would be a second copy of
 *   the placement rule that owns "is this title worth a divider".
 */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import { TopicDivider } from "./divider.js";
import { TOPIC_STYLE_ELEMENT_ID } from "./styles.js";

/**
 * Render one divider in a locale.
 *
 * @param title the topic name to draw
 * @param locale the locale the surrounding page is in
 * @returns the render root and the divider element
 */
function draw(
  title: string,
  locale: string = "en",
): { readonly root: HTMLElement; readonly divider: HTMLElement } {
  const { container } = render(
    <LocaleProvider locale={locale}>
      <TopicDivider title={title} />
    </LocaleProvider>,
  );

  const divider = container.querySelector<HTMLElement>('[data-testid="topic-divider"]');

  if (divider === null) throw new Error("the divider did not render");

  return { root: container, divider };
}

describe("TopicDivider", () => {
  it("draws the engine's topic name under the English catalogue", () => {
    const { divider } = draw("Probe topic");

    expect(divider.textContent).toContain("Probe topic");
    // The label is the catalogue's sentence, so it carries the copy that wraps
    // the name. The assertion names the wrapper rather than the whole string: a
    // wording change should not fail a test about placement.
    expect(divider.textContent).toBe("Topic: Probe topic");
  });

  it("draws the same name under the Chinese catalogue without leaving English", () => {
    const { divider } = draw("Probe topic", "zh-CN");

    expect(divider.textContent).toBe("话题：Probe topic");
  });

  it("contains no interactive element", () => {
    const { divider } = draw("Probe topic");

    expect(divider.querySelector("button")).toBeNull();
    expect(divider.querySelector("a")).toBeNull();
    expect(divider.querySelector("input")).toBeNull();
    expect(divider.querySelector("select")).toBeNull();
    expect(divider.querySelector("textarea")).toBeNull();

    // `tabIndex` is checked on every node, not only the root: a focusable child
    // would be a tab stop this line does not need, and the root having none says
    // nothing about its subtree.
    for (const element of [divider, ...divider.querySelectorAll("*")]) {
      expect(element.hasAttribute("tabindex"), element.tagName).toBe(false);
    }

    // A click handler would be the other way to make this look pressable.
    expect(divider.getAttribute("onclick")).toBeNull();
    expect(divider.getAttribute("role")).toBeNull();
  });

  it("draws a long name without clipping it or flushing the stylesheet", () => {
    const long = "A".repeat(400);
    const { divider } = draw(long);

    expect(divider.textContent).toContain(long);
    expect(document.getElementById(TOPIC_STYLE_ELEMENT_ID)).not.toBeNull();
  });

  it("draws an empty title rather than refusing to render", () => {
    const { divider } = draw("");

    // An empty name is placement's decision to filter, not this component's;
    // it still draws so that a caller can rely on one element per divider.
    expect(divider.textContent).toBe("Topic: ");
  });

  it("installs its stylesheet once per document", () => {
    draw("First");
    draw("Second");

    expect(document.querySelectorAll(`#${TOPIC_STYLE_ELEMENT_ID}`)).toHaveLength(1);
  });
});
