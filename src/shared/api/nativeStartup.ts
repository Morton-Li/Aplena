import { invoke } from "@tauri-apps/api/core";

export interface SafeDiagnostic {
  id: string;
  occurred_at: string;
  stage: string;
  error_code: string;
  app_version: string;
  platform: string;
  architecture: string;
  supported_schema: number;
}

export interface NativeStartupStatus {
  ready: boolean;
  diagnostic: SafeDiagnostic | null;
  diagnostic_saved: boolean;
  data_location?: string | null;
  required_version?: string | null;
}

export const nativeStartupQueryKey = ["native-startup"] as const;
export const getNativeStartupStatus = () => invoke<NativeStartupStatus>("get_native_startup_status");
export const retryNativeStartup = () => invoke<NativeStartupStatus>("retry_native_startup");
export const openRequiredRelease = () => invoke<void>("open_required_release");
export const exitAfterStartupFailure = () => invoke<void>("exit_after_startup_failure");
