/*
 * 风 · Gemini 助手 —— MV3 service worker
 * 第 1 轮只做三件事：连上风在本机开的 WebSocket、发 hello 完成配对、20 秒心跳 + alarm 兜底保活。
 * 不操作 Gemini 页面；这一轮收到 ask 一律回 error（reason「还没做」）。
 */
(function () {
  'use strict';

  const ALARM_NAME = 'gemini-bridge-keepalive';
  const STATUS_KEY = 'bridgeStatus';
  const HEARTBEAT_MS = 20000;
  const BACKOFF_FACTOR = 1.8;
  const MIN_BACKOFF_MS = 1000;
  const MAX_BACKOFF_MS = 60000;

  // 引导文件由插件每次启动重写：self.FENG_BRIDGE = { url, token }。
  // 先按扩展根相对路径读；service worker 在 src/ 下，相对路径可能落到 src/src，再兜底一次。
  // 两次都读不到就按「没配对」记状态，不抛错退出。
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

  /** 只记状态，不记口令。 */
  function setStatus(state, detail) {
    try {
      chrome.storage.local.set({
        [STATUS_KEY]: { state: state, detail: detail || '', at: Date.now() }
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
    const version =
      (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '0.0.0';
    send({
      type: 'hello',
      extensionId: chrome.runtime.id,
      version: version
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
      // 第 1 轮不操作页面：一律回「还没做」。
      send({ type: 'error', id: msg.id, reason: '还没做' });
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
