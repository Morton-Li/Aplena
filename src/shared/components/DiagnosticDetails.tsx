import { useState } from "react";
import type { SafeDiagnostic } from "../api/nativeStartup";

export function DiagnosticDetails({ diagnostic }: { diagnostic: SafeDiagnostic }) {
  const [copyStatus, setCopyStatus] = useState("");
  // Select the safe contract explicitly instead of copying arbitrary error
  // objects, which may contain database contents or filesystem paths.
  const text = JSON.stringify({
    id: diagnostic.id,
    occurred_at: diagnostic.occurred_at,
    stage: diagnostic.stage,
    error_code: diagnostic.error_code,
    app_version: diagnostic.app_version,
    platform: diagnostic.platform,
    architecture: diagnostic.architecture,
    supported_schema: diagnostic.supported_schema,
  }, null, 2);
  return (
    <details className="diagnostic-details">
      <summary>查看诊断信息</summary>
      <p>仅包含错误编号、应用版本与运行环境，可用于反馈问题。</p>
      <pre tabIndex={0} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text}</pre>
      <button
        className="button button-secondary"
        onClick={() => {
          void (async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopyStatus("诊断信息已复制。");
            } catch {
              setCopyStatus("无法访问剪贴板，请选择上方文字复制。");
            }
          })();
        }}
        type="button"
      >复制诊断信息</button>
      {copyStatus && <p role="status">{copyStatus}</p>}
    </details>
  );
}
