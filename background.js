import {
  createCollapseGuard,
  createGroupOps,
  dismissCollapsePlaceholder,
  isBlankNewTab,
} from "./group-ops.js";

const SEARCH_GROUP_NAME = "搜索组";
const groupOps = createGroupOps(chrome);
const collapseGuard = createCollapseGuard();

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

  // 等折叠事件先到达：Chrome 有时会先建占位标签，再发出「分组已折叠」
  await new Promise((resolve) => setTimeout(resolve, 50));

  try {
    const fresh = await chrome.tabs.get(tab.id);
    // Chrome 因折叠分组而插入的空白标签：不归入搜索组，尽量关掉以免搜索组被重新展开
    if (isBlankNewTab(fresh) && collapseGuard.consumePlaceholder()) {
      await dismissCollapsePlaceholder(chrome, fresh);
      return;
    }

    const searchGroupId = await groupOps.addTabsToNamedGroup({
      windowId: fresh.windowId,
      tabIds: [fresh.id],
      title: SEARCH_GROUP_NAME,
      color: "blue",
    });
    await chrome.tabGroups.update(searchGroupId, { collapsed: false });
  } catch (e) {
    console.log("跳过状态未就绪的标签", e);
  }
});

// 只记录折叠，不再做手风琴（展开一组就收起其他组）
chrome.tabGroups.onUpdated.addListener((group) => {
  if (group.collapsed === true) collapseGuard.noteCollapsed();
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

  // 先合并已有的同名分组（含「搜索组」），再按域名归类
  await groupOps.mergeAllDuplicateGroups(currentWindowId);

  for (const rule of rules) {
    const matchedTabIds = allTabs
      .filter((tab) => tab.url && rule.check(tab.url))
      .map((tab) => tab.id);

    if (matchedTabIds.length === 0) continue;

    await groupOps.addTabsToNamedGroup({
      windowId: currentWindowId,
      tabIds: matchedTabIds,
      title: rule.name,
      color: rule.color,
    });
  }
});
