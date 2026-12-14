/* global process, setTimeout, clearTimeout */
/**
 * M12 Marvis 真驱动：照 派Marvis.cjs 的做法，用 Node 自带 fetch 和全局 WebSocket
 * 连本机调试端口，在界面里新建对话、读侧栏、取回复、点停止、找确认卡、点确认或取消。
 * 真机运行要先经用户同意；本模块在 import 时不访问端口、不查进程、不启动 Marvis。
 * 不依赖任何第三方包，也不引用记忆仓库的脚本路径。
 */
import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MARVIS_CDP_URL,
  MARVIS_PORT_DOWN_CODE,
  MARVIS_PORT_OCCUPIED_CODE,
  MARVIS_PORT_OCCUPIED_MESSAGE,
  MARVIS_PORT_STATE,
  MARVIS_SILENT_ARGS,
  marvisPortError,
  marvisPortWaitNotice,
  probeMarvisPort,
  resolveMarvisConnection,
} from './connection.mjs';

function isRecordLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 风在 Marvis 窗口顶上挂的小标，告诉你自动确认正开着。 */
export const MARVIS_BADGE_TEXT = '风在帮你自动确认';

const PAGE_PRELUDE = String.raw`
globalThis.keyOf = (e) => {
  const fk = Object.keys(e).find((k) => k.startsWith('__reactFiber'));
  for (let f = fk ? e[fk] : null, i = 0; f && i < 6; i++, f = f.return) {
    if (f.key && String(f.key).startsWith('conv_')) return String(f.key);
  }
  return '';
};
globalThis.activeItem = () => [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].find((e) => /(^|\s)_active_/.test(String(e.className))) || null;
globalThis.inputArea = () => document.querySelector('[dt-eid="chat_input"]') || document.querySelector('.semi-aiChatInput');
globalThis.parseStatus = (params) => {
  const m = /(?:^|&)status=([^&]*)/.exec(String(params || ''));
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
};
globalThis.normalizeStatus = (s) => /in_progress|running|generating/i.test(String(s)) ? 'running' : /complet|done|finish/i.test(String(s)) ? 'completed' : String(s || 'unknown');
globalThis.writeEditor = (ed, text) => {
  if (ed.editor && ed.editor.commands && typeof ed.editor.commands.setContent === 'function') {
    const content = String(text).replace(/\r\n/g, '\n').split('\n').map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' }));
    ed.editor.commands.setContent({ type: 'doc', content });
    return ed.editor.getText().trim() ? '' : '写入后输入框还是空的';
  }
  ed.focus();
  document.execCommand('selectAll', false, null);
  document.execCommand('insertText', false, text);
  return '';
};
globalThis.userText = (u) => {
  const direct = String((u && (u.innerText || u.textContent)) || '').trim();
  if (direct) return direct;
  const fk = Object.keys(u).find((k) => k.startsWith('__reactFiber'));
  for (let f = fk ? u[fk] : null, i = 0; f && i < 15; i++, f = f.return) {
    const p = f.memoizedProps;
    if (p && p.message && Array.isArray(p.message.content)) {
      return p.message.content.filter((c) => c && c.type === 'message').map((c) => (Array.isArray(c.content) ? c.content : []).map((x) => (typeof x.text === 'string' ? x.text : '')).join('')).join('').trim();
    }
  }
  return '';
};
globalThis.findTurn = (taskKey) => {
  const users = [...document.querySelectorAll('[dt-eid="xiaobao_user_message_content"]')];
  const rawKey = String(taskKey || '');
  // 对话编号是 conv_xxx 时已经切到那一轮，不用再拿任务文字前 40 字认领。
  if (rawKey.startsWith('conv_')) {
    if (!users.length) return null;
    return { all: (sel) => [...document.querySelectorAll(sel)] };
  }
  const key = rawKey.replace(/\s+/g, ' ').trim().slice(0, 40);
  const mine = users.filter((u) => userText(u).replace(/\s+/g, ' ').trim().startsWith(key));
  const me = mine.at(-1) || null;
  if (!me) return null;
  const next = users[users.indexOf(me) + 1] || null;
  const inTurn = (e) => !!(me.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) && (!next || !!(next.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_PRECEDING));
  return { all: (sel) => [...document.querySelectorAll(sel)].filter(inTurn) };
};
globalThis.askText = (e) => String((e && (e.innerText || e.textContent)) || '').replace(/\u200b/g, '').trim();
globalThis.askCls = (e) => String((e && e.className && e.className.baseVal !== undefined) ? e.className.baseVal : (e && e.className) || '');
globalThis.askTestNode = (e) => {
  for (let n = e, i = 0; n && i < 14; n = n.parentElement, i += 1) {
    if (n.getAttribute && n.getAttribute('data-mac-test') !== null) return true;
    if (n.id && String(n.id).startsWith('mac_dup_')) return true;
  }
  return false;
};
globalThis.askDisabled = (e) => {
  if (!e) return true;
  if (e.disabled === true || e.getAttribute('aria-disabled') === 'true') return true;
  for (let n = e, i = 0; n && i < 4; n = n.parentElement, i += 1) {
    if (/_?Disabled/i.test(askCls(n))) return true;
  }
  return false;
};
globalThis.askDone = (e) => /已确认|已取消|已完成|已处理|已关闭|已执行/.test(askText(e));
globalThis.askCards = (root) => Array.isArray(root)
  ? root.filter((e) => /^xiaobao_ask_user_(confirm|file|text)$/.test(String(e.getAttribute('dt-eid') || '')))
  : [...root.querySelectorAll('[dt-eid="xiaobao_ask_user_confirm"], [dt-eid="xiaobao_ask_user_file"], [dt-eid="xiaobao_ask_user_text"]')];
globalThis.askType = (eid) => eid === 'xiaobao_ask_user_file' ? 'file' : eid === 'xiaobao_ask_user_text' ? 'text' : 'confirm';
globalThis.askAction = (card, confirm) => [...card.querySelectorAll('[dt-eid]')].find((e) => {
  const eid = String(e.getAttribute('dt-eid') || '');
  return confirm ? (/_yes_btn$/.test(eid) || /_confirm_btn$/.test(eid)) && !/_cancel_btn$/.test(eid) : /_cancel_btn$/.test(eid);
}) || null;
globalThis.askOptionEls = (card) => [...card.querySelectorAll('[role="radio"], [role="option"], [class*="option"], [class*="Option"]')].filter((e) => e.getAttribute('dt-eid') !== 'xiaobao_ask_user_file_select_all' && askText(e) && !askDisabled(e) && !askTestNode(e) && !askDone(e));
globalThis.askInputOf = (card) => card.querySelector('.ProseMirror, textarea, input[type="text"], [contenteditable="true"]');
globalThis.askHead = (card) => askText(card).replace(/\s+/g, ' ').slice(0, 80);
globalThis.askFingerprint = (card, index) => askType(card.getAttribute('dt-eid')) + '|' + index + '|' + askHead(card);
globalThis.askInfo = (card, index) => {
  const raw = askText(card);
  const yes = askAction(card, true);
  const cancel = askAction(card, false);
  const type = askType(card.getAttribute('dt-eid'));
  const disabled = askDisabled(yes);
  const selectAll = card.querySelector('[dt-eid="xiaobao_ask_user_file_select_all"]');
  const options = askOptionEls(card);
  // 历史卡、测试卡和没有前置动作可做的禁用卡都不进入待确认列表。
  if (!yes || askTestNode(card) || askTestNode(yes) || askDone(yes)) return null;
  if (cancel && askDisabled(cancel)) return null;
  const needSelect = type === 'file' && disabled && !!selectAll && !askDisabled(selectAll) && !askTestNode(selectAll);
  const needPick = type === 'text' && disabled && options.length > 0;
  if (disabled && !needSelect && !needPick) return null;
  const eid = card.getAttribute('dt-eid') || '';
  const fingerprint = askFingerprint(card, index);
  return {
    eid,
    cardId: eid + '#' + fingerprint,
    fingerprint,
    type,
    head: askHead(card),
    needSelect,
    needPick,
    raw,
    question: raw,
    options: options.map(askText),
    optionCount: options.length,
    hasInput: !!askInputOf(card),
  };
};
globalThis.cardById = (cards, id) => {
  const key = String(id || '');
  return cards.find((item) => {
    const index = cards.filter((other) => askType(other.getAttribute('dt-eid')) === askType(item.getAttribute('dt-eid'))).indexOf(item);
    return item.getAttribute('dt-eid') === key
      || askFingerprint(item, index) === key
      || item.getAttribute('dt-eid') + '#' + askFingerprint(item, index) === key;
  }) || null;
};
globalThis.clickConv = (key) => {
  const item = [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].find((e) => keyOf(e) === key);
  if (!item) return '侧栏里找不到这个对话';
  if (!/(^|\s)_active_/.test(String(item.className))) item.click();
  return '';
};
// 最后一张卡片里 Marvis 说过的全部正文，按出现顺序；思考段和交回正文是两条，别只取最后一条。
globalThis.replyBodiesOf = (taskKey) => {
  const turn = findTurn(taskKey);
  if (!turn) return [];
  const cards = turn.all('[dt-eid="xiaobao_agent_card"]');
  const card = cards.at(-1);
  if (!card) return [];
  let msg = null;
  const fk = Object.keys(card).find((k) => k.startsWith('__reactFiber'));
  for (let f = fk ? card[fk] : null, i = 0; f && i < 15; i++, f = f.return) {
    const p = f.memoizedProps;
    if (p && p.message && Array.isArray(p.message.content)) { msg = p.message; break; }
  }
  const said = msg ? msg.content.filter((c) => c && c.type === 'message').map((c) => (Array.isArray(c.content) ? c.content : []).map((x) => (typeof x.text === 'string' ? x.text : '')).join('').trim()).filter(Boolean) : [];
  if (said.length) return said;
  const text = (card.querySelector('.agent-card-content')?.innerText || card.innerText || '').trim();
  return text ? [text] : [];
};
globalThis.replyOf = (taskKey) => {
  const said = replyBodiesOf(taskKey);
  return said.length ? said.at(-1) : '';
};
`;

