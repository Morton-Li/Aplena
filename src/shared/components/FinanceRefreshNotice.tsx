import { useContext } from "react";

import { FinanceRefreshContext } from "./FinanceRefreshContext";

export function FinanceRefreshNotice() {
  const refresh = useContext(FinanceRefreshContext);
  if (!refresh) return null;
  return (
    <div className="inline-error finance-refresh-notice" role="alert">
      <span>{refresh.reason} 正在显示上次读取的数据，暂时无法保存。请先重新读取。</span>
      <button type="button" className="button button-secondary" disabled={refresh.retrying} onClick={refresh.retry}>
        {refresh.retrying ? "正在重试…" : "重试读取"}
      </button>
    </div>
  );
}
