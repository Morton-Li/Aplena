import { QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { HashRouter, Navigate, NavLink, Outlet, Route, Routes, useLocation } from "react-router-dom";

import aplenaMark from "./assets/aplena-mark.svg";
import { getDomainContract } from "./shared/api/domain";
import { createFinanceQueryClient } from "./shared/api/queryClient";
import { FinanceRefreshContext } from "./shared/components/FinanceRefreshContext";
import { FinanceRefreshNotice } from "./shared/components/FinanceRefreshNotice";
import {
  ensureDefaultSettings,
  getStartupStatus,
  queryKeys,
  type Settings,
} from "./shared/api/finance";
import { describeError, isAppError } from "./shared/formatting/errors";
import { currencyName } from "./shared/formatting/finance";
import { syncOfficialReferenceRates } from "./shared/api/referenceRateSync";
import {
  SoftwareUpdateBanner,
  SoftwareUpdateProvider,
  SoftwareUpdateRestartDialog,
} from "./features/software-updates/SoftwareUpdateProvider";
import { AutomaticEntryProvider } from "./features/automatic/AutomaticEntryProvider";
import { LaunchFrame, DismissLaunch } from "./features/launch/LaunchFrame";
import { DiagnosticDetails } from "./shared/components/DiagnosticDetails";
import { SectionErrorBoundary } from "./shared/components/QueryState";
import {
  exitAfterStartupFailure,
  getNativeStartupStatus,
  nativeStartupQueryKey,
  openRequiredRelease,
  retryNativeStartup,
} from "./shared/api/nativeStartup";

const DashboardPage = lazy(() =>
  import("./features/dashboard/DashboardPage").then((module) => ({ default: module.DashboardPage })),
);
const HistoryPage = lazy(() =>
  import("./features/history/HistoryPage").then((module) => ({ default: module.HistoryPage })),
);
const GoalsPage = lazy(() =>
  import("./features/goals/GoalsPage").then((module) => ({ default: module.GoalsPage })),
);
const MonthlyPage = lazy(() =>
  import("./features/monthly/MonthlyPage").then((module) => ({ default: module.MonthlyPage })),
);
const SettingsPage = lazy(() =>
  import("./features/settings/SettingsPage").then((module) => ({ default: module.SettingsPage })),
);
const SpecialsPage = lazy(() =>
  import("./features/specials/SpecialsPage").then((module) => ({ default: module.SpecialsPage })),
);
const LoansPage = lazy(() =>
  import("./features/loans/LoansPage").then((module) => ({ default: module.LoansPage })),
);

const navigation = [
  { to: "/dashboard", label: "总览", icon: "dashboard" },
  { to: "/monthly", label: "月度执行", icon: "calendar" },
  { to: "/specials", label: "专项", icon: "specials" },
  { to: "/loans", label: "借贷", icon: "loans" },
  { to: "/history", label: "历史报表", icon: "history" },
  { to: "/goals", label: "配置预算", icon: "target" },
  { to: "/settings", label: "设置", icon: "settings" },
] as const;

export function App() {
  const [queryClient] = useState(createFinanceQueryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <LaunchFrame>
          <ApplicationErrorBoundary>
            <NativeBootstrap />
          </ApplicationErrorBoundary>
        </LaunchFrame>
      </HashRouter>
    </QueryClientProvider>
  );
}

export class ApplicationErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <ApplicationFrameState
          tone="error"
          title="界面资源加载失败"
          detail="可以重试显示；如果仍无法恢复，请重新打开 Aplena。"
          action={<button className="button button-secondary" onClick={() => this.setState({ failed: false })} type="button">重试显示</button>}
        />
      );
    }
    return this.props.children;
  }
}

