// @vitest-environment jsdom
/**
 * The tray's visible behaviour.
 *
 * The tests read what a reader reads: the name and facts of a file, the image the
 * thumbnail would draw, the full text behind "show full text", the confirmation
 * control and the reason lines. Two of them are about honesty rather than
 * layout: the tray must not claim an image was read when nothing here knows
 * whether the model can read one, and a send receipt that was not confirmed must
 * stay on screen as an unexplained-but-visible reason.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ImageAttachment, TextAttachment } from "../drafts/conversation-attachments.js";
import {
  ATTACHMENT_TRAY_STYLE_ELEMENT_ID,
  ConversationAttachmentTray,
  type ConversationAttachmentTrayLabels,
  type ConversationAttachmentTrayProps,
} from "./conversation-attachment-tray.js";

/** Words for the tray, in the shape a page would inject. */
const LABELS: ConversationAttachmentTrayLabels = {
  heading: "Attachments",
  remove: "Remove",
  showFullText: "Show full text",
  hideFullText: "Hide full text",
  confirmText: "I have read this file",
  confirmedText: "Confirmed",
  dismissNotices: "Dismiss reasons",
  imageAlt: (name) => `Image ${name}`,
  formatSize: (bytes) => `${bytes} bytes`,
  describeNotice: (notice) => `Reason ${notice.code}`,
  visionNotice: (support) => {
    if (support === "supported") return "The model reads images";
    if (support === "unsupported") return "The model does not read images";

    return "Attached";
  },
};

/** One image record, as the attachment service would produce it. */
const IMAGE: ImageAttachment = {
  id: "attachment-1",
  kind: "image",
  name: "shot.png",
  mediaType: "image/png",
  byteSize: 2048,
  dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
  confirmed: true,
};

/** One text record, unconfirmed until the reader says otherwise. */
const TEXT: TextAttachment = {
  id: "attachment-2",
  kind: "text",
  name: "notes.txt",
  mediaType: "text/plain",
  byteSize: 11,
  text: "alpha\nbeta\n",
  confirmed: false,
};

/** Render the tray with the given overrides. */
function renderTray(overrides: Partial<ConversationAttachmentTrayProps> = {}): void {
  render(<ConversationAttachmentTray attachments={[]} labels={LABELS} {...overrides} />);
}

describe("the tray's drawing", () => {
  it("draws nothing when the conversation holds nothing and has nothing to say", () => {
    const { container } = render(<ConversationAttachmentTray attachments={[]} labels={LABELS} />);

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("attachment-tray")).toBeNull();
  });

  it("states an image's name, size and type and draws it from the data URL", () => {
    renderTray({ attachments: [IMAGE] });

    const item = screen.getByTestId("attachment-item");

    expect(within(item).getByTestId("attachment-name").textContent).toBe("shot.png");
    expect(within(item).getByTestId("attachment-facts").textContent).toBe("2048 bytes");
    expect(within(item).getByTestId("attachment-type").textContent).toBe("image/png");
    expect(screen.getByTestId("attachment-thumb").getAttribute("src")).toBe(IMAGE.dataUrl);
    expect(screen.getByTestId("attachment-thumb").getAttribute("alt")).toBe("Image shot.png");
  });

  it("draws no text preview or confirmation control for an image", () => {
    renderTray({ attachments: [IMAGE] });

    expect(screen.queryByTestId("attachment-text-preview")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("keeps a text file's content behind the show control", async () => {
    renderTray({ attachments: [TEXT] });

    const toggle = screen.getByRole("button", { name: "Show full text" });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("attachment-text-preview")).toBeNull();

    await userEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("attachment-text-preview").textContent).toBe(TEXT.text);
    expect(screen.getByTestId("attachment-text-preview").getAttribute("tabindex")).toBe("0");

    await userEvent.click(screen.getByRole("button", { name: "Hide full text" }));

    expect(screen.queryByTestId("attachment-text-preview")).toBeNull();
  });

  it("opens the full text from the keyboard", async () => {
    renderTray({ attachments: [TEXT] });

    await userEvent.tab();

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show full text" }));

    await userEvent.keyboard("{Enter}");

    expect(screen.getByTestId("attachment-text-preview").textContent).toBe(TEXT.text);
  });

  it("scrolls the full text rather than growing without a bound", async () => {
    renderTray({ attachments: [TEXT] });

    await userEvent.click(screen.getByRole("button", { name: "Show full text" }));

    const style = document.getElementById(ATTACHMENT_TRAY_STYLE_ELEMENT_ID);

    expect(style).not.toBeNull();
    expect(style?.textContent).toContain(".hz-attachment-tray__preview");
    expect(style?.textContent).toContain("max-height: 240px");
    expect(style?.textContent).toContain("overflow: auto");
  });
});

