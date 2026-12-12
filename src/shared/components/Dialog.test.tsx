import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";

import { Dialog } from "./Dialog";

function Workspace() {
  const [shown, show] = useState(false);
  const [nested, confirm] = useState(false);
  const [saving, save] = useState(false);
  return <>
    <button type="button" onClick={() => show(true)}>打开</button>
    {shown && <Dialog title="编辑" onClose={() => show(false)}>
      <button type="button" data-dialog-initial-focus onClick={() => confirm(true)}>核对</button>
      {nested && <Dialog title="核对信息" onClose={() => confirm(false)}>
        <button type="button" data-dialog-initial-focus disabled={saving} onClick={() => save(true)}>保存</button>
      </Dialog>}
    </Dialog>}
  </>;
}

it("keeps focus inside the top layer when saving disables the active control and restores each trigger", async () => {
  const user = userEvent.setup();
  const { container } = render(<Workspace />);
  const trigger = screen.getByRole("button", { name: "打开" });
  await user.click(trigger);
  expect(container).toHaveAttribute("inert");
  const review = screen.getByRole("button", { name: "核对" });
  await user.click(review);
  const top = screen.getByRole("dialog", { name: "核对信息" });
  expect(review.closest("[inert]")).toBeTruthy();
  await user.click(within(top).getByRole("button", { name: "保存" }));
  await user.tab();
  expect(within(top).getByRole("button", { name: "关闭" })).toHaveFocus();
  await user.tab({ shift: true });
  expect(top.contains(document.activeElement)).toBe(true);
  await user.keyboard("{Escape}");
  expect(review).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(container).not.toHaveAttribute("inert");
  expect(trigger).toHaveFocus();
});