function NativeBootstrap() {
  const client = useQueryClient();
  const startup = useQuery({
    queryKey: nativeStartupQueryKey,
    queryFn: getNativeStartupStatus,
    staleTime: Infinity,
  });
  const [retrying, setRetrying] = useState(false);
  const [actionError, setActionError] = useState("");
  const [locationCopyStatus, setLocationCopyStatus] = useState("");
  if (startup.isPending) {
    return <ApplicationFrameState title="正在打开本地账本" detail="正在检查账本版本与访问权限…" />;
  }
  if (startup.data?.ready) return <AppBootstrap />;
  const diagnostic = startup.data?.diagnostic;
  const required = startup.data?.required_version;
  const detail = diagnostic
    ? describeError({ error_code: diagnostic.error_code, message_key: "error.native_startup" })
    : "无法连接启动服务，请重试或退出后重新打开应用。";
  const handleRecovery = () => {
    setActionError("");
    if (required) {
      void openRequiredRelease().catch(() => setActionError(
        `请在浏览器打开 https://github.com/Morton-Li/Aplena/releases/tag/v${required}`,
      ));
      return;
    }
    setRetrying(true);
    void retryNativeStartup()
      .then((status) => client.setQueryData(nativeStartupQueryKey, status))
      .catch(() => setActionError("重试未完成，请稍后再试或退出应用。"))
      .finally(() => setRetrying(false));
  };
  return (
    <ApplicationFrameState
      tone="error"
      title={required ? `请先安装 Aplena ${required}` : "本地账本暂时无法打开"}
      detail={required
        ? `上次使用的版本较早，无法直接升级。本次未迁移账本。请退出应用，安装并运行 ${required}，确认原账本正常打开后再继续更新。`
        : detail}
      action={
        <>
          <div className="form-actions">
            <button className="button button-primary" disabled={retrying} onClick={handleRecovery} type="button">
              {required ? `打开 ${required} 下载页` : retrying ? "正在重试…" : "重试打开账本"}
            </button>
            <button
              className="button button-secondary"
              disabled={retrying}
              onClick={() => void exitAfterStartupFailure().catch(() => setActionError("无法退出，请使用系统菜单退出 Aplena。"))}
              type="button"
            >退出应用</button>
          </div>
          {actionError && <p role="alert">{actionError}</p>}
          {startup.data?.data_location && (
            <div>
              <p>账本数据目录：<code style={{ overflowWrap: "anywhere" }}>{startup.data.data_location}</code></p>
              <button
                className="button button-secondary"
                onClick={() => {
                  const location = startup.data.data_location!;
                  void (async () => {
                    try {
                      await navigator.clipboard.writeText(location);
                      setLocationCopyStatus("数据位置已复制。");
                    } catch {
                      setLocationCopyStatus("无法访问剪贴板，请选择上方路径复制。");
                    }
                  })();
                }}
                type="button"
              >复制数据位置</button>
              {locationCopyStatus && <p role="status">{locationCopyStatus}</p>}
            </div>
          )}
          {diagnostic && <DiagnosticDetails diagnostic={diagnostic} />}
        </>
      }
    />
  );
}

function AppBootstrap() {
  const contractQuery = useQuery({ queryKey: queryKeys.domain, queryFn: () => getDomainContract() });
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => ensureDefaultSettings(),
  });
  const startupQuery = useQuery({ queryKey: queryKeys.startup, queryFn: () => getStartupStatus() });

  if (contractQuery.isPending || settingsQuery.isPending || startupQuery.isPending) {
    return <ApplicationFrameState title="正在汇总财务数据" detail="正在检查本地数据库与计算规则…" />;
  }
  const failed = [contractQuery, settingsQuery, startupQuery].filter((query) => query.isError);
  const error = failed[0]?.error;
  const reason = isAppError(error) ? describeError(error) : "无法读取本地财务服务，请重试。";
  const retry = () => { for (const query of failed) void query.refetch(); };
  if (!contractQuery.data || !settingsQuery.data || !startupQuery.data) {
    return (
      <ApplicationFrameState
        tone="error"
        title="本地财务服务暂不可用"
        detail={reason}
        action={
          <button
            className="button button-primary"
            onClick={retry}
            type="button"
          >
            重试启动
          </button>
        }
      />
    );
  }

  return (
    <FinanceRefreshContext.Provider value={failed.length ? { reason, retrying: failed.some((query) => query.isFetching), retry } : null}>
      <StartupReferenceRateRefresh settings={settingsQuery.data} />
      <SoftwareUpdateProvider>
        <AutomaticEntryProvider>
          <Routes>
            <Route element={<AppLayout currentMonth={startupQuery.data.current_month} settings={settingsQuery.data} />}>
              <Route index element={<Navigate replace to="/dashboard" />} />
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="monthly" element={<MonthlyPage />} />
              <Route path="specials" element={<SpecialsPage />} />
              <Route path="loans" element={<LoansPage />} />
              <Route path="history" element={<HistoryPage />} />
              <Route path="history/year/:year" element={<HistoryPage />} />
              <Route path="history/:month" element={<HistoryPage />} />
              <Route path="goals" element={<GoalsPage />} />
              <Route path="plans" element={<Navigate replace to="/goals" />} />
              <Route path="analysis" element={<Navigate replace to={`/history/${startupQuery.data.current_month}`} />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate replace to="/dashboard" />} />
            </Route>
          </Routes>
        </AutomaticEntryProvider>
      </SoftwareUpdateProvider>
    </FinanceRefreshContext.Provider>
  );
}

function StartupReferenceRateRefresh({ settings }: { settings: Settings }) {
  const [enabledAtStartup] = useState(settings.auto_update_exchange_rates);
  const [baseCurrencyAtStartup] = useState(settings.base_currency);
  const queryClient = useQueryClient();
  const attempted = useRef(false);

  useEffect(() => {
    if (!enabledAtStartup || attempted.current) return;
    attempted.current = true;
    void syncOfficialReferenceRates(baseCurrencyAtStartup)
      .then(async ({ rates }) => {
        queryClient.setQueryData(queryKeys.rates, rates);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["month-preview"] }),
          queryClient.invalidateQueries({ queryKey: queryKeys.budgetProjection }),
        ]);
      })
      .catch(() => undefined);
  }, [baseCurrencyAtStartup, enabledAtStartup, queryClient]);

  return null;
}

