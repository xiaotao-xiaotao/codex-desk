/**
 * 创建覆盖指定容器的加载遮罩，统一动画和无障碍状态。
 */
export function createLoadingOverlay({ container, className = "" }) {
  const element = document.createElement("div");
  element.className = ["loading-overlay", className].filter(Boolean).join(" ");
  element.setAttribute("role", "status");
  element.setAttribute("aria-live", "polite");
  element.hidden = true;

  const spinner = document.createElement("span");
  spinner.className = "loading-overlay-spinner";
  spinner.setAttribute("aria-hidden", "true");
  const indicator = document.createElement("span");
  indicator.className = "loading-overlay-indicator";
  indicator.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><ellipse cx="12" cy="5" rx="7" ry="3"/><path d="M5 5v14c0 1.7 3.1 3 7 3s7-1.3 7-3V5M5 10c0 1.7 3.1 3 7 3s7-1.3 7-3M5 15c0 1.7 3.1 3 7 3s7-1.3 7-3"/></svg>';
  indicator.prepend(spinner);
  const messageElement = document.createElement("span");
  messageElement.className = "loading-overlay-message";
  const descriptionElement = document.createElement("span");
  descriptionElement.className = "loading-overlay-description";
  const card = document.createElement("div");
  card.className = "loading-overlay-card";
  card.append(indicator, messageElement, descriptionElement);
  element.append(card);
  container.append(element);

  function setMessage(message, description) {
    messageElement.textContent = message;
    descriptionElement.textContent = description || "";
  }

  function show(message, description) {
    element.setAttribute("aria-busy", "true");
    setMessage(message, description);
    element.hidden = false;
  }

  function hide() {
    element.hidden = true;
    element.setAttribute("aria-busy", "false");
  }

  return {
    hide,
    isVisible: () => !element.hidden,
    setMessage,
    show,
  };
}
