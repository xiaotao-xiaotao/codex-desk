/**
 * 额度重置时间统一使用 Unix 秒。
 * 在此统一归一化，避免各个视图自行判断时间单位和语言区域。
 */
export function isSubscriptionExpiring(timestamp, renewing, days, now = Date.now()) {
  const remaining = timestamp * 1_000 - now;
  return !renewing && Number.isFinite(remaining) && remaining > 0 && remaining <= days * 24 * 60 * 60 * 1_000;
}

export function expiryProgress(timestamp, now = Date.now()) {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(now)) return null;
  const end = new Date(timestamp * 1_000);
  if (Number.isNaN(end.getTime())) return null;
  const start = new Date(end);
  const day = start.getDate();
  const previousMonthLastDay = new Date(start.getFullYear(), start.getMonth(), 0).getDate();
  // ?????????????????????????????
  start.setDate(1);
  start.setMonth(start.getMonth() - 1);
  start.setDate(Math.min(day, previousMonthLastDay));
  return Math.max(0, Math.min(100, (now - start.getTime()) / (end.getTime() - start.getTime()) * 100));
}

export function compactAvatarCountdown(value) {
  return value
    .replace(/^in\s+(\d+)\s+(minutes?|hours?|days?)$/iu, (_, count, unit) => `${count}${unit[0].toLowerCase()}`)
    .replace(/(\d+)\s*小时后/u, "$1时后")
    .replace(/(\d+)\s*分钟后/u, "$1分后")
    .replace(/(\d+)\s*小時後/u, "$1時後")
    .replace(/(\d+)\s*分鐘後/u, "$1分後")
    .replace(/(\d+)\s*時間後/u, "$1h後")
    .replace(/(\d+)\s*시간\s*후/u, "$1h후")
    .replace(/^Renewal due$/iu, "Due")
    .replace(/^续费时间已到$/u, "续费到")
    .replace(/^續費時間已到$/u, "續費到")
    .replace(/^更新予定時刻を経過$/u, "更新済")
    .replace(/^갱신 예정 시간 지남$/u, "갱신됨");
}

export function createDateFormatters({ getLocale, t }) {
  const format = (date) => new Intl.DateTimeFormat(getLocale(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);

  const formatResetTime = (timestamp) => {
    if (!timestamp) return t("resetUnknown");
    const date = new Date(Number(timestamp) * 1_000);
    return Number.isNaN(date.getTime()) ? t("resetUnknown") : t("resetTime", { value: format(date) });
  };

  const formatResetAt = (timestamp) => {
    if (!timestamp) return t("resetUnknown");
    const date = new Date(Number(timestamp) * 1_000);
    return Number.isNaN(date.getTime()) ? t("resetUnknown") : format(date);
  };

  const formatRelativeCountdown = (timestamp) => {
    if (!timestamp) return t("resetUnknown");
    const resetsAt = Number(timestamp) * 1_000;
    if (!Number.isFinite(resetsAt)) return t("resetUnknown");

    const minutes = Math.max(1, Math.ceil((resetsAt - Date.now()) / 60_000));
    const relative = new Intl.RelativeTimeFormat(getLocale(), { numeric: "always" });
    return minutes < 60
      ? relative.format(minutes, "minute")
      : minutes < 1_440
        ? relative.format(Math.ceil(minutes / 60), "hour")
        : relative.format(Math.ceil(minutes / 1_440), "day");
  };

  const formatResetCountdown = (timestamp) => !timestamp || !Number.isFinite(Number(timestamp) * 1_000)
    ? t("resetUnknown")
    : t("resetCountdown", { value: formatRelativeCountdown(timestamp) });

  /**
   * 原生层只返回窗口持续分钟数，具体文案由前端根据当前语言生成。
   * 这避免服务数据夹带某一种界面语言，切换语言后可立即重新渲染。
   */
  const formatQuotaWindow = (durationMinutes, { compact = false } = {}) => {
    const minutes = Number(durationMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) return t("quotaWindow");
    if (minutes % 1_440 === 0) return t(compact ? "compactQuotaWindowDays" : "quotaWindowDays", { count: minutes / 1_440 });
    if (minutes % 60 === 0) return t(compact ? "compactQuotaWindowHours" : "quotaWindowHours", { count: minutes / 60 });
    return t("quotaWindowMinutes", { count: minutes });
  };

  return { formatQuotaWindow, formatResetAt, formatRelativeCountdown, formatResetCountdown, formatResetTime };
}
