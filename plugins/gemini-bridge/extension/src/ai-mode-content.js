/*
 * 风 · Gemini 助手 —— 谷歌搜索 AI 模式页面脚本
 * 只在 google.com/search 且 udm=50 的 AI 模式页生效：等输入框、填全文、点发送，
 * 等回答写完回 answer。所有页面选择器集中在下面的 SELECTORS，谷歌改版只改这一处。
 *
 * 选择器依据 2026-12-03 的调研（见记忆仓库「Gemini走Chrome扩展怎么接.md」的「谷歌搜索 AI 模式」）：
 * PleasePrompto/google-ai-mode-mcp、MatrixAges/ai-mode-copy、timoncool/google-ai-mode-mcp、
 * jiajiamomomo/Google-ai-mode-toc。只参考选择器思路，没有复制代码。
 */
/* 取回答的判定（纯函数）：够长且没在停时，标了完成静满 SETTLE_MS 就收；
 * 没标完成要静满 3 倍 SETTLE_MS 才收。抽成纯函数单测，别只靠端到端带。 */
const SETTLE_MS = 1000;
const MIN_ANSWER_LENGTH = 10;
function answerReady({ textLength, stopping, stableMs, complete }) {
  return (
    textLength >= MIN_ANSWER_LENGTH &&
    !stopping &&
    stableMs >= (complete ? SETTLE_MS : SETTLE_MS * 3)
  );
}

/* 页面报错的说法（纯函数，顶层定义好让单测直接拿到）：命中就当场判失败、写明原因，不再干等。
 * 2026-12-14 深度研究页面报「我们的服务器已达负载上限。请稍后再试。」，连接器却一直报在写。
 * 另一个页面脚本（content.js / ai-mode-content.js）里有同名同内容的一份：两个脚本各自单独装进页面、互相看不见，
 * 改说法两处一起改，单测 content.test.js 会比对两份是否一字不差。
 * 回答正文从不按这些说法扫：正常回答里提到 overloaded、出错了就被判失败（2026-12-15 云端复审）。
 * 只在三处认：页面上的提示条（role=alert、snack-bar 这类）；还没出回答、停止键也不在时的整页短字；
 * 回答写完后整条回答从头就是一句报错（ERROR_BUBBLE_RULES，锚在开头、限长）。
 * 按顺序认：服务器负载 → 限流 → 网络中断 → 笼统的出错。 */
