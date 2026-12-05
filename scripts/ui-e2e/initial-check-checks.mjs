/**
 * initial-check-checks.mjs - what the harness measures before it writes an image.
 *
 * Kept apart from the capture loop in `initial-check.mjs` so each file stays one
 * readable responsibility: this module waits for a state, drives the one
 * interaction a scenario declares, measures scroll axes, reads the focus ring and
 * captures the same image twice. It owns no CLI, no matrix and no report.
 */

/** How long a scenario may take to draw the state it names. */
export const RENDER_TIMEOUT_MS = 15000;

/** How many Tab presses a scenario may spend reaching its control. */
export const FOCUS_TAB_LIMIT = 40;

/**
 * Wait until a scenario's state is on screen.
 *
 * @param {import("playwright-core").Page} page the page
 * @param {{ selector: string, text?: string }} expect the state to wait for
 * @returns {Promise<void>}
 */
export async function waitForExpectedState(page, expect) {
  await page
    .locator(expect.selector)
    .first()
    .waitFor({ state: "visible", timeout: RENDER_TIMEOUT_MS });

  if (expect.text !== undefined) {
    await page.waitForFunction((text) => document.body.innerText.includes(text), expect.text, {
      timeout: RENDER_TIMEOUT_MS,
    });
  }
}

/**
 * Perform the one interaction a scenario needs to reach its state.
 *
 * A `click` is a pointer press. A `keyboard` interaction is the path a keyboard
 * reader takes: Tab until the named field has focus, type the query, press
 * Enter. The typed value is asserted to be in the field before Enter is pressed,
 * so an image cannot claim a result beside a field it never filled.
 *
 * @param {import("playwright-core").Page} page the page
 * @param {{ click?: { selector?: string, role?: string, name?: RegExp }, keyboard?: { selector: string, text: string }, waitFor: string }} interact
 *   the interaction and the element that proves it took effect
 * @returns {Promise<{ tabPresses: number | null }>} the Tab presses the keyboard path spent
 */
export async function performInteraction(page, interact) {
  const { click, keyboard, waitFor } = interact;
  let tabPresses = null;

  if (click !== undefined) {
    if (click.selector !== undefined) {
      await page.locator(click.selector).first().click({ timeout: RENDER_TIMEOUT_MS });
    } else if (click.role !== undefined && click.name !== undefined) {
      await page
        .getByRole(click.role, { name: click.name })
        .first()
        .click({ timeout: RENDER_TIMEOUT_MS });
    } else {
      throw new Error("an interact step needs either a selector or a role and name");
    }
  } else if (keyboard !== undefined) {
    tabPresses = await tabTo(page, keyboard.selector);

    if (tabPresses === null) {
      throw new Error(
        `${keyboard.selector} was not focused after ${FOCUS_TAB_LIMIT} Tab presses, so the keyboard path could not type`,
      );
    }

    await page.keyboard.type(keyboard.text, { delay: 0 });

    const typed = await page.locator(keyboard.selector).first().inputValue();

    if (typed !== keyboard.text) {
      throw new Error(
        `the keyboard path left ${JSON.stringify(typed)} in ${keyboard.selector}, not ${JSON.stringify(keyboard.text)}`,
      );
    }

    await page.keyboard.press("Enter");
  } else {
    throw new Error("an interact step needs a click or a keyboard path");
  }

  await page.locator(waitFor).first().waitFor({ state: "visible", timeout: RENDER_TIMEOUT_MS });

  // The outcome of a press usually appears below the press, so the surface body
  // may have to scroll for it to be in the picture. The section that holds it is
  // aligned to the top of the body: capturing the viewport without scrolling would
  // photograph the button and cut the answer off at the bottom edge, and aligning
  // the element itself would leave the section's own heading out of frame.
  await page
    .locator(waitFor)
    .first()
    .evaluate((element) => {
      const section = element.closest("section");
      const target = section ?? element;

      target.scrollIntoView({ block: "start", inline: "nearest" });
    });

  return { tabPresses };
}

/**
 * Wait for the webfonts and two painted frames.
 *
 * A wait on a duration would usually work and would make a run that fails every
 * now and then; a wait on the condition is the difference between a harness and a
 * sleep.
 *
 * @param {import("playwright-core").Page} page the page
 * @returns {Promise<void>}
 */
export async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
    });
  });
}

/**
 * Press Tab until the wanted control has focus.
 *
 * @param {import("playwright-core").Page} page the page
 * @param {string} selector the control to reach
 * @returns {Promise<number | null>} the number of presses, or null when the
 *   control was not reached within the limit
 */
export async function tabTo(page, selector) {
  for (let presses = 1; presses <= FOCUS_TAB_LIMIT; presses += 1) {
    await page.keyboard.press("Tab");

    const matched = await page.evaluate((wanted) => {
      const active = document.activeElement;

      return active !== null && (active.matches(wanted) || active.closest(wanted) !== null);
    }, selector);

    if (matched) return presses;
  }

  return null;
}

/**
 * Read what currently has focus and whether it draws the shared focus ring.
 *
 * The ring is an `outline` on the control itself or on one of its wrappers: the
 * input draws the ring on `.ui-input` through `:focus-within`, and the button
 * draws it on itself through `:focus-visible`. Both are the product's own styles,
 * so this checks the outline an ancestor chain would show a reader.
 *
 * @param {import("playwright-core").Page} page the page
 * @param {string} selector the control that was meant to be reached
 * @returns {Promise<{ matched: boolean, ring: boolean, control: string, outline: string }>}
 *   what was measured
 */
