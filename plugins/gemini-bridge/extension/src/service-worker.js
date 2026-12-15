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
  // 换新代码页：连接器说有新代码时自开这一页，由它重载整个扩展（只剩它一页时它先垫空白页，免得 Chrome 退出）。
  // 带 from=worker：这一页知道是后台开的，同一份代码已经重载过时把自己关掉，不留一张空白页。
  const RELOAD_PAGE = 'src/reload.html?from=worker';
  // 手上有题时不重载，回给连接器的帧类型；和 connector/config.mjs 的 RELOAD_DEFERRED_TYPE 同一个值。
  const RELOAD_DEFERRED_TYPE = 'reload-deferred';
  // 附件：连接器先发带 files 的 ask，再把每个文件按段发 ask-file；收齐了才把题交给页面。
  // 下面三个值和 connector/attachments.mjs 的 ASK_FILE_TYPE、FILES_FEATURE、FRAME_MAX_BYTES 同一个值。
  const ASK_FILE_TYPE = 'ask-file';
  const FILES_FEATURE = 'files';
  // 单条消息上限：连接器每段都切在这以内，超了的帧不认（连接器配错了），这件按没收齐报失败。
  const FRAME_MAX_BYTES = 1024 * 1024;
  // 附件从连接器传过来最多等这么久：本机回环，100 MB 也就几秒，等不齐多半是连接器那头出了岔子。
  const FILE_TRANSFER_TIMEOUT_MS = 60000;
  // 页面向后台要附件分段的消息类型（content.js、ai-mode-content.js 经 attach.js 发）。
  const FILE_CHUNK_REQUEST = 'ask-file-chunk';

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

  // 换新代码页垫的空白页：runtime.reload() 会把 chrome.storage.session 一起清掉，
  // 记在那里的话重载后新起的后台就认不出这页、关浏览器时当成用户的页一直不关。
  // 所以单记进 chrome.storage.local（重载后还在）；浏览器重启后标签页编号会重用，runtime.onStartup 时清空。
  // 关浏览器时还要这页仍是空白新标签页才算，万一清漏了也碰不到用户正在看的页。
  const PAD_TABS_KEY = 'padTabIds';
  const padTabIds = new Set();
  // 浏览器刚启动、已经清过：启动时读回的旧编号晚到也不再并进来。
  let padTabsCleared = false;

  function localStore() {
    try {
      return (chrome.storage && chrome.storage.local) || null;
    } catch (e) {
      return null;
    }
  }

  /** 把垫的空白页编号写进 storage.local；写完（或写不了）再回调。 */
  function savePadTabs(done) {
    const finish = function () {
      if (done) done();
    };
    const local = localStore();
    if (!local || typeof local.set !== 'function') {
      finish();
      return;
    }
    try {
      local.set({ [PAD_TABS_KEY]: Array.from(padTabIds) }, finish);
    } catch (e) {
      finish();
    }
  }

  /** 记下垫的空白页：内存和 storage.local 一起记，写完回调（reload.js 等这一下再重载）。 */
  function addPadTab(tabId, done) {
    if (typeof tabId !== 'number') {
      if (done) done();
      return;
    }
    padTabIds.add(tabId);
    savePadTabs(done);
  }

  function forgetPadTab(tabId) {
    if (!padTabIds.delete(tabId)) return;
    savePadTabs();
  }

  /** 后台新起（含扩展重载后）读回垫过的空白页。 */
  function loadPadTabs() {
    const local = localStore();
    if (!local || typeof local.get !== 'function') return;
    try {
      local.get(PAD_TABS_KEY, function (saved) {
        if (padTabsCleared) return;
        const list = saved && saved[PAD_TABS_KEY];
        if (!Array.isArray(list)) return;
        for (const tabId of list) {
          if (typeof tabId === 'number') padTabIds.add(tabId);
        }
      });
    } catch (e) {
      /* 读不回来就只认这次运行里垫的页 */
    }
  }

  /** 浏览器重新启动：上一次会话的标签页编号作废（会被新页重用），清掉。 */
  function clearPadTabs() {
    padTabsCleared = true;
    padTabIds.clear();
    const local = localStore();
    if (!local) return;
    try {
      if (typeof local.remove === 'function') local.remove(PAD_TABS_KEY);
      else if (typeof local.set === 'function') local.set({ [PAD_TABS_KEY]: [] });
    } catch (e) {
      /* 清不掉下次关浏览器时还有空白页那道核对兜着 */
    }
  }

  /** 垫的那种页：空白新标签页（地址还没出来的也算），别的地址一律不认。 */
  function isBlankTab(url) {
    return (
      url === '' ||
      url === 'about:blank' ||
      url.indexOf('chrome://newtab') === 0 ||
      url.indexOf('chrome://new-tab-page') === 0
    );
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
      // 认附件：连接器只给报了这个能力的扩展派带附件的题。
      features: [FILES_FEATURE],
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
    const ask = asks.get(String(id));
    if (ask && ask.fileTimer) {
      clearTimeout(ask.fileTimer);
      ask.fileTimer = null;
    }
    // 附件内容随题一起丢掉，不在后台攒着。
    asks.delete(String(id));
  }

  /** base64 串解出来有几个字节：不真解，按长度和结尾的 = 算。 */
  function base64Bytes(text) {
    const len = text.length;
    if (len === 0) return 0;
    let padding = 0;
    if (text.charAt(len - 1) === '=') padding += 1;
    if (text.charAt(len - 2) === '=') padding += 1;
    return Math.floor((len * 3) / 4) - padding;
  }

  /** 连接器 ask 帧里的附件清单：名字、类型、大小、段数，都合格才收；不合格回 null。 */
  function readFileList(list) {
    if (!Array.isArray(list) || list.length === 0) return [];
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') return null;
      const size = Number(item.size);
      const chunks = Number(item.chunks);
      if (typeof item.name !== 'string' || item.name === '') return null;
      if (!isFinite(size) || size <= 0 || !isFinite(chunks) || chunks < 1 || chunks % 1 !== 0) {
        return null;
      }
      out.push({
        name: item.name,
        mime: typeof item.mime === 'string' ? item.mime : 'application/octet-stream',
        size: size,
        chunks: chunks,
        parts: new Array(chunks),
        got: 0,
      });
    }
    return out;
  }

  /** 附件都收齐了没有：每个文件每段都在、拼起来大小对得上。大小不对回出错的文件名。 */
  function filesState(ask) {
    for (const file of ask.files) {
      if (file.got < file.chunks) return { done: false, bad: '' };
    }
    for (const file of ask.files) {
      let bytes = 0;
      for (const part of file.parts) bytes += base64Bytes(part);
      if (bytes !== file.size) return { done: false, bad: file.name };
    }
    return { done: true, bad: '' };
  }

  /** 收一段附件：编号、文件序号、段序号都对得上才收；收齐了就放行投递。 */
  function takeFileChunk(msg) {
    const ask = asks.get(String(msg.id));
    if (!ask || !ask.files || ask.filesReady) return;
    const file = ask.files[Number(msg.file)];
    const seq = Number(msg.seq);
    if (!file || !isFinite(seq) || seq < 0 || seq >= file.chunks || typeof msg.data !== 'string') {
      return;
    }
    if (file.parts[seq] === undefined) file.got += 1;
    file.parts[seq] = msg.data;
    const state = filesState(ask);
    if (state.bad !== '') {
      failAsk(
        ask.id,
        'attach-failed：附件「' + state.bad + '」从连接器传过来大小对不上，这件没在跑',
      );
      return;
    }
    if (!state.done) return;
    ask.filesReady = true;
    if (ask.fileTimer) {
      clearTimeout(ask.fileTimer);
      ask.fileTimer = null;
    }
    postTrace(ask.id, '附件收齐', '个数=' + ask.files.length);
  }

  /** 报错并关掉这件开的页：附件没收齐这类在页面接手前就失败的，别把空页留着。 */
  function failAsk(id, reason) {
    const ask = asks.get(String(id));
    const tabId = ask ? ask.tabId : null;
    postError(id, reason);
    if (tabId !== null && tabId !== undefined) closeTab(tabId, id);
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
    // 附件只交清单（名字、类型、大小、段数），内容由页面按段来要，免得一条消息太大。
    if (job.files && job.files.length > 0) {
      payload.files = job.files.map(function (file) {
        return { name: file.name, mime: file.mime, size: file.size, chunks: file.chunks };
      });
      payload.uploadTimeoutMs = job.uploadTimeoutMs;
    }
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
      // 附件还没从连接器收齐：先等着，收不齐由附件计时器报失败，不按页面没就绪算；
      // 等附件的这段不占页面就绪的时限。
      if (cur.files && cur.files.length > 0 && !cur.filesReady) {
        deadline += 200;
        setTimeout(attempt, 200);
        return;
      }
      // 页面 complete 了才投递：还在加载时 Gemini 会在加载完后重建输入框、附件框，提前送进去的题
      // 填进旧框、附件框也还没就绪（2026-12-15 实测试过提前送，两题都没发出去）。
      // 被内存节省丢弃的页（discarded / unloaded）不会自己加载，重载一次。到点还没就绪报原因时带上
      // 标签页的实际状态，查得出是没加载完、被丢弃还是脚本没注入。chrome.tabs.get 是异步回调：状态只能在回调里读。
      const fail = function (tab) {
        const status = tab && typeof tab.status === 'string' ? tab.status : '查不到';
        const code =
          tab && tab.status === 'complete' ? 'no-page:content-not-ready' : 'no-page:not-loaded';
        postError(
          job.id,
          code +
            '（标签页状态=' +
            status +
            (tab && tab.discarded ? '，已被浏览器丢弃' : '') +
            '，等了 ' +
            Math.round(CONTENT_READY_TIMEOUT_MS / 1000) +
            ' 秒）',
        );
      };
      const retry = function (tab) {
        if (Date.now() < deadline) setTimeout(attempt, 500);
        else fail(tab);
      };
      const onTab = function (tab) {
        // lastError 只在回调内有效，出了回调就被清掉，必须在这里判。
        if (chrome.runtime.lastError || !tab) {
          retry(undefined);
          return;
        }
        if (tab.discarded === true || tab.status === 'unloaded') {
          if (!cur.reloadedUnloaded) {
            cur.reloadedUnloaded = true;
            try {
              chrome.tabs.reload(tabId, function () {
                void chrome.runtime.lastError;
              });
            } catch (e) {
              /* 重载不了就等到点报原因 */
            }
          }
          retry(tab);
          return;
        }
        if (tab.status !== 'complete') {
          retry(tab);
          return;
        }
        tryDeliver(tabId, job, deadline, function (ok) {
          const now = asks.get(String(job.id));
          if (!now || now.tabId !== tabId) return;
          if (ok) return;
          retry(tab);
        });
      };
      try {
        chrome.tabs.get(tabId, onTab);
      } catch (e) {
        // 标签页已经不在时 get 会抛，按没就绪处理，等下一轮。
        retry(undefined);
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
      // 后台标签页别被内存节省丢弃：丢弃的页不加载、内容脚本不注入，题就送不进去。
      try {
        chrome.tabs.update(tab.id, { autoDiscardable: false }, function () {
          void chrome.runtime.lastError;
        });
      } catch (e) {
        /* 老版本 Chrome 没这个属性，照常投递 */
      }
      deliverWithRetry(tab.id, job, Date.now() + CONTENT_READY_TIMEOUT_MS);
    });
  }

  /** content script 用 runtime.sendMessage 回 progress/trace/plan/answer/error，按编号转给本机。 */
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return;
    // 换新代码页（reload.js）重载前垫的空白页是它自己开的：把编号记进来，关浏览器时算本扩展的页。
    // 报的是垫的那一页（msg.tabId），不是发消息的换新代码页本身（sender.tab）。只认本扩展自己页发来的。
    if (msg.type === 'own-tab') {
      const fromUrl = sender && typeof sender.url === 'string' ? sender.url : '';
      if (fromUrl !== '' && !isOwnPage(fromUrl)) return;
      const fromSender = sender && sender.tab ? sender.tab.id : undefined;
      const tabId = typeof msg.tabId === 'number' ? msg.tabId : fromSender;
      // 记进 storage.local 写完再回话：reload.js 等到回话才重载，免得重载抢在写盘前面。
      addPadTab(tabId, function () {
        try {
          sendResponse({ ok: true });
        } catch (e) {
          /* 那一页已经没了 */
        }
      });
      return true;
    }
    // 页面来要附件的一段：只给这件自己开的那个标签页，别的页（哪怕是 Gemini）一律不给。
    if (msg.type === FILE_CHUNK_REQUEST) {
      const owner = asks.get(String(msg.id));
      const fromTab = sender && sender.tab ? sender.tab.id : undefined;
      const file = owner && owner.filesReady ? owner.files[Number(msg.file)] : undefined;
      const part = file ? file.parts[Number(msg.seq)] : undefined;
      if (!owner || fromTab !== owner.tabId || typeof part !== 'string') {
        sendResponse({ ok: false });
        return;
      }
      sendResponse({ ok: true, data: part });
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
    forgetPadTab(tabId);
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
      // 连接器说稳定目录里的扩展代码比正在跑的新：手上没题就自开换新代码页重载，用上新代码；
      // 有题在跑不打断，回 reload-deferred，连接器等题收完再补发。
      if (asks.size > 0) {
        send({
          type: RELOAD_DEFERRED_TYPE,
          version: typeof msg.version === 'string' ? msg.version : '',
          busy: asks.size,
        });
        return;
      }
      setStatus('offline', '扩展代码有新版，重载中');
      openReloadPage();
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

    if (msg.type === ASK_FILE_TYPE) {
      takeFileChunk(msg);
      return;
    }

    if (msg.type === 'ask') {
      const files = readFileList(msg.files);
      if (files === null) {
        send({
          type: 'error',
          id: String(msg.id),
          reason: 'attach-failed：附件清单看不懂，这件没在跑',
        });
        return;
      }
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
        files: files,
        filesReady: files.length === 0,
        fileTimer: null,
        uploadTimeoutMs:
          typeof msg.uploadTimeoutMs === 'number' && msg.uploadTimeoutMs > 0
            ? msg.uploadTimeoutMs
            : 0,
      };
      asks.set(job.id, job);
      if (!job.filesReady) {
        job.fileTimer = setTimeout(function () {
          job.fileTimer = null;
          if (asks.get(job.id) !== job || job.filesReady) return;
          failAsk(
            job.id,
            'attach-failed：附件 ' +
              Math.round(FILE_TRANSFER_TIMEOUT_MS / 1000) +
              ' 秒内没从连接器传完，这件没在跑',
          );
        }, FILE_TRANSFER_TIMEOUT_MS);
      }
      dispatchAsk(job);
      return;
    }
  }

  /** 后台开换新代码页（不抢焦点），由它重载；开不出来就直接重载。 */
  function openReloadPage() {
    const reloadNow = function () {
      try {
        chrome.runtime.reload();
      } catch (e) {
        /* 重载不了就继续用旧代码，连接器到点会提示重启 Chrome */
      }
    };
    try {
      chrome.tabs.create(
        { url: chrome.runtime.getURL(RELOAD_PAGE), active: false },
        function (tab) {
          if (chrome.runtime.lastError || !tab || typeof tab.id !== 'number') {
            reloadNow();
            return;
          }
          addOwnTab(tab.id);
        },
      );
    } catch (e) {
      reloadNow();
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
            const url = String(tab.pendingUrl || tab.url || '');
            if (ownTabIds.has(tab.id) || isOwnPage(url)) continue;
            // 换新代码页垫的空白页：编号记过、而且还是空白新标签页才算本扩展的。
            if (padTabIds.has(tab.id) && isBlankTab(url)) continue;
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
      // 超过单条上限的帧不认：连接器每段都切在上限以内，超了说明那头配错了，这件按附件没收齐报失败。
      if (typeof event.data === 'string' && event.data.length > FRAME_MAX_BYTES) return;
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
  // 浏览器重新启动：上次会话垫的空白页编号作废（新页会重用这些编号）。
  chrome.runtime.onStartup.addListener(clearPadTabs);

  if (hasPairing()) {
    setStatus('offline', '等待连接');
  } else {
    setStatus('unpaired', '没找到 src/bootstrap.js 里的配对信息');
  }
  // 后台被回收重启时先把上次记下的自己开的页和发出去的串读回来，再连连接器。
  loadOwnTabs();
  loadJobTokens();
  loadPadTabs();
  startBridge();
})();
