/*
 * 风 · Gemini 助手 —— MV3 service worker
 * 连本机 WebSocket、配对、保活；第 2 轮起把 ask 真转给 gemini.google.com 标签页的 content script。
 * 同一时间只跑一件：第二件回 busy。content 回的 progress/answer/error 原样转给本机。
 */
(function () {
  'use strict';

  const ALARM_NAME = 'gemini-bridge-keepalive';
  const STATUS_KEY = 'bridgeStatus';
  const HEARTBEAT_MS = 20000;
  const BACKOFF_FACTOR = 1.8;
  const MIN_BACKOFF_MS = 1000;
  const MAX_BACKOFF_MS = 60000;
  const GEMINI_MATCH = 'https://gemini.google.com/*';
  const GEMINI_NEW_CHAT = 'https://gemini.google.com/app';
  const CONTENT_READY_TIMEOUT_MS = 20000;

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

  const bridge = self.FENG_BRIDGE || null;

  let ws = null;
  let connected = false;
  let connecting = false;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let backoffMs = MIN_BACKOFF_MS;

  // 当前在跑的一件：content script 回 answer/error 后清掉，才接下一件。
  let activeAsk = null;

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
    if (activeAsk && String(activeAsk.id) === String(id)) activeAsk = null;
  }

  function postError(id, reason) {
    send({ type: 'error', id: id, reason: reason });
    finishAsk(id);
  }

  /** 往 content script 送一次；回执里 lastError 说明脚本还没注入/页面已不在。 */
  function tryDeliver(tabId, job, deadline, done) {
    if (!activeAsk || String(activeAsk.id) !== String(job.id)) return;
    const payload = {
      type: 'ask',
      id: job.id,
      prompt: job.prompt,
      deepResearch: job.deepResearch,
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
    // 回执迟迟不来也当没送出去，避免把 job 永远挂在 activeAsk 上。
    setTimeout(function () {
      once(false);
    }, 3000);
    if (Date.now() >= deadline)
      setTimeout(function () {
        once(false);
      }, 0);
  }

  /** 新开的标签页要等 content script 注入，轮询到 ready 或超时。 */
  function deliverWithRetry(tabId, job, deadline) {
    (function attempt() {
      if (!activeAsk || String(activeAsk.id) !== String(job.id)) return;
      tryDeliver(tabId, job, deadline, function (ok) {
        if (!activeAsk || String(activeAsk.id) !== String(job.id)) return;
        if (ok) return;
        if (Date.now() < deadline) setTimeout(attempt, 500);
        else postError(job.id, 'no-page');
      });
    })();
  }

  /** 找已开的 Gemini 标签页；没有就开一个（不抢焦点），再把题交过去。 */
  function dispatchAsk(job) {
    const withTabs = function (tabs) {
      if (chrome.runtime.lastError || !tabs || tabs.length === 0) {
        chrome.tabs.create({ url: GEMINI_NEW_CHAT, active: false }, function (tab) {
          if (chrome.runtime.lastError || !tab || !tab.id) {
            postError(job.id, 'no-page');
            return;
          }
          activeAsk.tabId = tab.id;
          deliverWithRetry(tab.id, job, Date.now() + CONTENT_READY_TIMEOUT_MS);
        });
        return;
      }
      activeAsk.tabId = tabs[0].id;
      // 已开的页：脚本通常已注入，短暂重试即可。
      deliverWithRetry(tabs[0].id, job, Date.now() + 3000);
    };
    try {
      chrome.tabs.query({ url: GEMINI_MATCH }, function (tabs) {
        if (chrome.runtime.lastError) {
          postError(job.id, 'no-page');
          return;
        }
        withTabs(tabs);
      });
    } catch (e) {
      postError(job.id, 'no-page');
    }
  }

  /** content script 用 runtime.sendMessage 回 progress/answer/error，这里转给本机。 */
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type !== 'progress' && msg.type !== 'answer' && msg.type !== 'error') return;
    if (!activeAsk || String(msg.id) !== String(activeAsk.id)) return;
    const out = { type: msg.type, id: msg.id };
    if (msg.type === 'progress' && typeof msg.step === 'string') out.step = msg.step;
    if (msg.type === 'answer') {
      out.text = typeof msg.text === 'string' ? msg.text : '';
      out.links = Array.isArray(msg.links) ? msg.links : [];
    }
    if (msg.type === 'error') out.reason = typeof msg.reason === 'string' ? msg.reason : 'error';
    send(out);
    if (msg.type !== 'progress') finishAsk(msg.id);
  });

  chrome.tabs.onRemoved.addListener(function (tabId) {
    if (activeAsk && activeAsk.tabId === tabId) postError(activeAsk.id, 'no-page');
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

    if (msg.type === 'ask') {
      if (activeAsk) {
        send({ type: 'error', id: msg.id, reason: 'busy' });
        return;
      }
      activeAsk = {
        id: msg.id,
        prompt: typeof msg.prompt === 'string' ? msg.prompt : '',
        deepResearch: msg.deepResearch === true,
        tabId: null,
      };
      dispatchAsk(activeAsk);
      return;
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
      scheduleReconnect();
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
    if (alarm && alarm.name === ALARM_NAME && !connected) connect();
  });

  chrome.runtime.onInstalled.addListener(function () {
    ensureAlarm();
    connect();
  });

  chrome.runtime.onStartup.addListener(function () {
    ensureAlarm();
    connect();
  });

  ensureAlarm();
  if (hasPairing()) {
    setStatus('offline', '等待连接');
  } else {
    setStatus('unpaired', '没找到 src/bootstrap.js 里的配对信息');
  }
  connect();
})();
