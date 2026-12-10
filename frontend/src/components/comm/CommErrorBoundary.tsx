"use client";

import React from "react";
import { AlertTriangle, RefreshCw, ShieldAlert } from "lucide-react";

interface CommErrorBoundaryState {
  hasError: boolean;
  message: string;
  reported: boolean;
  reporting: boolean;
}

export class CommErrorBoundary extends React.Component<
  { children: React.ReactNode; contextLabel?: string },
  CommErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode; contextLabel?: string }) {
    super(props);
    this.state = {
      hasError: false,
      message: "",
      reported: false,
      reporting: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<CommErrorBoundaryState> {
    return {
      hasError: true,
      message: error?.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error) {
    console.error(`[CommErrorBoundary:${this.props.contextLabel || "ui"}]`, error);
  }

  private handleReportToWatchdog = async () => {
    if (this.state.reporting || this.state.reported) return;
    this.setState({ reporting: true });
    try {
      const route =
        typeof window !== "undefined" ? window.location.pathname : "/dashboard/messages";
      await fetch("/api/incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `Client Crash in ${this.props.contextLabel || "Messages & Meet"}`,
          severity: "high",
          source: "client_error",
          route,
          summary: this.state.message || "Unhandled React component error",
          diagnosis: `ErrorBoundary caught an exception on ${route}.`,
          suggestedFix: "Inspect browser console trace and verify component props/state.",
        }),
      });
      this.setState({ reported: true });
    } catch {
      // Ignore network failure while reporting
    } finally {
      this.setState({ reporting: false });
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-[260px] flex-col items-center justify-center rounded-3xl border border-error/40 bg-surface-container-low p-6 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-error/30 bg-error-container text-on-error-container">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <h3 className="text-base font-bold text-on-surface">
          Something interrupted {this.props.contextLabel || "this view"}
        </h3>
        <p className="mt-1 max-w-md text-xs text-on-surface-variant">
          {this.state.message}
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() =>
              this.setState({ hasError: false, message: "", reported: false })
            }
            className="inline-flex items-center gap-1.5 rounded-2xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary transition hover:opacity-90"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Recover View</span>
          </button>

          <button
            type="button"
            disabled={this.state.reporting || this.state.reported}
            onClick={() => void this.handleReportToWatchdog()}
            className="inline-flex items-center gap-1.5 rounded-2xl border border-outline-variant/60 bg-surface-container px-4 py-2 text-xs font-semibold text-on-surface transition hover:bg-surface-container-high disabled:opacity-60"
          >
            <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
            <span>
              {this.state.reported
                ? "Reported to AI Watchdog"
                : this.state.reporting
                  ? "Reporting..."
                  : "Report Crash to AI Watchdog"}
            </span>
          </button>
        </div>
      </div>
    );
  }
}
