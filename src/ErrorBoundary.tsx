import { Component, Fragment, useState, type ReactNode } from "react";
import { rpc } from "./api";
function Failure({
  message,
  retry,
  scope,
}: {
  message: string;
  retry: () => void;
  scope: string;
}) {
  const [copied, setCopied] = useState("");
  async function copy() {
    let report;
    try {
      report = {
        ...(await rpc("support.report")),
        ui: { error: "view-render-error", scope },
      };
    } catch {
      report = { app: "TermSanity", error: "view-render-error", scope };
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopied("Support summary copied.");
    } catch {
      setCopied(
        "The clipboard could not be written. Reload the view and try again.",
      );
    }
  }
  return (
    <div className="view-error" role="alert">
      <h2>This {scope} could not be displayed</h2>
      <p>
        Terminal processes run independently. Reloading the view keeps them
        running.
      </p>
      <div className="settings-actions">
        <button className="primary" onClick={retry}>
          Reload view
        </button>
        <button onClick={() => void copy()}>Copy support summary</button>
        <button onClick={() => location.reload()}>Reload workspace</button>
      </div>
      {copied && <p role="status">{copied}</p>}
      <details>
        <summary>Technical details</summary>
        <pre>{message.slice(0, 4000)}</pre>
      </details>
    </div>
  );
}
export default class ErrorBoundary extends Component<
  { children: ReactNode; scope?: "pane" | "workspace"; resetKey?: string },
  { error: string; attempt: number }
> {
  state = { error: "", attempt: 0 };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message || "Unexpected rendering error" };
  }
  componentDidUpdate(previous: Readonly<{ resetKey?: string }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.error)
      this.setState({ error: "" });
  }
  render() {
    return this.state.error ? (
      <Failure
        message={this.state.error}
        scope={this.props.scope || "workspace"}
        retry={() =>
          this.setState((s) => ({ error: "", attempt: s.attempt + 1 }))
        }
      />
    ) : (
      <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
    );
  }
}
