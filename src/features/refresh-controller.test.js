import test from "node:test";
import assert from "node:assert/strict";
import { createRefreshController } from "./refresh-controller.js";
import { isSubscriptionExpiring, expiryProgress } from "../utils/date-formatters.js";

test("订阅临期按配置天数判断，不将续费或已到期视为临期", () => {
  const now = 1_700_000_000_000;
  const timestamp = now / 1000 + 3 * 24 * 60 * 60;
  assert.equal(isSubscriptionExpiring(timestamp, false, 3, now), true);
  assert.equal(isSubscriptionExpiring(timestamp, false, 2, now), false);
  assert.equal(isSubscriptionExpiring(timestamp, true, 3, now), false);
  assert.equal(isSubscriptionExpiring(now / 1000, false, 3, now), false);
});

test("expiry progress uses the preceding calendar month and clamps both ends", () => {
  const end = new Date(2026, 11, 26, 12).getTime();
  const start = new Date(2026, 10, 26, 12).getTime();
  assert.equal(expiryProgress(end / 1000, start - 1), 0);
  assert.equal(expiryProgress(end / 1000, start), 0);
  assert.equal(expiryProgress(end / 1000, (start + end) / 2), 50);
  assert.equal(expiryProgress(end / 1000, end), 100);
  assert.equal(expiryProgress(end / 1000, end + 1), 100);
  assert.equal(expiryProgress(null, start), null);
  const marchEnd = new Date(2026, 2, 31, 12).getTime();
  const februaryEnd = new Date(2026, 1, 28, 12).getTime();
  assert.equal(expiryProgress(marchEnd / 1000, februaryEnd), 0);
  assert.ok(expiryProgress(marchEnd / 1000, februaryEnd + 86_400_000) > 0);
});

globalThis.document = {
  createElement: () => ({ textContent: "" }),
  createTextNode: (textContent) => ({ textContent }),
};

function setup(read, t = (key) => key, onSnapshotsChange = () => {}, getRetryMaxIntervalMs = () => 300_000) {
  const calls = [];
  const state = { snapshots: [], rendered: null, notified: [], error: null };
  const status = {
    dataset: {},
    replaceChildren(...children) { this.textContent = children.map((child) => child.textContent).join(""); },
    removeAttribute(name) { delete this[name]; },
  };
  const controller = createRefreshController({
    invoke: async (command) => { calls.push(command); return read(); },
    quotaView: {
      render: (result) => { state.rendered = result; },
      showReadFailure: () => { state.orbFailed = true; },
    },
    accountQuotaView: {
      setLoading: () => { state.loading = true; },
      setSnapshots: (snapshots) => { state.snapshots = snapshots; state.loading = false; },
      setError: (error) => { state.error = String(error); state.loading = false; },
      clear: () => { state.snapshots = []; },
    },
    quotaAlerts: { notify: async (snapshot) => { state.notified.push(snapshot); } },
    refreshAccount: async () => {},
    setStatus: () => {},
    onRefreshingChange: () => {},
    onAvailabilityChange: (available) => { state.available = available; },
    onRetryStatusChange: (retryStatus) => { state.retryStatus = retryStatus; },
    onSnapshotsChange,
    statusElement: status,
    t,
    getAutoRefreshIntervalMs: () => 180_000,
    getRetryMaxIntervalMs,
  });
  return { controller, state, status, calls };
}

const current = (overrides = {}) => ({ id: "current", accountId: "workspace", selected: true, success: true, queriedAt: 1_700_000_000, windows: [{ remainingPercent: 70 }], ...overrides });

test("连续失败按倍率退避并遵守自定义上限，手动重试重置次数", async (context) => {
  context.mock.method(console, "error", () => {});
  context.mock.method(Date, "now", () => 1_700_000_000_000);
  let maximum = 600_000;
  const { controller } = setup(() => { throw new Error("timeout"); }, undefined, undefined, () => maximum);
  for (const expected of [180_000, 270_000, 360_000, 540_000, 600_000]) {
    await controller.refreshQuota();
    assert.equal(controller.getNextAutoRefreshDelayMs(), expected);
  }
  maximum = 300_000;
  controller.resetAutoRefreshSchedule();
  assert.equal(controller.getNextAutoRefreshDelayMs(), 300_000);
  maximum = 60_000;
  controller.resetAutoRefreshSchedule();
  assert.equal(controller.getNextAutoRefreshDelayMs(), 180_000);
  await controller.refreshQuota({ manual: true });
  assert.equal(controller.getNextAutoRefreshDelayMs(), 180_000);
});

