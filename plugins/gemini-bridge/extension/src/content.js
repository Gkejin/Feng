/*
 * 风 · Gemini 助手 —— 页面内容脚本
 * 收到 service worker 的 ask：等输入框、填全文、点发送，等回答写完回 answer。
 * 深度研究是两段交互：先把 Gemini 拟定的方案回给调用方审核（plan），
 * 收到 plan-action 的 start 才点「开始研究」等最终报告，revise 则把意见发回同一会话等新方案。
 * 所有页面选择器集中在下面的 SELECTORS，Gemini 改版只改这一处。
 */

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
    // 输入框：Gemini 首页/会话页底部的富文本编辑器（contenteditable 的 ql-editor 或 role=textbox）
    editor: [
      'rich-textarea div.ql-editor[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      '[contenteditable="true"][aria-label*="prompt" i]',
      '[contenteditable="true"][aria-label*="Ask" i]',
      '[contenteditable="true"][aria-label*="Gemini" i]',
      '[contenteditable="true"][aria-label*="输入" i]',
    ],
    // 发送按钮：输入框右下角的发送（纸飞机）按钮
    sendButton: [
      'button.send-button',
      'button[aria-label*="Send message" i]',
      'button[aria-label="Send" i]',
      'button[aria-label*="发送"]',
      'button[mattooltip*="Send" i]',
      'button[data-test-id="send-button"]',
      '.send-button-container button',
    ],
    // 停止按钮：生成中顶替发送按钮、点它中止生成的按钮/图标；它可见就说明还在写
    stopButton: [
      'button[aria-label*="Stop" i]',
      'button[aria-label*="停止"]',
      'button.stop',
      '.stop-icon',
      'mat-icon[fonticon="stop"]',
      'mat-icon[data-mat-icon-name="stop"]',
      'mat-icon[fonticon="stop_circle"]',
      'mat-icon[data-mat-icon-name="stop_circle"]',
    ],
    // 回答容器：每条模型回复外层的 model-response（老版是 .response-container / message-content）
    response: ['model-response', '.response-container', 'message-content'],
    // 回答正文：回复容器内部的 Markdown 段落；取不到就用容器自身的 innerText
    answerBody: ['.markdown', 'message-content', '.response-container'],
    // 生成结束标记：Gemini 写完这一轮才出现的反馈/重新生成按钮（含 data-complete 属性）。
    // 这是「页面说生成完了」的正面信号，优先于文字稳定。只认带文字标签的按钮，
    // 不按图标外形猜：按 svg 形状认会把生成中的按钮也算进来，回答刚开写就判完成（2026-12-06 踩过）。
    completion: [
      'button[aria-label*="Regenerate" i]',
      'button[aria-label*="重新生成"]',
      'button[aria-label*="Good response" i]',
      'button[aria-label*="Bad response" i]',
      'button[aria-label*="Thumbs up" i]',
      'button[aria-label*="Thumbs down" i]',
      'button[aria-label*="feedback" i]',
      'button[aria-label*="反馈"]',
      '[data-test-id*="regenerate" i]',
      '[data-test-id*="feedback" i]',
    ],
    // 用户提问：提交后页面出现的提问气泡，用来确认发送被接受
    userQuery: ['user-query', '.user-query-container', '[data-test-id="user-query"]'],
    // 登录入口：未登录时页面只有 Sign in / 登录，没有输入框
    login: ['a[href*="accounts.google.com"]', 'button', 'a', '[role="button"]'],
    // 「+」按钮：输入框左侧的工具入口，页面上就是个加号，aria-label 常写「上传文件」「添加文件」
    plusButton: [
      'button[aria-label="+" i]',
      'button[aria-label*="上传"]',
      'button[aria-label*="添加"]',
      'button[aria-label*="Upload" i]',
      'button[aria-label*="Add" i]',
      'button[aria-label*="tools" i]',
    ],
    // Deep Research 开关/菜单项：深度研究模式的按钮、开关或菜单条目，按 aria-label 命中。
    // 现行页面的入口是「+」→「更多工具」→「Deep Research」，条目常是 role=menuitem 的 mat-menu-item。
    deepResearch: [
      'button[aria-label*="Deep Research" i]',
      'button[aria-label*="深度研究"]',
      '[role="switch"][aria-label*="Deep Research" i]',
      '[role="switch"][aria-label*="深度研究"]',
      '[role="menuitem"][aria-label*="Deep Research" i]',
      '[role="menuitem"][aria-label*="深度研究"]',
      '[role="menuitemradio"][aria-label*="Deep Research" i]',
      '[role="menuitemradio"][aria-label*="深度研究"]',
      '[role="menuitemcheckbox"][aria-label*="Deep Research" i]',
      '[role="menuitemcheckbox"][aria-label*="深度研究"]',
      '[role="option"][aria-label*="Deep Research" i]',
      '.mat-mdc-menu-item[aria-label*="Deep Research" i]',
      '.mat-mdc-menu-item[aria-label*="深度研究"]',
    ],
    // 深度研究确认按钮：点发送后弹出的「开始研究 / Start research」，点一次才真正开跑
    startResearch: [
      'button[aria-label*="Start research" i]',
      'button[aria-label*="开始研究"]',
      '[role="button"][aria-label*="Start research" i]',
      '[role="button"][aria-label*="开始研究"]',
    ],
    // 方案卡片上的「修改方案 / Edit plan」：点了能把意见发回同一会话，让 Gemini 改方案
    editPlan: [
      'button[aria-label*="Edit plan" i]',
      'button[aria-label*="修改方案"]',
      '[role="button"][aria-label*="Edit plan" i]',
      '[role="button"][aria-label*="修改方案"]',
    ],
    // 回答里的外链：回复容器内指向外部站点的超链接
    links: ['a[href^="http"]'],
    // 不是报错的地方：左侧栏的历史会话标题（用户自己起的、可能叫「服务器繁忙排查」）、导航，扫报错时跳过
    notProblem: [
      'nav',
      '[role="navigation"]',
      'bard-sidenav',
      'side-navigation-v2',
      'mat-sidenav',
      'conversations-list',
      '.conversation-title',
      '[data-test-id="conversation"]',
      // 输入区和附件卡片：附件文件名（可能叫「出错了.txt」）、用户自己打的字都不是页面报错
      'rich-textarea',
      'input-area-v2',
      '.input-area',
      '[class*="file-preview" i]',
      '[class*="attachment" i]',
    ],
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
  };

  const NORMAL_TIMEOUT_MS = 5 * 60 * 1000;
  const DEEP_TIMEOUT_MS = 60 * 60 * 1000;
  // 写完以页面信号为准，文字稳定只作兜底：
  // 1) 这一轮出现完成标记（反馈/重新生成按钮）就是生成结束；要连看两轮、文本也静止才认，
  //    免得工具栏渲染的一瞬间抢在最后一节前面。
  const COMPLETE_STABLE_MS = 400;
  // 2) 看不到完成标记就看停止按钮：生成中它一直可见，它消失且文本静止 3 秒才算写完。
  //    分段流式输出（写完一节、思考几秒再写下一节）期间它一直在，中间停顿骗不过去。
  const STOP_GONE_MS = 3000;
  // 3) 一次都没见到停止按钮（选择器对不上）时只剩文字稳定这一条，窗口必须远长于分段输出间的停顿：
  //    3 秒太短，首句之后停 3 秒以上就被当成写完，长回答只取回前 3.5KB（2026-12-06 连续三例）。
  const FALLBACK_SETTLE_MS = 30 * 1000;
  // 深度研究：点发送后等「开始研究」确认最多 120 秒；写完判定要连续 60 秒没变化且没有停止按钮。
  const START_RESEARCH_WAIT_MS = 120 * 1000;
  const DEEP_SETTLE_MS = 60 * 1000;
  // 两段交互：改方案后等 Gemini 出新方案最多 10 分钟，到点报超时。
  const PLAN_REVISE_WAIT_MS = 10 * 60 * 1000;
  // 方案回传后等调用方审核：等的是人，和连接器那头等方案的时限一样两小时（connector/bridge.mjs）；
  // 审核和写报告各算各的时限，审了一个多小时再点开始，报告照样有完整的写作时间。
  const PLAN_REVIEW_WAIT_MS = 2 * 60 * 60 * 1000;
  // 等写完时每隔这么久记一条页面现状进流水：卡住时看得出是没出字、停止键一直在还是没见完成标记。
  const WAIT_BEAT_MS = 20 * 1000;
  // 回答已经开写、方案卡片还没渲染出来时，再多给卡片 5 秒，别直接跳过审核。
  const PLAN_CARD_GRACE_MS = 5 * 1000;
  // 深度研究在「+」→「更多工具」子菜单里，每展开一步最多等 5 秒。
  const MENU_STEP_TIMEOUT_MS = 5 * 1000;
  // 页面报错扫一遍要读整页每个元素的字，每隔这么久才扫一次，中间沿用上次的结果。
  const PROBLEM_SCAN_MS = 1000;
  // 页面不动了：停止键不在、回答一个字也没涨，过了这么久就判失败，不等满总时限。
  // 正常收尾（文字静止 3 秒到 60 秒）都远短于它，不会把写完的回答误判成卡住。
  const IDLE_FAIL_MS = 2 * 60 * 1000;
  const DEEP_IDLE_FAIL_MS = 5 * 60 * 1000;
  // 普通问答正文已经开写、停止键一直在、回答却一个字不涨这么久，也算卡住（还没出字的思考阶段不算）。
  // 深度研究的研究阶段正文本来就会长时间不动，只靠总时限。
  const STOP_STUCK_FAIL_MS = 3 * 60 * 1000;

  let busy = false;
  let currentId = null;
  // 刚收尾完的那一件：3 秒回执兜底会把同一件重投一次，记着它，别在同一页上再跑一遍、再删一次。
  let doneId = null;

  /** 只认真正的站点变化；Gemini 发题后从 /app 变成 /app/<id> 是正常 SPA 跳址，不算 page-changed。 */
  function onGeminiPage() {
    return location.hostname === 'gemini.google.com';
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

  /**
   * 节点流水：只报到了哪一步、按哪个信号判的完成、正文多长，
   * 连接器按天写进 风数据目录/缓存/日志/gemini-<日期>.log；
   * 出了截断或卡住照它查是哪一步。不报提问和回答正文。
   */
  function trace(id, phase, detail) {
    post({ type: 'trace', id: id, phase: phase, detail: detail || '' });
  }

  function reset(id) {
    if (String(currentId) === String(id)) {
      busy = false;
      currentId = null;
      pendingPlanAction = null;
    }
  }

  function fail(id, reason) {
    trace(id, '报错', '原因=' + reason);
    post({ type: 'error', id: id, reason: reason });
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

  /** 找输入框：先不要求可见（后台标签页），找不到再按可见性兜底。 */
  function findEditor() {
    return findAny(SELECTORS.editor) || findVisible(SELECTORS.editor);
  }

  // 扫报错时跳过的标签：脚本、样式、模板里的字不显示在页面上。
  const PROBLEM_SKIP_TAG_RE = /^(script|style|template|noscript|svg|path)$/i;

  /**
   * 扫一遍页面找报错：没登录、服务器负载上限、限流、网络中断、出错了。回失败原因，没有回空串。
   * 回答正文一律不扫（正常回答里会聊到 overloaded、出错了，2026-12-15 云端复审）：
   * 提示条（problemNotice）随时都扫；整页短字只在还没出回答、停止键也不在时扫——
   * 2026-12-14 那次正是停止键消失、回答块没了、页面只剩一句报错（还在自定义标签里，所以每种元素都看）。
   * 回答写完后整条回答是一句报错的，由等写完的循环用 errorBubbleReason 收。
   */
  function scanPageProblem() {
    const body = document.body;
    if (!body) return '';
    if (findLogin()) return 'not-logged-in';
    const respSel = SELECTORS.response.join(',');
    const userSel = SELECTORS.userQuery.join(',');
    const skipSel = SELECTORS.notProblem.join(',');
    const noticeSel = SELECTORS.problemNotice.join(',');
    // 页面空着：没有带字的回答、也没在生成，这时页面上的短字只可能是提示，整页都扫。
    const pageQuiet = latestAnswerLength() === 0 && !stopVisible();
    for (const el of body.querySelectorAll('*')) {
      if (PROBLEM_SKIP_TAG_RE.test(String(el.tagName || ''))) continue;
      const raw = String(el.textContent || el.innerText || '');
      if (raw === '' || raw.length > 1000) continue;
      const text = norm(raw);
      if (text === '' || text.length > 300) continue;
      const reason = pageProblemReason(text);
      if (reason === '') continue;
      if (!el.closest) continue;
      if (el.closest(respSel)) continue;
      if (el.closest(userSel) || el.closest('[contenteditable="true"]') || el.closest(skipSel))
        continue;
      if (!pageQuiet) {
        // 回答出来以后只认短的提示条，提示条自己整条字也得是短的（别把整块带 status 的区域算进来）。
        const notice = el.closest(noticeSel);
        if (!notice || norm(notice.textContent || notice.innerText || '').length > 300) continue;
      }
      // 挂在隐藏容器里的字（折叠的提示模板）不算；不支持 checkVisibility 的老浏览器只看自身。
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
      if (!isVisible(el)) continue;
      return reason;
    }
    return '';
  }

  // 上次扫报错的时刻和结果：等待循环每 150ms 一轮，扫整页不必这么勤。
  let problemAt = 0;
  let problemLast = '';

  /** 等待循环里查报错：隔 PROBLEM_SCAN_MS 才真扫一次，中间回上次的结果。 */
  function pageProblem() {
    const now = Date.now();
    if (problemAt !== 0 && now - problemAt < PROBLEM_SCAN_MS) return problemLast;
    problemAt = now;
    problemLast = scanPageProblem();
    return problemLast;
  }

  /** 按元素中心派发一套真实鼠标事件再 click()，比直接 el.click() 更容易被 Angular 接住。 */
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
    const respSel = SELECTORS.response.join(',');
    for (const el of document.querySelectorAll(SELECTORS.login.join(','))) {
      if (!isVisible(el)) continue;
      // 回答里的链接（报告引用了某站的「登录」页）不是 Gemini 自己的登录入口。
      if (el.closest && el.closest(respSel)) continue;
      const label =
        norm(el.getAttribute('aria-label') || '') || norm(el.innerText || el.textContent || '');
      if (/^(sign\s*in|log\s*in|登录|登陆)/i.test(label)) return el;
    }
    return null;
  }

  /** 点开菜单后等目标出现：最多等 5 秒，每 100ms 找一次。 */
  async function waitFor(finder, timeoutMs) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const el = finder();
      if (el) return el;
      if (Date.now() >= until) return null;
      await sleep(100);
    }
  }

  /** 输入框左侧的「+」按钮：先按 aria-label（上传/添加/Upload/Add/工具），再按文字就是加号兜底。 */
  function findPlusButton() {
    for (const sel of SELECTORS.plusButton) {
      const el = findVisible([sel]);
      if (el) return el;
    }
    for (const el of document.querySelectorAll('button, [role="button"], [role="menuitem"]')) {
      if (!isVisible(el)) continue;
      const text = norm(el.innerText || el.textContent || '');
      if (text === '+' || text === '＋') return el;
    }
    return null;
  }

  // 菜单条目可能是 button、menuitem、mat-menu-item 或带 role 的自定义元素，文字常包在 span/div 里，都扫一遍。
  const MENU_ENTRY_SEL =
    'button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="button"], [role="switch"], [role="radio"], [role="tab"], .mat-mdc-menu-item, .mat-menu-item, [mat-menu-item]';
  const MENU_ITEM_SEL = MENU_ENTRY_SEL + ', label, span, div';
  // 打开着的菜单/二级子菜单容器：Angular Material 的二级子菜单挂在单独一层 cdk-overlay-pane 里。
  const MENU_CONTAINER_SEL =
    '[role="menu"], .mat-mdc-menu-panel, .mat-menu-panel, .cdk-overlay-pane, [role="listbox"], [role="dialog"]';

  function entryLabel(el) {
    return norm(el.getAttribute('aria-label') || el.getAttribute('title') || '');
  }

  function entryText(el) {
    return norm(el.innerText || el.textContent || '');
  }

  /** 菜单条目的尺寸都在这个范围里；外层整块菜单或整页容器比这大得多，用尺寸把它们挡掉。 */
  function sizeOk(el, maxW, maxH) {
    let r = null;
    try {
      r = el.getBoundingClientRect();
    } catch (e) {
      return true;
    }
    if (!r) return true;
    return r.width >= 16 && r.width <= maxW && r.height >= 14 && r.height <= maxH;
  }

  /** 元素里还套着别的菜单条目：说明它是整块菜单/整行的外层包装，不是条目本身。 */
  function hasMenuEntryInside(el) {
    if (!el || !el.querySelectorAll) return false;
    return el.querySelectorAll(MENU_ENTRY_SEL).length > 0;
  }

  function depthOf(el) {
    let n = 0;
    let cur = el;
    while (cur && (cur.parentElement || cur.parent) && n < 100) {
      cur = cur.parentElement || cur.parent;
      n++;
    }
    return n;
  }

  /** 按文字/aria-label 找菜单条目：整条文字以给定文案开头就算命中（「更多工具 ›」也算）。 */
  function findMenuItem(re) {
    const pick = function (sel, maxW, maxH) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isVisible(el)) continue;
        if (!sizeOk(el, maxW, maxH)) continue;
        if (!re.test(entryLabel(el)) && !re.test(entryText(el))) continue;
        // 外层包装的文字里也带着条目文案，跳过它，直接点条目本身。
        if (hasMenuEntryInside(el)) continue;
        return el.closest(MENU_ENTRY_SEL) || el;
      }
      return null;
    };
    return pick(MENU_ENTRY_SEL, 420, 140) || pick(MENU_ITEM_SEL, 400, 90);
  }

  const MORE_TOOLS_RE = /^(更多工具|more\s*tools)/i;

  /**
   * 把指针进入/焦点事件都派发一遍：「更多工具 >」这类二级菜单由 Angular Material / CDK
   * 的悬停监听展开，只点一下常常不展开，反而把整层菜单收起。
   */
  function dispatchHover(el) {
    if (!el) return;
    let rect = { left: 0, top: 0, width: 0, height: 0 };
    try {
      rect = el.getBoundingClientRect() || rect;
    } catch (e) {}
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      button: 0,
      buttons: 0,
    };
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) {
      try {
        const Ctor =
          type.indexOf('pointer') === 0 && typeof PointerEvent === 'function'
            ? PointerEvent
            : MouseEvent;
        el.dispatchEvent(
          new Ctor(type, Object.assign({}, base, { pointerType: 'mouse', isPrimary: true })),
        );
      } catch (e) {}
    }
    try {
      el.focus();
    } catch (e) {}
  }

  /**
   * 打开深度研究入口：现行页面上它在「+」→「更多工具」→「Deep Research」三级菜单里。
   * 「更多工具 >」是右侧弹出的二级子菜单：先派发悬停/焦点事件等它展开，不展开再补一次点击。
   * 每步最多等 5 秒；失败时回 step，交给调用方写进错误原因。
   */
  async function openDeepResearchMenu() {
    const plus = await waitFor(findPlusButton, MENU_STEP_TIMEOUT_MS);
    if (!plus) return { ok: false, step: 'plus' };
    dispatchRealClick(plus);
    await sleep(100);

    const more = await waitFor(function () {
      return findMenuItem(MORE_TOOLS_RE);
    }, MENU_STEP_TIMEOUT_MS);
    if (!more) return { ok: false, step: 'more-tools' };

    const HOVER_WAIT_MS = 1500;
    dispatchHover(more);
    let item = await waitFor(findDeepResearchToggle, HOVER_WAIT_MS);
    if (!item) {
      // 悬停没展开：有的实现要按下才展开，补一次真实点击。
      dispatchRealClick(more);
      item = await waitFor(findDeepResearchToggle, HOVER_WAIT_MS);
    }
    if (!item) {
      // 点击也可能把菜单收起，回到指针再等一次，用满 5 秒。
      dispatchHover(more);
      item = await waitFor(findDeepResearchToggle, MENU_STEP_TIMEOUT_MS - 2 * HOVER_WAIT_MS);
    }
    if (!item) return { ok: false, step: 'deep-research' };
    return { ok: true, toggle: item };
  }

  const DEEP_ENTRY_RE = /^(deep\s*research|深度研究)/i;

  /** 条目文案以 Deep Research / 深度研究 开头就算命中：容忍大小写、多空格、前导图标字符和后面的说明文字。 */
  function isDeepEntryLabel(text) {
    const t = norm(text).replace(/^[\s·•>*›»→\-–—|:：]+/, '');
    if (!t || t.length > 80) return false;
    return DEEP_ENTRY_RE.test(t);
  }

  /** 在给定范围里找 Deep Research 条目：命中里取最深的一个（条目本身的文字），再往上找可点的菜单项。 */
  function findDeepEntryIn(scope) {
    if (!scope || !scope.querySelectorAll) return null;
    const hits = [];
    const collect = function (sel) {
      for (const el of scope.querySelectorAll(sel)) {
        if (!isVisible(el)) continue;
        if (!sizeOk(el, 420, 140)) continue;
        if (!isDeepEntryLabel(entryLabel(el)) && !isDeepEntryLabel(entryText(el))) continue;
        if (hasMenuEntryInside(el)) continue;
        hits.push(el);
      }
    };
    collect(MENU_ENTRY_SEL);
    // 条目可能是个没 role、没 class 的普通 div：最后按文字兜底扫一遍。
    if (!hits.length) collect('label, span, div');
    if (!hits.length) return null;
    hits.sort(function (a, b) {
      return depthOf(b) - depthOf(a);
    });
    return hits[0].closest(MENU_ENTRY_SEL) || hits[0];
  }

  function findDeepResearchToggle() {
    for (const sel of SELECTORS.deepResearch) {
      const el = findVisible([sel]);
      if (el) return el;
    }
    // 二级子菜单在单独一层 cdk-overlay-pane 里：先在打开着的菜单容器内找，再全文档兜底。
    for (const container of document.querySelectorAll(MENU_CONTAINER_SEL)) {
      if (!isVisible(container)) continue;
      const hit = findDeepEntryIn(container);
      if (hit) return hit;
    }
    return findDeepEntryIn(document);
  }

  const START_RESEARCH_RE = /开始研究|start\s*research/i;
  const EDIT_PLAN_RE = /修改方案|edit\s*plan/i;

  /** 按选择器、再按文案找方案卡片上的按钮；卡片容器文字里也带按钮文案，所以跳过套着按钮的外层。 */
  function findLabeledButton(selectors, re) {
    for (const sel of selectors) {
      const el = findVisible([sel]);
      if (el) return el;
    }
    for (const el of document.querySelectorAll(
      'button, [role="button"], [role="menuitem"], [role="menuitemradio"], label, span, div',
    )) {
      if (!isVisible(el)) continue;
      if (el.querySelectorAll && el.querySelectorAll('button, [role="button"]').length > 0)
        continue;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.width > 320 || r.height < 14 || r.height > 120) continue;
      const label =
        norm(el.getAttribute('aria-label') || el.getAttribute('title') || '') +
        ' ' +
        norm(el.innerText || el.textContent || '');
      if (re.test(label)) {
        return el.closest('button, [role="button"]') || el;
      }
    }
    return null;
  }

  /** 找「开始研究 / Start research」确认按钮：深度研究点发送后才出现。 */
  function findStartResearch() {
    return findLabeledButton(SELECTORS.startResearch, START_RESEARCH_RE);
  }

  /** 找「修改方案 / Edit plan」按钮：方案卡片上跟「开始研究」并排。 */
  function findEditPlan() {
    return findLabeledButton(SELECTORS.editPlan, EDIT_PLAN_RE);
  }

  /** 两个元素的最近公共祖先：方案卡片就是同时套着两个按钮的那一块。 */
  function commonAncestor(a, b) {
    const chain = new Set();
    for (let node = b; node; node = node.parentElement || node.parent || null) chain.add(node);
    for (let node = a; node; node = node.parentElement || node.parent || null) {
      if (chain.has(node)) return node;
    }
    return null;
  }

  /** 取元素的文字：真实页面 innerText 已含子节点，单测的假 DOM 里容器自己没字，要往子节点收。 */
  function textOf(el) {
    if (!el) return '';
    const own = String(el.innerText || el.textContent || '');
    if (own.trim() !== '') return own;
    let out = '';
    for (const kid of el.children || []) out += textOf(kid) + '\n';
    return out;
  }

  /** 方案正文：去掉两个按钮的字样，别把按钮文案当成方案内容。 */
  function stripPlanLabels(text) {
    return String(text || '')
      .replace(/开始研究|start\s*research/gi, ' ')
      .replace(/修改方案|edit\s*plan/gi, ' ')
      .replace(/\r/g, '')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** 方案卡片：同一块里既有「修改方案」又有「开始研究」，就是 Gemini 给的拟定方案。 */
  function findPlanCard() {
    const start = findStartResearch();
    if (!start) return null;
    const edit = findEditPlan();
    if (!edit) return null;
    return { start: start, edit: edit, card: commonAncestor(start, edit) };
  }

  /** 方案正文；卡片上取不到就退回最后一条回答的正文。 */
  function planTextOf(card) {
    const own = stripPlanLabels(textOf(card && card.card));
    if (own !== '') return own;
    const list = Array.prototype.filter.call(
      document.querySelectorAll(SELECTORS.response.join(',')),
      isVisible,
    );
    const last = list.length ? list[list.length - 1] : null;
    return last ? stripPlanLabels(answerText(last)) : '';
  }

  const DEEP_CHIP_RE = /^(deep\s*research|深度研究)$/i;
  const DEEP_PLACEHOLDER_RE = /你想研究什么|what\s*do\s*you\s*want\s*to\s*research/i;
  // 菜单里的同名项不算「已开」：只认输入框容器里的标签。
  const MENU_ANCESTOR_SEL =
    '[role="menu"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="listbox"], [role="dialog"]';

  /** 在给定范围内找文字/aria-label 正好是 Deep Research（深度研究）的标签。 */
  function chipIn(scope) {
    if (!scope || !scope.querySelectorAll) return null;
    for (const el of scope.querySelectorAll(
      'span, div, button, label, [role="button"], [role="chip"]',
    )) {
      if (!isVisible(el)) continue;
      if (el.closest && el.closest(MENU_ANCESTOR_SEL)) continue;
      const text = norm(el.innerText || el.textContent || '');
      const label = norm(el.getAttribute('aria-label') || '');
      if (DEEP_CHIP_RE.test(text) || DEEP_CHIP_RE.test(label)) return el;
    }
    return null;
  }

  /** 输入框里（含往上三层容器）的「Deep Research」标签：选中深度研究后出现在输入框上方。 */
  function findDeepResearchChip() {
    let node = findEditor();
    for (let i = 0; node && i <= 3; i++) {
      const hit = chipIn(node);
      if (hit) return hit;
      node = node.parentElement || null;
    }
    return null;
  }

  /** 占位字变成「你想研究什么？ / What do you want to research?」作辅证。 */
  function hasDeepResearchPlaceholder() {
    const editor = findEditor();
    const scope = (editor && editor.parentElement) || document.body;
    if (!scope) return false;
    for (const el of scope.querySelectorAll('[placeholder], [data-placeholder], [aria-label]')) {
      const text = norm(
        el.getAttribute('placeholder') ||
          el.getAttribute('data-placeholder') ||
          el.getAttribute('aria-label') ||
          '',
      );
      if (DEEP_PLACEHOLDER_RE.test(text)) return true;
    }
    return false;
  }

  /**
   * 深度研究是否已开：现行页面看输入框里有没有「Deep Research」标签（主判据），
   * 占位字「你想研究什么？」作辅证，老页面的 aria-pressed/aria-checked/class 兜底。
   */
  function isActiveToggle(el) {
    if (findDeepResearchChip()) return true;
    if (hasDeepResearchPlaceholder()) return true;
    if (!el || !el.getAttribute) return false;
    return (
      el.getAttribute('aria-pressed') === 'true' ||
      el.getAttribute('aria-checked') === 'true' ||
      /selected|active|checked|mdc-tab--active/i.test(String(el.className || ''))
    );
  }

  /** 点完 Deep Research 后等输入框里出现标签；最多等 5 秒，等不到也照常往下填词。 */
  async function waitDeepResearchOn() {
    const until = Date.now() + MENU_STEP_TIMEOUT_MS;
    for (;;) {
      if (isActiveToggle(null)) return true;
      if (Date.now() >= until) return false;
      await sleep(100);
    }
  }

  /** 清空编辑器后整段插入（contenteditable 不接受 value=），并显式触发 input 事件。 */
  function fillEditor(editor, text) {
    const str = String(text || '');
    try {
      editor.focus();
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
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: str,
      }),
    );
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function stopVisible() {
    return !!findVisible(SELECTORS.stopButton);
  }

  // 发送最多点几次、每次点完等多久看有没有发出去。
  // 后台标签页里页面脚本被节流、回得慢：等的时间拉到 8 到 10 秒，重发只留 1 次（t1876 复审）。
  const SEND_ATTEMPTS = 2;
  const SEND_CHECK_MS = 4000;
  const SEND_CHECK_HIDDEN_MS = 9000;
  // 重发前比对最后一条提问气泡，只比这道题开头这么多字：气泡可能被页面截断或改写。
  const BUBBLE_HEAD_CHARS = 12;

  /** 这一次等多久再看有没有发出去：页面在后台（隐藏）时页面脚本被节流，等得更久。 */
  function sendCheckMs() {
    return document.visibilityState === 'hidden' ? SEND_CHECK_HIDDEN_MS : SEND_CHECK_MS;
  }

  /**
   * 最后一条提问气泡里是不是已经有这道题：含了说明题已经发出去了、只是回答还没开写，
   * 再点一次会把同一道题发两遍（t1876）。只比开头一段，不把整道题摆进流水。
   */
  function promptInLastBubble(userSel, prompt) {
    const head = norm(prompt).slice(0, BUBBLE_HEAD_CHARS);
    if (head === '') return false;
    const list = document.querySelectorAll(userSel);
    if (!list.length) return false;
    const last = list[list.length - 1];
    return norm(last.innerText || last.textContent || '').indexOf(head) !== -1;
  }

  /** 输入框里还剩几个字：发出去后 Gemini 会清空输入框。 */
  function editorTextLength(editor) {
    if (!editor) return 0;
    return norm(editor.innerText || editor.textContent || '').length;
  }

  /** 页面脚本 page-visible.js 生效了没有（它在根元素上留 data-feng-visible 记号），只进流水。 */
  function visiblePatchState() {
    try {
      return document.documentElement &&
        document.documentElement.getAttribute('data-feng-visible') === '1'
        ? '在'
        : '无';
    } catch (e) {
      return '无';
    }
  }

  /** 发送键的样子，只进流水：无 / 灰（不可点）/ 可点。 */
  function sendButtonState() {
    const btn = findVisible(SELECTORS.sendButton);
    if (!btn) return '无';
    return btn.disabled || btn.getAttribute('aria-disabled') === 'true' ? '灰' : '可点';
  }

  /** 点发送按钮；找不到可用按钮就往编辑器派发 Enter（Gemini 也认）。 */
  function sendPrompt(editor) {
    const sendBtn = findVisible(SELECTORS.sendButton);
    if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
      dispatchRealClick(sendBtn);
      return;
    }
    pressEnter(editor);
  }

  /** 往编辑器派发一次回车（只派 keydown），Gemini 把它当发送。 */
  // 只派 keydown：keypress、keyup 一起派时，页面两处都挂了发送，同一道题会发两遍（t1876 复审）。
  function pressEnter(editor) {
    try {
      editor.focus();
    } catch (e) {}
    const init = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };
    try {
      editor.dispatchEvent(new KeyboardEvent('keydown', init));
    } catch (e) {}
  }

  // 页面上的小提示条：发不出去时记一笔进流水，看是不是被限流或报错挡住了。
  // 只留 alert 和 snack-bar 两类；dialog、alertdialog 里放的是账号显示名、会话标题、回答片段这类正文，
  // 整类都不读（t1876 复审）。流水只记类别、长度和命中的已知关键词，不记原文。
  const NOTICE_SEL =
    '[role="alert"], mat-snack-bar-container, .mat-mdc-snack-bar-container, simple-snack-bar';
  // 已知关键词：只记命中了哪个，不记提示原文。
  const NOTICE_KEYWORDS = [
    '限流',
    '请稍后',
    '重试',
    '错误',
    '失败',
    '登录',
    '网络',
    '超时',
    'quota',
    'rate limit',
    'error',
    'failed',
    'try again',
    'network',
    'timeout',
  ];

  /** 命中的已知关键词（只记词本身）；一个都没命中记「无」。 */
  function noticeKeyword(text) {
    const low = text.toLowerCase();
    for (const kw of NOTICE_KEYWORDS) {
      if (low.indexOf(kw) !== -1) return kw;
    }
    return '无';
  }

  /** 提示条的类别：alert 或 snack-bar，只记类别不记它写了什么。 */
  function noticeKind(el) {
    return el.getAttribute('role') === 'alert' ? 'alert' : 'snack-bar';
  }

  function pageNotices() {
    const out = [];
    for (const el of document.querySelectorAll(NOTICE_SEL)) {
      if (!isVisible(el)) continue;
      const text = norm(el.innerText || el.textContent || '');
      if (text === '') continue;
      const one = noticeKind(el) + ' 长度=' + text.length + ' 关键词=' + noticeKeyword(text);
      if (out.indexOf(one) !== -1) continue;
      out.push(one);
      if (out.length >= 3) break;
    }
    return out.length === 0 ? ' 页面提示=无' : ' 页面提示=' + out.join(' | ');
  }

  function answerText(container) {
    // 一个回答可能分成多个正文块（多节长文），全部取齐再拼，别只取第一个把后面几节漏掉。
    let bodies = null;
    for (const sel of SELECTORS.answerBody) {
      const list = Array.prototype.filter.call(container.querySelectorAll(sel), isVisible);
      if (list.length) {
        bodies = list;
        break;
      }
    }
    const raw = (bodies || [container])
      .map(function (el) {
        return el.innerText || el.textContent || '';
      })
      .join('\n\n');
    return String(raw)
      .replace(/\r/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .replace(/^Gemini\s*说[：:]\s*/i, '')
      .trim();
  }

  /** 页面给出的「这一轮生成结束」信号：完成标记或写完才出现的反馈/重新生成按钮。 */
  /** 页面上最后一个可见回答的正文长度：流水只记长度，不记正文。 */
  function latestAnswerLength() {
    const list = Array.prototype.filter.call(
      document.querySelectorAll(SELECTORS.response.join(',')),
      isVisible,
    );
    return list.length ? answerText(list[list.length - 1]).length : 0;
  }

  function answerComplete(container) {
    if (!container) return false;
    if (container.getAttribute('data-complete') === 'true') return true;
    const turn = container.closest(SELECTORS.response.join(',')) || container;
    if (turn !== container && turn.getAttribute('data-complete') === 'true') return true;
    const stopSel = SELECTORS.stopButton.join(',');
    for (const el of turn.querySelectorAll(SELECTORS.completion.join(','))) {
      // 生成中的停止按钮本身就是个按钮，别把它当成写完。
      if (el.closest && el.closest(stopSel)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (isVisible(el)) return true;
    }
    return false;
  }

  function answerLinks(container) {
    const out = [];
    const seen = new Set();
    for (const a of container.querySelectorAll(SELECTORS.links.join(','))) {
      const url = a.href;
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      out.push({ text: norm(a.innerText || a.textContent || ''), url: url });
    }
    return out;
  }

  // 调用方审核方案时送来的动作：{ action: 'start' | 'revise', feedback }。
  let pendingPlanAction = null;

  /** 等调用方审核方案：拿到 plan-action 就返回，页面走了或到点返回 null。 */
  async function waitPlanAction(deadline) {
    while (Date.now() < deadline) {
      if (!onGeminiPage()) return null;
      // 等人审方案期间页面报了错（服务器负载、掉线）：不再等，交给 planFailReason 报原因。
      if (pageProblem() !== '') return null;
      if (pendingPlanAction) {
        const action = pendingPlanAction;
        pendingPlanAction = null;
        return action;
      }
      await sleep(200);
    }
    return null;
  }

  /** 改方案后等新方案：文字变了（或卡片消失又出现）就算新方案，到点返回 null。 */
  async function waitNewPlan(prev, deadline) {
    const until = Math.min(deadline, Date.now() + PLAN_REVISE_WAIT_MS);
    let goneAt = 0;
    while (Date.now() < until) {
      if (!onGeminiPage()) return null;
      if (pageProblem() !== '') return null;
      const card = findPlanCard();
      if (card) {
        const text = planTextOf(card);
        if (text !== '' && (text !== prev || goneAt !== 0)) return text;
        goneAt = 0;
      } else if (goneAt === 0) {
        goneAt = Date.now();
      }
      await sleep(300);
    }
    return null;
  }

  // ---- 用完删会话 ----
  // 默认用完当即删掉这一轮开出的会话，不留在 Gemini 的记录里；插件设置里能改成留着（连接器每题带 deleteChat）。
  // 不点界面：网页自己删对话时发的就是这条请求（同站 batchexecute 接口，RPC 编号 GzXR5e，参数是 c_ 开头的会话号），
  // 这里在页面里直接发，不展开侧栏、不点菜单。请求要的三个值（at 令牌、build 标签、会话标识）页面源码里本来就有，
  // 只在本页用，不进流水、不发给连接器。
  // 接口出处：开源项目 HanaokaYuzu/Gemini-API 的 chat_mixin.py（delete_chat），2026-12-09 经 DeepWiki 核对。
  const DELETE_CHAT_RPC = 'GzXR5e';
  // 网页删完紧跟着发的一条（刷新这条会话的后台任务），照着一起发；它失败不影响删除结果。
  const CHAT_TASKS_RPC = 'qWymEb';
  const DELETE_TIMEOUT_MS = 15000;
  // 发题后地址从 /app 换成 /app/<会话号> 是页面自己跳的：这么多次、每次 200ms 地等它换过来（最多 5 秒）。
  const CONVERSATION_WAIT_TRIES = 25;

  /** 地址是 /app/<会话号>（多账号时前面带 /u/<序号>）：这一轮真开出了会话，才有东西可删。 */
  function conversationPath() {
    const m = /^((?:\/u\/\d+)?)\/app\/([0-9a-z_-]{6,})/i.exec(location.pathname || '');
    return m ? { prefix: m[1], id: m[2] } : null;
  }

  /** 从页面源码里取一个值（形如 "SNlM0e":"…"），取不到回空串。 */
  function pageValue(key) {
    const re = new RegExp('"' + key + '"\\s*:\\s*"([^"]*)"');
    for (const script of document.querySelectorAll('script')) {
      const m = re.exec(script.textContent || '');
      if (m) return m[1];
    }
    return '';
  }

  /**
   * 看 batchexecute 的回话：这条 RPC 回了字符串结果算成（'ok'），回 null 带错误码算被拒（'error'），
   * 回话里压根没有这条算看不懂（'unknown'）。
   * 回了字符串也可能是错：内层 JSON 里带 er 段（[["er",…]]）就是这条 RPC 报错，别当成功（2026-12-10 t1875 复审）。
   */
  function rpcVerdict(text, rpcid) {
    const re = new RegExp('\\["wrb\\.fr","' + rpcid + '",\\s*(null|"(?:[^"\\\\]|\\\\.)*")');
    const m = re.exec(String(text || ''));
    if (!m) return 'unknown';
    if (m[1] === 'null') return 'error';
    let inner;
    try {
      inner = JSON.parse(m[1]);
    } catch (e) {
      inner = m[1];
    }
    return hasErSegment(inner) ? 'error' : 'ok';
  }

  /** 内层回话里有没有 er 段（[["er",…]]）：Gemini 的 batchexecute 用它表示这条 RPC 出错。 */
  function hasErSegment(value) {
    if (value === 'er') return true;
    if (Array.isArray(value)) {
      for (const item of value) if (hasErSegment(item)) return true;
      return false;
    }
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) if (hasErSegment(value[key])) return true;
      return false;
    }
    if (typeof value === 'string') return value.indexOf('"er"') >= 0;
    return false;
  }

  /** 在本页发一条 batchexecute，回 { ok, status, text }；超时或网络错抛出。 */
  async function batchExecute(rpcid, payload, at, path) {
    const params = new URLSearchParams();
    params.set('rpcids', rpcid);
    params.set('source-path', location.pathname || '/app');
    const bl = pageValue('cfb2h');
    if (bl !== '') params.set('bl', bl);
    const sid = pageValue('FdrFJe');
    if (sid !== '') params.set('f.sid', sid);
    const lang = document.documentElement && document.documentElement.lang;
    params.set('hl', lang || 'zh-CN');
    params.set('_reqid', String(100000 + Math.floor(Math.random() * 800000)));
    params.set('rt', 'c');
    const body = new URLSearchParams();
    body.set('f.req', JSON.stringify([[[rpcid, JSON.stringify(payload), null, 'generic']]]));
    body.set('at', at);
    const origin = location.origin || 'https://gemini.google.com';
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(function () {
          controller.abort();
        }, DELETE_TIMEOUT_MS)
      : null;
    try {
      const res = await fetch(
        origin + path.prefix + '/_/BardChatUi/data/batchexecute?' + params.toString(),
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Same-Domain': '1',
          },
          body: body.toString(),
          signal: controller ? controller.signal : undefined,
        },
      );
      const text = await res.text();
      return { ok: res.ok, status: res.status, text: text };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  /**
   * 删掉这道题自己开出的会话：回答已经交回之后才删，删不成只记流水，不影响已经取回的回答。
   * 只按发题时记下的那个会话号删，不看收尾那一刻的地址：后台题目页可能已经被导航到用户自己的对话上，
   * 照当前地址删会删掉用户的会话（2026-12-10 t1875 复审）。
   * 题没发出去就没什么可删；发出去了没记下会话号记 no-cid；地址已经不是那个会话就不删。
   * 回 { ok, step }，step 是停在哪一步。
   */
  async function deleteConversation(id, state) {
    if (!state || state.sent !== true) {
      trace(id, '删会话', '题没发出去，没开出会话，不用删');
      return { ok: true, step: 'none' };
    }
    const own = state.conversation;
    if (!own) {
      trace(id, '删会话', '题发出去了，但没记下这道题的会话号，没删');
      return { ok: false, step: 'no-cid' };
    }
    const path = conversationPath();
    if (!path || path.id !== own.id || path.prefix !== own.prefix) {
      trace(
        id,
        '删会话',
        '会话已不是这道题的（地址' + (path ? '是别的会话' : '不在会话页上') + '），没删',
      );
      return { ok: false, step: 'other-conversation' };
    }
    const at = pageValue('SNlM0e');
    if (at === '') {
      trace(id, '删会话', '页面里没取到删除要用的令牌，没删');
      return { ok: false, step: 'no-token' };
    }
    const cid = 'c_' + own.id;
    let res;
    try {
      res = await batchExecute(DELETE_CHAT_RPC, [cid], at, own);
    } catch (e) {
      trace(id, '删会话', '请求没发成（' + ((e && e.name) || '出错') + '），没删');
      return { ok: false, step: 'request' };
    }
    if (!res.ok) {
      trace(id, '删会话', '接口回 ' + res.status + '，没删');
      return { ok: false, step: 'http-' + res.status };
    }
    const verdict = rpcVerdict(res.text, DELETE_CHAT_RPC);
    if (verdict !== 'ok') {
      trace(
        id,
        '删会话',
        verdict === 'error' ? '接口说删不了，没删' : '接口回话看不懂，不确定删没删',
      );
      return { ok: false, step: verdict === 'error' ? 'rejected' : 'unknown' };
    }
    try {
      await batchExecute(CHAT_TASKS_RPC, [cid, [1, null, 0, 1]], at, own);
    } catch (e) {
      /* 跟着发的那条失败不影响删除 */
    }
    trace(id, '删会话', '已提交删除');
    return { ok: true, step: 'done' };
  }

  /**
   * 收尾：要删会话就先说一声（扩展等删完再关标签页），删完报 cleanup-done。
   * 回答、报错都走这里，进了会话的都删。
   */
  async function cleanupAfter(id, job, state) {
    if (!job || job.deleteChat !== true) return;
    let outcome = { ok: false, step: 'error' };
    try {
      outcome = await deleteConversation(id, state);
    } catch (e) {
      // 只记错误名：报错信息里可能带着 f.sid 这类账号会话标识，不进流水（2026-12-10 t1875 复审）。
      trace(id, '删会话', '出错：' + ((e && e.name) || '出错'));
    }
    post({ type: 'cleanup-done', id: id, ok: outcome.ok, step: outcome.step });
  }

  /** 等方案这一段的失败原因：限流、页面真走了还是到点。 */
  function planFailReason() {
    const problem = scanPageProblem();
    if (problem !== '') return problem;
    return onGeminiPage() ? 'timeout' : 'page-changed';
  }

  /**
   * 方案审核：把 Gemini 拟定的方案回传，等调用方点「开始研究」或「修改方案」。
   * 改方案时把意见填进同一个会话再发，等新方案回传；可以来回改多次。
   */
  async function reviewPlan(id, card) {
    let current = card;
    let plan = planTextOf(current);
    for (;;) {
      progress(id, '等调用方审核方案');
      post({ type: 'plan', id: id, plan: plan });
      // 每回出方案都重新起算审核时限，不吃写报告的时间。
      const action = await waitPlanAction(Date.now() + PLAN_REVIEW_WAIT_MS);
      if (!action) return { ok: false, reason: planFailReason() };
      if (action.action === 'start') {
        progress(id, '点开始研究');
        const startBtn = findStartResearch() || current.start;
        if (startBtn) dispatchRealClick(startBtn);
        return { ok: true };
      }
      progress(id, '按意见改方案');
      const editBtn = findEditPlan() || current.edit;
      if (editBtn) dispatchRealClick(editBtn);
      await sleep(400);
      if (action.feedback !== '') {
        const editor = findEditor();
        if (editor) {
          fillEditor(editor, action.feedback);
          await sleep(100);
          sendPrompt(editor);
        }
      }
      const next = await waitNewPlan(plan, Date.now() + PLAN_REVISE_WAIT_MS);
      if (next === null) return { ok: false, reason: planFailReason() };
      plan = next;
      current = findPlanCard() || current;
    }
  }

  /**
   * 交附件：交给 attach.js（manifest 里排在本脚本前面装进页面）。它没装上就判这件失败，不干等。
   * ai-mode-content.js 里有同名同做法的一份：两个脚本各自单独装进页面、互相看不见。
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

  async function handleAsk(job, state) {
    const id = job.id;
    const prompt = typeof job.prompt === 'string' ? job.prompt : '';
    const deep = job.deepResearch === true;
    // 写回答的时限；深度研究审完方案点了开始，从那一刻重新起算（审核时间不算在里面）。
    let deadline = Date.now() + (deep ? DEEP_TIMEOUT_MS : NORMAL_TIMEOUT_MS);
    problemAt = 0;
    problemLast = '';

    progress(id, '等输入框出现');
    let editor = null;
    while (Date.now() < deadline && !editor) {
      if (!onGeminiPage()) {
        fail(id, 'page-changed');
        return;
      }
      const problem = pageProblem();
      if (problem !== '') {
        fail(id, problem);
        return;
      }
      editor = findEditor();
      if (!editor) await sleep(200);
    }
    if (!editor) {
      fail(id, 'no-page:no-editor');
      return;
    }

    if (deep) {
      progress(id, '打开深度研究开关');
      if (!isActiveToggle(null)) {
        const direct = findDeepResearchToggle();
        if (direct) {
          // 老页面：工具条上直接就有开关，点它再等 400ms 让页面切换。
          dispatchRealClick(direct);
          await sleep(400);
        } else {
          // 现行页面：入口在「+」→「更多工具」→「Deep Research」，先连点三步打开。
          const opened = await openDeepResearchMenu();
          if (!opened.ok) {
            fail(id, 'page-changed:deep-research:' + opened.step);
            return;
          }
          dispatchRealClick(opened.toggle);
          await waitDeepResearchOn();
        }
      }
      // 菜单交互可能重建输入框，填词前重新取一次。
      editor = findEditor() || editor;
    }

    // 带附件：先交附件、等传完，再填提示词发出去。等附件的时间不算进写回答的时限。
    if (Array.isArray(job.files) && job.files.length > 0) {
      progress(id, '上传附件');
      const startedAt = Date.now();
      const up = await uploadAttachments(id, job, editor, onGeminiPage);
      if (!up.ok) {
        fail(id, up.reason);
        return;
      }
      deadline += Date.now() - startedAt;
      // 交附件时页面可能重建输入框，填词前重新取一次。
      editor = findEditor() || editor;
    }

    progress(id, '填入提示词');
    fillEditor(editor, prompt);
    await sleep(100);

    const respSel = SELECTORS.response.join(',');
    const userSel = SELECTORS.userQuery.join(',');
    // 上一轮的回答还挂在页面上、早就带着完成标记：先记下它和它的正文，
    // 别把上一轮的完成标记（或它那段不再变化的旧文字）当成这一轮写完了。
    const prevResponse = (function () {
      const list = Array.prototype.filter.call(document.querySelectorAll(respSel), isVisible);
      return list.length ? list[list.length - 1] : null;
    })();
    const prevText = prevResponse ? answerText(prevResponse) : '';

    // 基线要在点发送之前取：这一轮自己的提问气泡可能点下去就插进页面，
    // 取晚了会把它算进基线，输入框清得慢一点就被当成「没发出去」再发一遍（t1876 复审）。
    const respBefore = document.querySelectorAll(respSel).length;
    const userBefore = document.querySelectorAll(userSel).length;

    progress(id, '点发送');
    sendPrompt(editor);
    const answerStarted = function () {
      return (
        stopVisible() ||
        document.querySelectorAll(respSel).length > respBefore ||
        document.querySelectorAll(userSel).length > userBefore
      );
    };
    // 题发出去了：回答开写，或深度研究已经出了方案卡片 / 开始研究按钮。
    const promptSent = function () {
      return answerStarted() || (deep && (!!findPlanCard() || !!findStartResearch()));
    };

    // 题发出去的那一刻记下这道题自己开出的会话号：收尾只删记下的这一个。
    // 之后页面可能被导航到用户自己的对话上，那时候的地址不能拿来删（2026-12-10 t1875 复审）。
    // 地址从 /app 换成 /app/<会话号> 是页面自己跳的，所以隔一会儿看一眼；记不下就记不下，宁可不删也不删错。
    // 只是看一眼，不挡住后面的等回答。
    const noteConversation = function () {
      if (state.sent) return;
      state.sent = true;
      const watch = async function () {
        for (let tries = 0; tries < CONVERSATION_WAIT_TRIES; tries++) {
          const path = conversationPath();
          if (path) {
            state.conversation = path;
            return;
          }
          await sleep(200);
        }
      };
      watch().catch(function () {});
    };

    // 后台标签页里第一下「发送」有时不生效（2026-12-09 实测题一直停在输入框里）：
    // 等够时间还没发出去、输入框里还留着题，就再点一次，一共最多点两次；题已经不在输入框里就不再点。
    for (let attempt = 2; attempt <= SEND_ATTEMPTS; attempt++) {
      const checkUntil = Date.now() + sendCheckMs();
      while (Date.now() < checkUntil && !promptSent()) await sleep(200);
      if (promptSent()) break;
      // 最后一条提问气泡已经含着这道题：发出去了，只是回答还没开写，别再发一遍。
      if (promptInLastBubble(userSel, prompt)) {
        trace(id, '重发', '第 ' + attempt + ' 次：跳过，最后一条提问气泡已含这道题');
        break;
      }
      // 页面上可能冒出别的框（深度研究修改方案框、图片编辑框）：只认原来那个输入框，
      // 换了框就不再发，免得把这道题发到别处去（t1876 复审）。
      const again = findEditor();
      if (again && again !== editor) {
        trace(id, '重发', '第 ' + attempt + ' 次：跳过，输入框已换成别的框');
        break;
      }
      if (again) editor = again;
      const left = editorTextLength(editor);
      if (left === 0) break;
      // 点击和回车交替着来：哪一种在后台页里先生效就用哪一种。
      const byEnter = attempt % 2 === 0;
      trace(
        id,
        '重发',
        '第 ' +
          attempt +
          ' 次（' +
          (byEnter ? '回车' : '点发送键') +
          '） 输入框还剩=' +
          left +
          ' 发送键=' +
          sendButtonState() +
          pageNotices(),
      );
      if (byEnter) pressEnter(editor);
      else sendPrompt(editor);
    }

    // 题发出去了：趁地址还是这道题自己的会话，先把会话号记下来。
    if (promptSent()) noteConversation();

    // 深度研究是两段交互：Gemini 先给拟定方案，回传给调用方审核，
    // 收到 plan-action 的 start 才点「开始研究」等最终报告；revise 就把意见发回同一会话等新方案。
    // 老页面只有「开始研究」没有「修改方案」，照旧一步确认，不卡住。
    if (deep) {
      progress(id, '等 Gemini 拟定方案');
      const planDeadline = Math.min(deadline, Date.now() + START_RESEARCH_WAIT_MS);
      let card = null;
      let legacyStart = null;
      let answerAt = 0;
      while (Date.now() < planDeadline) {
        if (!onGeminiPage()) {
          fail(id, 'page-changed');
          return;
        }
        const problem = pageProblem();
        if (problem !== '') {
          fail(id, problem);
          return;
        }
        card = findPlanCard();
        if (card) break;
        legacyStart = findStartResearch();
        if (legacyStart) break;
        if (answerStarted()) {
          // 方案卡片常挂在回答容器里：回答已经开写时再给卡片几秒渲染时间，别直接跳过审核。
          if (answerAt === 0) answerAt = Date.now();
          if (Date.now() - answerAt >= PLAN_CARD_GRACE_MS) break;
        }
        await sleep(200);
      }
      if (card || legacyStart) noteConversation();
      if (card) {
        const outcome = await reviewPlan(id, card);
        if (!outcome.ok) {
          fail(id, outcome.reason);
          return;
        }
        deadline = Date.now() + DEEP_TIMEOUT_MS;
      } else if (legacyStart) {
        progress(id, '点开始研究');
        dispatchRealClick(legacyStart);
      }
    }

    progress(id, '等回答开始');
    const acceptDeadline = Math.min(deadline, Date.now() + 15000);
    while (Date.now() < acceptDeadline) {
      const problem = pageProblem();
      if (problem !== '') {
        fail(id, problem);
        return;
      }
      if (answerStarted()) {
        noteConversation();
        break;
      }
      await sleep(200);
    }
    trace(
      id,
      '开写',
      '正文长度=' +
        latestAnswerLength() +
        ' 页面=' +
        document.visibilityState +
        ' 已开始=' +
        (answerStarted() ? '是' : '否（等满 15 秒）') +
        ' 输入框还剩=' +
        editorTextLength(findEditor() || editor) +
        ' 发送键=' +
        sendButtonState() +
        ' 可见补丁=' +
        visiblePatchState() +
        (answerStarted() ? '' : pageNotices()),
    );

    progress(id, '等回答写完');
    let lastText = '';
    let stableSince = Date.now();
    let lastStopAt = 0;
    // 这一轮有没有见过停止按钮：没见过就不能拿「它早就不在」当写完的证据。
    let sawStop = false;
    // 停止按钮消失的时刻（0 = 还没见过它消失）：只报第一次，流水里一条就够。
    let stopGoneAt = 0;
    let completeHits = 0;
    // 这一轮第一次见到完成标记：只报第一次。
    let sawCompleteMark = false;
    let container = null;
    let lastBeat = Date.now();
    // 页面动没动：seenText 是上一轮看到的正文（空串也算），changedAt 是它最后一次变的时刻，
    // idleSince 是停止键最后一次在或正文最后一次变的时刻；两者都久不动就是页面卡住了。
    let seenText = null;
    let changedAt = Date.now();
    let idleSince = Date.now();
    while (Date.now() < deadline) {
      if (!onGeminiPage()) {
        fail(id, 'page-changed');
        return;
      }
      const problem = pageProblem();
      if (problem !== '') {
        fail(id, problem);
        return;
      }
      const list = Array.prototype.filter.call(document.querySelectorAll(respSel), function (el) {
        return isVisible(el);
      });
      container = list.length ? list[list.length - 1] : null;
      const text = container ? answerText(container) : '';
      const stopping = stopVisible();
      if (stopping) {
        if (!sawStop) trace(id, '见停止按钮');
        sawStop = true;
        lastStopAt = Date.now();
      } else if (sawStop && stopGoneAt === 0) {
        stopGoneAt = Date.now();
        trace(id, '停止按钮消失', '正文长度=' + text.length);
      }
      if (text && text !== lastText) {
        lastText = text;
        stableSince = Date.now();
      }
      // 只认这一轮的回答：容器还是上一轮那个、文字也没变，说明新回答还没出来。
      const fresh = container !== prevResponse || (text !== '' && text !== prevText);
      const stableFor = Date.now() - stableSince;
      const sinceStop = Date.now() - lastStopAt;
      // 页面信号优先：完成标记连看两轮、文本也静止了才认，别让工具栏抢在最后一节前面。
      const marked = fresh && !stopping && answerComplete(container);
      completeHits = marked ? completeHits + 1 : 0;
      if (marked && !sawCompleteMark) {
        sawCompleteMark = true;
        trace(id, '见完成标记', '正文长度=' + text.length);
      }
      if (Date.now() - lastBeat >= WAIT_BEAT_MS) {
        lastBeat = Date.now();
        trace(
          id,
          '还在等',
          '页面=' +
            document.visibilityState +
            ' 回答块=' +
            list.length +
            ' 正文=' +
            text.length +
            ' 停止键=' +
            (stopping ? '在' : '无') +
            ' 新回答=' +
            (fresh ? '是' : '否') +
            ' 静止秒=' +
            Math.round(stableFor / 1000),
        );
      }
      let finished = false;
      if (fresh && lastText && !stopping) {
        if (completeHits >= 2 && stableFor >= COMPLETE_STABLE_MS) {
          finished = true;
        } else if (deep) {
          finished = stableFor >= DEEP_SETTLE_MS && sinceStop >= DEEP_SETTLE_MS;
        } else if (sawStop) {
          // 见过停止按钮：它消失、文本静止 3 秒就够——分段输出停顿期间它一直可见，不会误判。
          finished = stableFor >= STOP_GONE_MS && sinceStop >= STOP_GONE_MS;
        } else {
          // 一次都没见到停止按钮，只剩文字稳定兜底，窗口放到 30 秒。
          finished = stableFor >= FALLBACK_SETTLE_MS && sinceStop >= FALLBACK_SETTLE_MS;
        }
      }
      if (finished) {
        // 取回时再读一遍正文：完成标记可能比最后一节文字先到，别交回少一截的旧快照。
        const finalText = container ? answerText(container) : '';
        const outText = finalText.length >= lastText.length ? finalText : lastText;
        const basis =
          completeHits >= 2
            ? '完成标记'
            : deep
              ? '深度研究文字稳定'
              : sawStop
                ? '停止按钮消失'
                : '文字稳定兜底';
        // 整条回答从头就是一句报错（报错气泡）：判失败，不当回答交回。
        const bubble = errorBubbleReason(outText);
        if (bubble !== '') {
          trace(id, '回答是报错', '正文长度=' + outText.length);
          fail(id, bubble);
          return;
        }
        trace(id, '判完成', '依据=' + basis + ' 正文长度=' + outText.length);
        progress(id, '取回答');
        post({
          type: 'answer',
          id: id,
          text: outText,
          links: container ? answerLinks(container) : [],
        });
        // busy 留到收尾结束：这期间同一件被回执兜底重投，也不会在同一页上再跑一遍、再删一次。
        return;
      }
      const now = Date.now();
      if (text !== seenText) {
        seenText = text;
        changedAt = now;
        idleSince = now;
      }
      if (stopping) idleSince = now;
      const stalled = stalledReason(
        deep,
        now - idleSince,
        stopping,
        now - changedAt,
        sawStop && list.length === 0,
        fresh && text !== '',
      );
      if (stalled !== '') {
        trace(
          id,
          '页面不动了',
          '正文长度=' +
            text.length +
            ' 停止键=' +
            (stopping ? '在' : '无') +
            ' 回答块=' +
            list.length +
            ' 没动秒=' +
            Math.round((stopping ? now - changedAt : now - idleSince) / 1000),
        );
        fail(id, stalled);
        return;
      }
      await sleep(150);
    }
    fail(id, 'timeout');
  }

  /**
   * 页面卡住了没有：停止键不在、正文久不涨（普通 2 分钟），或普通问答停止键一直在、正文 3 分钟一个字不涨，
   * 回失败原因；没卡住回空串。
   * 深度研究点了「开始研究」后页面可能几十分钟不出新字，只在「见过停止键、它又消失、页面上一个回答块都没有」
   * 时（deepEmptied，2026-12-14 负载上限那次就是这样）才套 5 分钟；别的情况只靠 60 分钟总时限。
   * 「停止键在、正文 3 分钟不涨」只在这一轮正文已经开写（writing）后才算：思考型模型先想几分钟、
   * 一个字没出时停止键也一直在，那不是卡住（2026-12-15 复审），交给 5 分钟总时限。
   */
  function stalledReason(deep, idleMs, stopping, unchangedMs, deepEmptied, writing) {
    const idleLimit = deep ? DEEP_IDLE_FAIL_MS : IDLE_FAIL_MS;
    if (!stopping && idleMs >= idleLimit && (!deep || deepEmptied)) {
      return (
        'stalled：页面不动了（停止键不在、回答 ' +
        Math.round(idleLimit / 60000) +
        ' 分钟没有任何变化），这件没在跑'
      );
    }
    if (!deep && stopping && writing && unchangedMs >= STOP_STUCK_FAIL_MS) {
      return (
        'stalled：页面不动了（一直显示在写、回答 ' +
        Math.round(STOP_STUCK_FAIL_MS / 60000) +
        ' 分钟一个字没涨），这件没在跑'
      );
    }
    return '';
  }

  // 页面卸载时告诉 service worker，别让这一件挂着；但还在 Gemini 上就只是站内跳址或后台冻结
  // （深度研究出方案卡片时页面会重建文档，pagehide 也跟着来），不能当 page-changed，
  // 真关掉标签页由 service worker 的 tabs.onRemoved 判。
  function pageGone() {
    if (!busy || currentId === null) return;
    if (onGeminiPage()) return;
    post({ type: 'error', id: currentId, reason: 'page-changed' });
    busy = false;
    currentId = null;
  }
  window.addEventListener('beforeunload', pageGone);
  window.addEventListener('pagehide', pageGone);

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return;
    if (msg.type === 'plan-action') {
      // 调用方审核完方案：记下来交给 handleAsk 里的等待循环，别当成新题报 busy。
      if (!busy || String(currentId) !== String(msg.id)) {
        if (typeof sendResponse === 'function') sendResponse({ ok: false });
        return;
      }
      pendingPlanAction = {
        action: msg.action === 'start' ? 'start' : 'revise',
        feedback: typeof msg.feedback === 'string' ? msg.feedback : '',
      };
      if (typeof sendResponse === 'function') sendResponse({ ok: true });
      return;
    }
    if (msg.type !== 'ask') return;
    // 后台等回执超时会把同一件重投一次：同一个编号不算新题，回执后直接忽略，别报 busy。
    if (busy && String(currentId) === String(msg.id)) {
      if (typeof sendResponse === 'function') sendResponse({ ok: true, duplicate: true });
      return;
    }
    // 已经收尾完的那一件被重投（3 秒回执兜底）：同样回重复，不再跑一遍、不再删一次会话。
    if (doneId !== null && String(doneId) === String(msg.id)) {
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
    doneId = null;
    pendingPlanAction = null;
    // 这一件自己的记录：题发出去没有、开出的是哪个会话。收尾只按它删，不看收尾那一刻的地址。
    const state = { sent: false, conversation: null };
    if (typeof sendResponse === 'function') sendResponse({ ok: true });
    handleAsk(msg, state)
      .catch(function () {
        fail(msg.id, 'page-changed');
      })
      .then(function () {
        // 回答或报错都已交回：按设置删掉这一轮开出的会话，删完扩展才关标签页。
        return cleanupAfter(msg.id, msg, state);
      })
      .catch(function () {
        post({ type: 'cleanup-done', id: msg.id, ok: false, step: 'error' });
      })
      .then(function () {
        // 收尾做完才放开：这期间同一件重投、别的题来投都按重复/占线回，不会再跑一遍。
        doneId = msg.id;
        reset(msg.id);
      });
  });
})();
