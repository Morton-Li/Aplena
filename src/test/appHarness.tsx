import { vi } from "vitest";
import type { Invoke } from "../shared/api/domain";
import type {
  ActualEntry,
  BudgetProjection,
  InitializeMonthResult,
  ExchangeRate,
  MonthAnalytics,
  MonthPreview,
  MonthlyItem,
  PlanItem,
  Settings,
} from "../shared/api/finance";
import type {
  SoftwareUpdatePreferences,
  SoftwareUpdateStatus,
} from "../shared/api/softwareUpdates";

const { invokeMock, listenMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  listenMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: listenMock,
}));

vi.mock("../shared/components/AnalyticsChart", () => ({
  AnalyticsChart: ({ label, option }: { label: string; option: unknown }) => (
    <div role="img" aria-label={label} data-chart-option={JSON.stringify(option)} />
  ),
}));

vi.mock("../shared/components/PieAnalyticsChart", () => ({
  PieAnalyticsChart: ({ label, option }: { label: string; option: unknown }) => (
    <div role="img" aria-label={label} data-chart-option={JSON.stringify(option)} />
  ),
}));

export { invokeMock, listenMock };

const contract = {
  categories: [
    { code: "FIXED_INCOME", label: "固定收入" },
    { code: "VARIABLE_INCOME", label: "浮动收入" },
    { code: "ESSENTIAL_EXPENSE", label: "必要支出" },
    { code: "FIXED_COMMITMENT_EXPENSE", label: "固定承诺支出" },
    { code: "DISCRETIONARY_BUDGET", label: "自主性预算" },
  ],
  flow_types: [
    { code: "INCOME", label: "收入" },
    { code: "EXPENSE", label: "支出" },
  ],
  recognition_modes: [
    { code: "AMORTIZED", label: "按月均摊" },
    { code: "PAYMENT", label: "按支付月份确认" },
  ],
  amount_decimal_places: 2,
  exchange_rate_decimal_places: 8,
};

export const settings: Settings = {
  base_currency: "CNY",
  auto_update_exchange_rates: false,
  created_at: "2026-08-01T00:00:00Z",
  updated_at: "2026-08-01T00:00:00Z",
};

export const baseRate = {
  currency: "CNY",
  base_currency: "CNY",
  rate: "1.00000000",
  is_base_currency: true,
  source: "BASE_CURRENCY" as const,
  observed_on: "2026-08-01",
  plan_reference_count: 0,
  updated_at: "2026-08-01T00:00:00Z",
};

export const cachedUsdRate: ExchangeRate = {
  currency: "USD",
  base_currency: "CNY",
  rate: "7.10000000",
  is_base_currency: false,
  source: "MANUAL",
  observed_on: "2026-08-01",
  plan_reference_count: 0,
  updated_at: "2026-08-01T00:00:00Z",
};

export function actualEntry(overrides: Partial<ActualEntry> = {}): ActualEntry {
  return {
    id: "00000000-0000-0000-0000-000000000501",
    monthly_item_id: "00000000-0000-0000-0000-000000000201",
    occurred_on: "2026-08-10",
    effect: "INCREASE",
    amount: "120.00",
    source_amount: "120.00",
    source_currency: "CNY",
    exchange_rate: "1.00000000",
    exchange_rate_source: "BASE_CURRENCY",
    exchange_rate_observed_on: "2026-08-10",
    origin: "USER",
    note: "首笔记录",
    created_at: "2026-08-10T00:00:00Z",
    updated_at: "2026-08-10T00:00:00Z",
    ...overrides,
  };
}

export const examplePlan: PlanItem = {
  id: "00000000-0000-0000-0000-000000000101",
  name: "年度保险",
  category: "ESSENTIAL_EXPENSE",
  flow_type: "EXPENSE",
  planned_amount: "1200.00",
  currency: "CNY",
  period_months: 12,
  start_date: "2026-08-31",
  end_date: null,
  recognition_mode: "PAYMENT",
  note: null,
  created_at: "2026-08-01T00:00:00Z",
  updated_at: "2026-08-01T00:00:00Z",
  history_month_count: 1,
};