class CdpPage {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.wait = new Map();
    this.closed = false;
    ws.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      const waiter = this.wait.get(message.id);
      if (waiter !== undefined) {
        this.wait.delete(message.id);
        waiter(message);
      }
    };
    ws.onclose = () => {
      this.closed = true;
      for (const waiter of this.wait.values()) {
        waiter({ error: { message: '和 Marvis 页面的调试连接断了' } });
      }
      this.wait.clear();
    };
  }

  static async open(fetchImpl, WebSocketImpl) {
    const response = await fetchImpl(`${MARVIS_CDP_URL}/json/list`);
    const list = await response.json();
    const target = list.find((item) => item.type === 'page' && /marvis/i.test(String(item.url)));
    if (target === undefined) {
      throw new Error('调试端口通了，但找不到 Marvis 主页面');
    }
    const ws = new WebSocketImpl(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('连不上 Marvis 页面的调试通道'));
    });
    const page = new CdpPage(ws);
    // 不在一上线就开焦点仿真：开了 document.hasFocus() 恒真，peek 报的 focused 永远 true，
    // 服务层「Marvis 在后台才去点别的会话」那段就成了走不到的死分支。
    // 真要点卡时由 withPageFocus 临时开、点完关（见 createMarvisDriver）。
    return page;
  }

  send(payload) {
    if (this.closed) {
      return Promise.resolve({ error: { message: '和 Marvis 页面的调试连接已经断了' } });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.wait.delete(payload.id)) {
          this.closed = true;
          try {
            this.ws.close();
          } catch {
            // 超时后强制废弃旧连接，下一次操作重新连。
          }
          resolve({ error: { message: 'Marvis 页面没有回应，已断开旧连接，请重试' } });
        }
      }, 60000);
      this.wait.set(payload.id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async call(method, params) {
    const response = await this.send({ id: ++this.id, method, params });
    if (response.error !== undefined) {
      throw new Error(`调试命令 ${method} 出错：${String(response.error.message)}`);
    }
    return response.result;
  }

  async evaluate(expression) {
    const response = await this.send({
      id: ++this.id,
      method: 'Runtime.evaluate',
      params: {
        expression: `${PAGE_PRELUDE}\n${expression}`,
        awaitPromise: true,
        returnByValue: true,
      },
    });
    if (response.error !== undefined) {
      throw new Error(`页面脚本出错：${String(response.error.message)}`);
    }
    if (response.result?.exceptionDetails !== undefined) {
      throw new Error(
        `页面脚本出错：${JSON.stringify(response.result.exceptionDetails).slice(0, 300)}`,
      );
    }
    return response.result?.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // 已经断了。
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** 创建真驱动；launcher / hasProcess 必须由调用方注入，真机跑之前要先取得用户同意。 */
export function createMarvisDriver(options = {}) {
  if (process.env['FENG_E2E_FAKE_MEMBERS'] === '1') {
    throw new Error('e2e 环境拒绝构造成员 marvis 的 Marvis 真驱动');
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const WebSocketImpl = options.WebSocket ?? globalThis.WebSocket;
  const launcher = options.launcher;
  const hasProcess = options.hasProcess ?? (() => Promise.resolve(false));
  const isProcessAlive = options.isProcessAlive;
  // 等端口开始时的中间提示：调用方每次传的 onWaiting 优先，其次驱动级的 onPortWait。
  const onPortWait = typeof options.onPortWait === 'function' ? options.onPortWait : null;
  // 拉起后端口没开时记下进程号：下次先看它还在不在，在就只等端口、不拉第二个，也绝不强杀。
  let launchedPid = null;
  let launchedEver = false;
  const launchedPortFailMessage = 'Marvis 已打开但调试端口没开，可稍后重试或手动关掉';
  const waitMs = options.waitMs ?? 1000;
  const waitAttempts = options.waitAttempts ?? 60;
  const pollMs = options.pollMs ?? 1000;
  const pollAttempts = options.pollAttempts ?? 30;
  // 每张卡的确认进度写到插件数据目录；先写临时文件再改名，进程被关也不会留下半个 JSON。
  const dataDir =
    typeof options.dataDir === 'string' && options.dataDir !== ''
      ? options.dataDir
      : join(tmpdir(), 'feng-marvis-confirm');
  const progressFile = join(dataDir, 'marvis-confirm-progress.json');
  const log =
    typeof options.log === 'function'
      ? options.log
      : (message) => {
          process.stderr.write(String(message) + '\n');
        };
  let page = null;
  let uiChain = Promise.resolve();

  function readProgress() {
    try {
      const parsed = JSON.parse(readFileSync(progressFile, 'utf8'));
      return isRecordLike(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeProgress(data) {
    try {
      mkdirSync(dataDir, { recursive: true });
      const tmp = progressFile + '.tmp';
      writeFileSync(tmp, JSON.stringify(data), 'utf8');
      renameSync(tmp, progressFile);
    } catch (error) {
      log('[marvis] 写确认进度失败：' + (error instanceof Error ? error.message : String(error)));
    }
  }

  function clearProgress() {
    try {
      unlinkSync(progressFile);
    } catch {
      // 进度文件本来就不存在。
    }
  }

  if (typeof fetchImpl !== 'function' || typeof WebSocketImpl !== 'function') {
    throw new Error('当前 Node 没有内置 fetch / WebSocket，不能驱动 Marvis 调试端口');
  }

  /** 探一次调试端口：marvis / occupied / down 三种，探测本身只读。 */
  async function cdpState() {
    return (await probeMarvisPort(fetchImpl, MARVIS_CDP_URL)).state;
  }

  async function cdpUp() {
    return (await cdpState()) === MARVIS_PORT_STATE.marvis;
  }

  /** 发一条「正在等端口」的中间提示；提示回调出错不影响等端口本身。 */
  function noticeWaiting(onWaiting) {
    const notify = typeof onWaiting === 'function' ? onWaiting : onPortWait;
    if (notify === null) return;
    const totalMs = Math.max(0, waitAttempts * waitMs);
    try {
      notify({ message: marvisPortWaitNotice(totalMs), totalMs, attempts: waitAttempts });
    } catch {
      // 提示没发出去也照常等。
    }
  }

  /**
   * 有界地等端口：最多 waitAttempts 次、每次隔 waitMs，不加端口配置项。
   * 第一次没通就发一条中间提示；回最后看到的端口状态（marvis / occupied / down）。
   */
  async function waitForPort(onWaiting) {
    let last = MARVIS_PORT_STATE.down;
    for (let i = 0; i < waitAttempts; i += 1) {
      last = await cdpState();
      if (last === MARVIS_PORT_STATE.marvis) {
        return last;
      }
      if (i === 0) noticeWaiting(onWaiting);
      await sleep(waitMs);
    }
    return last;
  }

  /** 等完还没连上：被别的程序占着和一直不通分开报，各带原因码。 */
  function portWaitError(state) {
    if (state === MARVIS_PORT_STATE.occupied) {
      return marvisPortError(MARVIS_PORT_OCCUPIED_CODE, MARVIS_PORT_OCCUPIED_MESSAGE);
    }
    return marvisPortError(MARVIS_PORT_DOWN_CODE, launchedPortFailMessage);
  }

  function pidFromLaunchResult(result) {
    if (typeof result === 'number' && Number.isInteger(result) && result > 0) return result;
    if (result !== null && typeof result === 'object') {
      const pid = result.pid;
      if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) return pid;
    }
    return null;
  }

  async function launchedStillOpen() {
    if (launchedEver === false) return false;
    if (launchedPid !== null) {
      if (typeof isProcessAlive === 'function') {
        return (await isProcessAlive(launchedPid)) === true;
      }
      // 信号 0 只查在不在，不发信号、不杀进程。
      try {
        process.kill(launchedPid, 0);
        return true;
      } catch (error) {
        return error?.code === 'EPERM';
      }
    }
    // 启动器没给进程号：用进程探测兜底，别重复拉起。
    return (await hasProcess()) === true;
  }

  async function connect(connectOptions = {}) {
    if (page !== null && page.closed !== true) {
      return { action: 'reuse', launched: false };
    }
    page?.close();
    page = null;
    const portState = await cdpState();
    const result = await resolveMarvisConnection({
      portState,
      // 端口通或被别的程序占着都不用再查进程。
      hasProcess: portState === MARVIS_PORT_STATE.down ? await hasProcess() : false,
      launch: launcher,
      waitForPort: () => waitForPort(connectOptions?.onWaiting),
      args: MARVIS_SILENT_ARGS,
    });
    page = await CdpPage.open(fetchImpl, WebSocketImpl);
    return result;
  }

  /** 切界面、填字、点按钮都必须排队；两件活并行时不能同时抢输入框。 */
  function withUiLock(fn) {
    const next = uiChain.then(fn);
    uiChain = next.catch(() => undefined);
    return next;
  }

  async function ensurePage() {
    if (page === null || page.closed === true) {
      await connect();
    }
    return page;
  }

  async function createConversation(text) {
    await ensurePage();
    return withUiLock(async () => {
      const known = await page.evaluate(
        `(() => [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].map((e) => keyOf(e)).filter(Boolean))()`,
      );
      const knownKeys = new Set(Array.isArray(known) ? known : []);
      const clickError = await page.evaluate(`(() => {
        const b = document.querySelector('[dt-eid="sidebar_new_chat_btn"]');
        if (!b) return '找不到新建对话按钮';
        b.click();
        return '';
      })()`);
      if (typeof clickError === 'string' && clickError.length > 0) {
        throw new Error(clickError);
      }
      let editorReady = false;
      for (let i = 0; i < 20; i += 1) {
        await sleep(300);
        editorReady =
          (await page.evaluate(
            `(() => !!document.querySelector('[dt-eid="chat_input_editor"] .ProseMirror, [dt-eid="chat_input_editor"].ProseMirror, .ProseMirror'))()`,
          )) === true;
        if (editorReady) {
          break;
        }
      }
      if (!editorReady) {
        throw new Error('新建对话后等不到输入框');
      }
      const activeKey = String(
        (await page.evaluate(
          `(() => { const active = activeItem(); return active ? keyOf(active) : ''; })()`,
        )) ?? '',
      );
      const fillText = String(text ?? '');
      const fill = await page.evaluate(`(() => {
        const activeKey = ${JSON.stringify(activeKey)};
        if (activeKey) {
          const active = activeItem();
          if (!active || keyOf(active) !== activeKey) return '侧栏当前项不是自己的对话，不填字';
        }
        const ed = (inputArea() && inputArea().querySelector('.ProseMirror')) || document.querySelector('[dt-eid="chat_input_editor"] .ProseMirror') || document.querySelector('.ProseMirror');
        if (!ed) return '找不到输入框';
        return writeEditor(ed, ${JSON.stringify(fillText)});
      })()`);
      if (typeof fill === 'string' && fill.length > 0) {
        throw new Error(fill);
      }
      let sent = false;
      for (let i = 0; i < 40; i += 1) {
        await sleep(250);
        const clicked = await page.evaluate(`(() => {
          const activeKey = ${JSON.stringify(activeKey)};
          if (activeKey) {
            const active = activeItem();
            if (!active || keyOf(active) !== activeKey) return '侧栏当前项不是自己的对话，不发送';
          }
          const area = inputArea();
          const btn = area ? area.querySelector('button.semi-aiChatInput-footer-action-button') : null;
          if (btn && !/send-disabled/.test(String(btn.className)) && !btn.disabled) {
            btn.click();
            return true;
          }
          return false;
        })()`);
        if (clicked === true) {
          sent = true;
          break;
        }
        if (typeof clicked === 'string') {
          throw new Error(clicked);
        }
        const empty = await page.evaluate(`(() => {
          const area = inputArea();
          const ed = area ? area.querySelector('.ProseMirror') : null;
          if (!ed) return false;
          const value = ed.editor && typeof ed.editor.getText === 'function' ? ed.editor.getText() : ed.innerText || '';
          return !String(value).trim();
        })()`);
        if (empty === true) {
          const refilled = await page.evaluate(`(() => {
            const activeKey = ${JSON.stringify(activeKey)};
            if (activeKey) {
              const active = activeItem();
              if (!active || keyOf(active) !== activeKey) return '侧栏当前项不是自己的对话，不填字';
            }
            const ed = (inputArea() && inputArea().querySelector('.ProseMirror')) || document.querySelector('[dt-eid="chat_input_editor"] .ProseMirror') || document.querySelector('.ProseMirror');
            if (!ed) return '找不到输入框';
            return writeEditor(ed, ${JSON.stringify(fillText)});
          })()`);
          if (typeof refilled === 'string' && refilled.length > 0) {
            throw new Error(refilled);
          }
        }
      }
      if (!sent) {
        throw new Error('文字填进去了，但发送按钮一直不可点');
      }
      for (let i = 0; i < 30; i += 1) {
        await sleep(500);
        const rows =
          await page.evaluate(`(() => [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].map((e) => ({
          sessionId: keyOf(e),
          active: /(^|\\s)_active_/.test(String(e.className)),
        })).filter((item) => item.sessionId))()`);
        const fresh = (Array.isArray(rows) ? rows : []).filter(
          (item) => item.sessionId && !knownKeys.has(item.sessionId),
        );
        if (fresh.length > 0) {
          const mine = fresh.find((item) => item.active === true) ?? fresh[0];
          return { sessionId: mine.sessionId };
        }
      }
      throw new Error('发出去了，但 15 秒内侧栏没出现新对话，认不出是哪一个；到 Marvis 界面看一眼');
    });
  }

  /**
   * 删一个 Marvis 对话：先按侧栏状态拦下正在跑的那条，再调 Marvis 页面里它自己的
   * connection.action({ action: 'conversations.delete', conversation_id })，不伪造请求、不改本地数据。
   */
  async function deleteConversation(sessionId) {
    const id = String(sessionId ?? '');
    if (id === '') throw new Error('没有 Marvis 对话编号，不删');
    const current = await ensurePage();
    const rows =
      await current.evaluate(`(() => [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].map((e) => ({
      sessionId: keyOf(e),
      status: normalizeStatus(parseStatus(e.getAttribute('dt-params'))),
    })).filter((item) => item.sessionId))()`);
    const row = Array.isArray(rows) ? rows.find((item) => item.sessionId === id) : null;
    if (row !== null && row !== undefined && row.status === 'running') {
      throw new Error('这条 Marvis 对话正在跑，先停掉再删');
    }
    const result = await current.evaluate(`(async () => {
      const wanted = ${JSON.stringify(id)};
      let connection = null;
      const items = [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')];
      for (const el of (items.length > 0 ? items : [document.body])) {
        const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
        for (let f = fk ? el[fk] : null, i = 0; f && i < 40; i++, f = f.return) {
          const value = f.memoizedProps && f.memoizedProps.value;
          const manager = value && value.connectionManager;
          if (manager && manager.connection && typeof manager.connection.action === 'function') {
            connection = manager.connection;
            break;
          }
        }
        if (connection) break;
      }
      if (!connection) return { ok: false, error: '没找到 Marvis 自己的删除对话接口' };
      const res = await connection.action({ action: 'conversations.delete', conversation_id: wanted });
      if (!res || res.ok !== true) {
        return { ok: false, error: String(res?.error?.message ?? 'Marvis 删除对话失败') };
      }
      return { ok: true };
    })()`);
    if (result?.ok !== true) throw new Error(String(result?.error ?? 'Marvis 删除对话失败'));
    return { ok: true, conversationId: id };
  }

  async function listConversations() {
    const current = await ensurePage();
    return current.evaluate(`(() => [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].map((e) => ({
      sessionId: keyOf(e),
      status: normalizeStatus(parseStatus(e.getAttribute('dt-params'))),
    })).filter((item) => item.sessionId))()`);
  }

  async function openConversation(pageRef, sessionId) {
    const opened = await pageRef.evaluate(`(async () => {
      const err = clickConv(${JSON.stringify(sessionId)});
      if (err) return { error: err };
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const active = activeItem();
        if (active && keyOf(active) === ${JSON.stringify(sessionId)} && (inputArea() || document.querySelector('[dt-eid="xiaobao_agent_card"]'))) return { ok: true };
      }
      return { error: '切到对话后 4 秒还没显示出来' };
    })()`);
    if (opened?.ok !== true) {
      throw new Error(String(opened?.error ?? '切不过去'));
    }
  }

  /** 只读当前侧栏选中的会话编号：不点列表，也不改当前会话。 */
  async function currentConversationId() {
    await ensurePage();
    return String(
      (await page.evaluate(
        `(() => { const active = activeItem(); return active ? keyOf(active) : ''; })()`,
      )) ?? '',
    );
  }

  /** 本人还看着我们切过去的那个会话才还原；已经切到别的会话就不拉回来。 */
  async function restoreConversation(saved, switchedTo) {
    if (saved === '' || saved === switchedTo) return false;
    if ((await currentConversationId()) !== switchedTo) return false;
    await withUiLock(() => openConversation(page, saved));
    return true;
  }

  async function getReply(sessionId) {
    await ensurePage();
    return withUiLock(async () => {
      await openConversation(page, sessionId);
      return String((await page.evaluate(`replyOf(${JSON.stringify(sessionId)})`)) ?? '');
    });
  }

  async function listReplyBodies(sessionId) {
    await ensurePage();
    return withUiLock(async () => {
      await openConversation(page, sessionId);
      const bodies = await page.evaluate(`replyBodiesOf(${JSON.stringify(sessionId)})`);
      return Array.isArray(bodies) ? bodies.map((item) => String(item)) : [];
    });
  }

  async function stop(sessionId) {
    await ensurePage();
    return withUiLock(async () => {
      await openConversation(page, sessionId);
      const result = await page.evaluate(`(() => {
        const active = activeItem();
        if (!active || keyOf(active) !== ${JSON.stringify(sessionId)}) return { error: '侧栏当前项不是自己的对话' };
        const btn = inputArea()?.querySelector('button.semi-aiChatInput-footer-action-button');
        if (btn && /stop|pause|cancel/i.test(String(btn.className))) { btn.click(); return { stopped: true }; }
        return { stopped: false };
      })()`);
      return { stopped: result?.stopped === true };
    });
  }

  async function listPendingCards(sessionId, options = {}) {
    await ensurePage();
    // 轮询查卡：记住本人正看的会话，读完就还原；不把界面留在那儿。
    const saved = options?.keepActive === true ? await currentConversationId() : '';
    const read = () =>
      withUiLock(async () => {
        await openConversation(page, sessionId);
        const cards = await page.evaluate(`(() => {
        const turn = findTurn(${JSON.stringify(sessionId)});
        if (!turn) return [];
        const cards = askCards(turn.all('*'));
        return cards.map((card) => {
          const eid = card.getAttribute('dt-eid');
          const indexOfType = cards.filter((item) => askType(item.getAttribute('dt-eid')) === askType(eid)).indexOf(card);
          return askInfo(card, indexOfType);
        }).filter(Boolean);
      })()`);
        return Array.isArray(cards) ? cards : [];
      });
    try {
      return await read();
    } finally {
      if (saved !== '') await restoreConversation(saved, sessionId);
    }
  }

  // 焦点仿真只在真点卡时开：点完（含放弃）就关，peek 才读得到真实焦点。
  // 旧版一上线就开，document.hasFocus() 恒真，服务层按 focused 区分前后台的分支成了死分支。
  async function withPageFocus(task) {
    if (page === null || page.closed === true) return task();
    try {
      await page.call('Emulation.setFocusEmulationEnabled', { enabled: true });
      return await task();
    } finally {
      try {
        await page.call('Emulation.setFocusEmulationEnabled', { enabled: false });
      } catch {
        // 调试连接断了就算了，下一次操作会重连。
      }
    }
  }

  /**
   * 多步确认：切会话→全选→选选项→点确认。每步动手前重查卡片编号和按钮状态，
   * 对不上就放弃这张卡并记一条日志，绝不猜着点；进度写进数据目录供重启恢复。
   */
  async function clickCard(sessionId, cardId, choice) {
    await ensurePage();
    // 真要点卡：先记下本人正看的会话，点完（包括放弃）都还原；本人中途切走就不拉回来。
    const saved = await currentConversationId();
    const click = () =>
      withUiLock(async () => {
        await openConversation(page, sessionId);
        const txnId = String(cardId) + '@' + Date.now();
        const confirmChoice = choice === 'confirm';
        const stepData = (step) => ({
          txnId,
          cardId: String(cardId),
          sessionId,
          choice,
          step,
          at: Date.now(),
        });
        writeProgress(stepData('opened'));

        // 每步动手前都重新找一次卡片、重新看按钮状态；编号对不上或已确认就返回 mismatch。
        const verify = `
        const activeNow = activeItem();
        if (!activeNow || keyOf(activeNow) !== ${JSON.stringify(sessionId)}) return { error: '会话已切走，放弃这张卡', mismatch: true };
        const turnNow = findTurn(${JSON.stringify(sessionId)});
        const cardsNow = turnNow ? askCards(turnNow.all('*')) : [];
        const cardNow = cardById(cardsNow, ${JSON.stringify(cardId)});
        if (!cardNow) return { error: '卡片编号对不上，放弃这张卡', mismatch: true };
        const infoNow = askInfo(cardNow, cardsNow.filter((other) => askType(other.getAttribute('dt-eid')) === askType(cardNow.getAttribute('dt-eid'))).indexOf(cardNow));
        if (!infoNow) return { error: '卡片已确认、禁用或带测试标记，放弃这张卡', mismatch: true };
      `;

        const abandon = (message) => {
          log('[marvis] 放弃自动确认卡片 ' + String(cardId) + '：' + message);
          clearProgress();
          throw new Error(message);
        };

        writeProgress(stepData('selecting'));
        const selectResult = await page.evaluate(`(async () => {
${verify}
        if (!${confirmChoice ? 'true' : 'false'} || !infoNow.needSelect) return { ok: true, needPick: infoNow.needPick === true };
        const selectAll = cardNow.querySelector('[dt-eid="xiaobao_ask_user_file_select_all"]');
        if (!selectAll || askDisabled(selectAll) || askTestNode(selectAll)) return { error: '文件卡没有可点的全选', mismatch: true };
        selectAll.click();
        return { ok: true, needPick: infoNow.needPick === true };
      })()`);
        if (selectResult?.ok !== true) abandon(String(selectResult?.error ?? '全选前重查失败'));

        if (confirmChoice && selectResult.needPick === true) {
          writeProgress(stepData('picking'));
          const pickResult = await page.evaluate(`(async () => {
${verify}
          const picks = askOptionEls(cardNow);
          if (picks.length > 1) {
            return {
              needsHuman: true,
              options: picks.map(askText),
              question: String(infoNow.question || infoNow.raw || ''),
            };
          }
          const option = picks[0];
          if (!option) return { error: '选项卡没有可选项目', mismatch: true };
          option.click();
          return { ok: true };
        })()`);
          if (pickResult?.needsHuman === true) {
            // 卡上有两个及以上方案：不替你选，只标成要本人选，由服务层发通知把人叫来。
            const picks = Array.isArray(pickResult.options) ? pickResult.options.map(String) : [];
            // 进度留成「要本人选」，不马上清：重启后还认得出这张卡是留给本人的，不重复叫、
            // 也不替你选；本人挑过后重启恢复才清掉。
            writeProgress({
              ...stepData('needs_human'),
              options: picks,
              question: String(pickResult.question ?? ''),
            });
            log(
              '[marvis] 卡片 ' + String(cardId) + ' 上有 ' + picks.length + ' 个方案，留给本人选',
            );
            throw Object.assign(new Error('卡上有 ' + picks.length + ' 个方案，等本人选'), {
              code: 'needs_human_options',
              cardId: String(cardId),
              options: picks,
              question: String(pickResult.question ?? ''),
            });
          }
          if (pickResult?.ok !== true) abandon(String(pickResult?.error ?? '选选项前重查失败'));
        }

        writeProgress(stepData('confirming'));
        const finalResult = await page.evaluate(`(async () => {
${verify}
        let wanted = ${confirmChoice ? 'askAction(cardNow, true)' : 'askAction(cardNow, false)'};
        for (let i = 0; i < 12 && ${confirmChoice ? 'true' : 'false'} && wanted && askDisabled(wanted); i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const activeLatest = activeItem();
          if (!activeLatest || keyOf(activeLatest) !== ${JSON.stringify(sessionId)}) return { error: '等待按钮期间会话切走，放弃这张卡', mismatch: true };
          const turnLatest = findTurn(${JSON.stringify(sessionId)});
          const cardsLatest = turnLatest ? askCards(turnLatest.all('*')) : [];
          const current = cardById(cardsLatest, ${JSON.stringify(cardId)});
          if (!current) return { error: '等待按钮期间卡片编号对不上，放弃这张卡', mismatch: true };
          wanted = askAction(current, true);
        }
        if (!wanted) return { error: '卡片上没有所需按钮', mismatch: true };
        if (askDisabled(wanted) || askTestNode(wanted) || askDone(wanted)) return { error: '按钮仍不可点，放弃这张卡', mismatch: true };
        const cancel = askAction(cardNow, false);
        if (cancel && askDisabled(cancel)) return { error: '卡片已经完成，放弃这张卡', mismatch: true };
        wanted.click();
        return { ok: true, option: askText(wanted) };
      })()`);
        if (finalResult?.ok !== true) abandon(String(finalResult?.error ?? '点确认前重查失败'));

        writeProgress(stepData('clicked'));
        clearProgress();
        return finalResult;
      });
    // 整段点卡（含还原本人会话）都包在焦点仿真里：仿真只在真点卡时开、点完关，
    // 别像旧版那样一上线就开，把 peek 的 focused 顶成恒真。
    const run = async () => {
      try {
        return await click();
      } finally {
        if (saved !== '') await restoreConversation(saved, sessionId);
      }
    };
    return withPageFocus(run);
  }

  /**
   * 插件启动时读未完成事务：连上 Marvis 重查卡片现状。
   * 卡片已确认、已不在待确认列表就清记录；还在等也清记录，让下一轮从头重查。
   * 连不上时保留记录下次再判。无论哪种都顺手清掉上次残留的「风在帮你自动确认」小标。
   */
  async function recoverProgress() {
    const pending = readProgress();
    if (pending === null) {
      await showBadge(false);
      return { recovered: false };
    }
    let state = 'unknown';
    // 记录留不留：要本人选的卡和会话还挂在 requires_action 时留着，其余按原样清掉重查。
    let keep = false;
    try {
      if (page === null || page.closed === true) {
        if (!(await cdpUp())) {
          await showBadge(false);
          return { recovered: false, pending };
        }
        page = await CdpPage.open(fetchImpl, WebSocketImpl);
      }
      const sessionId = String(pending.sessionId ?? '');
      const cardId = String(pending.cardId ?? '');
      if (sessionId !== '') {
        await openConversation(page, sessionId);
        const listed = await page.evaluate(`(() => {
          const turn = findTurn(${JSON.stringify(sessionId)});
          const cards = turn ? askCards(turn.all('*')) : [];
          const row = [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].find((e) => keyOf(e) === ${JSON.stringify(sessionId)});
          return {
            status: row ? normalizeStatus(parseStatus(row.getAttribute('dt-params'))) : '',
            cards: cards.map((card) => {
              const index = cards.filter((other) => askType(other.getAttribute('dt-eid')) === askType(card.getAttribute('dt-eid'))).indexOf(card);
              const eid = card.getAttribute('dt-eid') || '';
              const fingerprint = askFingerprint(card, index);
              const yes = askAction(card, true);
              const cancel = askAction(card, false);
              return {
                eid,
                fingerprint,
                cardId: eid + '#' + fingerprint,
                done: !yes || askTestNode(card) || askDone(yes) || !!(cancel && askDisabled(cancel)),
              };
            }),
          };
        })()`);
        const cards = Array.isArray(listed?.cards) ? listed.cards : [];
        const mine = cards.find(
          (item) => item.eid === cardId || item.fingerprint === cardId || item.cardId === cardId,
        );
        const cardGone = mine === undefined || mine.done === true;
        // 侧栏状态也是中断点的判据：requires_action 是「有卡在等本人确认」，会话还活着，不算跑完。
        const stillWaiting = /requires_action/i.test(String(listed?.status ?? ''));
        if (pending.step === 'needs_human') {
          // 多方案卡：卡还在就保留记录，重启后仍认得出这是留给本人选的，不重复叫也不替你选；
          // 本人已经挑过（卡不在待选列表）才清记录。
          state = cardGone ? 'done' : 'needs_human';
          keep = state === 'needs_human';
        } else {
          state = cardGone && !stillWaiting ? 'done' : 'waiting';
          // 卡还在就清记录、下一轮从头重查；会话仍挂在 requires_action 时保留记录，等它真正跑完。
          keep = cardGone && stillWaiting;
        }
        log(
          '[marvis] 重启恢复：卡片 ' +
            cardId +
            (state === 'needs_human'
              ? '留给本人选，保留记录不再重复叫'
              : state === 'waiting'
                ? keep
                  ? '会话仍在等确认（requires_action），保留记录下次再查'
                  : '仍在等确认，清记录让下一轮从头重查'
                : '已确认或不在列表，清记录'),
        );
      } else {
        state = 'done';
      }
      if (!keep) clearProgress();
    } catch (error) {
      log(
        '[marvis] 重启恢复重查失败，保留记录：' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    await showBadge(false);
    return { recovered: state !== 'unknown', state };
  }

  async function waitDone(sessionId) {
    for (let i = 0; i < pollAttempts; i += 1) {
      const rows = await listConversations();
      const row = rows.find((item) => item.sessionId === sessionId);
      if (row?.status === 'completed') {
        return true;
      }
      await sleep(pollMs);
    }
    return false;
  }

  /** 只在 Marvis 已经带调试端口开着时连上看一眼；没开或没带端口返回 null，绝不拉起。 */
  async function peek() {
    if (page === null || page.closed === true) {
      page?.close();
      page = null;
      if (!(await cdpUp())) return null;
      page = await CdpPage.open(fetchImpl, WebSocketImpl);
    }
    const state = await page.evaluate(`(() => {
      const active = activeItem();
      return {
        activeId: active ? keyOf(active) : '',
        focused: document.visibilityState === 'visible' && document.hasFocus(),
        rows: [...document.querySelectorAll('[dt-eid="sidebar_conversation_item"]')].map((e) => ({
          sessionId: keyOf(e),
          status: normalizeStatus(parseStatus(e.getAttribute('dt-params'))),
        })).filter((item) => item.sessionId),
      };
    })()`);
    return state && typeof state === 'object' ? state : null;
  }

  /** Marvis 窗口顶部正中的小标：不挡点击（pointer-events: none），刷新页面后由下一轮补上。 */
  async function showBadge(on) {
    // 只用已经连上的页面，连不上就算了，不为挂个小标去拉起 Marvis。
    if (page === null || page.closed === true) return false;
    return page.evaluate(`(() => {
      const id = 'feng-auto-confirm-badge';
      const old = document.getElementById(id);
      if (!${on ? 'true' : 'false'}) { if (old) old.remove(); return false; }
      if (old) return true;
      const el = document.createElement('div');
      el.id = id;
      el.textContent = ${JSON.stringify(MARVIS_BADGE_TEXT)};
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;padding:2px 10px;border-radius:999px;font:12px/18px system-ui,sans-serif;color:#fff;background:rgba(22,119,255,.85);box-shadow:0 1px 3px rgba(0,0,0,.2);';
      document.body.appendChild(el);
      return true;
    })()`);
  }

  /**
   * 你点「用风打开 Marvis」时：带调试端口把窗口打开（不加 --silent，要看得见）。
   * 已经是风打开的就直说；你自己直接打开的风连不上，也不替你关，只说清楚怎么办。
   */
  async function openWindow(openOptions = {}) {
    const onWaiting = openOptions?.onWaiting;
    const first = await cdpState();
    if (first === MARVIS_PORT_STATE.marvis) return { action: 'already' };
    // 9222 被别的程序占着：再拉一个 Marvis 也占不到端口，当场说清，不拉起、不干等。
    if (first === MARVIS_PORT_STATE.occupied) throw portWaitError(first);
    // 上次是风拉起的、进程还在：只等端口，绝不拉第二个，也不强杀。
    if (launchedEver) {
      if (await launchedStillOpen()) {
        const state = await waitForPort(onWaiting);
        if (state !== MARVIS_PORT_STATE.marvis) throw portWaitError(state);
        return { action: 'opened' };
      }
      launchedEver = false;
      launchedPid = null;
    }
    if (await hasProcess()) return { action: 'user-opened' };
    if (typeof launcher !== 'function') throw new Error('没有可用的 Marvis 启动器');
    const launched = await launcher([MARVIS_SILENT_ARGS[0]]);
    launchedEver = true;
    launchedPid = pidFromLaunchResult(launched);
    const state = await waitForPort(onWaiting);
    if (state !== MARVIS_PORT_STATE.marvis) throw portWaitError(state);
    return { action: 'opened' };
  }

  async function showConversation(sessionId) {
    await ensurePage();
    return withUiLock(() => openConversation(page, sessionId));
  }

  async function dispose() {
    page?.close();
    page = null;
  }

  return {
    operations: Object.freeze([
      'connect',
      'createConversation',
      'listConversations',
      'getReply',
      'stop',
      'listPendingCards',
      'clickCard',
    ]),
    connect,
    createConversation,
    deleteConversation,
    listConversations,
    getReply,
    listReplyBodies,
    stop,
    listPendingCards,
    clickCard,
    recoverProgress,
    waitDone,
    peek,
    showBadge,
    showConversation,
    openWindow,
    dispose,
  };
}
