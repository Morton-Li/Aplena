import { Component, type ReactNode } from "react";
import { describeError, isAppError } from "../formatting/errors";

export function QueryErrorState({
  error,
  onRetry,
  title = "此区域暂时无法读取",
  retrying = false,
}: {
  error: unknown;
  onRetry: () => void;
  title?: string;
  retrying?: boolean;
}) {
  return (
    <section className="state-card inline-error" role="alert">
      <h2>{title}</h2>
      <p>{isAppError(error) ? describeError(error) : "本地数据暂时无法读取，请重试。"}</p>
      <button className="button button-secondary" disabled={retrying} onClick={onRetry} type="button">
        {retrying ? "正在重试…" : "重试"}
      </button>
    </section>
  );
}

interface BoundaryProps {
  children: ReactNode;
  title?: string;
  onRetry?: () => void;
}

class RenderBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="state-card inline-error" role="alert">
        <h2>{this.props.title ?? "此区域暂时无法显示"}</h2>
        <p>可以重试或继续使用其他页面。若仍无法显示，请重新打开应用。</p>
        <button
          className="button button-secondary"
          onClick={() => {
            this.props.onRetry?.();
            this.setState({ failed: false });
          }}
          type="button"
        >重试显示</button>
      </section>
    );
  }
}

export function SectionErrorBoundary({ resetKey, ...props }: BoundaryProps & { resetKey: string | number }) {
  return <RenderBoundary key={resetKey} {...props} />;
}
