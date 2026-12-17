import { useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import type { SoftwareUpdateRelease, SoftwareUpdateStatus } from "../../shared/api/softwareUpdates";
import { DiagnosticDetails } from "../../shared/components/DiagnosticDetails";
import { describeError, isAppError } from "../../shared/formatting/errors";
import { useSoftwareUpdate } from "./SoftwareUpdateContext";

export function SoftwareUpdateCard() {
  const {
    status, preferences, loading, actionError, check,
    setAutoCheck, clearActionError, retryInitialization,
  } = useSoftwareUpdate();
  const section = useRef<HTMLElement>(null);
  const location = useLocation();
  useLayoutEffect(() => {
    if (location.hash !== "#software-update" || !section.current) return;
    section.current.focus({ preventScroll: true });
    section.current.scrollIntoView?.({ block: "start" });
  }, [location.key, location.hash]);

  const phase = status?.phase ?? "IDLE";
  const lastCheck = status?.last_check;
  const needsRetry = (!preferences || !status) && !loading;

  return (
    <section className="settings-card software-update-card" id="software-update" aria-labelledby="software-update-heading" ref={section} tabIndex={-1}>
      <div className="software-update-heading">
        <div>
          <div className="software-update-version">
            <h2 id="software-update-heading">软件更新</h2>
            {status && <span>当前版本 {status.current_version}</span>}
          </div>
          <div className="software-update-summary">
            <span role="status" data-state={phase === "IDLE" ? lastCheck?.outcome : phase}>
              {status ? statusLabel(status) : loading ? "正在读取更新设置…" : "无法读取更新设置"}
            </span>
            {lastCheck && <time dateTime={lastCheck.completed_at}>上次检查 {formatCheckedAt(lastCheck.completed_at)}</time>}
          </div>
        </div>

        <div className="software-update-actions">
          <label className="settings-switch software-update-switch">
            <span className="settings-switch-copy">
              <strong>启动后自动检查</strong>
              <small>仅检查稳定版，下载前需确认</small>
            </span>
            <input
              aria-label="启动后自动检查软件更新"
              checked={preferences?.auto_check_updates ?? true}
              disabled={!preferences || loading}
              onChange={(event) => void setAutoCheck(event.target.checked)}
              role="switch"
              type="checkbox"
            />
            <span aria-hidden="true" className="settings-switch-track"><span /></span>
          </label>
          {needsRetry ? (
            <button className="button button-secondary" onClick={retryInitialization} type="button">重试读取更新设置</button>
          ) : (
            <button
              className="button button-secondary"
              disabled={loading || (phase !== "IDLE" && phase !== "AVAILABLE")}
              onClick={() => {
                clearActionError();
                void check("MANUAL");
              }}
              type="button"
            >
              立即检查更新
            </button>
          )}
        </div>
      </div>

      {status?.release && <UpdateRelease key={status.release.version} status={status} release={status.release} />}
      {status && !status.update_signing_ready && (
        <div className="inline-warning" role="status">当前版本无法验证更新签名，仅支持检查更新。</div>
      )}
      {actionError !== null && <div className="inline-error" role="alert">{isAppError(actionError) ? describeError(actionError) : "软件更新服务暂不可用，请重试。"}</div>}
      {isAppError(actionError) && actionError.diagnostic && <DiagnosticDetails diagnostic={actionError.diagnostic} />}
    </section>
  );
}

function UpdateRelease({ status, release }: { status: SoftwareUpdateStatus; release: SoftwareUpdateRelease }) {
  const { downloadAndInstall, cancel, restart } = useSoftwareUpdate();
  const [confirmInstall, setConfirmInstall] = useState(false);
  const { phase } = status;
  const downloading = phase === "DOWNLOADING";
  const size = status.total_bytes ?? release.download_size_bytes;

  return (
    <div className="software-update-release">
      <div className="software-update-release-title">
        <div className="software-update-version">
          <h3>Aplena {release.version}</h3>
          {size !== null && <span>{formatBytes(size)}</span>}
          {size === null && phase === "AVAILABLE" && <span>大小将在下载时确定</span>}
        </div>
        {phase === "AVAILABLE" && !confirmInstall && (
          <button
            className="button button-primary"
            disabled={!status.update_signing_ready}
            onClick={() => setConfirmInstall(true)}
            type="button"
          >
            下载并安装
          </button>
        )}
        {phase === "READY_TO_RESTART" && (
          <button className="button button-primary" onClick={() => void restart()} type="button">保存完成，立即重启</button>
        )}
      </div>

      {release.next_series && (
        <p className="software-update-step">请先安装 {release.version} 并重启，再检查 {release.next_series} 系列的更新。</p>
      )}
      <div className="software-update-notes" role="region" aria-label="更新说明" tabIndex={0}>
        {release.notes?.trim() || "此版本未提供更新说明。"}
      </div>

      {phase === "AVAILABLE" && confirmInstall && (
        <div className="software-update-confirm" role="group" aria-label="确认安装更新">
          <p>开始前请先保存正在编辑的内容。安装后可稍后重启。</p>
          <div>
            <button className="button button-quiet" autoFocus onClick={() => setConfirmInstall(false)} type="button">取消</button>
            <button
              className="button button-primary"
              disabled={!status.update_signing_ready}
              onClick={() => {
                setConfirmInstall(false);
                void downloadAndInstall();
              }}
              type="button"
            >
              确认下载并安装
            </button>
          </div>
        </div>
      )}

      {(downloading || phase === "VERIFYING" || phase === "INSTALLING") && (
        <div className="software-update-progress">
          <progress
            aria-label={downloading ? "软件下载进度" : statusLabel(status)}
            max={downloading ? status.total_bytes || undefined : undefined}
            value={downloading && status.total_bytes ? status.downloaded_bytes : undefined}
          />
          {downloading && <>
            <span>{formatProgress(status)}</span>
            <button className="text-button" onClick={() => void cancel()} type="button">取消下载</button>
          </>}
        </div>
      )}
    </div>
  );
}

function statusLabel({ phase, last_check }: SoftwareUpdateStatus) {
  if (phase !== "IDLE") {
    return {
      CHECKING: "正在检查更新…",
      AVAILABLE: "有新版本可用",
      DOWNLOADING: "正在下载更新",
      VERIFYING: "正在验证更新签名",
      INSTALLING: "正在安装更新",
      READY_TO_RESTART: "已安装，重启后生效",
    }[phase];
  }
  if (!last_check) return "尚未检查";
  return {
    UP_TO_DATE: last_check.trigger === "MANUAL" ? "当前没有可安装的更新。" : "暂无可安装的更新",
    UPDATE_AVAILABLE: "上次发现更新",
    FAILED: "检查失败",
  }[last_check.outcome];
}

function formatProgress(status: SoftwareUpdateStatus) {
  if (!status.total_bytes) return formatBytes(status.downloaded_bytes);
  const percent = Math.min(100, Math.round((status.downloaded_bytes / status.total_bytes) * 100));
  return `${percent}% · ${formatBytes(status.downloaded_bytes)} / ${formatBytes(status.total_bytes)}`;
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

const checkedAtFormatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

function formatCheckedAt(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : checkedAtFormatter.format(date);
}
