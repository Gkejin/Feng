/*
 * 风 · Gemini 助手 —— MV3 service worker
 * 连本机 WebSocket、配对、保活；每件题开一个后台 gemini.google.com 标签页单独跑。
 * 同一个标签页只跑一件，回答/报错带编号转给本机后关掉那个标签页；
 * 深度研究先回拟定方案（plan），这时标签页留着等调用方审核，收到 plan-action 再交给它办。
 * 没配上对时每 30 秒重读一次引导文件，读到新口令就重连，不用手动重载扩展。
 */
(function () {
  'use strict';

  const ALARM_NAME = 'gemini-bridge-keepalive';
  const STATUS_KEY = 'bridgeStatus';
  const HEARTBEAT_MS = 20000;
  const BACKOFF_FACTOR = 1.8;
  const MIN_BACKOFF_MS = 1000;
  const MAX_BACKOFF_MS = 5000;
  const GEMINI_NEW_CHAT = 'https://gemini.google.com/app';
  // 谷歌搜索 AI 模式：/aimode 会 301 到这里，带上 udm=50 才是 AI 模式页。
  const AI_MODE_NEW = 'https://www.google.com/search?udm=50';
  // 开题目页时在地址里写一次性串：#feng-job=<36 进制开页时间>-<32 位随机串>。
  // page-visible.js 只认这个格式、且只认开页后十分钟内的串，用户在历史、补全、书签里翻出来的旧地址不生效。
  const JOB_HASH = '#feng-job=';
  // 串的时效，和 page-visible.js 的 TOKEN_TTL_MS 对上。
  const JOB_TOKEN_TTL_MS = 10 * 60 * 1000;
  const CONTENT_READY_TIMEOUT_MS = 60000;
  // 回答交回后页面删会话最多等这么久，到点不管删没删完都关标签页。
  // 页面删会话最坏要连着发两条请求、各 15 秒（共 30 秒），等 30 秒会和它撞上，留到 45 秒。
  const CLEANUP_WAIT_MS = 45000;

  // 引导文件由插件每次启动重写：self.FENG_BRIDGE = { url, token }。
  try {
    importScripts('src/bootstrap.js');
  } catch (e1) {
    try {
      importScripts('/src/bootstrap.js');
    } catch (e2) {
      /* 没有引导文件 = 还没配对，下面按 unpaired 处理 */
    }
  }

  // 代码版本：连接器同步扩展时写的 src/build.js。握手时报给连接器，对不上说明 Chrome 还在跑旧代码。
  try {
    // 后台脚本本身在 src/ 里，相对路径会拼成 src/src/，所以从扩展根目录取。
    importScripts('/src/build.js');
  } catch (e3) {
    /* 没有版本文件（直接加载源码目录）就报空，连接器只当版本未知 */
  }
  const BUILD = typeof self.FENG_BUILD === 'string' ? self.FENG_BUILD : '';

  // 改成 let：重读到新口令要换掉，旧 const 换不了。
  let bridge = self.FENG_BRIDGE || null;

  let ws = null;
  let connected = false;
  let connecting = false;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let backoffMs = MIN_BACKOFF_MS;
  let reconnectRequested = false;

  // 一件题一个标签页：id -> { id, prompt, deepResearch, site, tabId }。
  const asks = new Map();
  // 本扩展自己开的标签页编号。关浏览器只关这些和自己扩展的页，用户开的页（哪怕空白页）一律不碰。
  // MV3 后台随时可能被回收，只放内存的话重启就丢、认不出自己开的题页：同时存进 chrome.storage.session
  // （同一次浏览器会话里后台重启还在），启动时读回、关页时删掉。
  const OWN_TABS_KEY = 'ownTabIds';
  const ownTabIds = new Set();

  /** 把 ownTabIds 写进 storage.session；没有这个接口（老版 Chrome、单测的假环境）就只留内存。 */
  function saveOwnTabs() {
    try {
      const session = chrome.storage && chrome.storage.session;
      if (!session || !session.set) return;
      session.set({ [OWN_TABS_KEY]: Array.from(ownTabIds) });
    } catch (e) {
      /* 存不下就算了，至少这次运行里还认得 */
    }
  }

  /** 记下自己开的页：内存和 storage.session 一起记。 */
  function addOwnTab(tabId) {
    if (tabId === null || tabId === undefined) return;
    ownTabIds.add(tabId);
    saveOwnTabs();
  }

  /** 这页已经关了：内存和 storage.session 一起删。 */
  function forgetOwnTab(tabId) {
    if (!ownTabIds.delete(tabId)) return;
    saveOwnTabs();
  }

  /** 后台被回收重启后读回自己开过的页：只并进来，不覆盖这次运行里已经记下的。 */
  function loadOwnTabs() {
    try {
      const session = chrome.storage && chrome.storage.session;
      if (!session || !session.get) return;
      session.get(OWN_TABS_KEY, function (saved) {
        const list = saved && saved[OWN_TABS_KEY];
        if (!Array.isArray(list)) return;
        for (const tabId of list) {
          if (typeof tabId === 'number') ownTabIds.add(tabId);
        }
      });
    } catch (e) {
      /* 读不回来就只认这次运行里开的页 */
    }
  }

  /** 开页时现生成的一次性串：token -> tabId。页面脚本认它，关页时删掉，旧串不再发。 */
  const jobTokens = new Map();
  const JOB_TOKENS_KEY = 'jobTokens';

  function randomHex32() {
    const bytes = new Uint8Array(16);
    const webCrypto =
      typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function'
        ? crypto
        : null;
    if (webCrypto) webCrypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
      const hex = bytes[i].toString(16);
      out += hex.length === 1 ? '0' + hex : hex;
    }
    return out;
  }

  /** 每件题一个串：<36 进制开页时间>-<32 位随机串>，和 page-visible.js 认的格式对上。 */
  function makeJobToken() {
    return Date.now().toString(36) + '-' + randomHex32();
  }

  /** 把发出去的串写进 storage.session：后台被回收重启还认得出哪些是自己发的。 */
  function saveJobTokens() {
    try {
      const session = chrome.storage && chrome.storage.session;
      if (!session || !session.set) return;
      session.set({ [JOB_TOKENS_KEY]: Array.from(jobTokens.keys()) });
    } catch (e) {
      /* 存不下就算了，至少这次运行里还认得 */
    }
  }

  function addJobToken(token, tabId) {
    jobTokens.set(token, tabId);
    saveJobTokens();
  }

  /** 这页关了：它那个串作废（一次性串只用一次）。 */
  function forgetJobTokensOfTab(tabId) {
    let changed = false;
    for (const entry of Array.from(jobTokens.entries())) {
      if (entry[1] !== tabId) continue;
      jobTokens.delete(entry[0]);
      changed = true;
    }
    if (changed) saveJobTokens();
  }

  /** 后台被回收重启后读回自己发过的串：只并进来，不覆盖这次运行里已经记下的。 */
  function loadJobTokens() {
    try {
      const session = chrome.storage && chrome.storage.session;
      if (!session || !session.get) return;
      session.get(JOB_TOKENS_KEY, function (saved) {
        const list = saved && saved[JOB_TOKENS_KEY];
        if (!Array.isArray(list)) return;
        for (const token of list) {
          if (typeof token !== 'string' || jobTokens.has(token)) continue;
          // 过期的串（页面脚本也不认了）不再记着，免得越攒越多。
          const issuedAt = parseInt(token.split('-')[0], 36);
          if (!isFinite(issuedAt) || Date.now() - issuedAt > JOB_TOKEN_TTL_MS) continue;
          jobTokens.set(token, null);
        }
      });
    } catch (e) {
      /* 读不回来就只认这次运行里发的串 */
    }
  }

  /** 只记状态，不记口令。 */
  function setStatus(state, detail) {
    try {
      chrome.storage.local.set({
        [STATUS_KEY]: { state: state, detail: detail || '', at: Date.now() },
      });
    } catch (e) {
      /* storage 不可用就算了，不影响连接 */
    }
  }

  function hasPairing() {
    return !!(
      bridge &&
      typeof bridge.url === 'string' &&
      bridge.url &&
      typeof bridge.token === 'string' &&
      bridge.token
    );
  }

  /** 口令放查询参数：ws://127.0.0.1:<端口>/gemini-bridge?token=<口令>。 */
  function buildUrl() {
    const sep = bridge.url.indexOf('?') === -1 ? '?' : '&';
    return bridge.url + sep + 'token=' + encodeURIComponent(bridge.token);
  }

  function send(obj) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  }

  function sendHello() {
    const version = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '0.0.0';
    send({
      type: 'hello',
      extensionId: chrome.runtime.id,
      version: version,
      build: BUILD,
    });
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(function () {
      send({ type: 'ping' });
    }, HEARTBEAT_MS);
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    const delay = Math.min(backoffMs, MAX_BACKOFF_MS);
    backoffMs = Math.min(Math.round(backoffMs * BACKOFF_FACTOR), MAX_BACKOFF_MS);
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function finishAsk(id) {
    asks.delete(String(id));
  }

  function postError(id, reason) {
    send({ type: 'error', id: id, reason: reason });
    finishAsk(id);
  }

  /** 页面侧的节点流水转给本机：连接器按天落日志，一题一个编号。 */
  function postTrace(id, phase, detail) {
    send({ type: 'trace', id: id, phase: phase, detail: detail || '' });
  }

  function closeTab(tabId, id) {
    // 关页是一条流水的最后一站：先记下来，再动手关。
    if (id !== undefined && id !== null) postTrace(id, '关页', '');
    if (tabId === null || tabId === undefined) return;
    forgetOwnTab(tabId);
    forgetJobTokensOfTab(tabId);
    try {
      chrome.tabs.remove(tabId);
    } catch (e) {
      /* 标签页已经没了 */
    }
  }

  /** 往这个标签页的 content script 送一次；回执 lastError 说明脚本还没注入/页面已不在。 */
  function tryDeliver(tabId, job, deadline, done) {
    const cur = asks.get(String(job.id));
    if (!cur || cur.tabId !== tabId) return;
    const payload = {
      type: 'ask',
      id: job.id,
      prompt: job.prompt,
      deepResearch: job.deepResearch,
      site: job.site,
      deleteChat: job.deleteChat === true,
    };
    let called = false;
    const once = function (ok) {
      if (called) return;
      called = true;
      done(ok);
    };
    try {
      chrome.tabs.sendMessage(tabId, payload, function () {
        once(!chrome.runtime.lastError);
      });
    } catch (e) {
      once(false);
    }
    // 回执迟迟不来也当没送出去，避免把 job 永远挂在 asks 上。
    setTimeout(function () {
      once(false);
    }, 3000);
    if (Date.now() >= deadline)
      setTimeout(function () {
        once(false);
      }, 0);
  }

  /** 等页面加载完、content script 注入后再投递；到点还没就绪就按细分原因报回去。 */
  function deliverWithRetry(tabId, job, deadline) {
    (function attempt() {
      const cur = asks.get(String(job.id));
      if (!cur || cur.tabId !== tabId) return;
      // 页面还在加载时 sendMessage 会丢，先查标签页状态，complete 了才投递。
      // chrome.tabs.get 是异步回调：状态判断只能写在回调里，在回调外面读 tab
      // 和 lastError 拿到的永远是空值，会让每次投递都判成没加载完。
      const notLoaded = function () {
        if (Date.now() < deadline) setTimeout(attempt, 500);
        else postError(job.id, 'no-page:not-loaded');
      };
      const onTab = function (tab) {
        // lastError 只在回调内有效，出了回调就被清掉，必须在这里判。
        if (chrome.runtime.lastError || !tab || tab.status !== 'complete') {
          notLoaded();
          return;
        }
        tryDeliver(tabId, job, deadline, function (ok) {
          const now = asks.get(String(job.id));
          if (!now || now.tabId !== tabId) return;
          if (ok) return;
          if (Date.now() < deadline) setTimeout(attempt, 500);
          else postError(job.id, 'no-page:content-not-ready');
        });
      };
      try {
        chrome.tabs.get(tabId, onTab);
      } catch (e) {
        // 标签页已经不在时 get 会抛，按没就绪处理，等下一轮。
        notLoaded();
      }
    })();
  }

  /** 每件题开一个新标签页（后台，不抢焦点），就绪后把这件交过去，一件一页。 */
  function dispatchAsk(job) {
    // 带一次性串：page-visible.js 只认 #feng-job=<开页时间>-<随机串> 这个格式、且只认刚开出来的页，
    // 用户自己开的页（历史、补全、书签里带过 feng-job 的旧地址）不受影响。
    const token = makeJobToken();
    const url = (job.site === 'search' ? AI_MODE_NEW : GEMINI_NEW_CHAT) + JOB_HASH + token;
    chrome.tabs.create({ url: url, active: false }, function (tab) {
      if (chrome.runtime.lastError || !tab || !tab.id) {
        postError(job.id, 'no-page:create-failed');
        return;
      }
      // 先记下这页是本扩展开的：关浏览器时只认这些编号。串一并记下，关页时作废。
      addOwnTab(tab.id);
      addJobToken(token, tab.id);
      const cur = asks.get(String(job.id));
      if (!cur) {
        closeTab(tab.id, job.id);
        return;
      }
      cur.tabId = tab.id;
      deliverWithRetry(tab.id, job, Date.now() + CONTENT_READY_TIMEOUT_MS);
    });
  }

  /** content script 用 runtime.sendMessage 回 progress/trace/plan/answer/error，按编号转给本机。 */
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return;
    // 换新代码页（reload.js）重载前垫的空白页是它自己开的：把编号记进来，关浏览器时算本扩展的页。
    if (msg.type === 'own-tab') {
      const fromSender = sender && sender.tab ? sender.tab.id : undefined;
      addOwnTab(typeof fromSender === 'number' ? fromSender : msg.tabId);
      return;
    }
    if (
      msg.type !== 'progress' &&
      msg.type !== 'trace' &&
      msg.type !== 'plan' &&
      msg.type !== 'answer' &&
      msg.type !== 'error' &&
      msg.type !== 'cleanup-done'
    ) {
      return;
    }
    const ask = asks.get(String(msg.id));
    if (!ask) return;
    if (msg.type === 'cleanup-done') {
      // 页面删完会话（或删不成）了：这时才收尾关标签页。
      send({
        type: 'cleanup-done',
        id: msg.id,
        ok: msg.ok === true,
        step: typeof msg.step === 'string' ? msg.step : '',
      });
      endAsk(msg.id, ask);
      return;
    }
    // 回答或报错已经交过，又来了一份（页面重复报）：不再转发。
    if (ask.cleaning && (msg.type === 'answer' || msg.type === 'error')) return;
    const out = { type: msg.type, id: msg.id };
    if (msg.type === 'progress' && typeof msg.step === 'string') out.step = msg.step;
    if (msg.type === 'trace') {
      out.phase = typeof msg.phase === 'string' ? msg.phase : '';
      out.detail = typeof msg.detail === 'string' ? msg.detail : '';
    }
    // 深度研究先回拟定方案：标签页留着等调用方审核，别关。
    if (msg.type === 'plan') out.plan = typeof msg.plan === 'string' ? msg.plan : '';
    if (msg.type === 'answer') {
      out.text = typeof msg.text === 'string' ? msg.text : '';
      out.links = Array.isArray(msg.links) ? msg.links : [];
    }
    if (msg.type === 'error') out.reason = typeof msg.reason === 'string' ? msg.reason : 'error';
    send(out);
    // 只有回答写完或出错才收尾关标签页；等审核方案的标签页要一直开着。
    // 要删会话的先不关：等页面删完报 cleanup-done；页面一直不报，到点也关。
    if (msg.type === 'answer' || msg.type === 'error') {
      if (ask.deleteChat === true) {
        ask.cleaning = true;
        ask.cleanupTimer = setTimeout(function () {
          const cur = asks.get(String(msg.id));
          if (cur !== ask) return;
          // 等不到页面报删完也得留一条收尾记录：连接器按它落日志、判这题结束。
          send({ type: 'cleanup-done', id: msg.id, ok: false, step: 'timeout' });
          endAsk(msg.id, ask);
        }, CLEANUP_WAIT_MS);
        return;
      }
      endAsk(msg.id, ask);
    }
  });

  /** 一件题彻底收尾：从表里拿掉、关掉它的标签页。 */
  function endAsk(id, ask) {
    if (ask.cleanupTimer) {
      clearTimeout(ask.cleanupTimer);
      ask.cleanupTimer = null;
    }
    finishAsk(id);
    closeTab(ask.tabId, id);
  }

  chrome.tabs.onRemoved.addListener(function (tabId) {
    forgetOwnTab(tabId);
    forgetJobTokensOfTab(tabId);
    for (const [id, ask] of asks) {
      if (ask.tabId !== tabId) continue;
      if (ask.cleaning) {
        // 回答已经交了，只是删会话时页被关了：补一条收尾记录（页没了、会话没删成），再收掉这题。
        if (ask.cleanupTimer) {
          clearTimeout(ask.cleanupTimer);
          ask.cleanupTimer = null;
        }
        send({ type: 'cleanup-done', id: id, ok: false, step: 'tab-closed' });
        finishAsk(id);
        continue;
      }
      postTrace(id, '关页', '外部关闭');
      postError(id, 'no-page:tab-closed');
    }
  });

  function handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'hello-ok') {
      setStatus('connected', '已连接并配对');
      return;
    }
    if (msg.type === 'pong') return;

    if (msg.type === 'reload') {
      // 连接器说稳定目录里的扩展代码比正在跑的新：手上没题就重载，用上新代码；有题在跑不打断。
      if (asks.size > 0) return;
      setStatus('offline', '扩展代码有新版，重载中');
      try {
        chrome.runtime.reload();
      } catch (e) {
        /* 重载不了就继续用旧代码 */
      }
      return;
    }

    if (msg.type === 'close-browser') {
      closeBrowser(String(msg.id || ''));
      return;
    }

    if (msg.type === 'plan-action') {
      // 调用方审核完方案：把动作交给还开着的那个标签页，标签页没了就明确报错。
      const id = String(msg.id);
      const ask = asks.get(id);
      if (!ask || ask.tabId === null || ask.tabId === undefined) {
        postError(id, 'no-page:tab-closed');
        return;
      }
      const payload = {
        type: 'plan-action',
        id: id,
        action: msg.action === 'start' ? 'start' : 'revise',
        feedback: typeof msg.feedback === 'string' ? msg.feedback : '',
      };
      try {
        chrome.tabs.sendMessage(ask.tabId, payload, function () {
          if (chrome.runtime.lastError) postError(id, 'no-page:plan-action-failed');
        });
      } catch (e) {
        postError(id, 'no-page:plan-action-failed');
      }
      return;
    }

    if (msg.type === 'ask') {
      const job = {
        id: String(msg.id),
        prompt: typeof msg.prompt === 'string' ? msg.prompt : '',
        deepResearch: msg.deepResearch === true,
        site: msg.site === 'search' ? 'search' : 'gemini',
        // 用完删会话：连接器按插件设置给（默认删），谷歌搜索 AI 模式没有会话可删。
        deleteChat: msg.deleteChat === true && msg.site !== 'search',
        tabId: null,
        cleaning: false,
        cleanupTimer: null,
      };
      asks.set(job.id, job);
      dispatchAsk(job);
      return;
    }
  }

  /** 本扩展自己的页（换新代码页）：关浏览器时算本扩展的页，不算用户的页。 */
  function isOwnPage(url) {
    return url.indexOf('chrome-extension://' + chrome.runtime.id + '/') === 0;
  }

  /**
   * 连接器让关浏览器（风在后台自己起的 Chrome，题都做完了）：只关本扩展自己开的标签页和窗口。
   * 不是本扩展开的页一律当用户的页——刚开的新标签页、地址还没出来的页、正在地址栏输入的空页都算，
   * 碰到就回 user-tabs、一个窗口都不关，连接器以后也不再替他关。
   */
  function closeBrowser(requestId) {
    const reply = function (closed, reason, userTabs) {
      send({
        type: 'close-browser-result',
        id: requestId,
        closed: closed,
        reason: reason || '',
        userTabs: userTabs || 0,
      });
    };
    if (asks.size > 0) {
      reply(false, 'busy', 0);
      return;
    }
    try {
      chrome.windows.getAll({ populate: true }, function (windows) {
        if (chrome.runtime.lastError || !Array.isArray(windows)) {
          reply(false, 'list-failed', 0);
          return;
        }
        const closable = [];
        let userTabs = 0;
        for (const win of windows) {
          const tabs = win.tabs || [];
          // 没有页的窗口不是本扩展开的，也不碰。
          let allMine = tabs.length > 0;
          for (const tab of tabs) {
            if (ownTabIds.has(tab.id) || isOwnPage(String(tab.pendingUrl || tab.url || '')))
              continue;
            allMine = false;
            userTabs += 1;
          }
          if (allMine) closable.push(win.id);
        }
        if (userTabs > 0) {
          reply(false, 'user-tabs', userTabs);
          return;
        }
        // 先回话再关：窗口一关浏览器就退出，扩展跟着没了。
        reply(true, '', 0);
        for (const winId of closable) {
          try {
            chrome.windows.remove(winId);
          } catch (e) {
            /* 窗口已经没了 */
          }
        }
      });
    } catch (e) {
      reply(false, 'list-failed', 0);
    }
  }

  /** 连接断了：这一连接里的题连接器那头已按断开报错，旧标签页留着只会把回答串进重连后的同编号新题。 */
  function dropAsks() {
    const tabIds = [];
    for (const ask of asks.values()) {
      if (ask.tabId !== null && ask.tabId !== undefined) tabIds.push(ask.tabId);
    }
    asks.clear();
    for (const tabId of tabIds) {
      forgetOwnTab(tabId);
      forgetJobTokensOfTab(tabId);
      try {
        chrome.tabs.remove(tabId);
      } catch (e) {
        /* 标签页已经没了 */
      }
    }
  }

  function forceReconnect() {
    reconnectRequested = true;
    backoffMs = MIN_BACKOFF_MS;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws) {
      try {
        ws.close();
      } catch (e) {
        /* 已经断了 */
      }
    } else {
      reconnectRequested = false;
      connect();
    }
  }

  /** 引导文件是赋值语句、不能 eval；按写法抠出 url 和 token。 */
  function parseBootstrapText(text) {
    const u = /url\s*:\s*['"]([^'"]+)['"]/.exec(text);
    const t = /token\s*:\s*['"]([^'"]+)['"]/.exec(text);
    if (!u || !t || !u[1] || !t[1]) return null;
    return { url: u[1], token: t[1] };
  }

  /** 每 30 秒重读引导文件：没配上对/口令变了就换掉重连，不必手动重载扩展。 */
  function refreshBootstrap(done) {
    let settled = false;
    const finish = function () {
      if (settled) return;
      settled = true;
      if (done) done();
    };
    setTimeout(finish, 8000);
    try {
      Promise.resolve(fetch(chrome.runtime.getURL('src/bootstrap.js')))
        .then(function (res) {
          if (!res.ok) throw new Error('bootstrap fetch 失败');
          return res.text();
        })
        .then(function (text) {
          const next = parseBootstrapText(text);
          if (!next) return;
          const cur = bridge;
          if (cur && cur.url === next.url && cur.token === next.token) return;
          bridge = next;
          self.FENG_BRIDGE = next;
          forceReconnect();
        })
        .catch(function () {})
        .then(finish, finish);
    } catch (e) {
      finish();
    }
  }

  function connect() {
    if (!hasPairing()) {
      setStatus('unpaired', '没找到 src/bootstrap.js 里的配对信息');
      return;
    }
    if (connecting) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    connecting = true;
    let socket;
    try {
      socket = new WebSocket(buildUrl());
    } catch (e) {
      connecting = false;
      setStatus('offline', '连不上：' + ((e && e.message) || e));
      scheduleReconnect();
      return;
    }

    ws = socket;

    socket.onopen = function () {
      connecting = false;
      connected = true;
      backoffMs = MIN_BACKOFF_MS;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      setStatus('connected', '已连接');
      sendHello();
      startHeartbeat();
    };

    socket.onmessage = function (event) {
      handleMessage(event.data);
    };

    socket.onerror = function () {
      /* onclose 会跟着来，这里只留个状态 */
    };

    socket.onclose = function () {
      connecting = false;
      connected = false;
      stopHeartbeat();
      ws = null;
      dropAsks();
      setStatus('offline', '连不上：连接已断开，重连中');
      if (reconnectRequested) {
        reconnectRequested = false;
        connect();
      } else {
        scheduleReconnect();
      }
    };
  }

  function ensureAlarm() {
    try {
      chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
    } catch (e) {
      /* 忽略 */
    }
  }

  chrome.alarms.onAlarm.addListener(function (alarm) {
    if (alarm && alarm.name === ALARM_NAME) {
      // 30 秒兜底：重读引导文件（口令变了会自己重连），没连上再补一次 connect。
      refreshBootstrap(function () {
        if (!connected && !connecting) connect();
      });
    }
  });

  // 启动/唤醒先重读一次引导文件：importScripts 可能命中缓存里的旧口令，
  // fetch 绕过缓存读最新的。口令变了 refreshBootstrap 会自己重连，没变就补连一次。
  function startBridge() {
    ensureAlarm();
    refreshBootstrap(function () {
      if (!connected && !connecting) connect();
    });
  }

  chrome.runtime.onInstalled.addListener(startBridge);
  chrome.runtime.onStartup.addListener(startBridge);

  if (hasPairing()) {
    setStatus('offline', '等待连接');
  } else {
    setStatus('unpaired', '没找到 src/bootstrap.js 里的配对信息');
  }
  // 后台被回收重启时先把上次记下的自己开的页和发出去的串读回来，再连连接器。
  loadOwnTabs();
  loadJobTokens();
  startBridge();
})();