export async function readFocusState(page, selector) {
  return page.evaluate((wanted) => {
    const active = document.activeElement;

    if (active === null || active === document.body) {
      return { matched: false, ring: false, control: "body", outline: "" };
    }

    const matched = active.matches(wanted) || active.closest(wanted) !== null;
    let ring = false;
    let outline = "";
    let node = active;

    for (let depth = 0; node !== null && depth < 4; depth += 1) {
      const style = window.getComputedStyle(node);

      if (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0) {
        ring = true;
        outline = `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor}`;
        break;
      }

      node = node.parentElement;
    }

    const tag = active.tagName.toLowerCase();
    const testId = active.dataset.testid === undefined ? "" : `[${active.dataset.testid}]`;

    return { matched, ring, control: `${tag}${testId}`, outline };
  }, selector);
}

/**
 * Measure the scroll axes and the sideways overflow of the rendered page.
 *
 * Form controls are left out: a textarea or a select scrolls its own value, which
 * is not a page scroll axis, and counting one would make every editor look like a
 * double-scroll defect.
 *
 * @param {import("playwright-core").Page} page the page
 * @returns {Promise<object>} the measurement
 */
export async function measureLayout(page) {
  return page.evaluate(() => {
    /**
     * Describe one element in one cell of a report.
     *
     * @param {Element} element the element
     * @returns {string} a short ASCII description
     */
    const describe = (element) => {
      const tag = element.tagName.toLowerCase();
      const id = element.id === "" ? "" : `#${element.id}`;
      const classes = [...element.classList]
        .slice(0, 3)
        .map((name) => `.${name}`)
        .join("");
      const testId =
        element.dataset.testid === undefined ? "" : `[data-testid=${element.dataset.testid}]`;

      return `${tag}${id}${classes}${testId}`;
    };

    /** @type {{ element: string, delta: number }[]} */
    const scrollables = [];
    const formControls = new Set(["TEXTAREA", "INPUT", "SELECT"]);

    for (const element of document.querySelectorAll("*")) {
      if (formControls.has(element.tagName)) continue;

      const style = window.getComputedStyle(element);

      if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;

      const delta = element.scrollHeight - element.clientHeight;

      if (delta > 1) {
        scrollables.push({ element: describe(element), delta });
      }
    }

    const root = document.documentElement;
    const surface = document.querySelector(".hz-surface");
    const body = document.querySelector(".hz-surface__body");

    return {
      scrollables,
      documentScrolls: root.scrollHeight > window.innerHeight + 1,
      horizontalOverflow: root.scrollWidth > window.innerWidth + 1,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootScrollWidth: root.scrollWidth,
      surfaceHeight: surface === null ? 0 : Math.round(surface.getBoundingClientRect().height),
      bodyClass: body === null ? "" : body.className,
    };
  });
}

/**
 * Turn one layout measurement into the assertions the package promises.
 *
 * @param {string} name the image name, for the message
 * @param {object} measurement the measurement from {@link measureLayout}
 * @returns {{ problems: { file: string, rule: string, message: string }[], note: string }}
 *   problems and a one-cell summary of who owns the scroll
 */
export function judgeLayout(name, measurement, source) {
  const problems = [];
  const report = (rule, message) => problems.push({ file: source, rule, message });
  const scrollables = measurement.scrollables;

  if (measurement.documentScrolls && scrollables.length > 0) {
    report(
      "double-scroll",
      `${name}: the document and ${scrollables.length} element(s) both scroll; the page has two vertical axes`,
    );
  } else if (measurement.documentScrolls) {
    report(
      "document-scroll",
      `${name}: the document scrolls (${measurement.viewport.height + 1}px or taller); the surface is meant to own the scroll`,
    );
  }

  if (scrollables.length > 1) {
    report(
      "multiple-scroll-axes",
      `${name}: ${scrollables.length} elements scroll vertically: ${scrollables
        .map((entry) => `${entry.element} (+${entry.delta}px)`)
        .join(", ")}`,
    );
  }

  if (scrollables.length === 1 && !scrollables[0].element.includes("hz-surface__body")) {
    report(
      "scroll-owner",
      `${name}: ${scrollables[0].element} scrolls instead of the surface body`,
    );
  }

  if (measurement.horizontalOverflow) {
    report(
      "horizontal-overflow",
      `${name}: the document is ${measurement.rootScrollWidth}px wide in a ${measurement.viewport.width}px window`,
    );
  }

  if (measurement.surfaceHeight <= 0) {
    report("blank-page", `${name}: the page surface has no height`);
  }

  const note =
    scrollables.length === 0
      ? "content fits; nothing scrolls"
      : `${scrollables[0].element} (+${scrollables[0].delta}px)`;

  return { problems, note };
}

/**
 * Capture the same image twice and report whether the page moved in between.
 *
 * @param {import("playwright-core").Page} page the page
 * @returns {Promise<{ buffer: Buffer, stable: boolean }>} the second buffer and
 *   whether it equals the first
 */
export async function captureStable(page) {
  const options = { animations: "disabled", caret: "hide" };
  const first = await page.screenshot(options);

  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))),
  );

  const second = await page.screenshot(options);

  return { buffer: second, stable: first.equals(second) };
}
