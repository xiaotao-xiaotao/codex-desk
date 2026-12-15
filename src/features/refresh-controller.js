/**
 * 集中管理账户额度的刷新、失败重试与账户切换状态。
 *
 * 入口文件只负责将页面事件接到控制器，避免刷新计时、失败退避和异步请求版本
 * 分散在窗口、账户等不同职责中，导致后续修改时遗漏边界状态。
 */
import { DEFAULT_RETRY_MULTIPLIERS } from "./settings-controller.js";

export function createRefreshController({
  invoke,
  quotaView,
  accountQuotaView,
  quotaAlerts,
  refreshAccount,
  setStatus,
  onRefreshingChange,
  onAvailabilityChange,
  statusElement,
  t,
  getAutoRefreshIntervalMs,
  getRetryMaxIntervalMs = () => 300_000,
  getRetryMultipliers = () => DEFAULT_RETRY_MULTIPLIERS,
  onAutoRefreshScheduleChange,
  onRetryStatusChange,
  onSnapshotsChange = () => {},
}) {
  let latestQuota = null;
  let latestQuotaSyncedAt = null;
  let refreshing = false;
  let accountsChangedDuringRefresh = false;
  let nextAutoRefreshAt = Date.now() + getAutoRefreshIntervalMs();
  let consecutiveRefreshFailures = 0;
  let latestRefreshError = "";
  let accountChangePaused = false;
  let accountVersion = 0;

  function scheduleNextAutoRefresh(delayMs) {
    nextAutoRefreshAt = Date.now() + delayMs;
    onAutoRefreshScheduleChange?.();
  }

  function retryDelayMs() {
    const baseDelay = Math.max(1_000, Number(getAutoRefreshIntervalMs()) || 60_000);
    const multipliers = getRetryMultipliers();
    const retryIndex = Math.min(Math.max(0, consecutiveRefreshFailures - 1), multipliers.length - 1);
    const maximumDelay = Math.max(baseDelay, Number(getRetryMaxIntervalMs()) || 300_000);
    return Math.min(baseDelay * multipliers[retryIndex], maximumDelay);
  }

  function renderSyncedStatus() {
    if (refreshing) return;
    if (nextAutoRefreshAt === null) {
      onRetryStatusChange?.(null);
      statusElement.removeAttribute("title");
      return;
    }
    const seconds = Math.max(0, Math.ceil((nextAutoRefreshAt - Date.now()) / 1_000));
    const countdown = document.createElement("span");
    countdown.className = "status-refresh-countdown";
    countdown.textContent = String(seconds);
    if (consecutiveRefreshFailures > 0) {
      statusElement.title = latestRefreshError;
      onRetryStatusChange?.({
        error: latestRefreshError,
        seconds,
        count: consecutiveRefreshFailures,
      });
      statusElement.replaceChildren(
        document.createTextNode(t("autoRefreshRetryPrefix")),
        countdown,
        document.createTextNode(t("autoRefreshRetrySuffix", { count: consecutiveRefreshFailures })),
      );
      statusElement.dataset.kind = "warning";
      return;
    }

    onRetryStatusChange?.(null);
    statusElement.removeAttribute("title");

    if (!latestQuota) return;

    const plan = latestQuota.planType ? t("planPrefix", { plan: latestQuota.planType[0].toUpperCase() + latestQuota.planType.slice(1) }) : "";
    statusElement.replaceChildren(
      document.createTextNode(t("syncedStatusPrefix", { plan })),
      document.createTextNode(t("autoRefreshCountdownPrefix")),
      countdown,
      document.createTextNode(`${t("autoRefreshCountdownSuffix")}${t("syncedStatusSuffix")}`),
    );
    statusElement.dataset.kind = "normal";
  }

  async function refreshQuota({ manual = false, showLoadingStatus = true } = {}) {
    if (refreshing || accountChangePaused) return;
    // 手动请求跳过旧退避历史；失败后从第一档重试，自动刷新继续累积失败次数。
    if (manual) {
      consecutiveRefreshFailures = 0;
      latestRefreshError = "";
    }
    const version = accountVersion;
    refreshing = true;
    onRefreshingChange(true);
    // 首次进入首页已有内容区加载提示；后续刷新在底部显示查询状态。
    setStatus(showLoadingStatus ? t("readingLocalData") : "");
    accountQuotaView.setLoading();
    let hasAvailableQuotas = false;
    try {
      // 一轮查询的快照同时供顶部、列表、悬浮球、同步状态和提醒使用。
      const [snapshots, accountResult] = await Promise.all([
        invoke("read_account_quotas"),
        Promise.resolve().then(refreshAccount).then(() => true, () => false),
      ]);
      if (version !== accountVersion || accountsChangedDuringRefresh) return;
      // 空账户列表应保留登录引导，有成功结果时应保留可用账户的额度。
      hasAvailableQuotas = snapshots.length === 0 || snapshots.some((snapshot) => snapshot.success);
      accountQuotaView.setSnapshots(snapshots);
      onSnapshotsChange(snapshots);
      if (snapshots.length === 0) {
        latestQuota = null;
        latestQuotaSyncedAt = null;
        consecutiveRefreshFailures = 0;
        latestRefreshError = "";
        nextAutoRefreshAt = null;
        onAutoRefreshScheduleChange?.();
        onAvailabilityChange(true);
        quotaView.render({ windows: [] });
        setStatus(t("accountQuotaNoAccounts"));
        return;
      }
      const result = snapshots.find((snapshot) => snapshot.selected);
      if (!result) {
        latestQuota = null;
        latestQuotaSyncedAt = null;
        quotaView.render({ windows: [] });
        const batchError = !hasAvailableQuotas && snapshots.find((snapshot) => snapshot.error)?.error;
        throw new Error(batchError || t("accountsCurrentUnknown"));
      }
      if (latestQuota && latestQuota.id !== result.id) {
        latestQuota = null;
        latestQuotaSyncedAt = null;
      }
      if (!result.success) throw new Error(result.error || t("accountQuotaUnavailable"));
      latestQuota = result;
      // 仅成功读取额度时更新，失败重试保留上次成功时间，避免误导数据新鲜度。
      latestQuotaSyncedAt = Number.isFinite(result.queriedAt) ? result.queriedAt * 1_000 : Date.now();
      consecutiveRefreshFailures = 0;
      latestRefreshError = "";
      scheduleNextAutoRefresh(getAutoRefreshIntervalMs());
      onAvailabilityChange(true);
      quotaView.render(latestQuota);
      // 额度提醒属于辅助任务，错误单独记录，不计入额度重试次数。
      try {
        if (accountResult) await quotaAlerts.notify(latestQuota);
      } catch (error) {
        console.warn("额度提醒失败", error);
      }
    } catch (error) {
      if (version !== accountVersion || accountsChangedDuringRefresh) return;
      console.error(error);
      consecutiveRefreshFailures += 1;
      latestRefreshError = error instanceof Error ? error.message : String(error);
      // 最近同步保留成功时间，悬浮球明确标记失败，避免继续展示其他账户或过期额度。
      latestQuota = null;
      quotaView.showReadFailure(true);
      accountQuotaView.setError(error);
      scheduleNextAutoRefresh(retryDelayMs());
      onAvailabilityChange(hasAvailableQuotas);
    } finally {
      if (version === accountVersion) {
        refreshing = false;
        if (accountsChangedDuringRefresh) {
          accountsChangedDuringRefresh = false;
          void refreshQuota();
        } else {
          onRefreshingChange(false);
          renderSyncedStatus();
        }
      }
    }
  }

  return {
    refreshAfterAccountsChanged: () => {
      // 本地变更已经提交，弹窗不等待网络。连续变更只在旧查询结束后补查一次。
      if (refreshing) accountsChangedDuringRefresh = true;
      else void refreshQuota();
    },
    pauseForAccountChange: () => {
      accountChangePaused = true;
      accountsChangedDuringRefresh = false;
      ++accountVersion;
      refreshing = false;
      onRefreshingChange(false);
    },
    resumeAfterAccountChange: (changed) => {
      if (changed) {
        latestQuota = null; latestQuotaSyncedAt = null;
        quotaView.render({ windows: [] });
        accountQuotaView.clear();
        onSnapshotsChange([]);
        consecutiveRefreshFailures = 0; latestRefreshError = "";
      }
      accountChangePaused = false;
      // 切换结果由本机服务确认。额度在后台同步，并由本轮查询安排下次刷新或重试。
      void refreshQuota();
    },
    getLatestQuota: () => latestQuota,
    getLatestQuotaSyncedAt: () => latestQuotaSyncedAt,
    isRefreshing: () => refreshing,
    getNextAutoRefreshDelayMs: () => nextAutoRefreshAt === null ? null : Math.max(0, nextAutoRefreshAt - Date.now()),
    refreshQuota,
    renderSyncedStatus,
    resetAutoRefreshSchedule: () => {
      if (nextAutoRefreshAt === null) return;
      nextAutoRefreshAt = Date.now() + (consecutiveRefreshFailures > 0 ? retryDelayMs() : getAutoRefreshIntervalMs());
      renderSyncedStatus();
    },
  };
}
