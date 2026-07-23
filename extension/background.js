// Direct tab actions used by the popup's Gemini chat (chrome.runtime.sendMessage).
// No external bridge, no native messaging, no MCP — the popup talks to the
// Gemini API itself and calls these through the background service worker.

async function listTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.map((tab) => ({
    id: tab.id,
    windowId: tab.windowId,
    title: tab.title,
    url: tab.url,
    groupId: tab.groupId
  }));
}

async function groupTabs(groups) {
  const results = [];
  for (const group of groups || []) {
    try {
      const groupId = await chrome.tabs.group({ tabIds: group.tabIds });
      const updateProps = {};
      if (group.name) updateProps.title = group.name;
      if (group.color) updateProps.color = group.color;
      if (Object.keys(updateProps).length > 0) {
        await chrome.tabGroups.update(groupId, updateProps);
      }
      results.push({ name: group.name, groupId, tabIds: group.tabIds });
    } catch (err) {
      results.push({ name: group.name, tabIds: group.tabIds, error: String(err && err.message ? err.message : err) });
    }
  }
  return results;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.action === "list_tabs") {
    listTabs().then(sendResponse);
    return true; // keep the message channel open for the async response
  }
  if (message && message.action === "group_tabs") {
    groupTabs(message.groups).then(sendResponse);
    return true;
  }
  return false;
});
