// @vitest-environment jsdom
/**
 * The project file viewer, as a reader meets it.
 *
 * The tests cover the three ways a file is drawn (prose, code, image), the
 * native path and the "locate in tree" callback, and the three failure states a
 * reader acts on differently. The reader is a spy, because the page's contract
 * is that it never touches a transport: what it does with an answer is the whole
 * subject here.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createViewerTranslator } from "./copy.js";
import type {
  ViewerFailure,
  ViewerFailureKind,
  ViewerFileContent,
  ViewerFileReader,
  ViewerPageProps,
  ViewerReadResult,
} from "./types.js";
import { ViewerPage } from "./viewer-page.js";

/** A translator that draws the English defaults. */
const T = createViewerTranslator();

/**
 * One opened file.
 *
 * @param overrides fields to replace
 * @returns the file
 */
function fileFixture(overrides: Partial<ViewerFileContent> = {}): ViewerFileContent {
  return {
    path: "D:\\repo\\notes\\today.md",
    content: "# Today\n\nA note kept by the project.\n",
    encoding: "utf8",
    mediaType: null,
    truncated: false,
    ...overrides,
  };
}

/**
 * A reader that answers with the given result, and its spy.
 *
 * @param result what it answers
 * @returns the reader and the spy
 */
function readerFixture(result: ViewerReadResult): {
  readonly reader: ViewerFileReader;
  readonly read: ReturnType<typeof vi.fn>;
} {
  const read = vi.fn(async (): Promise<ViewerReadResult> => result);

  return { reader: { read }, read };
}

/**
 * Render the page.
 *
 * @param props props to replace
 * @returns the render result
 */
function draw(props: Partial<ViewerPageProps> = {}) {
  const reader = props.reader ?? readerFixture({ ok: true, file: fileFixture() }).reader;

  return render(
    <ViewerPage
      path={props.path === undefined ? "D:\\repo\\notes\\today.md" : props.path}
      reader={reader}
      t={T}
      {...(props.onLocateInTree === undefined ? {} : { onLocateInTree: props.onLocateInTree })}
    />,
  );
}

