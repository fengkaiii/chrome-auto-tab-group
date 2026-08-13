import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createCollapseGuard,
  createGroupOps,
  dismissCollapsePlaceholder,
  isBlankNewTab,
} from "./group-ops.js";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createFakeChrome({ groupDelay = 20 } = {}) {
  let nextGroupId = 1;
  const groups = [];
  const tabGroup = new Map();

  return {
    tabGroups: {
      async query({ windowId } = {}) {
        await delay(5);
        return groups
          .filter((g) => windowId == null || g.windowId === windowId)
          .map((g) => ({ ...g }));
      },
      async update(id, props) {
        const group = groups.find((g) => g.id === id);
        if (!group) throw new Error(`group ${id} not found`);
        Object.assign(group, props);
      },
    },
    tabs: {
      async group({ tabIds, groupId }) {
        await delay(groupDelay);
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        if (groupId == null) {
          groupId = nextGroupId++;
          groups.push({
            id: groupId,
            title: "",
            color: "grey",
            collapsed: false,
            windowId: 1,
          });
        }
        const oldGroupIds = new Set(
          ids.map((id) => tabGroup.get(id)).filter((gid) => gid > 0)
        );
        for (const id of ids) tabGroup.set(id, groupId);
        for (const oldId of oldGroupIds) {
          const stillUsed = [...tabGroup.values()].some((gid) => gid === oldId);
          if (!stillUsed) {
            const idx = groups.findIndex((g) => g.id === oldId);
            if (idx >= 0) groups.splice(idx, 1);
          }
        }
        return groupId;
      },
      async query({ groupId } = {}) {
        const result = [];
        for (const [id, gid] of tabGroup) {
          if (groupId != null && gid !== groupId) continue;
          result.push({ id, groupId: gid });
        }
        return result;
      },
    },
  };
}

test("多个标签同时归入同名分组时只创建一个分组", async () => {
  const api = createFakeChrome();
  const { addTabsToNamedGroup } = createGroupOps(api);

  await Promise.all([
    addTabsToNamedGroup({
      windowId: 1,
      tabIds: [1],
      title: "搜索组",
      color: "blue",
    }),
    addTabsToNamedGroup({
      windowId: 1,
      tabIds: [2],
      title: "搜索组",
      color: "blue",
    }),
    addTabsToNamedGroup({
      windowId: 1,
      tabIds: [3],
      title: "搜索组",
      color: "blue",
    }),
  ]);

  const groups = await api.tabGroups.query({ windowId: 1 });
  const named = groups.filter((g) => g.title === "搜索组");
  assert.equal(named.length, 1);
});

test("归入分组时合并已存在的同名分组", async () => {
  const api = createFakeChrome({ groupDelay: 0 });
  const { addTabsToNamedGroup } = createGroupOps(api);

  const firstId = await api.tabs.group({ tabIds: [1] });
  await api.tabGroups.update(firstId, { title: "AI", color: "green" });
  const secondId = await api.tabs.group({ tabIds: [2] });
  await api.tabGroups.update(secondId, { title: "AI", color: "green" });

  await addTabsToNamedGroup({
    windowId: 1,
    tabIds: [3],
    title: "AI",
    color: "green",
  });

  const groups = await api.tabGroups.query({ windowId: 1 });
  const named = groups.filter((g) => g.title === "AI");
  assert.equal(named.length, 1);

  const tabs = await api.tabs.query({ groupId: named[0].id });
  assert.deepEqual(
    tabs.map((t) => t.id).sort((a, b) => a - b),
    [1, 2, 3]
  );
});

test("一键整理会合并窗口内所有同名分组", async () => {
  const api = createFakeChrome({ groupDelay: 0 });
  const { mergeAllDuplicateGroups } = createGroupOps(api);

  const a1 = await api.tabs.group({ tabIds: [1] });
  await api.tabGroups.update(a1, { title: "搜索组", color: "blue" });
  const a2 = await api.tabs.group({ tabIds: [2] });
  await api.tabGroups.update(a2, { title: "搜索组", color: "blue" });
  const b1 = await api.tabs.group({ tabIds: [3] });
  await api.tabGroups.update(b1, { title: "AI", color: "green" });
  const b2 = await api.tabs.group({ tabIds: [4] });
  await api.tabGroups.update(b2, { title: "AI", color: "green" });

  await mergeAllDuplicateGroups(1);

  const groups = await api.tabGroups.query({ windowId: 1 });
  assert.equal(groups.filter((g) => g.title === "搜索组").length, 1);
  assert.equal(groups.filter((g) => g.title === "AI").length, 1);
});

test("折叠分组后短时间内出现的空白新标签视为 Chrome 占位标签", () => {
  let now = 1000;
  const guard = createCollapseGuard({ graceMs: 200, now: () => now });

  assert.equal(guard.consumePlaceholder(), false);

  guard.noteCollapsed();
  assert.equal(guard.consumePlaceholder(), true);
  assert.equal(guard.consumePlaceholder(), false);

  guard.noteCollapsed();
  now = 1200;
  assert.equal(guard.consumePlaceholder(), false);
});

test("识别空白新标签页", () => {
  assert.equal(isBlankNewTab({ pendingUrl: "chrome://newtab/" }), true);
  assert.equal(isBlankNewTab({ url: "edge://newtab/" }), true);
  assert.equal(isBlankNewTab({ url: "about:blank" }), true);
  assert.equal(isBlankNewTab({ url: "" }), true);
  assert.equal(isBlankNewTab({ url: "https://github.com" }), false);
});

test("有其他标签时关掉 Chrome 折叠产生的占位标签", async () => {
  const tabs = [
    { id: 1, windowId: 1, active: false },
    { id: 2, windowId: 1, active: true },
  ];
  const api = {
    tabs: {
      async query({ windowId }) {
        return tabs.filter((t) => t.windowId === windowId).map((t) => ({ ...t }));
      },
      async update(id, props) {
        for (const tab of tabs) {
          if (props.active) tab.active = tab.id === id;
        }
      },
      async remove(id) {
        const idx = tabs.findIndex((t) => t.id === id);
        tabs.splice(idx, 1);
      },
    },
  };

  const dismissed = await dismissCollapsePlaceholder(api, { id: 2, windowId: 1 });
  assert.equal(dismissed, true);
  assert.deepEqual(
    tabs.map((t) => t.id),
    [1]
  );
  assert.equal(tabs[0].active, true);
});

test("窗口只剩占位标签时保留它", async () => {
  const tabs = [{ id: 1, windowId: 1, active: true }];
  const api = {
    tabs: {
      async query({ windowId }) {
        return tabs.filter((t) => t.windowId === windowId).map((t) => ({ ...t }));
      },
      async update() {},
      async remove() {
        throw new Error("should not remove the only tab");
      },
    },
  };

  const dismissed = await dismissCollapsePlaceholder(api, { id: 1, windowId: 1 });
  assert.equal(dismissed, false);
  assert.equal(tabs.length, 1);
});