describe("the controls", () => {
  it("removes the file whose control was pressed", async () => {
    const onRemove = vi.fn();

    renderTray({ attachments: [IMAGE], onRemove });

    await userEvent.click(screen.getByRole("button", { name: "Remove" }));

    expect(onRemove).toHaveBeenCalledWith(IMAGE.id);
  });

  it("reports a text confirmation and draws the confirmed sentence", async () => {
    const onConfirm = vi.fn();

    renderTray({ attachments: [TEXT], onConfirm });

    const checkbox = screen.getByRole("checkbox");

    expect((checkbox as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("I have read this file")).toBeTruthy();
    await userEvent.click(checkbox);

    expect(onConfirm).toHaveBeenCalledWith(TEXT.id, true);

    render(
      <ConversationAttachmentTray attachments={[{ ...TEXT, confirmed: true }]} labels={LABELS} />,
    );

    expect(screen.getByText("Confirmed")).toBeTruthy();
  });

  it("takes a confirmation back", async () => {
    const onConfirm = vi.fn();

    renderTray({ attachments: [{ ...TEXT, confirmed: true }], onConfirm });

    await userEvent.click(screen.getByRole("checkbox"));

    expect(onConfirm).toHaveBeenCalledWith(TEXT.id, false);
  });

  it("confirms from the keyboard", async () => {
    const onConfirm = vi.fn();

    renderTray({ attachments: [TEXT], onConfirm });

    screen.getByRole("checkbox").focus();
    await userEvent.keyboard(" ");

    expect(onConfirm).toHaveBeenCalledWith(TEXT.id, true);
  });

  it("disables its controls while a send is in flight", () => {
    renderTray({ attachments: [TEXT], disabled: true, onRemove: () => undefined });

    expect(
      (screen.getByRole("button", { name: "Show full text" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("the reasons", () => {
  it("draws one sentence per notice and lets the reader dismiss them", async () => {
    const onDismissNotices = vi.fn();

    renderTray({
      attachments: [IMAGE],
      notices: [
        { code: "send-failed", fileName: null, limit: null, detail: "engine refused" },
        { code: "image-too-large", fileName: "huge.png", limit: 4194304, detail: null },
      ],
      onDismissNotices,
    });

    const notices = screen.getAllByTestId("attachment-notice");

    expect(notices.map((notice) => notice.textContent)).toEqual([
      "Reason send-failed",
      "Reason image-too-large",
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Dismiss reasons" }));

    expect(onDismissNotices).toHaveBeenCalledTimes(1);
  });
});

describe("what may be said about vision", () => {
  it("says an image is attached when the model's vision is unknown", () => {
    renderTray({ attachments: [IMAGE] });

    const vision = screen.getByTestId("attachment-vision");

    expect(vision.getAttribute("data-vision")).toBe("unknown");
    expect(vision.textContent).toBe("Attached");
    expect(screen.queryByText("The model reads images")).toBeNull();
    expect(screen.queryByText("The model does not read images")).toBeNull();
  });

  it("warns when the model is known not to read images", () => {
    renderTray({ attachments: [IMAGE], visionSupport: "unsupported" });

    const vision = screen.getByTestId("attachment-vision");

    expect(vision.getAttribute("data-vision")).toBe("unsupported");
    expect(vision.textContent).toBe("The model does not read images");
  });

  it("states support without claiming the image was recognised", () => {
    renderTray({ attachments: [IMAGE], visionSupport: "supported" });

    expect(screen.getByTestId("attachment-vision").textContent).toBe("The model reads images");
  });

  it("says nothing about vision when the tray carries no image", () => {
    renderTray({ attachments: [TEXT], visionSupport: "unsupported" });

    expect(screen.queryByTestId("attachment-vision")).toBeNull();
  });
});