test("同步状态将套餐名称首字母大写，且不修改账户数据", async () => {
  let planType;
  const t = (key, values = {}) => key === "planPrefix" ? ` · ${values.plan}` : key === "syncedStatusPrefix" ? `账户额度已更新${values.plan}` : "";
  const { controller, status } = setup(() => [current({ planType })], t);
  for (const [input, expected] of [["plus", " · Plus"], ["pro", " · Pro"], ["Plus", " · Plus"], [null, ""]]) {
    planType = input;
    await controller.refreshQuota();
    assert.ok(status.textContent.startsWith(`账户额度已更新${expected}`));
    assert.equal(controller.getLatestQuota().planType, input);
  }
});

test("每轮只查询一次，顶部、列表、提醒使用同一快照；其他账户失败不影响当前账户", async () => {
  const snapshot = current();
  const snapshots = [snapshot, { id: "other", selected: false, success: false }];
  const { controller, state, status, calls } = setup(() => snapshots);
  await controller.refreshQuota();
  assert.deepEqual(calls, ["read_account_quotas"]);
  assert.equal(state.snapshots, snapshots);
  assert.equal(state.rendered, snapshot);
  assert.equal(state.notified[0], snapshot);
  assert.equal(controller.getLatestQuotaSyncedAt(), 1_700_000_000_000);
  assert.equal(status.dataset.kind, "normal");
});

test("账户管理页复用刷新快照，切换时清除旧数据", async () => {
  const updates = [];
  const snapshots = [current()];
  const { controller } = setup(() => snapshots, (key) => key, (items) => updates.push(items));
  await controller.refreshQuota();
  controller.pauseForAccountChange();
  controller.resumeAfterAccountChange(true);
  assert.deepEqual(updates, [snapshots, []]);
  await new Promise(setImmediate);
  assert.deepEqual(updates, [snapshots, [], snapshots]);
});

test("当前账户失败时底部保持失败，重置计时器和其他账户成功都不能伪装已同步", async (context) => {
  context.mock.method(console, "error", () => {});
  const { controller, state, status } = setup(() => [current({ success: false, error: "query timeout" }), { selected: false, success: true }]);
  await controller.refreshQuota();
  controller.resetAutoRefreshSchedule();
  assert.equal(status.dataset.kind, "warning");
  assert.equal(controller.getLatestQuota(), null);
  assert.equal(controller.getLatestQuotaSyncedAt(), null);
  assert.equal(state.snapshots.length, 2);
  assert.equal(state.available, true);
  assert.equal(state.orbFailed, true);
  assert.equal(state.notified.length, 0);
});

test("没有当前登录时保留其他账户列表，不将其冒充当前账户", async (context) => {
  context.mock.method(console, "error", () => {});
  const other = { id: "other", selected: false, success: true };
  const { controller, state, status } = setup(() => [other]);
  await controller.refreshQuota();
  assert.deepEqual(state.snapshots, [other]);
  assert.equal(controller.getLatestQuota(), null);
  assert.equal(status.dataset.kind, "warning");
});

test("首次成功后刷新失败不更新最近同步，悬浮球明确标记失败", async (context) => {
  context.mock.method(console, "error", () => {});
  let results = [current()];
  const { controller, state } = setup(() => results);
  await controller.refreshQuota();
  const syncedAt = controller.getLatestQuotaSyncedAt();
  results = [current({ success: false, error: "expired" })];
  await controller.refreshQuota();
  assert.equal(controller.getLatestQuotaSyncedAt(), syncedAt);
  assert.equal(controller.getLatestQuota(), null);
  assert.equal(state.orbFailed, true);
});