function AppLayout({ currentMonth, settings }: { currentMonth: string; settings: Settings }) {
  const mainContentRef = useRef<HTMLElement>(null);

  return (
    <div className="app-shell">
      <WindowDragRegion />
      <RouteScrollReset scrollContainerRef={mainContentRef} />
      <AppSidebar currentMonth={currentMonth} settings={settings} />
      <main className="main-content" ref={mainContentRef}>
        <FinanceRefreshNotice />
        <SoftwareUpdateBanner />
        <Suspense fallback={<section className="state-card">正在打开页面…</section>}>
          <AnimatedOutlet />
        </Suspense>
      </main>
      <SoftwareUpdateRestartDialog />
    </div>
  );
}

function AnimatedOutlet() {
  const location = useLocation();
  return (
    <div className="route-view" key={location.pathname}>
      <SectionErrorBoundary resetKey={location.pathname} title="当前页面暂时无法显示">
        <Outlet />
      </SectionErrorBoundary>
    </div>
  );
}

function RouteScrollReset({ scrollContainerRef }: { scrollContainerRef: RefObject<HTMLElement | null> }) {
  const location = useLocation();
  useLayoutEffect(() => {
    if (!location.hash && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [location.pathname, location.hash, scrollContainerRef]);
  return null;
}

function ApplicationFrameState({
  title,
  detail,
  tone = "loading",
  action,
}: {
  title: string;
  detail: string;
  tone?: "loading" | "error";
  action?: ReactNode;
}) {
  return (
    <div className="app-shell app-shell-state">
      {tone === "error" && <DismissLaunch />}
      <WindowDragRegion />
      <AppSidebar />
      <main className="main-content" aria-live={tone === "error" ? "assertive" : "polite"}>
        <header className="page-header compact-header">
          <div>
            <p className="eyebrow">财务总览</p>
            <h1>{title}</h1>
            <p>{detail}</p>
          </div>
        </header>
        <section className={`workspace-state workspace-state-${tone}`}>
          {tone === "loading" ? (
            <>
              <div className="workspace-skeleton workspace-skeleton-wide" />
              <div className="workspace-skeleton-grid">
                <div className="workspace-skeleton" />
                <div className="workspace-skeleton" />
                <div className="workspace-skeleton" />
              </div>
            </>
          ) : action}
        </section>
      </main>
    </div>
  );
}

function WindowDragRegion() {
  return <div aria-hidden="true" className="window-drag-region" data-tauri-drag-region />;
}

function AppSidebar({ currentMonth, settings }: { currentMonth?: string; settings?: Settings }) {
  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="brand-block">
        <img className="brand-mark" src={aplenaMark} alt="" draggable={false} />
        <span className="brand-name">Aplena</span>
      </div>
      <nav className="navigation">
        {navigation.map((item) =>
          settings ? (
            <NavLink
              className={({ isActive }) => (isActive ? "nav-item nav-item-active" : "nav-item")}
              key={item.to}
              to={item.to}
              data-nav-section={item.icon}
            >
              <NavigationIcon name={item.icon} />
              {item.label}
            </NavLink>
          ) : (
            <span className="nav-item nav-item-placeholder" data-nav-section={item.icon} key={item.to}>
              <NavigationIcon name={item.icon} />
              {item.label}
            </span>
          ),
        )}
      </nav>
      <div className="sidebar-context">
        <span>当前执行月</span>
        <strong>{currentMonth ?? "正在载入"}</strong>
        <small>{settings ? currencyName(settings.base_currency) : "本地数据"}</small>
      </div>
    </aside>
  );
}

function NavigationIcon({ name }: { name: (typeof navigation)[number]["icon"] }) {
  const paths = {
    dashboard: "M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z",
    calendar: "M5 3v3m14-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1Z",
    specials: "M3 7h7l2 2h9v11H3V7Zm0 0V4h7l2 3m1 6h5m-5 4h5",
    loans: "M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4",
    history: "M4 12a8 8 0 1 0 2.34-5.66L4 8m0-5v5h5m3-1v5l3 2",
    target: "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5m-5-1 9-8m0 0v5m0-5h-5",
    settings: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm7.4-3.5a7.6 7.6 0 0 0-.1-1l2-1.5-2-3.4-2.4 1a8 8 0 0 0-1.7-1L15 3.5h-4l-.4 2.6a8 8 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.5a7.6 7.6 0 0 0 0 2l-2 1.5 2 3.4 2.4-1a8 8 0 0 0 1.7 1l.4 2.6h4l.4-2.6a8 8 0 0 0 1.7-1l2.4 1 2-3.4-2-1.5a7.6 7.6 0 0 0 .1-1Z",
  } as const;
  return (
    <svg aria-hidden="true" className="nav-icon" fill="none" viewBox="0 0 24 24">
      <path d={paths[name]} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" />
    </svg>
  );
}
