const SEARCH_GROUP_NAME = "搜索组";

// 手风琴：展开一个分组时，折叠同窗口内其余已展开的分组
async function collapseOtherGroups(windowId, expandedGroupId) {
  const groups = await chrome.tabGroups.query({ windowId });
  const toCollapse = groups.filter(
    (g) => g.id !== expandedGroupId && !g.collapsed
  );
  await Promise.all(
    toCollapse.map((g) => chrome.tabGroups.update(g.id, { collapsed: true }))
  );
}

// 匹配根域名或一级子域名，如 cursor.com、www.cursor.com
function matchesDomainOrSubdomain(url, domain) {
  try {
    const hostname = new URL(url).hostname;
    if (hostname === domain) return true;
    const suffix = "." + domain;
    if (!hostname.endsWith(suffix)) return false;
    return hostname.slice(0, -suffix.length).indexOf(".") === -1;
  } catch {
    return false;
  }
}

// ====== 功能 1：新建标签创建时立即归入「搜索组」 ======
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.windowId === chrome.windows.WINDOW_ID_NONE) return;

  try {
    const groups = await chrome.tabGroups.query({ windowId: tab.windowId });
    const target = groups.find((g) => g.title === SEARCH_GROUP_NAME);
    let searchGroupId;

    if (target) {
      await chrome.tabs.group({ tabIds: tab.id, groupId: target.id });
      await chrome.tabGroups.update(target.id, { collapsed: false });
      searchGroupId = target.id;
    } else {
      searchGroupId = await chrome.tabs.group({ tabIds: tab.id });
      await chrome.tabGroups.update(searchGroupId, {
        title: SEARCH_GROUP_NAME,
        color: "blue",
        collapsed: false,
      });
    }

    // 展开「搜索组」后折叠其他分组，避免多组同时展开导致标签栏混乱
    await collapseOtherGroups(tab.windowId, searchGroupId);
  } catch (e) {
    console.log("跳过状态未就绪的标签", e);
  }
});

// 用户手动展开任一分组时，同样折叠其余分组（手风琴互斥）
chrome.tabGroups.onUpdated.addListener(async (group) => {
  if (group.collapsed !== false) return;

  try {
    const full = await chrome.tabGroups.get(group.id);
    await collapseOtherGroups(full.windowId, full.id);
  } catch (e) {
    console.log("折叠其他分组失败", e);
  }
});

// ====== 功能 2：点击图标一键按域名整理 ======
chrome.action.onClicked.addListener(async (activeTab) => {
  const currentWindowId = activeTab.windowId;

  const allTabs = await chrome.tabs.query({ windowId: currentWindowId });

  const rules = [
    {
      name: "GitHub",
      color: "grey",
      check: (url) =>
        ["github.com"].some((domain) =>
          matchesDomainOrSubdomain(url, domain)
        ),
    },
    {
      name: "API_FOX",
      color: "blue",
      check: (url) =>
        ["apifox.com"].some((domain) =>
          matchesDomainOrSubdomain(url, domain)
        ),
    },
    {
      name: "zhidou_online",
      color: "orange",
      check: (url) =>
        ["dsers.com", "alphastline.com"].some((domain) =>
          matchesDomainOrSubdomain(url, domain)
        ),
    },
    {
      name: "AI",
      color: "green",
      check: (url) =>
        [
          "deepseek.com",
          "cursor.com",
          "chatgpt.com",
          "openai.com",
        ].some((domain) => matchesDomainOrSubdomain(url, domain)),
    },
    {
      name: "dev",
      color: "orange",
      check: (url) => {
        try {
          return new URL(url).hostname === "localhost";
        } catch {
          return false;
        }
      },
    },
  ];

  const existingGroups = await chrome.tabGroups.query({
    windowId: currentWindowId,
  });

  for (const rule of rules) {
    const matchedTabIds = allTabs
      .filter((tab) => tab.url && rule.check(tab.url))
      .map((tab) => tab.id);

    if (matchedTabIds.length === 0) continue;

    const targetGroup = existingGroups.find((g) => g.title === rule.name);

    if (targetGroup) {
      await chrome.tabs.group({
        tabIds: matchedTabIds,
        groupId: targetGroup.id,
      });
    } else {
      const newGroupId = await chrome.tabs.group({ tabIds: matchedTabIds });
      await chrome.tabGroups.update(newGroupId, {
        title: rule.name,
        color: rule.color,
      });
    }
  }
});
