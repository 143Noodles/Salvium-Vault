import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Capacitor } from "@capacitor/core";
import * as contentUpdate from "../utils/contentUpdate";
import SettingsPage from "../components/SettingsPage";

const mockUseWallet = vi.fn();

vi.mock("../services/WalletContext", () => ({ useWallet: () => mockUseWallet() }));

vi.mock("../services/WalletService", () => ({
  walletService: {
    getNetwork: () => "mainnet",
    getStateSnapshot: () => ({}),
    getStakeLifecycle: () => ({}),
    checkWalletHealth: () => ({}),
    debugBalanceContributors: () => [],
    debugLockedCoinProvenance: () => ({}),
  },
}));

vi.mock("../services/BiometricService", () => ({
  BiometricService: {
    isAvailable: () => Promise.resolve(false),
    isEnabled: () => false,
    enable: vi.fn(),
    disable: vi.fn(),
  },
}));

vi.mock("../services/BackupService", () => ({ downloadBackup: vi.fn() }));
vi.mock("../services/CryptoService", () => ({ decrypt: vi.fn() }));

vi.mock("../components/NodeSelector", () => ({ __esModule: true, default: () => <div data-testid="node-selector" /> }));
vi.mock("../components/CurrencySelector", () => ({ __esModule: true, default: () => <div data-testid="currency-selector" /> }));
vi.mock("../components/LanguageSelector", () => ({ __esModule: true, default: () => <div data-testid="language-selector" /> }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === "string" ? fallback : key),
    i18n: { language: "en" },
  }),
}));

describe("SettingsPage Connection & Sync controls", () => {
  beforeEach(() => {
    localStorage.clear();
    mockUseWallet.mockReset().mockReturnValue({
      subaddresses: [],
      address: "SC1test",
      syncStatus: { networkHeight: 100, walletHeight: 100 },
      stats: {},
      unlockWallet: vi.fn(),
      rescanWallet: vi.fn(),
      prepareManualFullRescan: vi.fn(),
      changePassword: vi.fn(),
    });
  });

  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

  const renderPage = () =>
    render(<SettingsPage autoLockEnabled={true} autoLockMinutes={15} onAutoLockChange={vi.fn()} telemetryEnabled={true} onTelemetryChange={vi.fn()} />);

  // Scan-index mode is a first-run-wizard-only choice now, not a Settings control.
  it("renders the node selector and no scan-index mode control", () => {
    renderPage();
    expect(screen.getByTestId("node-selector")).toBeTruthy();
    expect(screen.queryByText("settings.connection.scanMode.title")).toBeNull();
    expect(screen.queryByText("Wallet updates")).toBeNull();
  });

  it("does not offer a broken update check on Android shells without the plugin", () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    const getStatus = vi.spyOn(contentUpdate, "getContentUpdateStatus");
    renderPage();
    expect(screen.getByText(/Update the Android app/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check for updates" })).toHaveProperty("disabled", true);
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("reports a failed native update check and leaves the control available for retry", async () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.spyOn(Capacitor, "isPluginAvailable").mockImplementation(name => name === "ContentUpdate");
    vi.spyOn(contentUpdate, "getContentUpdateStatus").mockResolvedValue({
      enabled: true, shellVersion: "1.1.3", contentVersion: "0.2.46",
    });
    vi.spyOn(contentUpdate, "checkForContentUpdates").mockRejectedValue(new Error("bridge unavailable"));
    renderPage();
    await screen.findByText(/App 1.1.3/);
    const button = screen.getByRole("button", { name: "Check for updates" });
    fireEvent.click(button);
    expect(await screen.findByText(/Could not check for wallet updates/)).toBeTruthy();
    expect(button).toHaveProperty("disabled", false);
  });
});
