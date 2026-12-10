import { displayEmail } from "../utils/email-privacy.js";
import { isSubscriptionExpiring, compactAvatarCountdown, expiryProgress } from "../utils/date-formatters.js";
import { createLoadingOverlay } from "../utils/loading-overlay.js";

const QUOTA_WARNING_REMAINING_PERCENT = 20;
const RESET_CARD_PREVIEW_LIMIT = 4;

const validSubscriptionTime = (value) => typeof value === "number" && Number.isFinite(value) && value > 0
  && !Number.isNaN(new Date(value * 1_000).getTime());
const subscriptionTime = (snapshot) => {
  if (typeof snapshot.planType === "string" && snapshot.planType.trim().toLowerCase() === "free") return Infinity;
  const timestamp = validSubscriptionTime(snapshot.subscriptionRenewsAt) ? snapshot.subscriptionRenewsAt : snapshot.subscriptionActiveUntil;
  return validSubscriptionTime(timestamp) ? timestamp : Infinity;
};

/** 多账户额度监控。只接收后端脱敏快照，单账户刷新仍通过同一批查询完成。 */
export function createAccountQuotaMonitorView({
  t,
  invoke,
  formatQuotaWindow,
  formatResetAt,
  formatRelativeCountdown,
  formatResetCountdown,
  getEmailVisibility = () => "show",
  getExpiryLineWidth = () => 1,
  getCreditExpiryDays = () => 3,
  getSubscriptionExpiryDays = () => 3,
  getResetPageUrl = () => "",
  getResetNewsUrl = () => "",
  getBrowserPath = () => "",
  onToggleAlerts = async () => {},
  getAlertsEnabled = () => false,
  getAlertLevel = () => 0,
}) {
  const page = document.querySelector("#account-section");
  const monitor = document.createElement("section");
  monitor.className = "account-quota-monitor-inline";
  monitor.innerHTML = `
    <div class="account-quota-featured-heading" hidden><h2></h2></div>
    <div class="account-quota-feedback" role="status" hidden></div>
    <section class="account-quota-featured" aria-live="polite"></section>
    <div class="account-quota-list-header" hidden><h2></h2><div class="account-quota-filters" role="group"></div></div>
    <div class="account-quota-list" aria-live="polite" aria-busy="false"></div>`;
  page.prepend(monitor);
  const loadingOverlay = createLoadingOverlay({ container: page });

  const feedback = monitor.querySelector(".account-quota-feedback");
  const featuredHeading = monitor.querySelector(".account-quota-featured-heading h2");
  const featuredHeadingContainer = monitor.querySelector(".account-quota-featured-heading");
  const listHeader = monitor.querySelector(".account-quota-list-header");
  const filters = monitor.querySelector(".account-quota-filters");
  const list = monitor.querySelector(".account-quota-list");
  const featured = monitor.querySelector(".account-quota-featured");
  let snapshots = [];
  let selectedPlan = "all";
  let filterSignature = "";
  // 等待启动配置恢复时也属于未完成状态，不能提前判定为没有账户。
  let queryState = "pending";
  // 展开状态按区域和账户隔离，刷新额度或切换语言时保留用户的选择。
  const expandedCreditAccounts = new Set();

  const setFeedback = (message = "", kind = "normal") => {
    feedback.hidden = !message;
    feedback.textContent = message;
    feedback.dataset.kind = kind;
  };

  const percent = (value) => value != null && Number.isFinite(Number(value)) ? `${Math.round(Number(value))}%` : "—";
  const quotaStateOf = (value) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return "unavailable";
    return "healthy";
  };
  const statusOf = (snapshot) => {
    if (!snapshot?.success) return "unavailable";
    const lowest = Math.min(...(snapshot.windows || []).map((window) => Number(window.remainingPercent)).filter(Number.isFinite));
    return lowest <= QUOTA_WARNING_REMAINING_PERCENT ? "attention" : "healthy";
  };

  function showExpiryLine(element, timestamp) {
    if (getExpiryLineWidth() === 0) return;
    const progress = expiryProgress(timestamp);
    if (progress === null) return;
    element.classList.add("has-expiry-progress");
    element.style.setProperty("--expiry-line-progress", `${progress}%`);
    element.style.setProperty("--expiry-line-blend", progress > 0 && progress < 100 ? "2%" : "0%");
  }

  function renderWindow(window, index, { showAlert = false, subscriptionActiveUntil } = {}) {
    const card = document.createElement("div");
    card.className = "account-quota-window";
    card.classList.toggle("is-long-window", Number(window.durationMinutes) >= 1_440);
    const alertLevel = getAlertLevel(window.usedPercent);
    if (alertLevel) card.dataset.alertLevel = String(alertLevel);
    const heading = document.createElement("div");
    heading.className = "account-quota-window-heading";
    const name = document.createElement("span");
    name.textContent = formatQuotaWindow(window.durationMinutes);
    heading.append(name);
    if (showAlert) {
      const alertButton = document.createElement("button");
      alertButton.type = "button";
      alertButton.className = "quota-alert-toggle";
      alertButton.addEventListener("click", () => void onToggleAlerts());
      renderAlertButton(alertButton);
      heading.append(alertButton);
    }
    const value = document.createElement("strong");
    value.className = "account-quota-percent";
    value.textContent = percent(window.remainingPercent);
    const caption = document.createElement("span");
    caption.className = "account-quota-percent-label";
    caption.textContent = t("accountQuotaRemaining");
    const used = document.createElement("span");
    used.className = "account-quota-used";
    used.textContent = window.usedPercent == null ? "" : `（${t("usedPercent", { used: Math.round(Number(window.usedPercent)) })}）`;
    const valueRow = document.createElement("div");
    valueRow.className = "account-quota-value-row";
    valueRow.append(value, caption, used);
    const meter = document.createElement("div");
    meter.className = "account-quota-meter";
    const bar = document.createElement("span");
    const remaining = Number(window.remainingPercent);
    bar.style.width = `${Number.isFinite(remaining) ? Math.max(0, Math.min(100, remaining)) : 0}%`;
    meter.append(bar);
    const resetAt = document.createElement("small");
    const resetCountdown = document.createElement("span");
    resetCountdown.className = "account-quota-window-reset";
    if (window.durationMinutes === 7 * 24 * 60
      && Number.isFinite(window.resetsAt) && window.resetsAt > 0
      && Number.isFinite(subscriptionActiveUntil) && subscriptionActiveUntil > 0
      && window.resetsAt > subscriptionActiveUntil) {
      resetCountdown.classList.add("is-after-expiry");
    }
    resetCountdown.textContent = window.resetsAt ? formatResetCountdown(window.resetsAt) : t("resetUnknown");
    const resetDate = document.createElement("span");
    if (window.resetsAt) resetDate.className = "account-quota-date-separated";
    resetDate.textContent = window.resetsAt ? formatResetAt(window.resetsAt) : "";
    resetAt.append(resetCountdown, resetDate);
    card.dataset.window = String(index);
    card.append(heading, valueRow, meter, resetAt);
    return card;
  }

  function renderAlertButton(button) {
    const enabled = getAlertsEnabled();
    button.replaceChildren();
    button.insertAdjacentHTML("afterbegin", '<svg class="quota-alert-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg><span class="quota-alert-toggle-label"></span>');
    button.querySelector(".quota-alert-toggle-label").textContent = enabled ? t("quotaAlertEnabledLabel") : t("quotaAlertEnableLabel");
    button.classList.toggle("is-enabled", enabled);
    button.setAttribute("aria-pressed", String(enabled));
  }

  async function openAccountAction(command, errorKey, args) {
    setFeedback();
    try {
      await invoke(command, args);
    } catch (error) {
      setFeedback(t(errorKey, { error: String(error) }), "error");
    }
  }

  function renderQuotaError(snapshot) {
    const error = document.createElement("div");
    error.className = "account-quota-unavailable";
    error.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 4.8a2 2 0 0 1 3.4 0l8 13.8a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3l8-13.8ZM12 9v5m0 3h.01"/></svg><span><strong></strong><small></small></span>';
    error.querySelector("strong").textContent = snapshot.error || t("accountQuotaUnavailable");
    error.querySelector("small").textContent = t("accountQuotaErrorHint");
    return error;
  }

  function renderSubscriptionExpiry(snapshot, avatar, { featured = false, card, watermarkContainer = card } = {}) {
    const expiry = document.createElement("span");
    expiry.className = `account-quota-subscription${featured ? " account-quota-featured-subscription" : ""}`;
    // 免费套餐没有订阅有效期，用账户类型说明替代未知提示。
    if (typeof snapshot.planType === "string" && snapshot.planType.trim().toLowerCase() === "free") {
      const label = document.createElement("span");
      label.className = "account-quota-free-description";
      label.textContent = t("accountFreePlanDescription");
      expiry.append(label);
      return expiry;
    }
    if (!featured) expiry.title = t("accountSubscriptionExpiryHint");
    const renewing = validSubscriptionTime(snapshot.subscriptionRenewsAt);
    const timestamp = renewing ? snapshot.subscriptionRenewsAt : snapshot.subscriptionActiveUntil;
    // 有效期独立于额度查询结果；缺失时只标记未知，不推断免费或已过期。
    const valid = validSubscriptionTime(timestamp);
    if (!valid) {
      expiry.textContent = t("accountSubscriptionExpiryUnknown");
      return expiry;
    }
    const expiring = isSubscriptionExpiring(timestamp, renewing, getSubscriptionExpiryDays());
    avatar.classList.toggle("is-expiring", expiring);
    const status = timestamp * 1_000 <= Date.now()
      ? t(renewing ? "accountSubscriptionRenewalDue" : "accountSubscriptionExpired")
      : !featured && !renewing ? formatRelativeCountdown(timestamp)
      : t(renewing ? "accountSubscriptionRenewalCountdown" : "accountMembershipExpiryCountdown", { value: formatRelativeCountdown(timestamp) });
    const ribbon = document.createElement("time");
    ribbon.className = "account-quota-featured-expiry";
    ribbon.classList.toggle("is-expiring", expiring);
    ribbon.dateTime = new Date(timestamp * 1_000).toISOString();
    ribbon.textContent = featured || renewing
      ? t(renewing ? "accountSubscriptionRenewalCountdown" : "accountMembershipExpiryCountdown", { value: formatResetAt(timestamp) })
      : formatResetAt(timestamp);
    const countdown = document.createElement("span");
    countdown.className = "account-quota-expiry-watermark";
    countdown.textContent = compactAvatarCountdown(timestamp * 1_000 <= Date.now() ? status : formatRelativeCountdown(timestamp));
    countdown.classList.toggle("is-expiring", expiring);
    card.append(ribbon);
    if (!featured) {
      avatar.title += `\n${status} · ${formatResetAt(timestamp)}`;
      countdown.setAttribute("aria-hidden", "true");
    }
    watermarkContainer.append(countdown);
    return null;
  }

  function renderResetCredits(snapshot, { featured = false } = {}) {
    if (!snapshot.success || snapshot.resetCreditsError) {
      if (!snapshot.success) return null;
      const warning = document.createElement("span");
      warning.className = "account-quota-list-credits";
      if (snapshot.success) {
        warning.textContent = t("accountQuotaResetCreditsUnavailable");
        warning.title = snapshot.resetCreditsError;
      }
      return warning;
    }
    const count = snapshot.resetCredits ?? snapshot.resetCreditDetails?.length ?? 0;
    const expansionKey = `${featured ? "featured" : "list"}:${snapshot.id}`;
    // 先显示最早到期的重置卡。
    const creditDetails = [...(snapshot.resetCreditDetails ?? [])].sort((a, b) => {
      const expiryA = Number.isFinite(a?.expiresAt) ? a.expiresAt : Number.POSITIVE_INFINITY;
      const expiryB = Number.isFinite(b?.expiresAt) ? b.expiresAt : Number.POSITIVE_INFINITY;
      return expiryA - expiryB;
    });
    if (count <= RESET_CARD_PREVIEW_LIMIT) expandedCreditAccounts.delete(expansionKey);
    if (count <= 0) return null;

    const footer = document.createElement("span"); footer.className = `account-quota-list-credits account-quota-credits${featured ? " account-quota-featured-credits" : ""}`;
    const title = document.createElement("strong");
    title.className = "account-quota-credits-title";
    title.textContent = t("accountQuotaResetCardsTitle");
    const countBadge = document.createElement("span");
    countBadge.className = "account-quota-credits-count";
    countBadge.textContent = t("accountQuotaResetCardsCount", { count });
    const summary = featured ? footer : document.createElement("span");
    if (!featured) { summary.className = "account-quota-credits-summary"; footer.append(summary); }
    summary.append(title, countBadge);
    const entries = document.createElement("span"); entries.className = "account-quota-list-credit-entries";
    entries.id = `account-quota-${featured ? "featured" : "list"}-credits-${snapshot.id}`;
    const details = featured ? footer : document.createElement("span");
    if (!featured) { details.className = "account-quota-credit-details"; footer.append(details); }
    details.append(entries);
    const toggle = count > RESET_CARD_PREVIEW_LIMIT ? document.createElement("button") : null;
    if (toggle) {
      toggle.type = "button";
      toggle.className = "account-quota-list-credits-toggle";
      toggle.setAttribute("aria-controls", entries.id);
      details.append(toggle);
    }

    const renderEntries = () => {
      const expanded = expandedCreditAccounts.has(expansionKey);
      const visibleCount = expanded ? count : Math.min(count, RESET_CARD_PREVIEW_LIMIT);
      entries.replaceChildren();
      for (let index = 0; index < visibleCount; index += 1) {
        const credit = document.createElement("span"); credit.className = "account-quota-list-credit";
        const label = document.createElement("span"); label.textContent = t("accountQuotaResetCardLabel", { index: index + 1 });
        label.className = "visually-hidden";
        const expiry = document.createElement("time");
        const expiresAt = creditDetails[index]?.expiresAt;
        const validExpiry = typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt > 0
          && !Number.isNaN(new Date(expiresAt * 1_000).getTime());
        if (validExpiry) {
          showExpiryLine(credit, expiresAt);
          const countdown = expiresAt * 1_000 <= Date.now()
            ? t("accountSubscriptionExpired")
            : formatRelativeCountdown(expiresAt);
          const description = document.createElement("span");
          description.className = "account-quota-credit-description";
          const remainingMs = expiresAt * 1_000 - Date.now();
          if (remainingMs > 0 && remainingMs <= getCreditExpiryDays() * 24 * 60 * 60 * 1_000) {
            description.classList.add("is-expiring");
          }
          description.textContent = countdown;
          credit.append(description);
          credit.setAttribute("role", "group");
          credit.setAttribute("aria-label", `${label.textContent} ${countdown} ${formatResetAt(expiresAt)}`);
          expiry.dateTime = new Date(expiresAt * 1_000).toISOString();
        }
        expiry.textContent = validExpiry ? formatResetAt(expiresAt) : t("accountQuotaCreditsExpiryUnknown");
        credit.prepend(label);
        credit.append(expiry);
        entries.append(credit);
      }
      if (toggle) {
        toggle.textContent = expanded ? t("accountQuotaResetCardsCollapse") : t("accountQuotaResetCardsExpand", { count: count - RESET_CARD_PREVIEW_LIMIT });
        toggle.setAttribute("aria-expanded", String(expanded));
      }
    };
    toggle?.addEventListener("click", (event) => {
      // 只更新此账户的明细，保留展开按钮的键盘焦点。
      event.stopPropagation();
      if (expandedCreditAccounts.has(expansionKey)) expandedCreditAccounts.delete(expansionKey);
      else expandedCreditAccounts.add(expansionKey);
      renderEntries();
    });
    renderEntries();
    return footer;
  }

  // 顶部仅展示当前登录，其他账户列表只读，避免点击后错标为“当前登录”。
  function renderList() {
    const pending = queryState === "pending" || queryState === "loading";
    if (pending && !snapshots.length) loadingOverlay.show(t("readingLocalData"), t("loadingQuotaDescription"));
    else loadingOverlay.hide();
    // 未读到当前账户前不展示标题；有缓存时刷新仍保留已有账户与标题。
    featuredHeadingContainer.hidden = !snapshots.some((snapshot) => snapshot.selected);
    list.setAttribute("aria-busy", String(pending));
    list.replaceChildren();
    featured.replaceChildren();
    // 当前登录已在顶部展示；没有其他账户时连同列表标题一起隐藏。
    const otherAccounts = snapshots.filter((snapshot) => !snapshot.selected);
    list.classList.toggle("is-empty", !otherAccounts.length);
    listHeader.hidden = !otherAccounts.length;
    const planKey = (snapshot) => `plan:${typeof snapshot.planType === "string" ? snapshot.planType.trim().toLowerCase() : ""}`;
    const plans = new Map();
    for (const snapshot of otherAccounts) {
      const key = planKey(snapshot);
      const plan = plans.get(key) || { label: (typeof snapshot.planType === "string" && snapshot.planType.trim()) || t("accountPlanUnavailable"), count: 0 };
      plan.count += 1;
      plans.set(key, plan);
    }
    if (selectedPlan !== "all" && !plans.has(selectedPlan)) selectedPlan = "all";
    const options = [["all", { label: t("accountQuotaFilterAll"), count: otherAccounts.length }], ...plans];
    const signature = JSON.stringify(options.map(([key]) => key));
    if (signature !== filterSignature) {
      filters.replaceChildren();
      for (const [key] of options) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.plan = key;
        button.addEventListener("click", () => { selectedPlan = key; renderList(); });
        filters.append(button);
      }
      filterSignature = signature;
    }
    listHeader.querySelector("h2").textContent = t("accountQuotaListTitle");
    filters.setAttribute("aria-label", t("accountQuotaFilterLabel"));
    [...filters.children].forEach((button, index) => {
      const [key, option] = options[index];
      button.textContent = `${option.label} ${option.count}`;
      button.setAttribute("aria-pressed", String(key === selectedPlan));
    });
    if (!snapshots.length) {
      if (pending) return;
      const empty = document.createElement("div");
      empty.className = "account-quota-empty";
      empty.innerHTML = `<strong></strong><p></p>`;
      empty.querySelector("strong").textContent = t(queryState === "error" ? "accountQuotaUnavailable" : "accountQuotaNoAccounts");
      empty.querySelector("p").hidden = queryState === "error";
      empty.querySelector("p").textContent = t("accountQuotaNoAccountsHint");
      featured.append(empty);
      return;
    }
    const ordered = [...snapshots].sort((a, b) => Number(b.selected) - Number(a.selected) || subscriptionTime(a) - subscriptionTime(b) || a.label.localeCompare(b.label));
    const focused = ordered.find((item) => item.selected);
    if (!focused) {
      const empty = document.createElement("div");
      empty.className = "account-quota-empty";
      empty.innerHTML = `<strong></strong><p></p>`;
      empty.querySelector("strong").textContent = t("accountsCurrentUnknown");
      empty.querySelector("p").textContent = t("accountQuotaNoAccountsHint");
      featured.append(empty);
    } else {
      const detail = document.createElement("article");
      detail.className = `account-quota-featured-card is-${statusOf(focused)}`;
      if (focused.planType?.trim().toLowerCase() !== "free" && !validSubscriptionTime(focused.subscriptionRenewsAt)) {
        showExpiryLine(detail, focused.subscriptionActiveUntil);
      }
      const detailHeader = document.createElement("header");
      detailHeader.className = "account-quota-featured-header";
      const detailIdentity = document.createElement("div");
      detailIdentity.className = "account-quota-identity";
      const detailAvatar = document.createElement("span");
      detailAvatar.className = "account-quota-list-avatar";
      detailAvatar.dataset.plan = focused.planType?.trim().toLowerCase() || "";
      detailAvatar.textContent = focused.planType?.trim() || t("accountPlanUnavailable");
      detailAvatar.title = `${t("accountPlan")}：${detailAvatar.textContent}`;
      const detailName = document.createElement("div");
      detailName.className = "account-quota-featured-person";
      detailName.innerHTML = `<div class="account-quota-featured-name"><strong></strong></div><div class="account-quota-featured-meta"><span class="account-quota-featured-email"></span><span class="account-quota-featured-badge"></span></div>`;
      const nameRow = detailName.querySelector(".account-quota-featured-name");
      nameRow.firstElementChild.textContent = focused.label;
      nameRow.firstElementChild.title = focused.label;
      detailName.querySelector(".account-quota-featured-email").textContent = displayEmail(focused.email || t("accountsEmailUnknown"), getEmailVisibility());
      const detailBadge = detailName.querySelector(".account-quota-featured-badge");
      const subscriptionExpiry = renderSubscriptionExpiry(focused, detailAvatar, { featured: true, card: detail, watermarkContainer: nameRow });
      if (subscriptionExpiry) detailBadge.append(subscriptionExpiry);
      detailIdentity.append(detailAvatar, detailName);
      detailHeader.append(detailIdentity);
      const detailActions = document.createElement("div");
      detailActions.className = "account-quota-featured-actions";
      detailHeader.append(detailActions);
      detail.append(detailHeader);
      const detailWindows = document.createElement("div");
      detailWindows.className = `account-quota-windows${(focused.windows || []).length === 1 ? " is-single" : ""}`;
      if (focused.success) (focused.windows || []).forEach((window, index) => detailWindows.append(renderWindow(window, index, {
        showAlert: focused.selected && index === 0,
        subscriptionActiveUntil: focused.subscriptionActiveUntil,
      })));
      else {
        detailWindows.append(renderQuotaError(focused));
      }
      detail.append(detailWindows);
      const newsUrl = getResetNewsUrl();
      if (newsUrl) {
        const newsButton = document.createElement("button");
        newsButton.type = "button";
        newsButton.className = "account-quota-featured-link";
        newsButton.textContent = t("openResetNews");
        newsButton.addEventListener("click", () => void openAccountAction("open_configured_web_page", "accountWebPageOpenFailed", { url: newsUrl, browserPath: getBrowserPath() }));
        detailActions.append(newsButton);
      }
      const resetPageUrl = getResetPageUrl();
      if (focused.selected && resetPageUrl) {
        const resetButton = document.createElement("button");
        resetButton.type = "button";
        resetButton.className = "account-quota-featured-link";
        resetButton.textContent = t("openQuotaReset");
        resetButton.addEventListener("click", () => void openAccountAction("open_configured_web_page", "accountWebPageOpenFailed", { url: resetPageUrl, browserPath: getBrowserPath() }));
        detailActions.append(resetButton);
      }
      const detailCredits = renderResetCredits(focused, { featured: true });
      if (detailCredits) detail.append(detailCredits);
      featured.append(detail);
    }

    ordered.filter((snapshot) => !snapshot.selected && (selectedPlan === "all" || planKey(snapshot) === selectedPlan)).forEach((snapshot) => {
      const row = document.createElement("div");
      row.className = `account-quota-list-row${snapshot.success ? "" : " is-unavailable"}`;
      if (snapshot.planType?.trim().toLowerCase() !== "free" && !validSubscriptionTime(snapshot.subscriptionRenewsAt)) {
        showExpiryLine(row, snapshot.subscriptionActiveUntil);
      }
      const rowIdentity = document.createElement("span"); rowIdentity.className = "account-quota-list-identity";
      const rowAvatar = document.createElement("i");
      const planName = snapshot.planType?.trim() || t("accountPlanUnavailable");
      rowAvatar.className = "account-quota-list-avatar";
      rowAvatar.dataset.plan = snapshot.planType?.trim().toLowerCase() || "";
      rowAvatar.textContent = planName;
      rowAvatar.title = `${t("accountPlan")}：${planName}`;
      const rowText = document.createElement("span"); rowText.innerHTML = `<span class="account-quota-list-name"><strong></strong></span><small></small>`;
      rowText.querySelector("strong").textContent = snapshot.label;
      rowText.querySelector("strong").title = snapshot.label;
      rowText.querySelector("small").textContent = displayEmail(snapshot.email || t("accountsEmailUnknown"), getEmailVisibility());
      if (snapshot.planType?.trim().toLowerCase() !== "free") {
        const subscriptionExpiry = renderSubscriptionExpiry(snapshot, rowAvatar, { card: rowText });
        if (subscriptionExpiry) rowText.append(subscriptionExpiry);
      }
      rowIdentity.append(rowAvatar, rowText);
      const quotaDetails = document.createElement("span"); quotaDetails.className = "account-quota-list-details";
      const mini = document.createElement("span"); mini.className = "account-quota-list-mini";
      quotaDetails.append(mini);
      const listWindows = [...(snapshot.windows || [])]
        .sort((a, b) => Number(a.durationMinutes || 0) - Number(b.durationMinutes || 0))
        .slice(0, 2);
      listWindows.forEach((window) => {
        const item = document.createElement("span"); item.className = "account-quota-list-mini-item";
        item.classList.toggle("is-long-window", Number(window.durationMinutes) >= 1_440);
        item.dataset.state = quotaStateOf(window.remainingPercent);
        const alertLevel = getAlertLevel(window.usedPercent);
        if (alertLevel) item.dataset.alertLevel = String(alertLevel);
        const heading = document.createElement("span"); heading.className = "account-quota-list-mini-heading";
        const label = document.createElement("strong"); label.textContent = formatQuotaWindow(window.durationMinutes);
        const value = document.createElement("strong"); value.textContent = percent(window.remainingPercent);
        heading.append(label, value);
        const bar = document.createElement("i"); bar.style.setProperty("--mini-progress", `${item.dataset.state === "unavailable" ? 0 : window.remainingPercent}%`);
        const resetLabel = document.createElement("small");
        const resetCountdown = document.createElement("span");
        resetCountdown.className = "account-quota-window-reset";
        resetCountdown.textContent = window.resetsAt ? formatResetCountdown(window.resetsAt) : t("resetUnknown");
        resetLabel.append(resetCountdown);
        if (window.resetsAt) {
          const resetDate = document.createElement("span");
          resetDate.className = "account-quota-date-separated";
          resetDate.textContent = formatResetAt(window.resetsAt);
          resetLabel.append(resetDate);
        }
        item.append(heading, bar, resetLabel);
        mini.append(item);
      });
      row.append(rowIdentity);
      if (snapshot.success) {
        row.append(quotaDetails);
      } else {
        row.append(renderQuotaError(snapshot));
      }
      const resetCredits = renderResetCredits(snapshot);
      if (resetCredits) row.append(resetCredits);
      list.append(row);
    });
  }

  function setLoading() {
    queryState = "loading";
    setFeedback();
    renderList();
  }

  function setSnapshots(result) {
    snapshots = result;
    queryState = "success";
    setFeedback();
    renderList();
  }

  function setError() {
    queryState = "error";
    // 查询失败已由账户卡片和底部状态呈现，顶部只保留操作反馈，避免重复报错。
    setFeedback();
    renderList();
  }

  function updateLanguage() {
    featuredHeading.textContent = t("currentSignInHeading");
    renderList();
  }

  updateLanguage();
  return {
    setLoading,
    setSnapshots,
    setError,
    clear: () => { snapshots = []; queryState = "pending"; setFeedback(); renderList(); },
    updateLanguage,
    updateAlertStatus: renderList,
  };
}
