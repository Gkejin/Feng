/*
 * 风 · Gemini 助手 —— 页面内容脚本
 * 收到 service worker 的 ask：等输入框、填全文、点发送，等回答写完回 answer。
 * 所有页面选择器集中在下面的 SELECTORS，Gemini 改版只改这一处。
 */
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
    // 回答里的外链：回复容器内指向外部站点的超链接
    links: ['a[href^="http"]'],
  };

  const NORMAL_TIMEOUT_MS = 5 * 60 * 1000;
  const DEEP_TIMEOUT_MS = 60 * 60 * 1000;
  // 普通题：流式输出首句出来后，模型常停顿 1 秒以上才续写下一节（思考/联网检索），
  // 稳定窗口要长过这段停顿，否则首句一出就判完成、只取回第一句。
  const SETTLE_MS = 3000;
  // 深度研究：点发送后等「开始研究」确认最多 120 秒；写完判定要连续 60 秒没变化且没有停止按钮。
  const START_RESEARCH_WAIT_MS = 120 * 1000;
  const DEEP_SETTLE_MS = 60 * 1000;
  // 深度研究在「+」→「更多工具」子菜单里，每展开一步最多等 5 秒。
  const MENU_STEP_TIMEOUT_MS = 5 * 1000;
  // 页面上出现这些字样就算额度用完/被限流，交给连接器把并发退回 1 件。
  const RATE_LIMIT_RE =
    /(额度(已)?用完|配额(已)?用完|超出(了)?额度|额度不足|请稍后再试|请稍后重试|稍后再试|请求(过于)?频繁|操作(过于)?频繁|太频繁|已达上限|rate\s*limit|quota\s*exceeded|too\s*many\s*requests|resource_exhausted|try\s*again\s*later)/i;

  let busy = false;
  let currentId = null;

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

  /** 找输入框：先不要求可见（后台标签页），找不到再按可见性兜底。 */
  function findEditor() {
    return findAny(SELECTORS.editor) || findVisible(SELECTORS.editor);
  }

  /** 页面上出现额度用完/请稍后再试这类提示就算限流。 */
  function findRateLimit() {
    const body = document.body;
    if (!body) return false;
    // 只看回答容器之外的短提示条，免得回答正文里出现「请稍后再试」被误判。
    const respSel = SELECTORS.response.join(',');
    const nodes = body.querySelectorAll('[role="alert"], [role="status"], div, span, p, li');
    for (const el of nodes) {
      if (respSel && el.closest && el.closest(respSel)) continue;
      const text = norm(el.innerText || el.textContent || '');
      if (text === '' || text.length > 300) continue;
      if (RATE_LIMIT_RE.test(text)) return true;
    }
    return false;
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
    for (const el of document.querySelectorAll(SELECTORS.login.join(','))) {
      if (!isVisible(el)) continue;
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

  /** 找「开始研究 / Start research」确认按钮：深度研究点发送后才出现。 */
  function findStartResearch() {
    for (const sel of SELECTORS.startResearch) {
      const el = findVisible([sel]);
      if (el) return el;
    }
    // 文案兜底：按钮/角色元素上写着「开始研究」或 Start research
    const re = START_RESEARCH_RE;
    for (const el of document.querySelectorAll(
      'button, [role="button"], [role="menuitem"], [role="menuitemradio"], label, span, div',
    )) {
      if (!isVisible(el)) continue;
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

  async function handleAsk(job) {
    const id = job.id;
    const prompt = typeof job.prompt === 'string' ? job.prompt : '';
    const deep = job.deepResearch === true;
    const deadline = Date.now() + (deep ? DEEP_TIMEOUT_MS : NORMAL_TIMEOUT_MS);

    progress(id, '等输入框出现');
    let editor = null;
    while (Date.now() < deadline && !editor) {
      if (!onGeminiPage()) {
        fail(id, 'page-changed');
        return;
      }
      if (findLogin()) {
        fail(id, 'not-logged-in');
        return;
      }
      if (findRateLimit()) {
        fail(id, 'rate-limited');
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

    progress(id, '填入提示词');
    fillEditor(editor, prompt);
    await sleep(100);

    progress(id, '点发送');
    const sendBtn = findVisible(SELECTORS.sendButton);
    if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
      dispatchRealClick(sendBtn);
    } else {
      // 没找到按钮时按 mature 做法兜底：往编辑器派发 Enter。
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
    }

    const respSel = SELECTORS.response.join(',');
    const userSel = SELECTORS.userQuery.join(',');
    const respBefore = document.querySelectorAll(respSel).length;
    const userBefore = document.querySelectorAll(userSel).length;
    const answerStarted = function () {
      return (
        stopVisible() ||
        document.querySelectorAll(respSel).length > respBefore ||
        document.querySelectorAll(userSel).length > userBefore
      );
    };

    // 深度研究：点发送后会弹出「开始研究 / Start research」确认，点一次才真正开跑。
    // 最多等 120 秒；期间回答已开始、页面跳走或限流就不再等它，照常往下走。
    if (deep) {
      progress(id, '点开始研究');
      const startDeadline = Math.min(deadline, Date.now() + START_RESEARCH_WAIT_MS);
      while (Date.now() < startDeadline) {
        if (!onGeminiPage()) {
          fail(id, 'page-changed');
          return;
        }
        if (findRateLimit()) {
          fail(id, 'rate-limited');
          return;
        }
        const startBtn = findStartResearch();
        if (startBtn) {
          dispatchRealClick(startBtn);
          break;
        }
        if (answerStarted()) break;
        await sleep(200);
      }
    }

    progress(id, '等回答开始');
    const acceptDeadline = Math.min(deadline, Date.now() + 15000);
    while (Date.now() < acceptDeadline) {
      if (findRateLimit()) {
        fail(id, 'rate-limited');
        return;
      }
      if (answerStarted()) break;
      await sleep(200);
    }

    progress(id, '等回答写完');
    const settleMs = deep ? DEEP_SETTLE_MS : SETTLE_MS;
    let lastText = '';
    let stableSince = Date.now();
    let lastStopAt = 0;
    let container = null;
    while (Date.now() < deadline) {
      if (!onGeminiPage()) {
        fail(id, 'page-changed');
        return;
      }
      if (findRateLimit()) {
        fail(id, 'rate-limited');
        return;
      }
      const list = Array.prototype.filter.call(document.querySelectorAll(respSel), function (el) {
        return isVisible(el);
      });
      container = list.length ? list[list.length - 1] : null;
      const text = container ? answerText(container) : '';
      const stopping = stopVisible();
      if (stopping) lastStopAt = Date.now();
      if (text && text !== lastText) {
        lastText = text;
        stableSince = Date.now();
      }
      // 文本要稳定满一个窗口，且停止按钮也得消失满一个窗口，才算写完：
      // 只靠「文本 1 秒没变」会在首句和下一节之间的停顿里误判。
      if (
        !stopping &&
        lastText &&
        Date.now() - stableSince >= settleMs &&
        Date.now() - lastStopAt >= settleMs
      ) {
        progress(id, '取回答');
        post({
          type: 'answer',
          id: id,
          text: lastText,
          links: container ? answerLinks(container) : [],
        });
        reset(id);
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
