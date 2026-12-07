/**
 * Root provider for the desktop shell's system-reminder display preference.
 *
 * Mounted at the app root alongside {@link RenderMathHost} so Settings and
 * every open conversation pane share one live reading.
 */

import type { ReactElement, ReactNode } from "react";

import { ReminderPreferenceProvider } from "@haruyuki/ui";

import { useReminderPreference } from "./conversation-reminders-reading.js";

export interface SystemReminderHostProps {
  readonly children: ReactNode;
}

export function SystemReminderHost({ children }: SystemReminderHostProps): ReactElement {
  const preference = useReminderPreference();

  return <ReminderPreferenceProvider value={preference}>{children}</ReminderPreferenceProvider>;
}
