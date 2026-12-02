import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { QueryErrorState, SectionErrorBoundary } from "./QueryState";

it("contains a rendering failure, preserves other content and retries without exposing details", async () => {
  const output = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let broken = true;
  function Contents() {
    if (broken) throw new Error("private financial data");
    return <p>区域已恢复</p>;
  }
  const user = userEvent.setup();
  render(<><nav>主导航</nav><SectionErrorBoundary resetKey="month"><Contents /></SectionErrorBoundary></>);
  expect(screen.getByRole("navigation")).toHaveTextContent("主导航");
  expect(screen.queryByText(/private financial/)).not.toBeInTheDocument();
  broken = false;
  await user.click(screen.getByRole("button", { name: "重试显示" }));
  expect(screen.getByText("区域已恢复")).toBeInTheDocument();
  output.mockRestore();
});

it("keeps raw query exceptions private and offers a scoped retry", async () => {
  const retry = vi.fn();
  render(<QueryErrorState error={new Error("/Users/private/ledger.sqlite3")} onRetry={retry} />);
  expect(screen.queryByText(/ledger.sqlite3/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(retry).toHaveBeenCalledOnce();
});