test("启动或刷新时所有账户都失败，显示统一错误状态并在重试成功后恢复", async (context) => {
  context.mock.method(console, "error", () => {});
  let results = [current({ success: false, error: "quota timeout" }), { selected: false, success: false }];
  const { controller, state } = setup(() => results);
  await controller.refreshQuota({ showLoadingStatus: false });
  assert.equal(state.available, false);
  assert.equal(state.retryStatus.error, "quota timeout");
  assert.equal(state.retryStatus.count, 1);
  assert.ok(state.retryStatus.seconds > 0);

  results = [current()];
  await controller.refreshQuota({ manual: true });
  assert.equal(state.available, true);
  assert.equal(state.retryStatus, null);
  assert.equal(controller.getLatestQuota(), results[0]);

  results = [current({ success: false, error: "quota timeout" })];
  await controller.refreshQuota();
  assert.equal(state.available, false);
});

test("无账户时停止自动刷新，添加账户后恢复", async (context) => {
  context.mock.method(console, "error", () => {});
  let snapshots = [];
  const { controller, state, status } = setup(() => snapshots);
  await controller.refreshQuota();
  assert.equal(state.available, true);
  assert.deepEqual(state.snapshots, []);
  assert.equal(state.error, null);
  assert.notEqual(status.dataset.kind, "warning");
  assert.equal(controller.getNextAutoRefreshDelayMs(), null);
  controller.resetAutoRefreshSchedule();
  assert.equal(controller.getNextAutoRefreshDelayMs(), null);
  snapshots = [current()];
  await controller.refreshQuota();
  assert.equal(controller.getLatestQuota(), snapshots[0]);
  assert.ok(controller.getNextAutoRefreshDelayMs() > 0);
});

test("移除和登录不等待在线查询，连续变更合并补查且不展示旧账户", async () => {
  const old = Promise.withResolvers();
  const next = Promise.withResolvers();
  const updates = [];
  const reads = [old.promise, next.promise];
  const { controller, calls, state } = setup(() => reads.shift(), undefined, (items) => updates.push(items));
  const first = controller.refreshQuota();
  controller.refreshAfterAccountsChanged();
  controller.refreshAfterAccountsChanged();
  assert.equal(calls.length, 1);
  old.resolve([current({ id: "removed" })]);
  await first;
  assert.equal(calls.length, 2);
  assert.deepEqual(updates, []);
  assert.deepEqual(state.notified, []);
  assert.equal(controller.isRefreshing(), true);
  const latest = [current({ id: "added" })];
  next.resolve(latest);
  await new Promise(setImmediate);
  assert.deepEqual(updates, [latest]);
  assert.equal(controller.isRefreshing(), false);
});

test("切换立即返回并后台同步，旧结果不能覆盖新账户或结束新刷新", async () => {
  let resolveOld, resolveNew;
  const pending = [new Promise((done) => { resolveOld = done; }), new Promise((done) => { resolveNew = done; })];
  const { controller, state, calls } = setup(() => pending.shift());
  const first = controller.refreshQuota();
  await controller.refreshQuota();
  assert.equal(calls.length, 1);
  controller.pauseForAccountChange();
  assert.equal(controller.resumeAfterAccountChange(true), undefined);
  assert.equal(controller.isRefreshing(), true);
  assert.equal(calls.length, 2);
  resolveOld([current()]);
  await first;
  assert.equal(controller.getLatestQuota(), null);
  assert.equal(state.notified.length, 0);
  assert.equal(controller.isRefreshing(), true);
  const updated = current({ id: "new" });
  resolveNew([updated]);
  await new Promise(setImmediate);
  assert.equal(controller.getLatestQuota(), updated);
  assert.equal(controller.isRefreshing(), false);
});

test("切换失败后仍会恢复原账户的刷新和定时任务", async () => {
  const snapshot = current();
  const { controller, state } = setup(() => [snapshot]);
  controller.pauseForAccountChange();
  controller.resumeAfterAccountChange(false);
  await new Promise(setImmediate);
  assert.equal(state.rendered, snapshot);
  assert.ok(controller.getNextAutoRefreshDelayMs() > 0);
});

test("批量调用失败会结束加载并进入可重试状态", async (context) => {
  context.mock.method(console, "error", () => {});
  const { controller, state, status } = setup(() => { throw new Error("IPC failure"); });
  await controller.refreshQuota();
  assert.equal(state.loading, false);
  assert.equal(state.available, false);
  assert.equal(status.dataset.kind, "warning");
  assert.equal(controller.isRefreshing(), false);
  assert.ok(controller.getNextAutoRefreshDelayMs() > 0);
});
