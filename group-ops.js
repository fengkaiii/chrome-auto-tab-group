// Chrome 折叠当前活动标签所在分组时会新建一个空白标签；Edge 不会。
// 用短时间窗口识别这次占位新建，避免再塞进搜索组并把分组重新展开。
export function createCollapseGuard({ graceMs = 200, now = () => Date.now() } = {}) {
  let ignoreUntil = 0;

  return {
    noteCollapsed() {
      ignoreUntil = now() + graceMs;
    },
    consumePlaceholder() {
      if (now() >= ignoreUntil) return false;
      ignoreUntil = 0;
      return true;
    },
  };
}

export function isBlankNewTab(tab) {
  const url = tab.pendingUrl || tab.url || "";
  return (
    url === "" ||
    url === "chrome://newtab/" ||
    url === "edge://newtab/" ||
    url === "about:blank"
  );
}

export async function dismissCollapsePlaceholder(api, newTab) {
  const tabs = await api.tabs.query({ windowId: newTab.windowId });
  const other = tabs.find((t) => t.id !== newTab.id);
  if (!other) return false;
  await api.tabs.update(other.id, { active: true });
  await api.tabs.remove(newTab.id);
  return true;
}

export function createGroupOps(api) {
  const mutexes = new Map();

  // 同一窗口内的分组操作串行执行，避免「先查再新建」并发时建出多个同名组
  function withWindowLock(windowId, fn) {
    const prev = mutexes.get(windowId) || Promise.resolve();
    const next = prev.then(fn, fn);
    mutexes.set(
      windowId,
      next.then(
        () => {},
        () => {}
      )
    );
    return next;
  }

  async function mergeDuplicateGroups(windowId, title, targetId) {
    const groups = await api.tabGroups.query({ windowId });
    const extras = groups.filter((g) => g.title === title && g.id !== targetId);

    for (const extra of extras) {
      const tabs = await api.tabs.query({ groupId: extra.id });
      const tabIds = tabs.map((t) => t.id);
      if (tabIds.length === 0) continue;
      await api.tabs.group({ tabIds, groupId: targetId });
    }
  }

  async function addTabsToNamedGroup({ windowId, tabIds, title, color }) {
    return withWindowLock(windowId, async () => {
      const groups = await api.tabGroups.query({ windowId });
      const target = groups.find((g) => g.title === title);

      let groupId;
      if (target) {
        await api.tabs.group({ tabIds, groupId: target.id });
        groupId = target.id;
      } else {
        groupId = await api.tabs.group({ tabIds });
        await api.tabGroups.update(groupId, { title, color });
      }

      await mergeDuplicateGroups(windowId, title, groupId);
      return groupId;
    });
  }

  async function mergeAllDuplicateGroups(windowId) {
    return withWindowLock(windowId, async () => {
      const groups = await api.tabGroups.query({ windowId });
      const firstByTitle = new Map();

      for (const group of groups) {
        if (!group.title) continue;
        if (!firstByTitle.has(group.title)) {
          firstByTitle.set(group.title, group.id);
        }
      }

      for (const [title, targetId] of firstByTitle) {
        await mergeDuplicateGroups(windowId, title, targetId);
      }
    });
  }

  return { addTabsToNamedGroup, mergeAllDuplicateGroups };
}
