import { Component } from "react";
import { logger } from "@/lib/logger";
import { isChunkLoadError } from "@/lib/lazyWithRetry";
import { recordViolationEvent } from "@/lib/violationLog";
import i18next from "@/i18n";

/**
 * Component-level error boundary. Catches render errors in a subtree and shows
 * a recoverable fallback instead of unmounting the whole page — so a crash in
 * the question panel or scorecard doesn't take down the camera, proctoring, or
 * the header along with it.
 *
 * The crash goes into the proctoring log (never as a strike) so it reaches the
 * backend; the console alone only helps if someone is at the candidate's
 * machine. `name` says which section failed.
 *
 * "Try again" reloads the page when a code chunk failed to load: React.lazy
 * keeps the failed import for the life of the page, so re-rendering can't
 * recover, while a reload fetches the current build and resumes the session.
 *
 * Pass a custom `fallback` (node) to override the default UI.
 */
export class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error: error ?? new Error("Unknown render error") };
  }

  componentDidCatch(error, info) {
    logger.error("[ErrorBoundary] caught:", error, info?.componentStack);
    try {
      recordViolationEvent({
        source: "session",
        type: "UI_ERROR",
        outcome: isChunkLoadError(error) ? "chunk_load_failed" : "render_failed",
        ...(this.props.name ? { section: this.props.name } : {}),
        error: String(error?.message ?? error).slice(0, 500),
        component_stack: info?.componentStack?.slice(0, 1000),
      });
    } catch (logError) {
      logger.error("[ErrorBoundary] could not record the crash:", logError);
    }
  }

  handleReset = () => {
    if (isChunkLoadError(this.state.error)) {
      window.location.reload();
      return;
    }
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback;

    return (
      <div className="flex flex-col items-center justify-center gap-4 py-16 text-center">
        <h2 className="text-lg font-semibold text-slate-800">
          {i18next.t("errors:boundary.heading")}
        </h2>
        <p className="max-w-sm text-sm text-slate-500">
          {i18next.t("errors:boundary.description")}
        </p>
        <button
          type="button"
          onClick={this.handleReset}
          className="rounded-xl bg-slate-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-900"
        >
          {i18next.t("errors:boundary.tryAgain")}
        </button>
      </div>
    );
  }
}
