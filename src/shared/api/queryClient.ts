import { MutationCache, QueryClient } from "@tanstack/react-query";

import type { AppError } from "./domain";
import { queryKeys } from "./finance";

export function createFinanceQueryClient() {
  return new QueryClient({
    defaultOptions: {
      // Tauri commands access local SQLite even when the WebView reports offline.
      queries: { retry: false, staleTime: 15_000, networkMode: "always" },
      mutations: { retry: false, networkMode: "always" },
    },
    mutationCache: new MutationCache({
      onMutate: (_variables, _mutation, { client }) => {
        const unavailable = [queryKeys.domain, queryKeys.settings, queryKeys.startup]
          .some((key) => client.getQueryState(key)?.status === "error");
        if (unavailable) {
          throw {
            error_code: "FINANCE_REFRESH_REQUIRED",
            message_key: "error.finance_refresh_required",
          } satisfies AppError;
        }
      },
    }),
  });
}
