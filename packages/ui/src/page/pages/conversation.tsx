/**
 * The sample conversation page.
 *
 * The counter is the point: it is a page-local piece of state with no host
 * involvement, so a host smoke test can prove that a tab was mounted once, kept
 * its state across a layout change, and is not remounted on every save. Real
 * content would hide that signal behind scroll restoration or a message list.
 *
 * The messages are fabricated and say so in the copy, so nobody mistakes the
 * sample for a recording of a real session.
 *
 * The page keeps the scroll (`scroll="page"`). A conversation is the page that
 * owns its own scrolling and its bottom anchoring, so the surface must not add a
 * second scroller above it; the surface still gives the body a bounded box, and
 * the section below fills that box so a future composer can sit against its
 * bottom instead of floating at the end of the text.
 */

import { useState } from "react";

import { Button } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import type { PageDefinition, PageProps } from "../types.js";

/** Two invented turns; enough to show a list, few enough to read at a glance. */
const SAMPLE_TURNS = [
  { speaker: "You", text: "Show me the open tasks." },
  { speaker: "Assistant", text: "Three tasks are still open." },
] as const;

/**
 * Render the sample conversation.
 *
 * @returns the conversation page with a click counter
 */
function ConversationPage(_props: PageProps) {
  const [clicks, setClicks] = useState(0);
  const t = useT();

  return (
    <PageSurface title={t("page.conversation.title")} scroll="page">
      {/* The height is layout, not spacing: it is what lets the page fill the
          bounded body the surface hands down. The only styled dimension here is
          the fill itself; text and spacing still come from the inherited
          surface and the component layer. */}
      <section aria-label={t("page.conversation.title")} style={{ height: "100%" }}>
        <ul>
          {SAMPLE_TURNS.map((turn) => (
            <li key={turn.speaker}>
              <strong>{turn.speaker}: </strong>
              {turn.text}
            </li>
          ))}
        </ul>
        <Button onClick={() => setClicks((count) => count + 1)}>
          Clicked {clicks} {clicks === 1 ? "time" : "times"}
        </Button>
      </section>
    </PageSurface>
  );
}

/** Registration for the main conversation sample. */
export const conversationPage: PageDefinition = {
  id: "conversation",
  titleKey: "page.conversation.title",
  icon: "info",
  component: ConversationPage,
};