export function monthlyItem(overrides: Partial<MonthlyItem> = {}): MonthlyItem {
  return {
    id: "00000000-0000-0000-0000-000000000201",
    source_plan_item_id: examplePlan.id,
    item_name: "电费",
    month: "2026-08",
    category: "ESSENTIAL_EXPENSE",
    flow_type: "EXPENSE",
    recognition_mode: "AMORTIZED",
    item_source: "PLANNED",
    has_plan_baseline: overrides.item_source !== "ACTUAL_ONLY",
    can_add_entry: !overrides.source_loan_id && (overrides.source_plan_item_id !== null || overrides.item_origin === "MANUAL" || Boolean(overrides.source_special_project_id)),
    item_origin: "PLAN_LINKED",
    scheduled_date: null,
    planned_amount: "300.00",
    actual_amount: null,
    actual_entry_count: 0,
    variance_amount: null,
    completion_rate_percent: null,
    variance_effect: "UNKNOWN",
    currency: "CNY",
    note: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    ...overrides,
  };
}

export function monthAnalytics(overrides: Partial<MonthAnalytics> = {}): MonthAnalytics {
  return {
    month: "2026-08",
    currency: "CNY",
    total_item_count: 3,
    planned_item_count: 3,
    income: {
      planned: "30000.00",
      actual_to_date: "28700.00",
      variance: "-1300.00",
      completion_percent: "95.67",
      variance_effect: "UNFAVORABLE",
    },
    expense: {
      planned: "9300.00",
      actual_to_date: "8427.00",
      variance: "-873.00",
      completion_percent: "90.61",
      variance_effect: "FAVORABLE",
    },
    net_balance: {
      planned: "20700.00",
      actual_to_date: "20273.00",
      variance: "-427.00",
      completion_percent: "97.94",
      variance_effect: "UNFAVORABLE",
    },
    planned_savings_rate_percent: "69.00",
    actual_savings_rate_percent: "70.64",
    savings_rate_percentage_point_variance: "1.64",
    savings_rate_plan_completion_percent: "102.38",
    categories: [
      {
        category: "FIXED_INCOME",
        flow_type: "INCOME",
        planned_amount: "30000.00",
        actual_to_date: "28700.00",
        planned_share_percent: "100.00",
        actual_share_percent: "100.00",
      },
      {
        category: "VARIABLE_INCOME",
        flow_type: "INCOME",
        planned_amount: "0.00",
        actual_to_date: null,
        planned_share_percent: "0.00",
        actual_share_percent: null,
      },
      {
        category: "ESSENTIAL_EXPENSE",
        flow_type: "EXPENSE",
        planned_amount: "6300.00",
        actual_to_date: "6427.00",
        planned_share_percent: "67.74",
        actual_share_percent: "76.27",
      },
      {
        category: "FIXED_COMMITMENT_EXPENSE",
        flow_type: "EXPENSE",
        planned_amount: "2000.00",
        actual_to_date: "2000.00",
        planned_share_percent: "21.51",
        actual_share_percent: "23.73",
      },
      {
        category: "DISCRETIONARY_BUDGET",
        flow_type: "EXPENSE",
        planned_amount: "1000.00",
        actual_to_date: null,
        planned_share_percent: "10.75",
        actual_share_percent: null,
      },
    ],
    projects: [
      {
        monthly_item_id: "salary",
        name: "工资",
        category: "FIXED_INCOME",
        flow_type: "INCOME",
        planned_amount: "30000.00",
        actual_amount: "28700.00",
        variance_amount: "-1300.00",
        variance_effect: "UNFAVORABLE",
        planned_share_percent: "100.00",
        actual_share_percent: "100.00",
        has_plan_baseline: true,
        planned_rank: 1,
        actual_rank: 1,
      },
      {
        monthly_item_id: "rent",
        name: "房租",
        category: "ESSENTIAL_EXPENSE",
        flow_type: "EXPENSE",
        planned_amount: "6000.00",
        actual_amount: null,
        variance_amount: null,
        variance_effect: "UNKNOWN",
        planned_share_percent: "64.52",
        actual_share_percent: null,
        has_plan_baseline: true,
        planned_rank: 1,
        actual_rank: null,
      },
      {
        monthly_item_id: "electricity",
        name: "电费",
        category: "ESSENTIAL_EXPENSE",
        flow_type: "EXPENSE",
        planned_amount: "300.00",
        actual_amount: "427.00",
        variance_amount: "127.00",
        variance_effect: "UNFAVORABLE",
        planned_share_percent: "3.23",
        actual_share_percent: "5.07",
        has_plan_baseline: true,
        planned_rank: 2,
        actual_rank: 1,
      },
    ],
    important_variances: [
      {
        monthly_item_id: "electricity",
        name: "电费",
        category: "ESSENTIAL_EXPENSE",
        flow_type: "EXPENSE",
        planned_amount: "300.00",
        actual_amount: "427.00",
        variance_amount: "127.00",
        variance_effect: "UNFAVORABLE",
        planned_share_percent: "3.23",
        actual_share_percent: "5.07",
        has_plan_baseline: true,
        planned_rank: 2,
        actual_rank: 1,
      },
    ],
    ...overrides,
  };
}

