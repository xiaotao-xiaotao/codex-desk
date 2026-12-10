import { readPreference, writePreference } from "../utils/browser-storage.js";

const SETTINGS_STORAGE_KEY = "codex-desk-settings";
const DEFAULT_REFRESH_INTERVAL_SECONDS = 180;
const REFRESH_INTERVAL_OPTIONS = new Set([180, 300, 600, 1_200]);
const RETRY_MAX_INTERVAL_OPTIONS = new Set([300, 600, 1_200, 1_800, 3_600]);
export const DEFAULT_QUOTA_ALERT_THRESHOLDS = Object.freeze([80, 90, 100]);
export const DEFAULT_RETRY_MULTIPLIERS = Object.freeze([1, 1.5, 2, 3, 5]);

export function validRetryMultipliers(value) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 10
    && value.every((number, index) => typeof number === "number" && Number.isFinite(number) && number >= 1 && number <= 100
      && (index === 0 || value[index - 1] <= number));
}

export function normalizeQuotaAlertThresholds(value) {
  if (!Array.isArray(value) || value.length !== DEFAULT_QUOTA_ALERT_THRESHOLDS.length) {
    return [...DEFAULT_QUOTA_ALERT_THRESHOLDS];
  }

  const thresholds = value.map(Number);
  const isValid = thresholds.every((threshold) => Number.isInteger(threshold) && threshold >= 1 && threshold <= 100)
    && thresholds.every((threshold, index) => index === 0 || thresholds[index - 1] < threshold);
  return isValid ? thresholds : [...DEFAULT_QUOTA_ALERT_THRESHOLDS];
}

export function normalizeSettings(value) {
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
    retryMaxIntervalSeconds: RETRY_MAX_INTERVAL_OPTIONS.has(value?.retryMaxIntervalSeconds) ? value.retryMaxIntervalSeconds : 300,
    retryMultipliers: validRetryMultipliers(value?.retryMultipliers) ? [...value.retryMultipliers] : [...DEFAULT_RETRY_MULTIPLIERS],
    windowWidth: Number.isInteger(value?.windowWidth) && value.windowWidth >= 640 && value.windowWidth <= 10_000 ? value.windowWidth : 1020,
    windowHeight: Number.isInteger(value?.windowHeight) && value.windowHeight >= 480 && value.windowHeight <= 10_000 ? value.windowHeight : 820,
    quotaAlertThresholds: normalizeQuotaAlertThresholds(value?.quotaAlertThresholds),
    quotaAlertColors: [0, 1, 2].map((index) => /^#[0-9a-f]{6}$/i.test(value?.quotaAlertColors?.[index] ?? "") ? value.quotaAlertColors[index].toLowerCase() : null),
    quotaAlertButtonColor: /^#[0-9a-f]{6}$/i.test(value?.quotaAlertButtonColor ?? "") ? value.quotaAlertButtonColor.toLowerCase() : null,
    creditExpiryColor: /^#[0-9a-f]{6}$/i.test(value?.creditExpiryColor ?? "") ? value.creditExpiryColor.toLowerCase() : null,
    subscriptionExpiryColor: /^#[0-9a-f]{6}$/i.test(value?.subscriptionExpiryColor ?? "") ? value.subscriptionExpiryColor.toLowerCase() : null,
    expiryWatermarkSize: Number.isInteger(value?.expiryWatermarkSize) && value.expiryWatermarkSize >= 0 && value.expiryWatermarkSize <= 35 ? value.expiryWatermarkSize : 22,
    expiryWatermarkOffset: Number.isInteger(value?.expiryWatermarkOffset) && value.expiryWatermarkOffset >= -100 && value.expiryWatermarkOffset <= 0 ? value.expiryWatermarkOffset : 0,
    expiryLineWidth: Number.isInteger(value?.expiryLineWidth) && value.expiryLineWidth >= 0 && value.expiryLineWidth <= 10 ? value.expiryLineWidth : 1,
    expiryLineUsedColor: /^#[0-9a-f]{6}$/i.test(value?.expiryLineUsedColor ?? "") ? value.expiryLineUsedColor.toLowerCase() : "#ffd2d2",
    expiryLineRemainingColor: /^#[0-9a-f]{6}$/i.test(value?.expiryLineRemainingColor ?? "") ? value.expiryLineRemainingColor.toLowerCase() : "#8cba9d",
    creditExpiryDays: Number.isInteger(value?.creditExpiryDays) && value.creditExpiryDays >= 1 && value.creditExpiryDays <= 15
      ? value.creditExpiryDays : 3,
    subscriptionExpiryDays: Number.isInteger(value?.subscriptionExpiryDays) && value.subscriptionExpiryDays >= 1 && value.subscriptionExpiryDays <= 15
      ? value.subscriptionExpiryDays : 3,
    resetPageUrl: typeof value?.resetPageUrl === "string" ? value.resetPageUrl.trim() : "https://chatgpt.com/settings/usage",
    resetNewsUrl: typeof value?.resetNewsUrl === "string" ? value.resetNewsUrl.trim() : "https://aihot.news/resets",
    browserPath: typeof value?.browserPath === "string" ? value.browserPath.trim() : "",
    browserAuthUrl: typeof value?.browserAuthUrl === "string" ? value.browserAuthUrl.trim() : "https://auth.openai.com/oauth/authorize",
    deviceAuthUrl: typeof value?.deviceAuthUrl === "string" ? value.deviceAuthUrl.trim() : "https://auth.openai.com/codex/device",
  };
}

function cloneSettings(settings) {
  return {
    ...settings,
    retryMultipliers: [...settings.retryMultipliers],
    quotaAlertThresholds: [...settings.quotaAlertThresholds],
    quotaAlertColors: [...settings.quotaAlertColors],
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
