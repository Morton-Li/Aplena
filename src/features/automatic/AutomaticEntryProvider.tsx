import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { automaticQueryKeys, checkAutomaticEntries, type AutomaticEntryCheck } from "../../shared/api/automatic";
import { getStartupStatus, queryKeys, type StartupStatus } from "../../shared/api/finance";
import { AutomaticEntryContext } from "./AutomaticEntryContext";
import { refreshAutomaticChanges, refreshFinancialQueries } from "./refreshFinancialQueries";

export function AutomaticEntryProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<AutomaticEntryCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const mounted = useRef(false);
  const previousCheck = useRef<AutomaticEntryCheck | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);

  const check = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    if (mounted.current) {
      setChecking(true);
      setError(null);
    }
    const operation = (async () => {
      try {
        await Promise.resolve();
        if (!mounted.current) return;
        const previousStartup = queryClient.getQueryData<StartupStatus>(queryKeys.startup);
        const next = await checkAutomaticEntries().catch(async (caught: unknown) => {
          // Rules commit independently. A failed check can lose its changed month
          // list, and the next successful check may have nothing left to write.
          if (mounted.current) await refreshFinancialQueries(queryClient, { kind: "interrupted-check" });
          throw caught;
        });
        if (!mounted.current) return;
        // The check may already have committed entries. A separate status read must
        // not discard its change signal, because the next check can be a no-op.
        const startupRead = await getStartupStatus().then(
          (value) => ({ ok: true as const, value }),
          (caught: unknown) => ({ ok: false as const, error: caught }),
        );
        if (!mounted.current) return;
        const startup = startupRead.ok ? startupRead.value : null;
        if (startup) queryClient.setQueryData(queryKeys.startup, startup);
        setResult(next);
        const previous = previousCheck.current;
        const restored = next.initialized_context ?? Boolean(startup && JSON.stringify(previousStartup?.initialization) !== JSON.stringify(startup.initialization) && (startup.initialization?.created_count ?? 0) > 0);
        const changedMonths = next.changed_months ?? (next.created_count > 0 || restored ? [next.current_month] : []);
        const dayChanged = next.checked_on ? previous?.checked_on !== next.checked_on : previousStartup?.current_month !== next.current_month;
        queryClient.setQueryData(automaticQueryKeys.occurrences(next.current_month), next.occurrences);
        if (JSON.stringify(previous?.occurrences) !== JSON.stringify(next.occurrences)) {
          await queryClient.invalidateQueries({ queryKey: automaticQueryKeys.occurrences() });
        }
        previousCheck.current = next;
        await refreshAutomaticChanges(queryClient, changedMonths, restored, dayChanged);
        if (!startupRead.ok) throw startupRead.error;
      } catch (caught) {
        if (mounted.current) setError(caught);
      } finally {
        inFlight.current = null;
        if (mounted.current) setChecking(false);
      }
    })();
    inFlight.current = operation;
    return operation;
  }, [queryClient]);

  useEffect(() => {
    mounted.current = true;
    const whenVisible = () => {
      if (document.visibilityState !== "hidden") void check();
    };
    whenVisible();
    window.addEventListener("focus", whenVisible);
    document.addEventListener("visibilitychange", whenVisible);
    const timer = window.setInterval(whenVisible, 60_000);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", whenVisible);
      document.removeEventListener("visibilitychange", whenVisible);
      window.clearInterval(timer);
    };
  }, [check]);

  const value = useMemo(() => ({ result, checking, error, check }), [result, checking, error, check]);
  return <AutomaticEntryContext.Provider value={value}>{children}</AutomaticEntryContext.Provider>;
}