export const projection: BudgetProjection = {
  target_month: "2026-09",
  base_currency: "CNY",
  stable_income: "30000.00",
  variable_income: "3000.00",
  essential_expenses: "6000.00",
  fixed_commitments: "3000.00",
  discretionary_budget: "2000.00",
  projected_income: "33000.00",
  projected_expenses: "11000.00",
  projected_savings: "22000.00",
  projected_savings_rate_percent: "66.67",
  fixed_commitment_ratio_percent: "10.00",
  stable_income_coverage_ratio: "3.33",
};

export interface HarnessOptions {
  settings?: Settings | null;
  rates?: ExchangeRate[];
  plans?: PlanItem[];
  monthly?: Record<string, MonthlyItem[]>;
  startupCreated?: number;
  missingCurrency?: string;
  rejectCommand?: {
    command: string;
    error: unknown;
    trigger?: "STARTUP" | "MANUAL";
  };
  analytics?: MonthAnalytics;
  history?: MonthAnalytics[];
  projection?: BudgetProjection;
  actualEntries?: Record<string, ActualEntry[]>;
  updatePreferences?: SoftwareUpdatePreferences;
  updateStatus?: SoftwareUpdateStatus;
}

export function installHarness(options: HarnessOptions = {}) {
  let storedSettings = options.settings === undefined ? settings : options.settings;
  let storedRates = [...(options.rates ?? [baseRate])];
  const plans = [...(options.plans ?? [])];
  const monthly = { ...(options.monthly ?? {}) };
  const actualEntries = Object.fromEntries(
    Object.entries(options.actualEntries ?? {}).map(([itemId, entries]) => [itemId, [...entries]]),
  );
  const initialized = new Set<string>();
  let updatePreferences = options.updatePreferences ?? { auto_check_updates: false };
  let updateStatus: SoftwareUpdateStatus = options.updateStatus ?? {
    current_version: "1.1.3",
    phase: "IDLE",
    release: null,
    downloaded_bytes: 0,
    total_bytes: null,
    last_check: null,
    last_error: null,
    update_signing_ready: true,
  };
  const invoke: Invoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    if (
      options.rejectCommand?.command === command &&
      (options.rejectCommand.trigger === undefined ||
        (args?.trigger as "STARTUP" | "MANUAL" | undefined) === options.rejectCommand.trigger)
    ) {
      throw options.rejectCommand.error;
    }
    switch (command) {
      case "get_native_startup_status":
      case "retry_native_startup":
        return { ready: true, diagnostic: null, diagnostic_saved: false } as T;
      case "exit_after_startup_failure":
        return undefined as T;
      case "get_loan_month_summary":
        return { has_loans: false } as T;
      case "get_domain_contract":
        return contract as T;
      case "get_settings":
        return storedSettings as T;
      case "ensure_default_settings": {
        if (!storedSettings) {
          storedSettings = {
            base_currency: "CNY",
            auto_update_exchange_rates: false,
            created_at: "2026-08-01T00:00:00Z",
            updated_at: "2026-08-01T00:00:00Z",
          };
        }
        return storedSettings as T;
      }
      case "save_settings": {
        const input = args?.input as { baseCurrency: string; autoUpdateExchangeRates: boolean };
        storedSettings = {
          base_currency: input.baseCurrency,
          auto_update_exchange_rates: input.autoUpdateExchangeRates,
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z",
        };
        return storedSettings as T;
      }
      case "get_startup_status":
        return {
          current_month: "2026-08",
          initialization: {
            month: "2026-08",
            created_count: options.startupCreated ?? 0,
            skipped_existing_count: 1,
            excluded_count: 0,
            warnings: [],
          },
          error: null,
        } as T;
      case "check_automatic_entries":
        return {
          current_month: "2026-08",
          created_count: 0,
          conflict_count: 0,
          failed_count: 0,
          occurrences: [],
        } as T;
      case "list_automatic_entry_policies":
      case "list_automatic_occurrences":
      case "list_special_projects":
        return [] as T;
      case "save_automatic_entry_policy":
        return {
          plan_item_id: (args?.input as { planItemId: string }).planItemId,
          enabled: (args?.input as { enabled: boolean }).enabled,
          effective_month: "2026-09",
          first_date: "2026-09-01",
          period_months: 1,
          amount: "0.00",
          currency: "CNY",
        } as T;
      case "get_software_update_preferences":
        return updatePreferences as T;
      case "set_software_update_auto_check":
        updatePreferences = {
          auto_check_updates: (args?.input as { enabled: boolean }).enabled,
        };
        return updatePreferences as T;
      case "get_software_update_status":
        return updateStatus as T;
      case "check_software_update": {
        const trigger = args?.trigger as "STARTUP" | "MANUAL";
        updateStatus = {
          ...updateStatus,
          phase: "IDLE",
          last_check: {
            completed_at: "2026-09-07T02:00:00Z",
            trigger,
            outcome: "UP_TO_DATE",
          },
          last_error: null,
        };
        return updateStatus as T;
      }
      case "download_and_install_software_update":
        updateStatus = { ...updateStatus, phase: "READY_TO_RESTART" };
        return updateStatus as T;
      case "cancel_software_update":
        updateStatus = { ...updateStatus, phase: "AVAILABLE", downloaded_bytes: 0 };
        return updateStatus as T;
      case "restart_after_software_update":
        return undefined as T;
      case "list_exchange_rates":
        return storedRates as T;
      case "import_reference_rates": {
        const input = args?.input as { observations: { currency: string; euroRate: string; observedOn: string }[]; currencies: string[] };
        const baseCurrency = storedSettings?.base_currency ?? "CNY";
        const baseObservation = input.observations.find((observation) => observation.currency === baseCurrency);
        for (const currency of input.currencies) {
          const observation = input.observations.find((candidate) => candidate.currency === currency);
          if (!baseObservation || !observation) continue;
          const rate = (Number(baseObservation.euroRate) / Number(observation.euroRate)).toFixed(8);
          storedRates = storedRates.filter((candidate) => candidate.currency !== currency);
          storedRates.push({
            currency,
            base_currency: baseCurrency,
            rate,
            is_base_currency: false,
            source: "ECB_REFERENCE",
            observed_on: observation.observedOn,
            plan_reference_count: 0,
            updated_at: "2026-08-28T00:00:00Z",
          });
        }
        return storedRates as T;
      }
      case "list_existing_months":
        return Object.keys(monthly) as T;
      case "list_plan_items":
        return plans as T;
      case "get_month_analytics": {
        const requestedMonth = args?.month as string;
        return {
          ...((options.analytics?.month === requestedMonth ? options.analytics : undefined)
            ?? options.history?.find((month) => month.month === requestedMonth) ?? options.analytics ?? monthAnalytics()),
          month: requestedMonth,
        } as T;
      }
      case "get_history_summary":
      case "get_history_analytics":
        return { months: options.history ?? [options.analytics ?? monthAnalytics()] } as T;
      case "get_budget_projection":
        return (options.projection ?? projection) as T;
      case "preview_plan_item": {
        const request = args?.request as {
          planItem: { recognitionMode: string };
        };
        return {
          effective: true,
          recognized_in_target_month: request.planItem.recognitionMode === "AMORTIZED",
          monthly_equivalent: "100.00",
          recognized_amount:
            request.planItem.recognitionMode === "AMORTIZED" ? "100.00" : null,
          scheduled_date: request.planItem.recognitionMode === "PAYMENT" ? "2026-08-31" : null,
          base_currency: "CNY",
        } as T;
      }
      case "create_plan_item": {
        const input = args?.input as {
          name: string;
          category: string;
          recognitionMode: string;
        };
        const created = {
          ...examplePlan,
          id: "00000000-0000-0000-0000-000000000301",
          name: input.name,
          category: input.category,
          recognition_mode: input.recognitionMode,
        };
        plans.push(created);
        return created as T;
      }
      case "update_plan_item":
        return examplePlan as T;
      case "preview_month": {
        const input = args?.input as { month: string };
        const direction =
          input.month < "2026-08" ? "HISTORICAL" : input.month > "2026-08" ? "FUTURE" : "CURRENT";
        const missing = options.missingCurrency ? [options.missingCurrency] : [];
        return {
          month: input.month,
          direction,
          requires_confirmation: direction !== "CURRENT",
          existing_count: monthly[input.month]?.length ?? 0,
          candidate_count: missing.length ? 0 : 1,
          excluded_count: 0,
          missing_currencies: missing,
          warnings: direction === "HISTORICAL" ? ["BACKFILL_RATE_MAY_NOT_REPRESENT_HISTORY"] : [],
          items: [],
        } satisfies MonthPreview as T;
      }
      case "initialize_month": {
        const input = args?.input as { month: string };
        initialized.add(input.month);
        return {
          month: input.month,
          created_count: 1,
          skipped_existing_count: 0,
          excluded_count: 0,
          warnings: [],
        } satisfies InitializeMonthResult as T;
      }
      case "list_monthly_items": {
        const month = args?.month as string;
        return (monthly[month] ?? (initialized.has(month) ? [monthlyItem({ month })] : [])) as T;
      }
      case "list_actual_entries": {
        const monthlyItemId = args?.monthlyItemId as string;
        return (actualEntries[monthlyItemId] ?? []) as T;
      }
      case "create_manual_monthly_item": {
        const input = args?.input as { name: string; month: string; category: string; note?: string };
        const created = monthlyItem({
          id: "00000000-0000-0000-0000-000000000698",
          source_plan_item_id: null,
          item_name: input.name,
          month: input.month,
          category: input.category,
          flow_type: ["FIXED_INCOME", "VARIABLE_INCOME"].includes(input.category) ? "INCOME" : "EXPENSE",
          item_source: "ACTUAL_ONLY",
          item_origin: "MANUAL",
          planned_amount: "0.00",
          note: input.note ?? null,
        });
        monthly[input.month] = [...(monthly[input.month] ?? []), created];
        return created as T;
      }
      case "create_actual_entry":
      case "update_actual_entry": {
        const input = args?.input as { id?: string; monthlyItemId: string; occurredOn: string; effect: string; amount: string; currency: string; exchangeRate: string; exchangeRateSource: "BASE_CURRENCY" | "ECB_REFERENCE" | "MANUAL"; exchangeRateObservedOn: string; note?: string };
        const saved = { id: input.id ?? "00000000-0000-0000-0000-000000000599", monthly_item_id: input.monthlyItemId, occurred_on: input.occurredOn, effect: input.effect, amount: input.amount, source_amount: input.amount, source_currency: input.currency, exchange_rate: input.exchangeRate, exchange_rate_source: input.exchangeRateSource, exchange_rate_observed_on: input.exchangeRateObservedOn, origin: "USER", note: input.note ?? null, created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-01T00:00:00Z" } as ActualEntry;
        const entries = actualEntries[input.monthlyItemId] ?? [];
        actualEntries[input.monthlyItemId] = input.id
          ? entries.map((entry) => entry.id === input.id ? saved : entry)
          : [...entries, saved];
        return saved as T;
      }
      case "delete_actual_entry": {
        const id = args?.id as string;
        for (const [itemId, entries] of Object.entries(actualEntries)) {
          actualEntries[itemId] = entries.filter((entry) => entry.id !== id);
        }
        return undefined as T;
      }
      case "update_monthly_note":
        return monthlyItem() as T;
      case "delete_manual_monthly_item": {
        const id = (args?.input as { id: string }).id;
        for (const month of Object.keys(monthly)) {
          monthly[month] = monthly[month].filter((item) => item.id !== id);
        }
        delete actualEntries[id];
        return undefined as T;
      }
      case "delete_plan_item":
        return undefined as T;
      case "stop_plan_item":
        return examplePlan as T;
      default:
        throw new Error("Unhandled command in test: " + command);
    }
  };
  invokeMock.mockImplementation(invoke);
}
