import { createContext } from "react";

export const FinanceRefreshContext = createContext<{
  reason: string;
  retrying: boolean;
  retry: () => void;
} | null>(null);
