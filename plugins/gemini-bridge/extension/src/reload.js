/*
 * 风 · Gemini 助手 —— 换新代码页
 *
 * Chrome 对解包扩展的后台脚本有缓存：扩展文件换了新版，后台照旧跑注册时那份老代码，
 * 重开浏览器、改版本号都不换（2026-12-09 实测）。只有重载扩展才会按磁盘上的新代码重新注册。
 * 连接器发现正在跑的后台代码是旧的，下次在后台开 Chrome 时把这一页当起始页打开：
 * 这一页本身总是从磁盘读的新代码，它调 runtime.reload() 让整个扩展换新。
 * Chrome 开着时连接器让后台自开这一页（地址带 from=worker）重载，用的也是这一套。
 * 同一份代码只重载一次（记在 storage 里，按清单版本加 version_name 里的代码指纹认，
 * 清单丢了版本号重数撞上旧号也不会误当已重载过），重载后这一页再被打开就换成新标签页，不会来回重载；
 * 后台自开的那张直接关掉自己，不留一张空白页。
 */
(function () {
  'use strict';

  const KEY = 'reloadedForVersion';
  // 垫页报给后台后最多等它回话这么久：后台把编号写进 storage.local 才回话，等不到也照样重载。
  const REPORT_WAIT_MS = 1500;

  /** 这一份代码的记号：清单版本，加上 version_name 里带的代码指纹（没有就只用版本）。 */
  function codeStamp(manifest) {
    const version = String((manifest && manifest.version) || '');
    const name = manifest && typeof manifest.version_name === 'string' ? manifest.version_name : '';
    return name === '' ? version : version + ' ' + name;
  }

  /** 是不是后台自开的这一页（地址带 from=worker）。 */
  function openedByWorker() {
    try {
      return typeof location !== 'undefined' && /[?&]from=worker(?:&|$)/.test(location.search);
    } catch (e) {
      return false;
    }
  }

  /**
   * 垫的空白页是扩展自己开的：把编号报给后台记进它自己开的页，
   * 关浏览器时算本扩展的页，不当成用户的页（用户开的空白页照旧一页不碰）。
   */
  function reportOwnTab(tab, then) {
    let called = false;
    const once = function () {
      if (called) return;
      called = true;
      then();
    };
    const tabId = tab && tab.id;
    if (tabId === undefined || tabId === null) {
      once();
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'own-tab', tabId: tabId }, function () {
        // 带了回调就不会报未检查的 lastError；后台写完编号才回话，没接住也不要紧，重载照旧。
        once();
      });
    } catch (e) {
      /* 后台不在、发不出去就算了 */
      once();
      return;
    }
    if (typeof setTimeout === 'function') setTimeout(once, REPORT_WAIT_MS);
  }

  /** 后台自开的这一页用不着了：关掉自己；它要是浏览器里唯一的页（关了 Chrome 就退），就换成新标签页。 */
  function closeSelf() {
    try {
      chrome.tabs.query({}, function (tabs) {
        if (!Array.isArray(tabs) || tabs.length <= 1) {
          becomeBlank();
          return;
        }
        chrome.tabs.getCurrent(function (tab) {
          if (tab && tab.id !== undefined) chrome.tabs.remove(tab.id);
        });
      });
    } catch (e) {
      becomeBlank();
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

  /**
   * 磁盘上清单的记号：getManifest() 给的是 Chrome 已加载的那份（还没重载就是旧的），
   * 磁盘上的新清单只能从扩展自己的地址读。读不到就回空串，按已加载的那份算。
   */
  function diskStamp(then) {
    let called = false;
    const once = function (stamp) {
      if (called) return;
      called = true;
      then(stamp);
    };
    try {
      fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })
        .then(function (res) {
          return res.json();
        })
        .then(
          function (manifest) {
            once(codeStamp(manifest));
          },
          function () {
            once('');
          },
        );
    } catch (e) {
      once('');
    }
  }

  function done() {
    if (openedByWorker()) closeSelf();
    else becomeBlank();
  }

  function reloadNow() {
    // 重载会关掉本扩展的页；这一页要是浏览器里唯一的页，窗口跟着关、Chrome 就退了。先垫一个空白页再重载。
    chrome.tabs.query({}, function (tabs) {
      if (Array.isArray(tabs) && tabs.length <= 1) {
        chrome.tabs.create({ url: 'chrome://newtab/', active: false }, function (tab) {
          reportOwnTab(tab, function () {
            chrome.runtime.reload();
          });
        });
        return;
      }
      chrome.runtime.reload();
    });
  }

  /*
   * 要不要重载按磁盘上的新代码算，不按已加载的旧代码算：
   * - 磁盘和已加载的是同一份：不用换，不重载；
   * - 不一样、但已经为磁盘这一份重载过（重载了 Chrome 还是跑旧代码）：不再来回重载，交给「重启一次 Chrome」的提示；
   * - 不一样、也没为它重载过：记下磁盘这一份再重载。
   * 以前记的是已加载那份的记号：这一页被多打开一次（2026-12-15 连接器认不出 Chrome 已开、又起一遍，
   * 起始页又是这一页），就把记号写成正在跑的版本；下回真有新代码，它当成重载过、一直不换，只能重启 Chrome。
   */
  try {
    const loaded = codeStamp(chrome.runtime.getManifest());
    diskStamp(function (disk) {
      const target = disk === '' ? loaded : disk;
      if (disk !== '' && disk === loaded) {
        done();
        return;
      }
      chrome.storage.local.get(KEY, function (saved) {
        if (saved && saved[KEY] === target) {
          done();
          return;
        }
        chrome.storage.local.set({ [KEY]: target }, reloadNow);
      });
    });
  } catch (e) {
    becomeBlank();
  }
})();