describe("project file viewer", () => {
  it("draws a Markdown file as prose, not as its source", async () => {
    draw();

    const markdown = await screen.findByTestId("viewer-markdown");

    expect(markdown.querySelector("h2")?.textContent).toContain("Today");
    expect(markdown.textContent).toContain("A note kept by the project.");
    expect(screen.queryByTestId("viewer-text")).toBeNull();
  });

  it("draws a code file with the grammar its extension names", async () => {
    draw({
      path: "D:\\repo\\src\\app.ts",
      reader: readerFixture({
        ok: true,
        file: fileFixture({ path: "D:\\repo\\src\\app.ts", content: "const app = 1;\n" }),
      }).reader,
    });

    const figure = await screen.findByTestId("viewer-code-figure");

    expect(figure.getAttribute("data-language")).toBe("typescript");
    expect(figure.textContent).toContain("const app = 1;");
  });

  it("draws an image from the bytes the host read", async () => {
    draw({
      path: "D:\\repo\\assets\\logo.png",
      reader: readerFixture({
        ok: true,
        file: fileFixture({
          path: "D:\\repo\\assets\\logo.png",
          content: "iVBORw0KGgo=",
          encoding: "base64",
          mediaType: "image/png",
        }),
      }).reader,
    });

    const image = (await screen.findByTestId("viewer-image")) as HTMLImageElement;

    expect(image.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(image.getAttribute("alt")).toBe("Preview of the open file");
  });

  it("says a base64 file is not drawn when it is not an image", async () => {
    draw({
      path: "D:\\repo\\assets\\report.pdf",
      reader: readerFixture({
        ok: true,
        file: fileFixture({
          path: "D:\\repo\\assets\\report.pdf",
          encoding: "base64",
          content: "JVBERi0=",
        }),
      }).reader,
    });

    const note = await screen.findByTestId("viewer-binary");

    expect(note.textContent).toContain("not text");
  });

  it("shows the path exactly as the host reported it", async () => {
    draw();

    await screen.findByTestId("viewer-markdown");
    // The Windows path is not re-separated: the string shown is the one the host
    // will open, and rewriting it would name a different path on that machine.
    expect(screen.getByTestId("viewer-native-path").textContent).toBe("D:\\repo\\notes\\today.md");
    expect(screen.getByTestId("viewer-path").textContent).toContain("Path");
  });

  it("hands the reported path to the tree the host owns", async () => {
    const onLocateInTree = vi.fn();

    draw({ onLocateInTree });
    await screen.findByTestId("viewer-markdown");

    await userEvent.click(screen.getByTestId("viewer-locate"));

    expect(onLocateInTree).toHaveBeenCalledWith("D:\\repo\\notes\\today.md");
    expect(onLocateInTree).toHaveBeenCalledTimes(1);
  });

  it("offers no locate action when the host injected none", async () => {
    draw();

    await screen.findByTestId("viewer-markdown");

    expect(screen.queryByTestId("viewer-locate")).toBeNull();
  });

  it.each<[ViewerFailureKind, string, string]>([
    ["missing", "viewer-missing", "This file does not exist"],
    ["permission", "viewer-permission", "The engine refused access to this file"],
    ["too-large", "viewer-too-large", "This file is too large to open"],
  ])("draws a %s open with its own heading, the path and a retry", async (kind, testId, title) => {
    const failure: ViewerFailure = { kind, message: "the engine's own sentence" };
    const spies = readerFixture({ ok: false, failure });

    draw({ path: "/repo/notes/today.md", reader: spies.reader });

    const block = await screen.findByTestId(testId);

    expect(block.textContent).toContain(title);
    expect(block.textContent).toContain("the engine's own sentence");
    expect(block.textContent).toContain("/repo/notes/today.md");
    expect(screen.queryByTestId("viewer-markdown")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(spies.read).toHaveBeenCalledTimes(2);
    });
  });

  it("draws a reader that rejects as a failed open, not as a page that never settles", async () => {
    const read = vi.fn(async (): Promise<ViewerReadResult> => {
      throw new Error("the bridge closed");
    });

    draw({ path: "/repo/notes/today.md", reader: { read } });

    const block = await screen.findByTestId("viewer-transport");

    expect(block.textContent).toContain("the bridge closed");
  });

  it("asks for nothing, and says so, when no reader is wired", () => {
    render(<ViewerPage path="/repo/notes/today.md" t={T} />);

    expect(screen.getByTestId("viewer-unavailable").textContent).toContain(
      "No file reader is wired",
    );
    expect(screen.queryByTestId("viewer-loading")).toBeNull();
  });

  it("opens no file when the host has selected none", () => {
    render(
      <ViewerPage
        path={null}
        reader={readerFixture({ ok: true, file: fileFixture() }).reader}
        t={T}
      />,
    );

    expect(screen.getByTestId("viewer-empty").textContent).toContain("No file is open");
    expect(screen.queryByTestId("viewer-markdown")).toBeNull();
  });

  it("shows the open in flight before the reader answers", async () => {
    let settle: (result: ViewerReadResult) => void = () => undefined;
    const read = vi.fn(
      () =>
        new Promise<ViewerReadResult>((resolve) => {
          settle = resolve;
        }),
    );

    draw({ reader: { read } });

    expect(screen.getByTestId("viewer-loading")).toBeTruthy();

    settle({ ok: true, file: fileFixture() });

    await screen.findByTestId("viewer-markdown");
  });

  it("marks a read the host capped as incomplete", async () => {
    draw({ reader: readerFixture({ ok: true, file: fileFixture({ truncated: true }) }).reader });

    const warning = await screen.findByTestId("viewer-truncated");

    expect(warning.textContent).toContain("Only part of this file is shown");
    expect(screen.getByTestId("viewer-markdown")).toBeTruthy();
  });

  it("says an empty text file is empty instead of drawing a blank block", async () => {
    draw({
      path: "/repo/notes/empty.txt",
      reader: readerFixture({
        ok: true,
        file: fileFixture({ path: "/repo/notes/empty.txt", content: "" }),
      }).reader,
    });

    expect((await screen.findByTestId("viewer-empty-file")).textContent).toContain(
      "This file is empty.",
    );
  });
});
