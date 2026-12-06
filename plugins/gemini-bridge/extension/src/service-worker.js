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
  const CONTENT_READY_TIMEOUT_MS = 60000;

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
    const url = job.site === 'search' ? AI_MODE_NEW : GEMINI_NEW_CHAT;
    chrome.tabs.create({ url: url, active: false }, function (tab) {
      if (chrome.runtime.lastError || !tab || !tab.id) {
        postError(job.id, 'no-page:create-failed');
        return;
      }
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
    if (
      msg.type !== 'progress' &&
      msg.type !== 'trace' &&
      msg.type !== 'plan' &&
      msg.type !== 'answer' &&
      msg.type !== 'error'
    ) {
      return;
    }
    const ask = asks.get(String(msg.id));
    if (!ask) return;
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
    if (msg.type === 'answer' || msg.type === 'error') {
      finishAsk(msg.id);
      closeTab(ask.tabId, msg.id);
    }
  });

  chrome.tabs.onRemoved.addListener(function (tabId) {
    for (const [id, ask] of asks) {
      if (ask.tabId !== tabId) continue;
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
        tabId: null,
      };
      asks.set(job.id, job);
      dispatchAsk(job);
      return;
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
  startBridge();
})();
