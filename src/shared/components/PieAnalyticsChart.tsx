import { PieChart } from "echarts/charts";
import { use as registerEChartsModules } from "echarts/core";
import type { ComponentProps } from "react";

import { AnalyticsChart } from "./AnalyticsChart";

registerEChartsModules([PieChart]);

export function PieAnalyticsChart(props: ComponentProps<typeof AnalyticsChart>) {
  return <AnalyticsChart {...props} />;
}