const PAGE_PROBLEM_RULES = [
  {
    re: /(已达负载上限|负载上限|服务器(目前|现在)?(太|很|过于)?(繁忙|忙碌|过载|超载)|服务器容量不足|servers?\s+(are|is)\s+(currently\s+)?(busy|overloaded|at\s+capacity))/i,
    reason: 'server-busy：页面提示服务器已达负载上限，这件没在跑，请稍后再交',
  },
  {
    re: /(额度(已)?用完|配额(已)?用完|用量(已)?用完|超出(了)?额度|额度不足|已达上限|达到(了)?上限|请稍后再试|请稍后重试|稍后再试|请求(过于)?频繁|操作(过于)?频繁|太频繁|rate\s*limit|quota\s*exceeded|too\s*many\s*requests|resource_exhausted|try\s*again\s*later)/i,
    reason: 'rate-limited',
  },
  {
    re: /(网络(连接)?(已)?(中断|断开|错误|异常)|连接(已)?(中断|断开)|无法连接到(网络|服务器)|network\s+error|connection\s+(lost|error|interrupted)|you(?:'|’)?re\s+offline|check\s+your\s+(internet\s+)?connection)/i,
    reason: 'network-error：页面提示网络中断，这件没在跑',
  },
  {
    re: /(出了点问题|出了点状况|出错了|发生(了)?错误|something\s+went\s+wrong|an\s+error\s+occurred|unexpected\s+error)/i,
    reason: 'page-error：页面提示出错了（出了点问题），这件没在跑',
  },
];

/** 整条回答就是一句报错：从开头就是报错原话、总共不超过这么多字。回答里聊到这些词的不算。 */
const ERROR_BUBBLE_MAX = 120;
const ERROR_BUBBLE_RULES = [
  {
    re: /^((很)?抱歉[，,]?\s*)?(我们的)?服务器(目前|现在)?(已达|达到(了)?)负载上限|^(sorry,?\s*)?(our\s+)?servers?\s+(are|is)\s+(currently\s+)?(busy|overloaded|at\s+capacity)/i,
    reason: PAGE_PROBLEM_RULES[0].reason,
  },
  {
    re: /^(网络(连接)?(已)?(中断|断开)|network\s+error|connection\s+(lost|interrupted))/i,
    reason: PAGE_PROBLEM_RULES[2].reason,
  },
  {
    re: /^((很)?抱歉[，,]?\s*)?(出了点问题|出了点状况|出错了|发生(了)?错误)|^(sorry,?\s*)?(something\s+went\s+wrong|an\s+error\s+occurred)/i,
    reason: PAGE_PROBLEM_RULES[3].reason,
  },
];

/** 一段提示文字是不是报错：是就回失败原因（rate-limited 或「代码：中文说明」），不是回空串。 */
function pageProblemReason(text) {
  const t = String(text || '');
  if (t === '') return '';
  for (const rule of PAGE_PROBLEM_RULES) {
    if (rule.re.test(t)) return rule.reason;
  }
  return '';
}

/** 写完的整条回答是不是一句报错（报错气泡）：是就回失败原因，不是回空串。 */
function errorBubbleReason(text) {
  const t = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t === '' || t.length > ERROR_BUBBLE_MAX) return '';
  for (const rule of ERROR_BUBBLE_RULES) {
    if (rule.re.test(t)) return rule.reason;
  }
  return '';
}

(function () {
  'use strict';

  /* ===== 选择器总表：每条注释说明它对应页面上的哪个东西 ===== */
  const SELECTORS = {
    // 输入框：AI 模式页顶部的搜索框或底部的追问框，textarea 或 contenteditable
    editor: [
      'textarea[placeholder*="Ask" i]',
      'textarea[aria-label*="Ask" i]',
      'textarea[placeholder*="follow" i]',
      'textarea[aria-label*="follow" i]',
      'textarea[placeholder*="提问"]',
      'textarea[aria-label*="提问"]',
      'textarea[placeholder*="搜索"]',
      'textarea[aria-label*="搜索"]',
      'div[role="textbox"][contenteditable="true"]',
      '[contenteditable="true"][aria-label*="Ask" i]',
    ],
    // 发送按钮：输入框附近的纸飞机/发送按钮；输入文字后它才从不可用变成可用
    sendButton: [
      'button[aria-label*="Send" i]',
      'button[aria-label*="Submit" i]',
      'button[aria-label*="发送"]',
      'button[aria-label*="提交"]',
      'button[type="submit"]',
    ],
    // 停止按钮：生成中顶替发送按钮；它可见就说明还在写
    stopButton: [
      'button[aria-label*="Stop" i]',
      'button[aria-label*="停止"]',
      'button[aria-label*="Cancel" i]',
    ],
    // 回答容器：AI 模式每一轮回答的正文容器
    response: ['[data-container-id="main-col"]'],
    // 一轮对话的外层：写完时带 data-complete="true"
    turn: ['[data-scope-id="turn"]'],
    // 引用按钮：回答里的 [1][2] 角标，点开右侧来源栏
    citation: [
      'button[aria-label*="View related links" i]',
      'button[aria-label*="Related links" i]',
      'button[aria-label*="Sources" i]',
      'button[aria-label*="相关链接"]',
      'button[aria-label*="来源"]',
      'button[aria-label*="links" i]',
    ],
    // 来源栏：点开引用角标后，右侧列出网页来源
    sources: ['[data-container-id="rhs-col"]'],
    // 不是报错的地方：来源栏里的网页标题和摘要（可能正好叫「服务器繁忙怎么办」）、导航，扫报错时跳过
    notProblem: ['[data-container-id="rhs-col"]', 'nav', '[role="navigation"]'],
    // 页面上的提示条：报错、限流常以这种小条弹出来；只有它们在回答出来以后还会被扫
    problemNotice: [
      '[role="alert"]',
      '[role="status"]',
      'mat-snack-bar-container',
      '.mat-mdc-snack-bar-container',
      'simple-snack-bar',
      '[class*="error" i]',
      '[class*="snack" i]',
      '[class*="toast" i]',
    ],
    // 写完标志：底部出现点赞/反馈按钮
    feedback: [
      'button svg[viewBox="3 3 18 18"]',
      '[aria-label*="feedback" i]',
      '[aria-label*="正面反馈"]',
      '[aria-label*="负面反馈"]',
    ],
    // 登录入口：未登录时页面只有 Sign in / 登录，没有可用的 AI 模式输入框
    login: ['a[href*="accounts.google.com"]', 'button', 'a', '[role="button"]'],
  };

  const NORMAL_TIMEOUT_MS = 5 * 60 * 1000;
  const ACCEPT_TIMEOUT_MS = 15000;
  const CITATION_WAIT_MS = 300;
  const MAX_CITATIONS = 30;
  // 页面不动了：停止键不在、回答一个字也没涨这么久，就判失败，不等满 5 分钟总时限。
  const IDLE_FAIL_MS = 90 * 1000;
  // 账号或地区用不了 AI 模式时页面上的提示；早点报清楚，别干等五分钟。
  const UNAVAILABLE_RE =
    /(您的设备或账号目前无法使用\s*AI\s*模式|无法使用\s*AI\s*模式|AI\s*模式.*不可用|AI\s*Mode\s*(is\s*)?not\s*available|isn't\s*available\s*in\s*your\s*country)/i;

  let busy = false;
  let currentId = null;

  /** 只在 AI 模式页干活：/aimode 会 301 到 /search?udm=50。 */
  function onAiModePage() {
    try {
      const url = new URL(location.href);
      if (url.hostname !== 'www.google.com') return false;
      if (url.pathname === '/aimode') return true;
      return url.pathname === '/search' && url.searchParams.get('udm') === '50';
    } catch (e) {
      return false;
    }
  }

  function post(msg) {
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {
      /* service worker 不在就丢掉，不影响页面 */
    }
  }

  function progress(id, step) {
    post({ type: 'progress', id: id, step: step });
  }

  function reset(id) {
    if (String(currentId) === String(id)) {
      busy = false;
      currentId = null;
    }
  }

  function fail(id, reason) {
    post({ type: 'error', id: id, reason: reason });
    reset(id);
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function norm(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (
      !style ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    ) {
      return false;
    }
    // 后台标签页不渲染、尺寸为 0，只要挂在当前文档里就算可用。
    if (document.visibilityState === 'hidden') return true;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findVisible(selectors, root) {
    const scope = root || document;
    for (const sel of selectors) {
      const list = scope.querySelectorAll(sel);
      for (const el of list) {
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  /** 不要求可见地找：后台标签页元素可能没渲染尺寸，DOM 在就行。 */
  function findAny(selectors, root) {
    const scope = root || document;
    for (const sel of selectors) {
      const el = scope.querySelector(sel);
      if (el && el.isConnected) return el;
    }
    return null;
  }

  /** 找输入框：先按 aria-label/placeholder 找，再退到最后一个可见 textarea。 */
  function findEditor() {
    const named = findAny(SELECTORS.editor) || findVisible(SELECTORS.editor);
    if (named) return named;
    const list = Array.prototype.filter.call(document.querySelectorAll('textarea'), function (el) {
      return isVisible(el);
    });
    const followUp = list.filter(function (el) {
      return el.name !== 'q';
    });
    if (followUp.length > 0) return followUp[followUp.length - 1];
    return list.length > 0 ? list[list.length - 1] : null;
  }

  const PROBLEM_SKIP_TAG_RE = /^(script|style|template|noscript|svg|path)$/i;
  // 扫报错要读整页每个元素的字，每隔这么久才扫一次，中间沿用上次的结果。
  const PROBLEM_SCAN_MS = 1000;
  let problemAt = 0;
  let problemLast = '';

  /** 等待循环里查报错：隔 PROBLEM_SCAN_MS 才真扫一次，中间回上次的结果。 */
  function pageProblem() {
    const now = Date.now();
    if (problemAt !== 0 && now - problemAt < PROBLEM_SCAN_MS) return problemLast;
    problemAt = now;
    problemLast = findPageProblem();
    return problemLast;
  }

  /**
   * 扫一遍页面找报错：服务器负载上限、限流、网络中断、出错了。回失败原因，没有回空串。
   * 回答正文一律不扫（正常回答里会聊到 overloaded、出错了）：提示条随时都扫；
   * 整页短字只在还没出回答、停止键也不在时扫。写完的整条回答是一句报错的，由等写完的循环收。
   */
  function findPageProblem() {
    const body = document.body;
    if (!body) return '';
    const respSel = SELECTORS.response.join(',');
    const skipSel = SELECTORS.notProblem.join(',');
    const noticeSel = SELECTORS.problemNotice.join(',');
    const last = lastResponse();
    const pageQuiet = (last ? answerText(last).length : 0) === 0 && !stopVisible();
    for (const el of body.querySelectorAll('*')) {
      if (PROBLEM_SKIP_TAG_RE.test(String(el.tagName || ''))) continue;
      if (el.tagName && /^textarea$/i.test(el.tagName)) continue;
      const raw = String(el.textContent || el.innerText || '');
      if (raw === '' || raw.length > 1000) continue;
      const text = norm(raw);
      if (text === '' || text.length > 300) continue;
      const reason = pageProblemReason(text);
      if (reason === '') continue;
      if (!el.closest) continue;
      if (el.closest(respSel)) continue;
      if (el.closest('[contenteditable="true"]') || el.closest(skipSel)) continue;
      if (!pageQuiet) {
        const notice = el.closest(noticeSel);
        if (!notice || norm(notice.textContent || notice.innerText || '').length > 300) continue;
      }
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
      if (!isVisible(el)) continue;
      return reason;
    }
    return '';
  }

  /** 账号/地区用不了 AI 模式时，页面会直接说；别当成输入框没加载。 */
  function findUnavailable() {
    const body = document.body;
    if (!body) return false;
    const text = norm(body.innerText || '').slice(0, 20000);
    return UNAVAILABLE_RE.test(text);
  }

  /** 按元素中心派发一套真实鼠标事件再 click()，比直接 el.click() 更容易被页面接住。 */
  function dispatchRealClick(el) {
    if (!el) return;
    try {
      const rect = el.getBoundingClientRect();
      const base = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        button: 0,
        buttons: 1,
      };
      try {
        el.dispatchEvent(
          new PointerEvent(
            'pointerdown',
            Object.assign({}, base, { pointerType: 'mouse', isPrimary: true }),
          ),
        );
      } catch (e) {}
      try {
        el.dispatchEvent(new MouseEvent('mousedown', base));
      } catch (e) {}
      try {
        el.dispatchEvent(
          new PointerEvent(
            'pointerup',
            Object.assign({}, base, { pointerType: 'mouse', isPrimary: true, buttons: 0 }),
          ),
        );
      } catch (e) {}
      try {
        el.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, base, { buttons: 0 })));
      } catch (e) {}
      el.click();
    } catch (e) {
      try {
        el.click();
      } catch (e2) {}
    }
  }

  function findLogin() {
    for (const el of document.querySelectorAll(SELECTORS.login.join(','))) {
      if (!isVisible(el)) continue;
      const label =
        norm(el.getAttribute('aria-label') || '') || norm(el.innerText || el.textContent || '');
      if (/^(sign\s*in|log\s*in|登录|登陆)/i.test(label)) return el;
    }
    return null;
  }

  function scopeOf(el) {
    let scope = el;
    for (let i = 0; i < 5 && scope.parentElement; i++) scope = scope.parentElement;
    return scope;
  }

  function usableButtons(scope) {
    return Array.prototype.filter.call(
      scope.querySelectorAll('button, [role="button"]'),
      function (el) {
        return isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
      },
    );
  }

  /** textarea 走原生 value setter，contenteditable 走 insertText，两种都要触发 input。 */
  function fillEditor(editor, text) {
    const str = String(text || '');
    editor.focus();
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const proto =
        editor.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(editor, str);
      else editor.value = str;
      editor.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: str }),
      );
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('delete', false, null);
    } catch (e) {
      try {
        editor.innerHTML = '';
      } catch (e2) {}
    }
    try {
      document.execCommand('insertText', false, str);
    } catch (e) {
      editor.textContent = str;
    }
    editor.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: str }),
    );
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** 填完字后优先点「刚变成可用」的那个按钮，其次按 aria-label 找发送，最后回车。 */
  async function submitEditor(editor, before) {
    const scope = scopeOf(editor);
    const appeared = usableButtons(scope).filter(function (btn) {
      return !before.has(btn);
    });
    const sendRe = /send|submit|发送|提交/i;
    let target = null;
    if (appeared.length === 1) {
      target = appeared[0];
    } else if (appeared.length > 1) {
      target =
        appeared.find(function (btn) {
          return sendRe.test(norm(btn.getAttribute('aria-label') || btn.innerText || ''));
        }) || appeared[appeared.length - 1];
    }
    if (!target) target = findVisible(SELECTORS.sendButton, scope);
    if (!target) target = findVisible(SELECTORS.sendButton);
    if (target) {
      dispatchRealClick(target);
      return true;
    }
    const form = editor.closest('form');
    if (form) {
      const formBtn = form.querySelector('button');
      if (formBtn && isVisible(formBtn) && !formBtn.disabled) {
        dispatchRealClick(formBtn);
        return true;
      }
    }
    editor.focus();
    editor.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
    return true;
  }

  function stopVisible() {
    return !!findVisible(SELECTORS.stopButton);
  }

  function lastResponse() {
    const list = Array.prototype.filter.call(
      document.querySelectorAll(SELECTORS.response.join(',')),
      function (el) {
        return isVisible(el);
      },
    );
    return list.length > 0 ? list[list.length - 1] : null;
  }

  function answerText(container) {
    const raw = container.innerText || container.textContent || '';
    return String(raw)
      .replace(/\r/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** 这一轮写完时外层会带 data-complete="true"，底部也会出现反馈按钮。 */
  function isComplete(container) {
    const turn = container.closest(SELECTORS.turn.join(',')) || container;
    if (turn.getAttribute('data-complete') === 'true') return true;
    if (turn.querySelector('[data-complete="true"]')) return true;
    return !!findVisible(SELECTORS.feedback, turn);
  }

  function isGoogleHost(url) {
    try {
      const host = new URL(url).hostname;
      return (
        /(^|\.)google\.[a-z.]+$/i.test(host) ||
        /(^|\.)gstatic\.com$/i.test(host) ||
        /(^|\.)googleusercontent\.com$/i.test(host)
      );
    } catch (e) {
      return true;
    }
  }

  /** 正文里的直链先收；再逐个点引用角标，把右侧来源栏里的网页收齐。 */
  async function collectLinks(container) {
    const seen = new Set();
    const out = [];
    function add(url) {
      if (!/^https?:\/\//i.test(url) || isGoogleHost(url) || seen.has(url)) return;
      seen.add(url);
      out.push(url);
    }
    for (const a of container.querySelectorAll('a[href^="http"]')) add(a.href);
    const buttons = Array.prototype.filter
      .call(container.querySelectorAll(SELECTORS.citation.join(',')), function (el) {
        return isVisible(el);
      })
      .slice(0, MAX_CITATIONS);
    for (const btn of buttons) {
      dispatchRealClick(btn);
      await sleep(CITATION_WAIT_MS);
      const side = findAny(SELECTORS.sources);
      if (side) {
        for (const a of side.querySelectorAll('a[href^="http"]')) add(a.href);
      }
    }
    const side = findAny(SELECTORS.sources);
    if (side) {
      for (const a of side.querySelectorAll('a[href^="http"]')) add(a.href);
    }
    return out;
  }

  /** 节点流水：只报到了哪一步，不报提问和回答正文（和 content.js 的 trace 同一种消息）。 */
  function trace(id, phase, detail) {
    post({ type: 'trace', id: id, phase: phase, detail: detail || '' });
  }

  /**
   * 交附件：交给 attach.js（manifest 里排在本脚本前面装进页面）。它没装上就判这件失败，不干等。
   * content.js 里有同名同做法的一份：两个脚本各自单独装进页面、互相看不见。
   */
  function uploadAttachments(id, job, editor, alive) {
    const attach = globalThis.FengAttach;
    if (!attach || typeof attach.upload !== 'function') {
      return Promise.resolve({
        ok: false,
        reason:
          'attach-unsupported：页面里没装上附件模块（重启一次 Chrome 换上新扩展再交），这件没在跑',
      });
    }
    return attach.upload({
      id: id,
      files: job.files,
      uploadTimeoutMs: job.uploadTimeoutMs,
      editor: editor,
      trace: trace,
      alive: alive,
    });
  }

  async function handleAsk(job) {
    const id = job.id;
    const prompt = typeof job.prompt === 'string' ? job.prompt : '';
    let deadline = Date.now() + NORMAL_TIMEOUT_MS;
    problemAt = 0;
    problemLast = '';

    progress(id, '等输入框出现');
    let editor = null;
    while (Date.now() < deadline && !editor) {
      if (!onAiModePage()) {
        fail(id, 'page-changed');
        return;
      }
      if (findUnavailable()) {
        fail(id, 'ai-mode-unavailable');
        return;
      }
      const problem = pageProblem();
      if (problem !== '') {
        fail(id, problem);
        return;
      }
      editor = findEditor();
      if (!editor) {
        if (findLogin()) {
          fail(id, 'not-logged-in');
          return;
        }
        await sleep(200);
      }
    }
    if (!editor) {
      fail(id, 'no-page:no-editor');
      return;
    }

    // 带附件：先交附件、等传完，再填提示词发出去。等附件的时间不算进写回答的时限。
    // 发送按钮基线要在交完附件之后取：附件卡片带的按钮不能当成「填词后冒出来的发送键」去点。
    if (Array.isArray(job.files) && job.files.length > 0) {
      progress(id, '上传附件');
      const startedAt = Date.now();
      const up = await uploadAttachments(id, job, editor, onAiModePage);
      if (!up.ok) {
        fail(id, up.reason);
        return;
      }
      deadline += Date.now() - startedAt;
      editor = findEditor() || editor;
    }

    progress(id, '填入提示词');
    const before = new Set(usableButtons(scopeOf(editor)));
    fillEditor(editor, prompt);
    await sleep(150);

    progress(id, '点发送');
    await submitEditor(editor, before);

    progress(id, '等回答开始');
    const respSel = SELECTORS.response.join(',');
    const respBefore = document.querySelectorAll(respSel).length;
    const acceptDeadline = Math.min(deadline, Date.now() + ACCEPT_TIMEOUT_MS);
    while (Date.now() < acceptDeadline) {
      if (findUnavailable()) {
        fail(id, 'ai-mode-unavailable');
        return;
      }
      const problem = pageProblem();
      if (problem !== '') {
        fail(id, problem);
        return;
      }
      if (stopVisible()) break;
      if (document.querySelectorAll(respSel).length > respBefore) break;
      await sleep(200);
    }

    progress(id, '等回答写完');
    let lastText = '';
    let stableSince = Date.now();
    let container = null;
    // 页面动没动：停止键在或正文（空串也算）变了就算动；停止键不在、正文久不变就是卡住了。
    let seenText = null;
    let idleSince = Date.now();
    while (Date.now() < deadline) {
      if (!onAiModePage()) {
        fail(id, 'page-changed');
        return;
      }
      if (findUnavailable()) {
        fail(id, 'ai-mode-unavailable');
        return;
      }
      const problem = pageProblem();
      if (problem !== '') {
        fail(id, problem);
        return;
      }
      container = lastResponse();
      const text = container ? answerText(container) : '';
      const stopping = stopVisible();
      if (text && text !== lastText) {
        lastText = text;
        stableSince = Date.now();
      }
      const complete = container ? isComplete(container) : false;
      if (
        answerReady({
          textLength: lastText.length,
          stopping: stopping,
          stableMs: Date.now() - stableSince,
          complete: complete,
        })
      ) {
        // 整条回答从头就是一句报错（报错气泡）：判失败，不当回答交回。
        const bubble = errorBubbleReason(lastText);
        if (bubble !== '') {
          fail(id, bubble);
          return;
        }
        progress(id, '取回答');
        const links = container ? await collectLinks(container) : [];
        post({ type: 'answer', id: id, text: lastText, links: links });
        reset(id);
        return;
      }
      const now = Date.now();
      if (text !== seenText || stopping) {
        seenText = text;
        idleSince = now;
      }
      if (now - idleSince >= IDLE_FAIL_MS) {
        fail(
          id,
          'stalled：页面不动了（停止键不在、回答 ' +
            Math.round(IDLE_FAIL_MS / 1000) +
            ' 秒没有任何变化），这件没在跑',
        );
        return;
      }
      await sleep(150);
    }
    fail(id, 'timeout');
  }

  // 页面跳走/关闭时告诉 service worker，别让这一件挂着。
  function pageGone() {
    if (busy && currentId !== null) {
      post({ type: 'error', id: currentId, reason: 'page-changed' });
      busy = false;
      currentId = null;
    }
  }
  window.addEventListener('beforeunload', pageGone);
  window.addEventListener('pagehide', pageGone);

  if (!onAiModePage()) return;

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.type !== 'ask') return;
    // 后台等回执超时会把同一件重投一次：同一个编号不算新题，回执后直接忽略，别报 busy。
    if (busy && String(currentId) === String(msg.id)) {
      if (typeof sendResponse === 'function') sendResponse({ ok: true, duplicate: true });
      return;
    }
    if (busy) {
      post({ type: 'error', id: msg.id, reason: 'busy' });
      if (typeof sendResponse === 'function') sendResponse({ ok: true, busy: true });
      return;
    }
    busy = true;
    currentId = msg.id;
    if (typeof sendResponse === 'function') sendResponse({ ok: true });
    handleAsk(msg).catch(function () {
      fail(msg.id, 'page-changed');
    });
  });
})();
