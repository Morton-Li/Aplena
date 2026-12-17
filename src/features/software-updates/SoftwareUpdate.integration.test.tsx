import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { installHarness, invokeMock, listenMock } from "../../test/appHarness";
import { App } from "../../App";
import type { SoftwareUpdateStatus } from "../../shared/api/softwareUpdates";

describe("software update integration", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    invokeMock.mockReset();
    listenMock.mockReset();
    listenMock.mockResolvedValue(() => undefined);
    window.location.hash = "";
  });

  it("persists the independent automatic software-update preference", async () => {
    installHarness();
    const user = userEvent.setup();
    window.location.hash = "#/settings";
    render(<App />);

    const toggle = await screen.findByRole("switch", { name: "启动后自动检查软件更新" });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);

    await waitFor(() => expect(toggle).toBeChecked());
    expect(invokeMock).toHaveBeenCalledWith("set_software_update_auto_check", {
      input: { enabled: true },
    });
    expect(invokeMock).not.toHaveBeenCalledWith("save_settings", expect.anything());
  });

  it("retries update-service initialization locally without interrupting financial pages", async () => {
    installHarness();
    const original = invokeMock.getMockImplementation()!;
    let first = true;
    invokeMock.mockImplementation((command: string, args?: Record<string, unknown>) => {
      if (command === "get_software_update_preferences" && first) {
        first = false;
        return Promise.reject(new Error("sensitive local storage detail"));
      }
      return original(command, args);
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "2026 年 8 月" });
    await user.click(screen.getByRole("link", { name: "设置" }));
    const retry = await screen.findByRole("button", { name: "重试读取更新设置" });
    expect(screen.queryByRole("button", { name: "立即检查更新" })).not.toBeInTheDocument();
    await user.click(retry);
    await waitFor(() => expect(screen.getByRole("switch", { name: "启动后自动检查软件更新" })).toBeEnabled());
    expect(screen.queryByText(/sensitive local storage/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试读取更新设置" })).not.toBeInTheDocument();
  });

  it("reports an up-to-date result only for a manual software update check", async () => {
    installHarness();
    const user = userEvent.setup();
    window.location.hash = "#/settings";
    render(<App />);

    const card = await screen.findByRole("region", { name: "软件更新" });
    expect(await within(card).findByText("当前版本 1.1.3")).toBeInTheDocument();
    expect(within(card).getByRole("status")).toHaveTextContent("尚未检查");
    await user.click(within(card).getByRole("button", { name: "立即检查更新" }));

    expect(within(card).getByRole("status")).toHaveTextContent("当前没有可安装的更新。");
    expect(within(card).getByText(/上次检查/)).toHaveAttribute("datetime", "2026-09-07T02:00:00Z");
    expect(invokeMock).toHaveBeenCalledWith("check_software_update", { trigger: "MANUAL" });
    expect(invokeMock).not.toHaveBeenCalledWith("check_software_update", { trigger: "STARTUP" });
  });

  it("checks once and releases every event listener under React StrictMode", async () => {
    installHarness({ updatePreferences: { auto_check_updates: true } });
    const stopListeners: ReturnType<typeof vi.fn>[] = [];
    listenMock.mockImplementation(async () => {
      const stop = vi.fn();
      stopListeners.push(stop);
      return stop;
    });
    const view = render(<StrictMode><App /></StrictMode>);

    expect(await screen.findByRole("heading", { name: "2026 年 8 月" })).toBeInTheDocument();
    await waitFor(() => {
      expect(invokeMock.mock.calls.filter(([command]) => command === "check_software_update"))
        .toEqual([["check_software_update", { trigger: "STARTUP" }]]);
      expect(stopListeners.length).toBeGreaterThanOrEqual(2);
      expect(stopListeners[0]).toHaveBeenCalledTimes(1);
    });

    view.unmount();
    expect(stopListeners.every((stop) => stop.mock.calls.length === 1)).toBe(true);
  });

  it("keeps startup check failures quiet but reports the same manual failure", async () => {
    installHarness({
      updatePreferences: { auto_check_updates: true },
      rejectCommand: {
        command: "check_software_update",
        error: {
          error_code: "UPDATE_CHECK_TIMEOUT",
          message_key: "error.update_check_timeout",
        },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole("heading", { name: "2026 年 8 月" })).toBeInTheDocument();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("check_software_update", { trigger: "STARTUP" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "设置" }));
    await user.click(await screen.findByRole("button", { name: "立即检查更新" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("检查软件更新超时");
  });

  it("renders transfer events, permits cancellation only while downloading, and cleans up", async () => {
    installHarness();
    let updateListener: ((event: { payload: SoftwareUpdateStatus }) => void) | undefined;
    const stopListening = vi.fn();
    listenMock.mockImplementation(async (_event: string, listener: typeof updateListener) => {
      updateListener = listener;
      return stopListening;
    });
    const user = userEvent.setup();
    window.location.hash = "#/settings";
    const view = render(<App />);
    await screen.findByRole("heading", { name: "软件更新" });

    const transferring: SoftwareUpdateStatus = {
      current_version: "1.1.3",
      phase: "DOWNLOADING",
      release: {
        version: "1.2.0",
        notes: "Updater transfer fixture.",
        published_at: "2026-09-07T00:00:00Z",
        download_size_bytes: 100,
      },
      downloaded_bytes: 25,
      total_bytes: 100,
      last_check: null,
      last_error: null,
      update_signing_ready: true,
    };
    const status = within(screen.getByRole("region", { name: "软件更新" }));
    act(() => { updateListener?.({ payload: { ...transferring, phase: "CHECKING", release: null } }); });
    expect(status.getByRole("status")).toHaveTextContent("正在检查更新");
    expect(status.getByRole("button", { name: "立即检查更新" })).toBeDisabled();

    act(() => { updateListener?.({ payload: {
      ...transferring,
      total_bytes: null,
      release: { ...transferring.release!, download_size_bytes: null },
    } }); });
    expect(status.getByRole("progressbar")).not.toHaveAttribute("value");
    expect(status.getByText("25 B")).toBeInTheDocument();

    act(() => { updateListener?.({ payload: transferring }); });
    expect(await screen.findByText("25% · 25 B / 100 B")).toBeInTheDocument();
    expect(status.getByRole("progressbar", { name: "软件下载进度" })).toHaveAttribute("value", "25");
    await user.click(screen.getByRole("button", { name: "取消下载" }));
    expect(invokeMock).toHaveBeenCalledWith("cancel_software_update");

    act(() => { updateListener?.({ payload: { ...transferring, phase: "VERIFYING", downloaded_bytes: 100 } }); });
    expect(await screen.findByText("正在验证更新签名")).toBeInTheDocument();
    expect(status.getByRole("progressbar")).not.toHaveAttribute("value");
    expect(screen.queryByRole("button", { name: "取消下载" })).not.toBeInTheDocument();

    act(() => { updateListener?.({ payload: { ...transferring, phase: "INSTALLING", downloaded_bytes: 0 } }); });
    expect(status.getByRole("status")).toHaveTextContent("正在安装更新");
    expect(status.getByRole("progressbar")).not.toHaveAttribute("value");
    expect(status.queryByText(/0% ·/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "取消下载" })).not.toBeInTheDocument();

    view.unmount();
    expect(stopListening).toHaveBeenCalledTimes(1);
  });

  it("blocks installation when the build has no updater signing key", async () => {
    installHarness({
      updateStatus: {
        current_version: "1.1.3",
        phase: "AVAILABLE",
        release: {
          version: "1.2.0",
          notes: null,
          published_at: null,
          download_size_bytes: null,
        },
        downloaded_bytes: 0,
        total_bytes: null,
        last_check: null,
        last_error: null,
        update_signing_ready: false,
      },
    });
    window.location.hash = "#/settings";
    render(<App />);

    expect(await screen.findByRole("button", { name: "下载并安装" })).toBeDisabled();
    expect(screen.getByText(/当前版本无法验证更新签名/)).toBeInTheDocument();
  });

  it("focuses the notified update section and reports a failed restart inside the dialog", async () => {
    installHarness({
      rejectCommand: { command: "restart_after_software_update", error: { error_code: "UPDATE_INSTALL_INTERRUPTED", message_key: "error.update" } },
      updateStatus: {
        current_version: "1.2.5", phase: "AVAILABLE", update_signing_ready: true,
        release: { version: "1.2.6", notes: null, published_at: null, download_size_bytes: null },
        downloaded_bytes: 0, total_bytes: null, last_check: null, last_error: null,
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("link", { name: "查看更新" }));
    const heading = await screen.findByRole("heading", { name: "软件更新" });
    await waitFor(() => expect(heading.closest("section")).toHaveFocus());
    expect(screen.queryByRole("link", { name: "查看更新" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "下载并安装" }));
    await user.click(screen.getByRole("button", { name: "确认下载并安装" }));
    const dialog = within(await screen.findByRole("dialog", { name: "更新已安装" }));
    await user.click(dialog.getByRole("button", { name: "立即重启" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("未能重启");
    expect(dialog.getByRole("button", { name: "立即重启" })).toBeEnabled();
  });

  it("asks before installing and focuses the safe restart-later action", async () => {
    installHarness({
      updateStatus: {
        current_version: "1.3.1",
        phase: "AVAILABLE",
        release: {
          version: "1.3.10",
          next_series: "1.4",
          notes: "Improves update safety.",
          published_at: "2026-09-07T00:00:00Z",
          download_size_bytes: 8_388_608,
        },
        downloaded_bytes: 0,
        total_bytes: null,
        last_check: {
          completed_at: "2026-09-07T00:00:00Z",
          trigger: "STARTUP",
          outcome: "UPDATE_AVAILABLE",
        },
        last_error: null,
        update_signing_ready: true,
      },
    });
    const user = userEvent.setup();
    window.location.hash = "#/settings";
    render(<App />);

    const card = within(await screen.findByRole("region", { name: "软件更新" }));
    expect(await card.findByRole("heading", { name: "Aplena 1.3.10" })).toBeInTheDocument();
    expect(card.getByText("请先安装 1.3.10 并重启，再检查 1.4 系列的更新。")).toBeInTheDocument();
    expect(card.getByRole("status")).toHaveTextContent("有新版本可用");
    expect(screen.queryByRole("link", { name: "查看更新" })).not.toBeInTheDocument();
    expect(card.getByText("8.0 MB")).toBeInTheDocument();
    expect(card.getByRole("region", { name: "更新说明" })).toHaveTextContent("Improves update safety.");
    await user.click(screen.getByRole("button", { name: "下载并安装" }));
    expect(screen.getByText(/开始前请先保存正在编辑的内容/)).toBeInTheDocument();
    expect(card.getByRole("button", { name: "取消" })).toHaveFocus();
    expect(invokeMock).not.toHaveBeenCalledWith("download_and_install_software_update");

    await user.click(screen.getByRole("button", { name: "确认下载并安装" }));
    const dialog = await screen.findByRole("dialog", { name: "更新已安装" });
    const later = within(dialog).getByRole("button", { name: "稍后" });
    await waitFor(() => expect(later).toHaveFocus());
    await user.click(later);
    expect(screen.queryByRole("dialog", { name: "更新已安装" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "完成重启" })).not.toBeInTheDocument();
    expect(card.getByRole("status")).toHaveTextContent("已安装，重启后生效");
    expect(card.getByRole("button", { name: "立即检查更新" })).toBeDisabled();
    await user.click(screen.getByRole("link", { name: "总览" }));
    expect(await screen.findByRole("link", { name: "完成重启" })).toHaveAttribute("href", "#/settings#software-update");
  });
});
