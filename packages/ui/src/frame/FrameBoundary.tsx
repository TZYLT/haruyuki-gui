import { Component, type ErrorInfo, type ReactNode } from "react";

/** Catches a dockview mount failure and hands it to the fallback. */
export class FrameBoundary extends Component<
  { readonly children: ReactNode; readonly onError: () => void },
  { readonly failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("dockview mount failed", error, info.componentStack);
    this.props.onError();
  }

  render(): ReactNode {
    if (this.state.failed) return null;

    return this.props.children;
  }
}
