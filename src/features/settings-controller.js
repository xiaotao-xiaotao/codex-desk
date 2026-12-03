import { readPreference, writePreference } from "../utils/browser-storage.js";

const SETTINGS_STORAGE_KEY = "codex-desk-settings";
const DEFAULT_REFRESH_INTERVAL_SECONDS = 180;
const REFRESH_INTERVAL_OPTIONS = new Set([180, 300, 600, 1_200]);
export const DEFAULT_QUOTA_ALERT_THRESHOLDS = Object.freeze([80, 90, 100]);

export function normalizeQuotaAlertThresholds(value) {
  if (!Array.isArray(value) || value.length !== DEFAULT_QUOTA_ALERT_THRESHOLDS.length) {
    return [...DEFAULT_QUOTA_ALERT_THRESHOLDS];
  }

  const thresholds = value.map(Number);
  const isValid = thresholds.every((threshold) => Number.isInteger(threshold) && threshold >= 1 && threshold <= 100)
    && thresholds.every((threshold, index) => index === 0 || thresholds[index - 1] < threshold);
  return isValid ? thresholds : [...DEFAULT_QUOTA_ALERT_THRESHOLDS];
}

function normalizeSettings(value) {
  const refreshIntervalSeconds = Number(value?.refreshIntervalSeconds);
  return {
    emailVisibility: ["show", "mask", "hide"].includes(value?.emailVisibility)
      ? value.emailVisibility : value?.hideEmails === true ? "mask" : "show",
    // 未配置有效代理模式时默认使用系统代理。
    proxyMode: ["off", "system", "custom"].includes(value?.proxyMode) ? value.proxyMode : "system",
    proxyUrl: typeof value?.proxyUrl === "string" ? value.proxyUrl.trim() : "",
    refreshIntervalSeconds: REFRESH_INTERVAL_OPTIONS.has(refreshIntervalSeconds)
      ? refreshIntervalSeconds
      : DEFAULT_REFRESH_INTERVAL_SECONDS,
    quotaAlertThresholds: normalizeQuotaAlertThresholds(value?.quotaAlertThresholds),
    creditExpiryDays: Number.isInteger(value?.creditExpiryDays) && value.creditExpiryDays >= 1 && value.creditExpiryDays <= 7
      ? value.creditExpiryDays : 3,
    resetPageUrl: typeof value?.resetPageUrl === "string" ? value.resetPageUrl.trim() : "https://chatgpt.com/settings/usage",
    resetNewsUrl: typeof value?.resetNewsUrl === "string" ? value.resetNewsUrl.trim() : "https://aihot.news/resets",
  };
}

function cloneSettings(settings) {
  return {
    ...settings,
    quotaAlertThresholds: [...settings.quotaAlertThresholds],
  };
}

/** 本地偏好与应用 HTTP 网络配置同步。 */
export function createSettingsController({ invoke, onSettingsChanged }) {
  let settings;
  try { settings = normalizeSettings(JSON.parse(readPreference(SETTINGS_STORAGE_KEY, "{}"))); }
  catch { settings = normalizeSettings({}); }

  async function initialize() {
    return invoke("configure_network", { proxyMode: settings.proxyMode, proxyUrl: settings.proxyUrl });
  }

  async function save(nextSettings) {
    const normalized = normalizeSettings({ ...settings, ...nextSettings });
    await invoke("configure_network", {
      proxyMode: normalized.proxyMode,
      proxyUrl: normalized.proxyUrl,
    });
    try { await writePreference(SETTINGS_STORAGE_KEY, JSON.stringify(normalized)); }
    catch (error) {
      await invoke("configure_network", { proxyMode: settings.proxyMode, proxyUrl: settings.proxyUrl });
      throw error;
    }
    settings = normalized;
    onSettingsChanged?.(cloneSettings(settings));
  }

  return {
    initialize,
    save,
    getSettings: () => cloneSettings(settings),
    getRefreshIntervalMs: () => settings.refreshIntervalSeconds * 1_000,
  };
}
