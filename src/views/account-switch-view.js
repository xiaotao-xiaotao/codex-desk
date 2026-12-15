import { renderCloseIconButton } from "../utils/close-icon-button.js";
import { displayEmail } from "../utils/email-privacy.js";
import { populateBrowserOptions } from "../utils/browser-options.js";
import { createLoadingOverlay } from "../utils/loading-overlay.js";
import { compactAvatarCountdown, isSubscriptionExpiring, expiryProgress } from "../utils/date-formatters.js";

const ICONS = {
  switch: '<path d="M4 8h15l-3-3M20 16H5l3 3"/>',
  save: '<path d="M5 3h12l4 4v14H3V3h2Z"/><path d="M7 3v6h10V3M7 21v-8h10v8"/>',
  login: '<path d="M14 4h6v16h-6M3 12h12m-4-4 4 4-4 4"/>',
  edit: '<path d="m15 4 5 5M4 20l4-1 12-12a2.8 2.8 0 0 0-4-4L4 15v5Z"/>',
  remove: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  account: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>',
  codex: '<circle cx="12" cy="12" r="4"/><path d="M8 3h8l5 7-3 10H6L3 10z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 14h.01M12 14h.01"/>',
  diamond: '<path d="M6 4h12l4 5-10 11L2 9l4-5ZM2 9h20M6 4l3 5 3 11 3-11 3-5"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const SUCCESS_NOTICE_DURATION_MS = 4000;
const LOGIN_POLL_INTERVAL_MS = 300;

/** 只接收账户摘要；所有名称/邮箱通过 textContent 渲染，凭据不进入 DOM。 */
export function createAccountSwitchView({ t, invoke, formatQuotaWindow, formatResetAt, formatRelativeCountdown, getSubscriptionExpiryDays = () => 3, getExpiryLineWidth = () => 1, getAlertLevel = () => 0, getEmailVisibility = () => "show", getBrowserPath = () => "", getAuthUrls = () => ({}), onOpen, onBeforeSwitch, onAfterSwitch, onAccountsChanged = () => {} }) {
  const page = document.querySelector("#accounts-section");
  const quotaLoadingOverlay = createLoadingOverlay({ container: page, className: "accounts-quota-loading" });
  quotaLoadingOverlay.show(t("readingLocalData"), t("loadingQuotaDescription"));
  const navigation = document.querySelector("#nav-accounts");
  const newAccountBadge = navigation.querySelector(".accounts-new-badge");
  const trigger = document.querySelector("#account-switch-open");
  const triggers = [...document.querySelectorAll("[data-open-account-switch]")];
  let returnFocus = trigger;
  const dialog = document.createElement("dialog");
  dialog.className = "account-switch-dialog";
  dialog.id = "accounts-dialog";
  dialog.setAttribute("aria-labelledby", "accounts-editor-title");
  dialog.innerHTML = `
    <header class="accounts-header">
      <button class="close-icon-button accounts-close" type="button"></button>
    </header>
    <div class="accounts-content app-scrollable">
      <p class="accounts-intro"></p>
      <div class="accounts-feedback" role="status" hidden></div>
      <div class="accounts-list-pane">
        <button class="accounts-button accounts-save" type="button">${icon("save")}<span></span></button>
        <button class="accounts-row-button accounts-reload" type="button">${icon("switch")}</button>
        <div class="accounts-table-scroll"><div class="accounts-list" aria-busy="false"></div></div>
        <div class="accounts-storage" hidden><p></p><button class="accounts-button accounts-enable" type="button"></button></div>
      </div>
      <form class="accounts-editor" hidden>
        <button class="accounts-back" type="button">${icon("back")}<span></span></button>
        <h3 id="accounts-editor-title" class="accounts-editor-title"></h3><p class="accounts-editor-description"></p>
        <div class="accounts-login-methods" role="radiogroup" aria-labelledby="accounts-login-method-label" hidden>
          <span id="accounts-login-method-label"></span>
          <label><input type="radio" name="accounts-login-method" value="browser" checked /><span data-login-method="browser"></span></label>
          <label><input type="radio" name="accounts-login-method" value="device" /><span data-login-method="device"></span></label>
        </div>
        <div class="accounts-name-field">
          <label class="accounts-name-label" for="accounts-name"></label>
          <input id="accounts-name" class="accounts-name-input" maxlength="48" autocomplete="off" required />
        </div>
        <section class="accounts-login-panel" hidden aria-live="polite">
          <strong class="accounts-login-status"></strong><p class="accounts-login-detail"></p>
          <div class="accounts-device-code" hidden><span></span><div><code></code><button class="accounts-button accounts-device-copy" type="button"></button></div></div>
          <ol class="accounts-login-steps"><li></li><li></li><li></li></ol>
          <button class="accounts-button accounts-login-browser" type="button"></button>
        </section>
        <div class="accounts-target" hidden><span class="accounts-avatar"></span><div><strong></strong><span></span></div></div>
        <div class="accounts-switch-progress" hidden><span role="status"></span><progress max="2" value="0"></progress></div>
        <div class="accounts-editor-actions"><button class="cancel-button accounts-cancel" type="button"></button><span class="accounts-submit-group"><button class="primary-action-button accounts-submit" type="submit"></button><span class="accounts-browser-picker" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 7 5 5-5 5" /></svg><select class="accounts-login-browser-select"></select></span></span></div>
      </form>
    </div>
    <span class="accounts-footer accounts-hint" role="img" tabindex="0"><span class="visually-hidden"></span></span>`;
  document.body.append(dialog);
  // 列表常驻独立栏目，额度监控与账户管理共享入口但互不覆盖 DOM。
  const management = document.createElement("div");
  management.hidden = true;
  management.className = "accounts-management-panel";
  management.innerHTML = `<header class="accounts-page-header"><div class="accounts-page-context"><h3></h3><span class="accounts-count"></span></div></header>`;
  page.append(management);
  const pageHeader = management.querySelector(".accounts-page-header");
  pageHeader.querySelector(".accounts-page-context").append(dialog.querySelector(".accounts-intro"));
  pageHeader.querySelector(".accounts-intro").hidden = true;
  const headerActions = document.createElement("div");
  headerActions.className = "accounts-header-actions";
  const loginButton = document.createElement("button");
  loginButton.type = "button";
  loginButton.className = "accounts-button accounts-login";
  loginButton.innerHTML = `${icon("login")}<span></span>`;
  headerActions.append(dialog.querySelector(".accounts-reload"), dialog.querySelector(".accounts-save"), loginButton);
  pageHeader.append(headerActions);
  pageHeader.append(dialog.querySelector(".accounts-feedback"));
  management.append(dialog.querySelector(".accounts-list-pane"));
  pageHeader.querySelector(".accounts-page-context").append(dialog.querySelector(".accounts-footer"));
  const flow = document.createElement("details");
  flow.className = "accounts-flow";
  flow.setAttribute("aria-labelledby", "accounts-flow-title");
  flow.innerHTML = `
    <summary class="accounts-flow-heading"><span id="accounts-flow-title" class="accounts-flow-kicker">${icon("switch")}<span data-account-flow-i18n="accountsFlowKicker"></span><span class="accounts-hint accounts-flow-hint" role="img" tabindex="0"><span class="visually-hidden" data-account-flow-i18n="accountsFlowLocal"></span></span></span><span class="accounts-flow-toggle disclosure-chevron" aria-hidden="true"></span></summary>
    <div class="accounts-flow-body">
    <div class="accounts-flow-scene" aria-hidden="true">
      <div class="accounts-scene-line"></div>
      <div class="accounts-scene-card accounts-scene-source">${icon("account")}<strong data-account-flow-i18n="accountsFlowSaved"></strong><small class="accounts-flow-current-label"></small></div>
      <div class="accounts-scene-hub">${icon("switch")}<small data-account-flow-i18n="accountsFlowSwitchLocal"></small></div>
      <div class="accounts-scene-card accounts-scene-target"><span class="accounts-scene-check">✓</span><strong>Codex</strong><small data-account-flow-i18n="accountsFlowSceneTarget"></small></div>
      <div class="accounts-scene-route"><div class="accounts-scene-runner"><code>auth.json</code><svg class="accounts-scene-brand" viewBox="0 0 24 24"><metadata>Copyright (c) 2026 Lucide Icons and Contributors. Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.</metadata><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg></div></div>
    </div>
    <div class="accounts-scene-progress" aria-hidden="true"><span data-account-flow-i18n="accountsFlowStepOne"></span><span data-account-flow-i18n="accountsFlowStepTwo"></span><span data-account-flow-i18n="accountsFlowStepThree"></span></div>
    <ol class="accounts-flow-steps">
      <li><b aria-hidden="true">${icon("account")}</b><div><strong data-account-flow-i18n="accountsFlowSaved"></strong><small class="accounts-flow-saved-count"></small></div></li>
      <li><b aria-hidden="true">${icon("switch")}</b><div><strong>Codex Desk</strong><small data-account-flow-i18n="accountsFlowValidate"></small></div></li>
      <li><b aria-hidden="true">${icon("file")}</b><div><strong>auth.json</strong><small data-account-flow-i18n="accountsFlowAuthLocation"></small></div></li>
      <li><b aria-hidden="true">${icon("codex")}</b><div><strong>Codex</strong><small data-account-flow-i18n="accountsFlowApplyHint"></small></div></li>
    </ol>
    <details class="accounts-flow-details">
      <summary><span class="accounts-flow-privacy" data-account-flow-i18n="accountsFlowPrivacy"></span><span class="accounts-flow-details-link"><span data-account-flow-i18n="accountsFlowDetails"></span><span class="accounts-flow-chevron disclosure-chevron" aria-hidden="true"></span></span></summary>
      <div class="accounts-flow-expanded"><p class="accounts-flow-read">${icon("switch")}<span data-account-flow-i18n="accountsFlowRead"></span></p><div class="accounts-flow-branches"><div><b class="accounts-flow-marker">+1</b><strong data-account-flow-i18n="accountsFlowNew"></strong><p data-account-flow-i18n="accountsFlowNewHint"></p></div><div><b class="accounts-flow-marker accounts-flow-dot" aria-hidden="true"></b><strong data-account-flow-i18n="accountsFlowChanged"></strong><p data-account-flow-i18n="accountsFlowChangedHint"></p></div></div><p class="accounts-flow-note" data-account-flow-i18n="accountsFlowNote"></p></div>
    </details></div>`;
  management.append(flow);
  const flowHint = flow.querySelector(".accounts-flow-hint");
  flowHint.addEventListener("click", (event) => event.stopPropagation());
  flowHint.addEventListener("keydown", (event) => {
    if (event.key === " " || event.key === "Enter") event.preventDefault();
  });
  const dialogFeedback = document.createElement("div");
  dialogFeedback.className = "accounts-feedback";
  dialogFeedback.setAttribute("role", "status");
  dialogFeedback.hidden = true;
  // 提示留在标题说明之后，避免新增错误内容占用右上角关闭按钮所在的标题区域。
  dialog.querySelector(".accounts-editor-description").after(dialogFeedback);
  const find = (selector) => dialog.querySelector(selector) ?? page.querySelector(selector);
  const listPane = find(".accounts-list-pane");
  const editor = find(".accounts-editor");
  const pageFeedback = page.querySelector(".accounts-feedback");
  const feedbacks = [dialogFeedback, pageFeedback];
  const input = find(".accounts-name-input");
  const list = find(".accounts-list");
  let snapshot = null;
  let quotas = [];
  let action = null;
  let busy = false;
  let loading = false;
  let notice = null;
  let requestVersion = 0;
  let feedbackTimer = null;
  let checking = false;
  let loginSession = null;
  let loginTimer = null;
  let selectedBrowser = "";
  let switchStep = 0;

  function renderAccountHint() {
    const unsaved = Boolean(snapshot?.canSaveCurrent && !snapshot.accounts.some((account) => account.selected));
    const changed = Boolean(snapshot?.canSaveCurrent && snapshot.currentCredentialsChanged);
    const hint = t(unsaved ? "accountsUnsavedHint" : "accountsCredentialsChangedHint");
    newAccountBadge.hidden = !unsaved && !changed;
    newAccountBadge.classList.toggle("is-credentials-changed", changed && !unsaved);
    newAccountBadge.textContent = unsaved ? "+1" : "";
    newAccountBadge.title = hint;
    navigation.title = unsaved || changed ? `${t("navAccounts")} — ${hint}` : t("navAccounts");
    navigation.setAttribute("aria-label", navigation.title);
    find(".accounts-save span").textContent = t(changed ? "accountsUpdateSave" : "accountsSave");
  }

  async function checkCurrentAccount() {
    if (checking || busy || loading || dialog.open || document.hidden) return;
    checking = true;
    const version = requestVersion;
    try {
      const result = await invoke("list_saved_accounts");
      // 保存/切换与主动刷新优先，后台检查不能覆盖操作后的账户状态。
      if (version !== requestVersion || busy || loading || dialog.open) return;
      if (JSON.stringify(result) !== JSON.stringify(snapshot)) {
        snapshot = result;
        renderList();
      }
      renderAccountHint();
    } catch {
      // 文件可能正在被 CLI 替换，清除过期提示，下一轮继续检查。
      if (version === requestVersion && !busy && !loading && !dialog.open) {
        newAccountBadge.hidden = true;
        navigation.setAttribute("aria-label", t("navAccounts"));
        navigation.title = t("navAccounts");
      }
    } finally {
      checking = false;
    }
  }

  function setFeedback(key, values = {}, kind = "success", target = action ? dialogFeedback : pageFeedback) {
    window.clearTimeout(feedbackTimer);
    feedbackTimer = null;
    const switchResult = ["accountsSwitchToast", "accountsSwitched", "accountsRestartFailed", "accountsSyncFailed"].includes(key);
    // 弹窗操作的提示只属于当前弹窗，不同步到背后的账户列表。
    notice = key ? { key, values, kind, target } : null;
    feedbacks.forEach((feedback) => {
      const visible = notice && feedback === target;
      feedback.hidden = !visible;
      feedback.dataset.kind = kind;
      feedback.classList.toggle("is-switch-result", visible && switchResult);
      feedback.classList.toggle("is-switch-toast", visible && (switchResult || key === "accountsRemoved"));
      feedback.textContent = visible ? t(key, values) : "";
      if (visible && switchResult) {
        const name = document.createElement("strong");
        name.textContent = values.name;
        feedback.append(name);
      }
    });
    // 切换结果和常规成功提示自动收起，其他待处理信息保留。
    if (notice && !action && (kind === "success" || switchResult)) {
      feedbackTimer = window.setTimeout(() => setFeedback(null), SUCCESS_NOTICE_DURATION_MS);
    }
  }

  function setBusy(value) {
    busy = value;
    if (value) requestVersion += 1;
    dialog.setAttribute("aria-busy", String(value));
    dialog.querySelectorAll("button, input, select").forEach((element) => { element.disabled = value; });
    page.querySelectorAll("button").forEach((element) => { element.disabled = value; });
    if (!value) renderList();
    renderEditor();
  }

  function showEditor(kind, account = null) {
    if (busy || loading || dialog.open) return;
    action = { kind, account };
    if (kind === "login") {
      find('[name="accounts-login-method"][value="browser"]').checked = true;
      selectedBrowser = getBrowserPath();
      const select = find(".accounts-login-browser-select");
      select.disabled = true;
      void populateBrowserOptions(select, invoke, t, selectedBrowser)
        .catch((error) => setFeedback("accountsFailed", { error: String(error) }, "error"))
        .finally(() => { select.disabled = false; if (action?.kind === "login") renderEditor(); });
    }
    returnFocus = document.activeElement;
    editor.hidden = false;
    setFeedback(null);
    input.value = account?.label ?? (kind === "save" ? snapshot?.accounts.find((saved) => saved.selected)?.label : null) ?? snapshot?.currentEmail?.split("@")[0] ?? "";
    renderEditor();
    dialog.showModal();
    (kind === "save" || kind === "rename" || kind === "login" ? input : find(".accounts-submit")).focus();
    if (kind === "rename") input.select();
  }

  function setQuotaLoading(visible) {
    // 保留标题栏中的切换结果提示，避免刷新时显示一整页未知额度。
    listPane.hidden = flow.hidden = headerActions.hidden = visible;
    pageHeader.querySelector(".accounts-page-context").hidden = visible;
    if (visible) {
      quotaLoadingOverlay.show(t("readingLocalData"), t("loadingQuotaDescription"));
    } else {
      management.hidden = false;
      quotaLoadingOverlay.hide();
    }
  }

  function finishQuotaLoading() {
    if (quotaLoadingOverlay.isVisible()) setQuotaLoading(false);
  }

  function showList() {
    if (notice?.target === dialogFeedback) setFeedback(null);
    action = null;
    editor.hidden = true;
    find(".accounts-device-code code").textContent = "";
    find(".accounts-device-code").hidden = true;
    renderList();
    if (dialog.open) dialog.close();
  }

  function renderEditor() {
    if (!action) return;
    const { kind, account } = action;
    editor.classList.toggle("is-login", kind === "login");
    find(".accounts-login-methods").hidden = kind !== "login" || Boolean(loginSession);
    const named = kind === "save" || kind === "rename" || (kind === "login" && !loginSession);
    find(".accounts-name-field").hidden = !named;
    input.hidden = find(".accounts-name-label").hidden = !named;
    input.required = named && kind !== "login";
    find(".accounts-name-label").textContent = t(kind === "login" ? "accountsLoginNameLabel" : "accountsNameLabel");
    input.placeholder = t(kind === "login" ? "accountsLoginNamePlaceholder" : "accountsNamePlaceholder");
    find(".accounts-target").hidden = !account;
    const progress = find(".accounts-switch-progress");
    progress.hidden = kind !== "switch" || !busy;
    if (!progress.hidden) {
      const label = t(switchStep ? "accountsSwitchApplying" : "accountsSwitchPreparing");
      progress.querySelector("span").textContent = label;
      progress.querySelector("progress").value = switchStep;
      progress.querySelector("progress").setAttribute("aria-label", label);
    }
    find(".accounts-editor-title").textContent = t(`accounts${kind[0].toUpperCase() + kind.slice(1)}Title`);
    // 常规账户操作由正文说明即可；隐藏标题仅作为弹窗的无障碍名称。
    find(".accounts-editor-title").hidden = kind !== "enable";
    find(".accounts-editor-description").textContent = t(`accounts${kind[0].toUpperCase() + kind.slice(1)}Hint`);
    if (kind === "login" && selectedLoginMethod() === "device") find(".accounts-editor-description").textContent = t("accountsLoginDeviceHint");
    if (kind === "save" && snapshot?.currentCredentialsChanged) {
      find(".accounts-editor-title").textContent = t("accountsUpdateSave");
      find(".accounts-editor-description").textContent = t("accountsCredentialsUpdateHint");
    }
    if (account) {
      find(".accounts-target strong").textContent = account.label;
      find(".accounts-target div > span").textContent = displayEmail(account.email, getEmailVisibility()) ?? t("accountsEmailUnknown");
      find(".accounts-target .accounts-avatar").textContent = [...account.label][0]?.toUpperCase() ?? "C";
    }
    const submit = find(".accounts-submit");
    submit.hidden = kind === "login" && Boolean(loginSession);
    find(".accounts-browser-picker").hidden = kind !== "login" || Boolean(loginSession);
    find(".accounts-login-browser-select").setAttribute("aria-label", t("browserSelectLabel"));
    find(".accounts-login-panel").hidden = kind !== "login";
    if (kind === "login") renderLogin();
    submit.textContent = t(busy ? "accountsWorking" : kind === "login" && selectedLoginMethod() === "device" ? "accountsLoginDeviceConfirm" : `accounts${kind[0].toUpperCase() + kind.slice(1)}Confirm`);
    if (kind === "login" && !busy && !loginSession) {
      const option = find(".accounts-login-browser-select").selectedOptions[0];
      const name = selectedBrowser ? (option?.textContent || selectedBrowser.split(/[\\/]/).pop()).replace(/^Google Chrome$/, "Chrome").replace(/^Microsoft Edge$/, "Edge") : t("browserSystemDefault");
      submit.textContent = t(selectedLoginMethod() === "device" ? "accountsDeviceWithBrowser" : "accountsAuthorizeWithBrowser", { browser: name });
    }
  }

  function button(labelKey, iconName, handler, className = "") {
    const element = document.createElement("button");
    element.type = "button";
    element.className = `accounts-row-button ${className}`;
    element.title = element.ariaLabel = t(labelKey);
    element.innerHTML = icon(iconName);
    element.addEventListener("click", handler);
    return element;
  }

  function renderList() {
    renderAccountHint();
    const selectedLabel = snapshot?.accounts.find((account) => account.selected)?.label;
    const currentLabel = selectedLabel ?? t("accountsFlowSelect");
    flow.querySelector(".accounts-flow-current-label").textContent = currentLabel;
    flow.querySelector(".accounts-flow-current-label").title = currentLabel;
    flow.querySelector(".accounts-flow-saved-count").textContent = t("accountsCount", { count: snapshot?.accounts.length ?? 0 });
    find(".accounts-save").disabled = busy || loading || !snapshot?.canSaveCurrent;
    loginButton.disabled = busy || loading || Boolean(loginSession);
    find(".accounts-reload").disabled = busy || loading;
    find(".accounts-enable").disabled = busy || loading;
    find(".accounts-count").textContent = t("accountsCount", { count: snapshot?.accounts?.length ?? 0 });
    find(".accounts-storage").hidden = !snapshot || snapshot.storageMode === "file";
    list.setAttribute("aria-busy", String(loading));
    find(".accounts-table-scroll").classList.toggle("has-accounts", !loading && Boolean(snapshot?.accounts?.length));
    list.replaceChildren();
    if (loading || !snapshot?.accounts?.length) {
      const empty = document.createElement("div");
      empty.className = "accounts-empty";
      empty.innerHTML = `<span class="accounts-empty-icon">${icon("switch")}</span><strong></strong><p></p>`;
      empty.querySelector("strong").textContent = t(loading ? "accountsLoading" : "accountsEmptyTitle");
      empty.querySelector("p").textContent = t(loading ? "accountsLoadingHint" : "accountsEmptyHint");
      list.append(empty);
      return;
    }
    const validTimestamp = (value) => Number.isFinite(value) && value > 0 && !Number.isNaN(new Date(value * 1000).getTime());
    const ordered = snapshot.accounts.map((account) => {
      const quota = quotas.find((item) => item.id === account.id);
      const renewing = validTimestamp(quota?.subscriptionRenewsAt);
      const timestamp = renewing ? quota.subscriptionRenewsAt : quota?.subscriptionActiveUntil;
      return { account, quota, renewing, timestamp: quota?.planType?.trim().toLowerCase() !== "free" && validTimestamp(timestamp) ? timestamp : null };
    }).sort((a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity));
    for (const { account, quota, renewing, timestamp } of ordered) {
      const row = document.createElement("article");
      row.className = `accounts-row${account.selected ? " is-selected" : ""}`;
      if (timestamp !== null && !renewing && getExpiryLineWidth() > 0) {
        const progress = expiryProgress(timestamp);
        if (progress !== null) {
          row.classList.add("has-expiry-progress");
          row.style.setProperty("--expiry-line-progress", `${progress}%`);
          row.style.setProperty("--expiry-line-blend", progress > 0 && progress < 100 ? "2%" : "0%");
        }
      }
      row.innerHTML = `<div class="accounts-row-identity"><span class="accounts-row-avatar"><span class="account-quota-list-avatar"></span></span><div class="accounts-row-person"><strong class="accounts-row-name"></strong><div class="accounts-row-meta"><span class="accounts-row-email">${icon("mail")}<span></span></span></div><div class="accounts-row-subscription"></div></div></div><div class="accounts-row-quotas"></div><div class="accounts-row-actions"></div>`;
      const avatar = row.querySelector(".account-quota-list-avatar");
      const person = row.querySelector(".accounts-row-person");
      const expiring = timestamp !== null && isSubscriptionExpiring(timestamp, renewing, getSubscriptionExpiryDays());
      avatar.dataset.plan = quota?.planType?.trim().toLowerCase() || "";
      avatar.textContent = quota?.planType?.trim() || t("accountPlanUnavailable");
      if (timestamp !== null) {
        const countdown = document.createElement("span");
        countdown.className = "account-quota-expiry-watermark";
        countdown.textContent = compactAvatarCountdown(timestamp * 1_000 <= Date.now()
          ? t(renewing ? "accountSubscriptionRenewalDue" : "accountSubscriptionExpired")
          : formatRelativeCountdown(timestamp));
        avatar.classList.toggle("is-expiring", expiring);
        countdown.classList.toggle("is-expiring", expiring);
        person.append(countdown);
      }
      row.querySelector("strong").textContent = account.label;
      row.querySelector("strong").title = account.label;
      const email = row.querySelector(".accounts-row-email");
      email.hidden = getEmailVisibility() === "hide";
      email.querySelector("span").textContent = displayEmail(account.email, getEmailVisibility()) || "—";
      email.title = getEmailVisibility() === "show" ? account.email ?? "" : "";
      if (account.selected) {
        const selected = document.createElement("span");
        selected.className = "visually-hidden";
        selected.textContent = t("accountsSelected");
        person.append(selected);
      }
      const quotaColumns = row.querySelector(".accounts-row-quotas");
      const windows = [...(quota?.windows || [])].sort((a, b) => (a.durationMinutes || 0) - (b.durationMinutes || 0)).slice(0, 2);
      if (quota?.success && windows.length) {
        for (const window of windows) {
          const column = document.createElement("div");
          column.className = "accounts-row-quota";
          column.innerHTML = `<small>${icon(Number(window.durationMinutes) >= 1440 ? "calendar" : "clock")}<span></span></small><strong></strong><i class="accounts-row-quota-meter" aria-hidden="true"></i>`;
          column.querySelector("small span").textContent = formatQuotaWindow(window.durationMinutes);
          const value = Number(window.remainingPercent);
          column.querySelector("strong").textContent = window.remainingPercent != null && Number.isFinite(value) ? `${Math.round(value)}%` : "—";
          column.querySelector("i").style.setProperty("--mini-progress", `${window.remainingPercent != null && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0}%`);
          const alertLevel = getAlertLevel(window.usedPercent);
          if (alertLevel) column.dataset.alertLevel = String(alertLevel);
          quotaColumns.append(column);
        }
      } else {
        quotaColumns.textContent = t("accountQuotaUnavailable");
      }
      const subscription = row.querySelector(".accounts-row-subscription");
      subscription.innerHTML = `${icon("diamond")}<span><strong></strong></span>`;
      const label = subscription.querySelector("strong");
      if (avatar.dataset.plan === "free") label.textContent = t("accountFreePlanDescription");
      else if (timestamp !== null) {
        label.textContent = formatResetAt(timestamp);
        label.classList.add("accounts-subscription-date");
        subscription.classList.toggle("is-expiring", expiring);
      } else label.textContent = t("accountSubscriptionExpiryUnknown");
      const actions = row.querySelector(".accounts-row-actions");
      const switchButton = document.createElement("button");
      switchButton.type = "button";
      switchButton.className = "accounts-button accounts-row-switch";
      switchButton.textContent = t(account.selected ? "accountsReconnect" : "accountsSwitch");
      switchButton.disabled = busy || snapshot.storageMode !== "file";
      switchButton.addEventListener("click", () => showEditor("switch", account));
      actions.append(switchButton, button("accountsRename", "edit", () => showEditor("rename", account)), button("accountsRemove", "remove", () => showEditor("remove", account), "accounts-row-remove"));
      actions.querySelectorAll("button").forEach((b) => { if (busy) b.disabled = true; });
      list.append(row);
    }
  }

  async function refresh() {
    const version = ++requestVersion;
    loading = true; renderList();
    try {
      const result = await invoke("list_saved_accounts");
      if (version === requestVersion) snapshot = result;
    } catch (error) {
      if (version === requestVersion) { snapshot = null; setFeedback("accountsFailed", { error: String(error) }, "error"); }
    } finally {
      if (version === requestVersion) { loading = false; renderList(); }
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !action || (action.kind === "login" && loginSession)) return;
    const { kind, account } = action;
    const label = input.value.trim();
    if ((kind === "save" || kind === "rename" || kind === "login") && ((!label && kind !== "login") || [...label].length > 48 || /[\u0000-\u001f\u007f]/.test(label))) {
      setFeedback("accountsNameInvalid", {}, "error"); input.focus(); return;
    }
    switchStep = 0;
    setFeedback(null); setBusy(true);
    let changed = false;
    try {
      if (kind === "login") {
        const { browserAuthUrl, deviceAuthUrl } = getAuthUrls();
        loginSession = await invoke("start_account_login", { label, method: selectedLoginMethod(), browserPath: selectedBrowser, browserAuthUrl, deviceAuthUrl });
        scheduleLoginPoll();
      } else if (kind === "switch") {
        onBeforeSwitch();
        switchStep = 1; renderEditor();
        const result = await invoke("switch_saved_account", { id: account.id });
        changed = true;
        snapshot = result.snapshot ?? snapshot;
        setQuotaLoading(true);
        onAfterSwitch({ changed: true });
        showList();
        setFeedback(
          result.restartError ? "accountsRestartFailed" : result.restarted ? "accountsSwitchToast" : "accountsSwitched",
          { name: account.label },
          result.restartError || !result.restarted ? "pending" : "success",
        );
      } else {
        const commands = { save: "save_current_account", rename: "rename_saved_account", remove: "remove_saved_account", enable: "enable_account_file_storage" };
        snapshot = await invoke(commands[kind], { ...(account ? { id: account.id } : {}), ...(kind === "save" || kind === "rename" ? { label } : {}) });
        showList(); setFeedback(kind === "remove" ? "accountsRemoved" : kind === "enable" ? "accountsFileEnabled" : "accountsSaved");
        onAccountsChanged();
      }
    } catch (error) {
      if (kind === "switch") {
        if (changed) {
          finishQuotaLoading();
          showList();
          setFeedback("accountsSyncFailed", { name: account.label }, "pending");
        } else {
          setFeedback("accountsSwitchFailed", {}, "error");
          onAfterSwitch({ changed: false });
        }
      } else {
        setFeedback("accountsFailed", { error: String(error) }, "error");
      }
    } finally {
      setBusy(false);
      if (action) (action.kind === "login" ? loginSession ? find(".accounts-cancel") : input : action.kind === "save" || action.kind === "rename" ? input : find(".accounts-submit")).focus();
      else find(".accounts-save").focus();
    }
  }

  function selectedLoginMethod() {
    return loginSession?.method ?? find('[name="accounts-login-method"]:checked')?.value ?? "browser";
  }

  function renderLogin() {
    const phase = loginSession?.phase ?? "ready";
    const waiting = phase === "waiting";
    const saving = phase === "saving";
    const device = selectedLoginMethod() === "device";
    const panel = find(".accounts-login-panel");
    panel.dataset.phase = phase;
    find(".accounts-login-status").textContent = t(saving ? "accountsLoginSaving" : waiting ? device ? "accountsDeviceWaiting" : "accountsLoginWaiting" : loginSession ? "accountsLoginPreparing" : device ? "accountsDeviceReady" : "accountsLoginReady");
    find(".accounts-login-detail").textContent = t(waiting ? device ? "accountsDeviceWaitingHint" : "accountsLoginWaitingHint" : "accountsLoginLocalHint");
    const codePanel = find(".accounts-device-code");
    codePanel.hidden = !device || !waiting || !loginSession?.userCode;
    codePanel.querySelector("code").textContent = codePanel.hidden ? "" : loginSession.userCode;
    codePanel.querySelector("span").textContent = t("accountsDeviceCodeLabel");
    find(".accounts-device-copy").textContent = t("copy");
    find(".accounts-device-copy").ariaLabel = t("accountsDeviceCopyLabel");
    find(".accounts-device-copy").disabled = busy;
    const steps = [device ? "accountsDeviceStepCode" : "accountsLoginStepName", "accountsLoginStepBrowser", "accountsLoginStepSave"];
    panel.querySelectorAll("li").forEach((step, index) => {
      step.textContent = t(steps[index]);
      const currentStep = saving ? 2 : waiting ? 1 : 0;
      step.classList.toggle("is-current", index === currentStep);
      step.classList.toggle("is-done", index < currentStep);
      if (index === currentStep) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
    const browser = find(".accounts-login-browser");
    browser.hidden = !waiting;
    browser.textContent = t(device ? "accountsDeviceOpen" : "accountsLoginReopen");
    browser.disabled = busy;
    find(".accounts-cancel").textContent = t(loginSession ? "accountsLoginCancel" : "accountsCancel");
  }

  function scheduleLoginPoll() {
    window.clearTimeout(loginTimer);
    if (loginSession) loginTimer = window.setTimeout(pollLogin, LOGIN_POLL_INTERVAL_MS);
  }

  async function pollLogin() {
    const sessionId = loginSession?.sessionId;
    if (!sessionId) return;
    try {
      const status = await invoke("read_account_login", { sessionId });
      if (loginSession?.sessionId !== sessionId || busy) return;
      const phaseChanged = loginSession.phase !== status.phase;
      loginSession = status;
      if (status.phase === "waiting" && status.error) setFeedback("accountsFailed", { error: status.error }, "error");
      if (["completed", "failed", "cancelled"].includes(status.phase)) {
        loginSession = null;
        if (status.phase === "completed") {
          showList();
          setFeedback(status.error ? "accountsLoginCleanup" : "accountsLoginSaved", {}, status.error ? "pending" : "success");
          void refresh();
          onAccountsChanged();
          return;
        } else if (status.phase === "failed") {
          setFeedback("accountsFailed", { error: status.error }, "error");
        }
      }
      // 阶段不变时避免反复重绘 aria-live 与列表，减少读屏重复播报和焦点干扰。
      if (phaseChanged) renderEditor();
      if (!loginSession) renderList();
    } catch {
      if (loginSession?.sessionId === sessionId) setFeedback("accountsLoginStatusFailed", {}, "error");
    } finally {
      scheduleLoginPoll();
    }
  }

  async function closeEditor() {
    if (busy) return;
    if (loginSession) {
      const sessionId = loginSession.sessionId;
      setBusy(true);
      window.clearTimeout(loginTimer);
      try {
        await invoke("cancel_account_login", { sessionId });
        // 若取消与保存同时发生，仍以服务端结果为准，保留已完成的账户。
        const status = await invoke("read_account_login", { sessionId });
        loginSession = null;
        await refresh();
        showList();
        if (status.phase === "completed") {
          setFeedback("accountsLoginSaved");
          onAccountsChanged();
        }
      } catch (error) {
        setFeedback("accountsFailed", { error: String(error) }, "error");
        scheduleLoginPoll();
      } finally { setBusy(false); }
    } else showList();
  }

  function updateLanguage() {
    if (quotaLoadingOverlay.isVisible()) quotaLoadingOverlay.setMessage(t("readingLocalData"), t("loadingQuotaDescription"));
    flow.querySelectorAll("[data-account-flow-i18n]").forEach((element) => {
      element.textContent = t(element.dataset.accountFlowI18n);
      if (element.classList.contains("accounts-flow-note")) element.title = element.textContent;
    });
    flowHint.setAttribute("aria-label", t("accountsFlowLocal"));
    flowHint.dataset.tooltip = t("accountsFlowLocal");
    triggers.forEach((button) => { button.querySelector("span").textContent = t("accountsManage"); });
    find(".accounts-intro").textContent = t("accountsIntro");
    find(".accounts-save span").textContent = t("accountsSave");
    loginButton.querySelector("span").textContent = t("accountsLoginTitle");
    find("#accounts-login-method-label").textContent = t("accountsLoginMethodLabel");
    find('[data-login-method="browser"]').textContent = t("accountsLoginMethodBrowser");
    find('[data-login-method="device"]').textContent = t("accountsLoginMethodDevice");
    find(".accounts-page-context h3").textContent = t("accountsListTitle");
    find(".accounts-reload").title = find(".accounts-reload").ariaLabel = t("refresh");
    find(".accounts-footer span").textContent = t("accountsLocalHint");
    find(".accounts-footer").setAttribute("aria-label", t("accountsLocalHint"));
    find(".accounts-footer").dataset.tooltip = t("accountsLocalHint");
    find(".accounts-storage p").textContent = t("accountsStorageHint");
    find(".accounts-enable").textContent = t("accountsEnable");
    find(".accounts-name-label").textContent = t("accountsNameLabel");
    input.placeholder = t("accountsNamePlaceholder");
    find(".accounts-back span").textContent = t("accountsBack");
    find(".accounts-cancel").textContent = t("accountsCancel");
    renderCloseIconButton(find(".accounts-close"), { label: t("accountsClose") });
    if (notice) setFeedback(notice.key, notice.values, notice.kind, notice.target);
    renderList(); renderEditor();
  }

  triggers.forEach((button) => {
    button.setAttribute("aria-controls", page.id);
    button.addEventListener("click", () => {
      onOpen();
      page.focus();
    });
  });
  find(".accounts-close").addEventListener("click", () => { void closeEditor(); });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); void closeEditor(); });
  dialog.addEventListener("close", () => {
    if (notice?.target === dialogFeedback) setFeedback(null);
    action = null;
    editor.hidden = true;
    const target = returnFocus?.isConnected ? returnFocus : find(".accounts-save");
    if (!target.disabled) target.focus();
  });
  find(".accounts-save").addEventListener("click", () => showEditor("save"));
  loginButton.addEventListener("click", () => {
    showEditor("login");
    input.value = "";
    input.focus();
  });
  find(".accounts-login-browser").addEventListener("click", async () => {
    if (!loginSession || busy) return;
    const browser = find(".accounts-login-browser");
    browser.disabled = true;
    try { await invoke("open_account_login_page", { sessionId: loginSession.sessionId }); setFeedback("accountsLoginOpened"); }
    catch (error) { setFeedback("accountsFailed", { error: String(error) }, "error"); }
    finally { browser.disabled = false; }
  });
  find(".accounts-login-methods").addEventListener("change", () => { setFeedback(null); renderEditor(); });
  find(".accounts-login-browser-select").addEventListener("change", (event) => {
    selectedBrowser = event.currentTarget.value;
    if (action?.kind === "login" && !busy && !loginSession) editor.requestSubmit();
  });
  find(".accounts-device-copy").addEventListener("click", async () => {
    if (!loginSession?.userCode || busy) return;
    const sessionId = loginSession.sessionId;
    try {
      await navigator.clipboard.writeText(loginSession.userCode);
      if (loginSession?.sessionId === sessionId) setFeedback("accountsDeviceCopied");
    } catch {
      if (loginSession?.sessionId === sessionId) setFeedback("copyFailedLong", {}, "error");
    }
  });
  find(".accounts-reload").addEventListener("click", () => { setFeedback(null); void refresh(); });
  find(".accounts-enable").addEventListener("click", () => showEditor("enable"));
  find(".accounts-cancel").addEventListener("click", () => { void closeEditor(); });
  find(".accounts-back").addEventListener("click", () => { void closeEditor(); });
  editor.addEventListener("submit", submit);
  updateLanguage();
  return {
    updateLanguage,
    checkCurrentAccount,
    finishQuotaLoading,
    setQuotas: (items) => {
      quotas = items;
      if (snapshot && !busy) renderList();
      if (items.length) finishQuotaLoading();
    },
    activate: () => { if (!busy) { setFeedback(null); void refresh(); } },
  };
}
