/*
 * 风 · Gemini 助手 —— 换新代码页
 *
 * Chrome 对解包扩展的后台脚本有缓存：扩展文件换了新版，后台照旧跑注册时那份老代码，
 * 重开浏览器、改版本号都不换（2026-12-09 实测）。只有重载扩展才会按磁盘上的新代码重新注册。
 * 连接器发现正在跑的后台代码是旧的，下次在后台开 Chrome 时把这一页当起始页打开：
 * 这一页本身总是从磁盘读的新代码，它调 runtime.reload() 让整个扩展换新。
 * 同一个版本只重载一次（记在 storage 里），重载后这一页再被打开就换成新标签页，不会来回重载。
 */
(function () {
  'use strict';

  const KEY = 'reloadedForVersion';

  /**
   * 垫的空白页是扩展自己开的：把编号报给后台记进它自己开的页，
   * 关浏览器时算本扩展的页，不当成用户的页（用户开的空白页照旧一页不碰）。
   */
  function reportOwnTab(tab) {
    const tabId = tab && tab.id;
    if (tabId === undefined || tabId === null) return;
    try {
      chrome.runtime.sendMessage({ type: 'own-tab', tabId: tabId }, function () {
        // 带了回调就不会报未检查的 lastError；后台没接住也不要紧，重载照旧。
      });
    } catch (e) {
      /* 后台不在、发不出去就算了 */
    }
  }

  function becomeBlank() {
    try {
      chrome.tabs.getCurrent(function (tab) {
        if (tab && tab.id !== undefined) chrome.tabs.update(tab.id, { url: 'chrome://newtab/' });
      });
    } catch (e) {
      /* 换不了就留着这一页，连接器关浏览器时会当成本扩展的页一起关 */
    }
  }

  try {
    const version = chrome.runtime.getManifest().version;
    chrome.storage.local.get(KEY, function (saved) {
      if (saved && saved[KEY] === version) {
        becomeBlank();
        return;
      }
      chrome.storage.local.set({ [KEY]: version }, function () {
        // 重载会关掉本扩展的页；这一页要是浏览器里唯一的页，窗口跟着关、Chrome 就退了。先垫一个空白页再重载。
        chrome.tabs.query({}, function (tabs) {
          if (Array.isArray(tabs) && tabs.length <= 1) {
            chrome.tabs.create({ url: 'chrome://newtab/', active: false }, function (tab) {
              reportOwnTab(tab);
              chrome.runtime.reload();
            });
            return;
          }
          chrome.runtime.reload();
        });
      });
    });
  } catch (e) {
    becomeBlank();
  }
})();
