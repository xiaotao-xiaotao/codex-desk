import { renderCloseIconButton } from "../utils/close-icon-button.js";
import { populateBrowserOptions } from "../utils/browser-options.js";
import { validRetryMultipliers, normalizeSettings } from "../features/settings-controller.js";

const SAVE_SUCCESS_DURATION_MS = 3_000;

export function createSettingsDialogView({ t, invoke, getSettings, onSave, onReadStoragePath }) {
  const openButton = document.querySelector("#settings-button");
  const dialog = document.querySelector("#settings-dialog");
  const closeButton = document.querySelector("#settings-close");
  const form = document.querySelector("#settings-form");
  const tabList = dialog.querySelector(".settings-tabs");
  const panels = [...dialog.querySelectorAll("[data-settings-category]")];
  // 面板是分类的唯一声明来源，新增分类无需同步维护导航或切页分支。
  const tabs = panels.map((panel) => {
    const tab = document.createElement("button");
    tab.id = `settings-tab-${panel.dataset.settingsCategory}`;
    tab.className = "settings-tab";
    tab.type = "button";
    tab.dataset.settingsTab = panel.dataset.settingsCategory;
    tab.dataset.settingsLabel = panel.dataset.settingsLabel;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panel.id);
    panel.setAttribute("aria-labelledby", tab.id);
    return tab;
  });
  tabList.replaceChildren(...tabs);
  const body = dialog.querySelector(".settings-body");
  // 与样式中的窄窗口断点保持一致，键盘方向和无障碍声明随布局切换。
  const compactLayout = window.matchMedia("(max-width: 600px)");
  const proxyModes = [...document.querySelectorAll('input[name="proxyMode"]')];
  const proxyUrl = document.querySelector("#settings-proxy-url");
  const proxyAddress = document.querySelector("#settings-proxy-address");
  const proxyError = document.querySelector("#settings-proxy-error");
  const refreshInterval = document.querySelector("#settings-refresh-interval");
  const retryMaxInterval = document.querySelector("#settings-retry-max");
  const retryMultipliers = document.querySelector("#settings-retry-multipliers");
  const windowWidth = document.querySelector("#settings-window-width");
  const windowHeight = document.querySelector("#settings-window-height");
  const expiryLineWidth = document.querySelector("#settings-expiry-line-width");
  const watermarkSize = document.querySelector("#settings-watermark-size");
  const watermarkOffset = document.querySelector("#settings-watermark-offset");
  const expiryLineUsedColor = document.querySelector("#settings-expiry-line-used");
  const expiryLineRemainingColor = document.querySelector("#settings-expiry-line-remaining");
  const creditExpiryDays = document.querySelector("#settings-credit-expiry-days");
  const subscriptionExpiryDays = document.querySelector("#settings-subscription-expiry-days");
  const resetPageUrl = document.querySelector("#settings-reset-page-url");
  const resetNewsUrl = document.querySelector("#settings-reset-news-url");
  const browserAuthUrl = document.querySelector("#settings-browser-auth-url");
  const deviceAuthUrl = document.querySelector("#settings-device-auth-url");
  const browserSelect = document.querySelector("#settings-browser");
  let selectedBrowser = "";
  const emailVisibilityOptions = [...document.querySelectorAll('input[name="emailVisibility"]')];
  const thresholdInputs = [
    document.querySelector("#settings-quota-threshold-1"),
    document.querySelector("#settings-quota-threshold-2"),
    document.querySelector("#settings-quota-threshold-3"),
  ];
  const colorInputs = [...dialog.querySelectorAll(".settings-threshold-color")];
  let initialColors = [];
  const expiryColorInputs = [document.querySelector("#settings-credit-expiry-color"), document.querySelector("#settings-subscription-expiry-color")];
  let initialExpiryColors = [];
  const alertButtonColor = document.querySelector("#settings-alert-button-color");
  let initialAlertButtonColor = "";
  let resetColorValues = new Map();
  const colorValues = [...dialog.querySelectorAll("[data-color-for]")];
  const cancelButton = document.querySelector("#settings-cancel");
  const saveButton = document.querySelector("#settings-save");
  const status = document.querySelector("#settings-status");
  const statusMessage = document.querySelector("#settings-status-message");
  const storageHint = document.querySelector("#settings-storage-hint");
  let storagePath = null;
  let storageError = null;

  function clampNumberInput(input, clampPositiveMinimum = false) {
    if (!(input instanceof HTMLInputElement) || input.type !== "number" || input.value === "") return false;
    const value = input.valueAsNumber;
    if (!Number.isFinite(value)) return false;
    const min = input.min === "" ? -Infinity : Number(input.min);
    const max = input.max === "" ? Infinity : Number(input.max);
    // 正数下限可能是多位数，输入过程中保留前缀，失焦后再修正。
    const clamped = Math.min(max, min <= 0 || clampPositiveMinimum ? Math.max(min, value) : value);
    if (clamped === value) return false;
    input.value = String(clamped);
    return true;
  }

  // 在预览监听器之前修正范围，使数字输入和预览同步。
  form.addEventListener("input", (event) => clampNumberInput(event.target), true);
  form.addEventListener("blur", (event) => {
    if (clampNumberInput(event.target, true)) event.target.dispatchEvent(new Event("input", { bubbles: true }));
  }, true);
  let readingStoragePath = false;
  let saving = false;
  let statusTimer = null;
  let activeTab = tabs[0]?.dataset.settingsTab;
  const disabledStates = new Map();

  function selectedProxyMode() {
    return proxyModes.find((input) => input.checked)?.value ?? "system";
  }

  function validProxyAddress() {
    try {
      const url = new URL(proxyUrl.value.trim());
      return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname)
        && !url.username && !url.password && (!url.pathname || url.pathname === "/")
        && !url.search && !url.hash;
    } catch { return false; }
  }

  function renderProxyMode() {
    const mode = selectedProxyMode();
    proxyAddress.hidden = mode !== "custom";
    proxyUrl.disabled = mode !== "custom" || saving;
    proxyError.hidden = true;
    proxyUrl.removeAttribute("aria-invalid");
  }

  function selectTab(name, focus = false) {
    const selected = tabs.find((tab) => tab.dataset.settingsTab === name);
    if (!selected) return;
    activeTab = name;
    tabs.forEach((tab) => {
      const active = tab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    panels.forEach((panel) => { panel.hidden = panel.id !== selected.getAttribute("aria-controls"); });
    // 分页只改变可见区域，不重填表单，未保存的修改在各页间保留。
    body.scrollTop = 0;
    if (focus) selected.focus();
    revealTab(selected);
  }

  function revealTab(selected) {
    if (!dialog.open || !selected) return;
    // 只滚动分类栏，避免 scrollIntoView 连带移动内容区或整个弹窗。
    const tabRect = selected.getBoundingClientRect();
    const listRect = tabList.getBoundingClientRect();
    if (compactLayout.matches) {
      if (tabRect.left < listRect.left) tabList.scrollLeft += tabRect.left - listRect.left;
      else if (tabRect.right > listRect.right) tabList.scrollLeft += tabRect.right - listRect.right;
    } else {
      if (tabRect.top < listRect.top) tabList.scrollTop += tabRect.top - listRect.top;
      else if (tabRect.bottom > listRect.bottom) tabList.scrollTop += tabRect.bottom - listRect.bottom;
    }
  }

  function updateNavigationLayout() {
    tabList.setAttribute("aria-orientation", compactLayout.matches ? "horizontal" : "vertical");
    revealTab(tabs.find((tab) => tab.dataset.settingsTab === activeTab));
  }

  function focusField(field) {
    const panel = field.closest("[data-settings-category]");
    if (panel) selectTab(panel.dataset.settingsCategory);
    field.focus();
  }

  function renderIntervalOptions() {
    const selected = refreshInterval.value;
    refreshInterval.replaceChildren(...[180, 300, 600, 1200].map((value) => {
      const option = document.createElement("option");
      option.value = String(value);
      option.textContent = t("settingsRetryMinutes", { count: value / 60 });
      return option;
    }));
    refreshInterval.value = selected || "180";
    const retrySelected = retryMaxInterval.value;
    retryMaxInterval.replaceChildren(...[300, 600, 1200, 1800, 3600].map((value) => {
      const option = document.createElement("option");
      option.value = String(value);
      option.textContent = t("settingsRetryMinutes", { count: value / 60 });
      return option;
    }));
    retryMaxInterval.value = retrySelected || "300";
  }

  function setBusy(busy) {
    saving = busy;
    form.setAttribute("aria-busy", String(busy));
    if (busy) {
      // 自动覆盖新增字段，并保留原先因业务条件禁用的控件状态。
      dialog.querySelectorAll("input, select, textarea, button, fieldset").forEach((control) => {
        if (control.matches("[data-settings-tab]")) return;
        disabledStates.set(control, control.disabled);
        control.disabled = true;
      });
    } else {
      disabledStates.forEach((disabled, control) => { control.disabled = disabled; });
      disabledStates.clear();
    }
  }

  function showStatus(message = "", kind = "normal") {
    // 新反馈先清除旧计时器，避免上次成功提示的自动隐藏误清除保存错误。
    clearTimeout(statusTimer);
    statusTimer = null;
    statusMessage.textContent = message;
    status.dataset.kind = kind;
    status.hidden = !message;
    if (kind === "success") statusTimer = setTimeout(() => showStatus(), SAVE_SUCCESS_DURATION_MS);
  }

  function fillForm() {
    const settings = getSettings();
    resetColorValues.clear();
    proxyModes.forEach((input) => { input.checked = input.value === settings.proxyMode; });
    proxyUrl.value = settings.proxyUrl;
    renderProxyMode();
    refreshInterval.value = String(settings.refreshIntervalSeconds);
    retryMaxInterval.value = String(settings.retryMaxIntervalSeconds);
    retryMultipliers.value = settings.retryMultipliers.join(", ");
    windowWidth.value = String(settings.windowWidth);
    windowHeight.value = String(settings.windowHeight);
    expiryLineWidth.value = String(settings.expiryLineWidth);
    watermarkSize.value = String(settings.expiryWatermarkSize);
    watermarkOffset.value = String(settings.expiryWatermarkOffset);
    watermarkSize.dispatchEvent(new Event("input"));
    expiryLineUsedColor.value = settings.expiryLineUsedColor;
    expiryLineRemainingColor.value = settings.expiryLineRemainingColor;
    [expiryLineUsedColor, expiryLineRemainingColor].forEach((input) => input.dispatchEvent(new Event("input")));
    expiryLineWidth.dispatchEvent(new Event("input"));
    creditExpiryDays.value = String(settings.creditExpiryDays);
    subscriptionExpiryDays.value = String(settings.subscriptionExpiryDays);
    resetPageUrl.value = settings.resetPageUrl;
    resetNewsUrl.value = settings.resetNewsUrl;
    browserAuthUrl.value = settings.browserAuthUrl;
    deviceAuthUrl.value = settings.deviceAuthUrl;
    selectedBrowser = settings.browserPath;
    emailVisibilityOptions.forEach((input) => { input.checked = input.value === settings.emailVisibility; });
    thresholdInputs.forEach((input, index) => {
      input.value = String(settings.quotaAlertThresholds[index]);
    });
    colorInputs.forEach((input) => { input.value = getComputedStyle(input).getPropertyValue("--quota-color").trim(); });
    initialColors = colorInputs.map((input) => input.value);
    expiryColorInputs.forEach((input) => { input.value = getComputedStyle(input).getPropertyValue("--expiry-color").trim(); });
    initialExpiryColors = expiryColorInputs.map((input) => input.value);
    alertButtonColor.value = getComputedStyle(alertButtonColor).getPropertyValue("--button-color").trim();
    initialAlertButtonColor = alertButtonColor.value;
    alertButtonColor.dispatchEvent(new Event("input"));
    colorInputs.forEach((input) => input.dispatchEvent(new Event("input")));
    expiryColorInputs.forEach((input) => input.dispatchEvent(new Event("input")));
    thresholdInputs.forEach((input) => input.dispatchEvent(new Event("input")));
    [creditExpiryDays, subscriptionExpiryDays].forEach((input) => input.dispatchEvent(new Event("input")));
    showStatus();
  }

  function readQuotaAlertThresholds() {
    const thresholds = thresholdInputs.map((input) => Number(input.value));
    const valid = thresholds.every((threshold) => Number.isInteger(threshold) && threshold >= 1 && threshold <= 100)
      && thresholds.every((threshold, index) => index === 0 || thresholds[index - 1] < threshold);
    return valid ? thresholds : null;
  }

  function renderStorageHint() {
    storageHint.textContent = storagePath
      ? t("settingsStorageHint", { path: storagePath })
      : storageError ? t("settingsStorageReadFailed") : t("settingsStorageLoading");
    storageHint.title = storageError ?? storageHint.textContent;
  }

  async function readStoragePath() {
    if (storagePath || readingStoragePath) return;
    readingStoragePath = true;
    storageError = null;
    renderStorageHint();
    try {
      storagePath = await onReadStoragePath();
    } catch (error) {
      storageError = String(error);
    } finally {
      readingStoragePath = false;
      renderStorageHint();
    }
  }

  function open() {
    fillForm();
    browserSelect.disabled = true;
    saveButton.disabled = true;
    void populateBrowserOptions(browserSelect, invoke, t, selectedBrowser)
      .catch((error) => showStatus(t("settingsSaveFailed", { error: String(error) }), "error"))
      .finally(() => { browserSelect.disabled = false; saveButton.disabled = false; });
    void readStoragePath();
    if (!dialog.open) dialog.showModal();
    selectTab(activeTab);
    panels.find((panel) => !panel.hidden)?.querySelector("input, select, button")?.focus();
  }

  function updateLanguage() {
    document.querySelector("#settings-email-label").textContent = t("settingsEmailVisibility");
    document.querySelector("#settings-email-show").textContent = t("settingsEmailShow");
    document.querySelector("#settings-email-mask").textContent = t("settingsEmailMask");
    document.querySelector("#settings-email-hide").textContent = t("settingsEmailHide");
    openButton.title = openButton.ariaLabel = t("openSettings");
    renderCloseIconButton(closeButton, { label: t("closeSettings") });
    document.querySelector("#settings-title").textContent = t("settingsTitle");
    document.querySelector("#settings-intro").textContent = t("settingsLayoutIntro");
    tabList.setAttribute("aria-label", t("settingsCategoryLabel"));
    tabs.forEach((tab) => { tab.textContent = t(tab.dataset.settingsLabel); });
    dialog.querySelectorAll("[data-settings-layout-i18n]").forEach((element) => { element.textContent = t(element.dataset.settingsLayoutI18n); });
    dialog.querySelector(".settings-reset-all").title = dialog.querySelector(".settings-reset-all").ariaLabel = t("settingsResetAllDefaults");
    dialog.querySelectorAll(".settings-reset:not(.settings-reset-all)").forEach((button) => { button.title = button.ariaLabel = t("settingsResetDefault"); });
    renderStorageHint();
    document.querySelector("#settings-refresh-label").textContent = t("settingsRefreshInterval");
    document.querySelector("#settings-refresh-hint").textContent = t("settingsRefreshIntervalHint");
    document.querySelector("#settings-quota-thresholds-label").textContent = t("settingsQuotaAlertThresholds");
    document.querySelector("#settings-quota-thresholds-hint").textContent = `（${t("settingsQuotaAlertThresholdsHint")}）`;
    document.querySelector("#settings-quota-threshold-low").textContent = t("settingsQuotaAlertThresholdLow");
    document.querySelector("#settings-quota-threshold-medium").textContent = t("settingsQuotaAlertThresholdMedium");
    document.querySelector("#settings-quota-threshold-high").textContent = t("settingsQuotaAlertThresholdHigh");
    colorInputs.forEach((input, index) => { input.ariaLabel = t("settingsQuotaAlertColor", { level: t(["settingsQuotaAlertThresholdLow", "settingsQuotaAlertThresholdMedium", "settingsQuotaAlertThresholdHigh"][index]) }); });
    expiryColorInputs.forEach((input, index) => { input.ariaLabel = t("settingsQuotaAlertColor", { level: t(["settingsCreditExpiryDays", "settingsSubscriptionExpiryDays"][index]) }); });
    alertButtonColor.ariaLabel = t("settingsAlertButtonColor");
    expiryLineUsedColor.ariaLabel = t("settingsExpiryUsedColor");
    expiryLineRemainingColor.ariaLabel = t("settingsExpiryRemainingColor");
    colorValues.forEach((input) => { input.ariaLabel = `${document.getElementById(input.dataset.colorFor).ariaLabel} (HEX)`; });
    cancelButton.textContent = t("settingsCancel");
    saveButton.textContent = t("settingsSave");
    renderIntervalOptions();
    renderProxyMode();
  }

  colorValues.forEach((textInput) => {
    const picker = document.getElementById(textInput.dataset.colorFor);
    picker.addEventListener("input", () => { textInput.value = picker.value; textInput.parentElement.style.setProperty("--swatch-color", picker.value); });
    textInput.addEventListener("input", () => {
      if (/^#[0-9a-f]{6}$/i.test(textInput.value)) {
        picker.value = textInput.value;
        picker.dispatchEvent(new Event("input"));
      }
    });
  });
  const expiryLinePreview = dialog.querySelector(".settings-expiry-line-preview");
  function renderExpiryLinePreview() {
    expiryLinePreview.style.setProperty("--preview-width", `${expiryLineWidth.checkValidity() ? expiryLineWidth.value : 0}px`);
    expiryLinePreview.style.setProperty("--preview-used", expiryLineUsedColor.value);
    expiryLinePreview.style.setProperty("--preview-remaining", expiryLineRemainingColor.value);
  }
  [expiryLineWidth, expiryLineUsedColor, expiryLineRemainingColor].forEach((input) => input.addEventListener("input", renderExpiryLinePreview));
  const watermarkPreview = dialog.querySelector(".settings-watermark-preview");
  const watermarkPreviewText = watermarkPreview.querySelector(".settings-watermark-preview-text");
  function renderWatermarkPreview() {
    const size = watermarkSize.checkValidity() ? Number(watermarkSize.value) : 0;
    const offset = watermarkOffset.checkValidity() ? Number(watermarkOffset.value) : 0;
    watermarkPreview.style.setProperty("--preview-watermark-size", `${size}px`);
    watermarkPreview.style.setProperty("--preview-watermark-offset", `${offset}px`);
    watermarkPreview.style.setProperty("--preview-watermark-color", expiryColorInputs[1].value);
    watermarkPreviewText.hidden = size === 0;
  }
  [watermarkSize, watermarkOffset, expiryColorInputs[1]].forEach((input) => input.addEventListener("input", renderWatermarkPreview));
  function resetSettings(group) {
    const defaults = normalizeSettings({});
    const setValue = (input, value) => {
      input.value = String(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const resetColor = (input, variable, property) => {
      input.style.setProperty(variable, "initial");
      const color = getComputedStyle(input).getPropertyValue(property).trim();
      input.style.removeProperty(variable);
      setValue(input, color);
      resetColorValues.set(input, input.value);
    };
    if (group === "page") {
      const panel = panels.find((item) => item.dataset.settingsCategory === activeTab);
      panel.querySelectorAll("[data-reset-settings]").forEach((button) => resetSettings(button.dataset.resetSettings));
      return;
    }
    if (group === "refresh") setValue(refreshInterval, defaults.refreshIntervalSeconds);
    if (group === "retry_max") setValue(retryMaxInterval, defaults.retryMaxIntervalSeconds);
    if (group === "retry_multipliers") setValue(retryMultipliers, defaults.retryMultipliers.join(", "));
    if (group === "window_size") {
      setValue(windowWidth, defaults.windowWidth);
      setValue(windowHeight, defaults.windowHeight);
    }
    if (group === "proxy") {
      proxyModes.forEach((input) => { input.checked = input.value === defaults.proxyMode; });
      setValue(proxyUrl, defaults.proxyUrl);
      renderProxyMode();
    }
    if (group === "browser") {
      selectedBrowser = defaults.browserPath;
      setValue(browserSelect, selectedBrowser);
    }
    if (group === "reset_page") setValue(resetPageUrl, defaults.resetPageUrl);
    if (group === "reset_news") setValue(resetNewsUrl, defaults.resetNewsUrl);
    if (group === "browser_auth") setValue(browserAuthUrl, defaults.browserAuthUrl);
    if (group === "device_auth") setValue(deviceAuthUrl, defaults.deviceAuthUrl);
    if (group === "email") emailVisibilityOptions.forEach((input) => { input.checked = input.value === defaults.emailVisibility; });
    if (group === "all" || group === "thresholds") {
      thresholdInputs.forEach((input, index) => setValue(input, defaults.quotaAlertThresholds[index]));
      colorInputs.forEach((input, index) => resetColor(input, `--alert-color-${index + 1}`, "--quota-color"));
    }
    if (group === "all" || group === "line") {
      setValue(expiryLineWidth, defaults.expiryLineWidth);
      setValue(expiryLineUsedColor, defaults.expiryLineUsedColor);
      setValue(expiryLineRemainingColor, defaults.expiryLineRemainingColor);
    }
    if (group === "all" || group === "watermark") {
      setValue(watermarkSize, defaults.expiryWatermarkSize);
      setValue(watermarkOffset, defaults.expiryWatermarkOffset);
    }
    if (group === "all" || group === "credit") {
      setValue(creditExpiryDays, defaults.creditExpiryDays);
      resetColor(expiryColorInputs[0], "--credit-expiry-color", "--expiry-color");
    }
    if (group === "all" || group === "subscription") {
      setValue(subscriptionExpiryDays, defaults.subscriptionExpiryDays);
      resetColor(expiryColorInputs[1], "--subscription-expiry-color", "--expiry-color");
    }
    if (group === "all" || group === "button") resetColor(alertButtonColor, "--quota-alert-button-color", "--button-color");
    showStatus();
  }
  dialog.querySelectorAll("[data-reset-settings]").forEach((button) => {
    button.addEventListener("click", () => resetSettings(button.dataset.resetSettings));
  });
  openButton.addEventListener("click", open);
  alertButtonColor.addEventListener("input", () => alertButtonColor.closest(".settings-alert-button-preview").style.setProperty("--preview-color", alertButtonColor.value));
  browserSelect.addEventListener("change", () => { selectedBrowser = browserSelect.value; });
  colorInputs.forEach((input) => input.addEventListener("input", () => input.closest(".settings-threshold-item").style.setProperty("--preview-color", input.value)));
  expiryColorInputs.forEach((input) => input.addEventListener("input", () => input.closest(".settings-expiry-control").style.setProperty("--preview-color", input.value)));
  thresholdInputs.forEach((input) => input.addEventListener("input", () => input.closest(".settings-threshold-item").style.setProperty("--threshold-progress", `${Math.min(100, Math.max(0, Number(input.value) || 0))}%`)));
  [creditExpiryDays, subscriptionExpiryDays].forEach((input) => input.addEventListener("input", () => {
    const max = Number(input.max);
    input.closest(".settings-expiry-control").style.setProperty("--expiry-progress", `${Math.min(max, Math.max(0, Number(input.value) || 0)) / max * 100}%`);
  }));
  proxyModes.forEach((input) => input.addEventListener("change", renderProxyMode));
  proxyUrl.addEventListener("input", () => {
    proxyError.hidden = true;
    proxyUrl.removeAttribute("aria-invalid");
  });
  cancelButton.addEventListener("click", () => { if (!saving) dialog.close(); });
  closeButton.addEventListener("click", () => { if (!saving) dialog.close(); });
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => selectTab(tab.dataset.settingsTab));
    tab.addEventListener("keydown", (event) => {
      let target;
      if (event.key === (compactLayout.matches ? "ArrowRight" : "ArrowDown")) target = (index + 1) % tabs.length;
      else if (event.key === (compactLayout.matches ? "ArrowLeft" : "ArrowUp")) target = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") target = 0;
      else if (event.key === "End") target = tabs.length - 1;
      else return;
      event.preventDefault();
      selectTab(tabs[target].dataset.settingsTab, true);
    });
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving) return;
    showStatus();
    if (selectedProxyMode() === "custom" && !validProxyAddress()) {
      proxyError.textContent = t("settingsProxyInvalid");
      proxyError.hidden = false;
      proxyUrl.setAttribute("aria-invalid", "true");
      focusField(proxyUrl);
      return;
    }
    const parts = retryMultipliers.value.trim().split(/[,，、]/).map((part) => part.trim());
    const multipliers = parts.map(Number);
    if (parts.some((part) => !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(part)) || !validRetryMultipliers(multipliers)) {
      showStatus(t("settingsRetryMultipliersInvalid"), "error");
      focusField(retryMultipliers);
      return;
    }
    for (const input of [windowWidth, windowHeight]) {
      if (!input.checkValidity()) {
        showStatus(t("settingsWindowSizeInvalid"), "error");
        focusField(input);
        return;
      }
    }
    if (!expiryLineWidth.checkValidity()) {
      showStatus(t("settingsExpiryLineWidthInvalid"), "error");
      focusField(expiryLineWidth);
      return;
    }
    for (const input of [watermarkSize, watermarkOffset]) {
      if (!input.checkValidity()) {
        showStatus(t(input === watermarkSize ? "settingsWatermarkSizeInvalid" : "settingsWatermarkOffsetInvalid"), "error");
        focusField(input);
        return;
      }
    }
    const invalidColor = colorValues.find((input) => !/^#[0-9a-f]{6}$/i.test(input.value));
    if (invalidColor) {
      showStatus(t("settingsColorInvalid"), "error");
      focusField(invalidColor);
      return;
    }
    const quotaAlertThresholds = readQuotaAlertThresholds();
    if (!quotaAlertThresholds) {
      showStatus(t("settingsQuotaAlertThresholdInvalid"), "error");
      focusField(thresholdInputs.find((input) => !input.checkValidity()) ?? thresholdInputs[0]);
      return;
    }
    for (const input of [creditExpiryDays, subscriptionExpiryDays]) {
      if (!input.checkValidity()) {
        showStatus(t("settingsCreditExpiryDaysInvalid"), "error");
        focusField(input);
        return;
      }
    }
    for (const input of [resetPageUrl, resetNewsUrl]) {
      const value = input.value.trim();
      try {
        const url = value ? new URL(value) : null;
        if (url && (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password)) throw new Error();
      } catch {
        showStatus(t("settingsLinksInvalid"), "error");
        focusField(input);
        return;
      }
    }
    for (const [input, path] of [[browserAuthUrl, "/oauth/authorize"], [deviceAuthUrl, "/codex/device"]]) {
      try {
        const url = new URL(input.value.trim());
        if (url.protocol !== "https:" || url.hostname !== "auth.openai.com" || url.port || url.username || url.password || url.pathname !== path || url.hash || [...url.searchParams.keys()].some((key) => key !== "ui_locales")) throw new Error();
      } catch {
        showStatus(t("settingsAuthUrlInvalid"), "error");
        focusField(input);
        return;
      }
    }
    setBusy(true);
    showStatus(t("settingsSaving"));
    try {
      await onSave({
        emailVisibility: emailVisibilityOptions.find((input) => input.checked)?.value ?? "show",
        proxyMode: selectedProxyMode(),
        proxyUrl: proxyUrl.value.trim(),
        refreshIntervalSeconds: Number(refreshInterval.value),
        retryMaxIntervalSeconds: Number(retryMaxInterval.value),
        retryMultipliers: multipliers,
        windowWidth: Number(windowWidth.value),
        windowHeight: Number(windowHeight.value),
        quotaAlertThresholds,
        quotaAlertColors: colorInputs.map((input, index) => resetColorValues.get(input) === input.value ? null : input.value === initialColors[index] ? getSettings().quotaAlertColors[index] : input.value),
        quotaAlertButtonColor: resetColorValues.get(alertButtonColor) === alertButtonColor.value ? null : alertButtonColor.value === initialAlertButtonColor ? getSettings().quotaAlertButtonColor : alertButtonColor.value,
        expiryLineWidth: Number(expiryLineWidth.value),
        expiryWatermarkSize: Number(watermarkSize.value),
        expiryWatermarkOffset: Number(watermarkOffset.value),
        expiryLineUsedColor: expiryLineUsedColor.value,
        expiryLineRemainingColor: expiryLineRemainingColor.value,
        creditExpiryDays: Number(creditExpiryDays.value),
        subscriptionExpiryDays: Number(subscriptionExpiryDays.value),
        creditExpiryColor: resetColorValues.get(expiryColorInputs[0]) === expiryColorInputs[0].value ? null : expiryColorInputs[0].value === initialExpiryColors[0] ? getSettings().creditExpiryColor : expiryColorInputs[0].value,
        subscriptionExpiryColor: resetColorValues.get(expiryColorInputs[1]) === expiryColorInputs[1].value ? null : expiryColorInputs[1].value === initialExpiryColors[1] ? getSettings().subscriptionExpiryColor : expiryColorInputs[1].value,
        browserPath: selectedBrowser,
        resetPageUrl: resetPageUrl.value.trim(),
        resetNewsUrl: resetNewsUrl.value.trim(),
        browserAuthUrl: browserAuthUrl.value.trim(),
        deviceAuthUrl: deviceAuthUrl.value.trim(),
      });
      showStatus(t("settingsSaved"), "success");
    } catch (error) {
      showStatus(t("settingsSaveFailed", { error: String(error) }), "error");
    } finally {
      setBusy(false);
    }
  });
  form.addEventListener("input", () => {
    if (status.dataset.kind === "success") showStatus();
  });
  dialog.addEventListener("close", () => showStatus());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && !saving) dialog.close();
  });
  dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });

  updateLanguage();
  compactLayout.addEventListener("change", updateNavigationLayout);
  updateNavigationLayout();
  selectTab(activeTab);
  return { updateLanguage };
}
