/**
 * WebView 的 localStorage 在隐私模式或受限环境中可能抛错。
 * 将这一差异收口，业务模块只关心“是否有有效的已保存值”。
 */
export function readStoredEnum(key, allowedValues, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return allowedValues.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 持久化失败不应影响当前窗口的交互，因此由调用方继续保留内存状态。
 */
export function writeStoredValue(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 无持久化权限时静默降级为“仅本次会话有效”。
  }
}

/** 读取本机可丢弃的 JSON 缓存；格式异常时始终使用调用方的安全默认值。 */
export function readStoredJson(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

let preferences = {};
let savePreference;
let pendingPreferenceWrites = Promise.resolve();

export async function initializePreferences(invoke) {
  preferences = await invoke("read_preferences");
  savePreference = (key, value) => invoke("save_preference", { key, value });
}

export function readPreference(key, fallback) {
  return preferences[key] ?? fallback;
}

export async function writePreference(key, value) {
  const write = pendingPreferenceWrites.then(() => savePreference(key, value));
  pendingPreferenceWrites = write.catch(() => {});
  await write;
  preferences[key] = value;
}

export function reportPreferenceError(error) {
  window.dispatchEvent(new CustomEvent("preference-save-error", { detail: String(error) }));
}
