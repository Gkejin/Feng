/**
 * 在 Gemini 网页里跑的几段脚本（executeJavaScript 原样送进页面）：只读页面、点按钮，不碰 cookie 和令牌。
 * 选择器照成熟开源项目的做法写成多组候选（Yanzi、AIChatMerge，2026-12-01 查），页面改版时先改这里。
 * 每段都是一个立即执行的函数表达式，返回可 JSON 化的值。
 */

/** 输入框、发送、停止生成的候选选择器。 */
const INPUT =
  'rich-textarea .ql-editor, rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea';
const SEND =
  'button[aria-label*="Send" i], button[aria-label*="发送"], button.send-button, [data-test-id="send-button"]';
const STOP =
  'button[aria-label*="Stop" i], button[aria-label*="停止"], [data-test-id="stop-button"], button.stop-generating-button';
const RESPONSE = 'model-response, [data-test-id="model-response"], .model-response';
/** 深度研究的报告单独开在一块面板里；找不到就退回最后一条回答。 */
const REPORT =
  'deep-research-immersive-panel, immersive-panel, [data-test-id*="immersive"], .immersive-panel';

function script(body: string): string {
  return `(() => {
  const INPUT = ${JSON.stringify(INPUT)};
  const SEND = ${JSON.stringify(SEND)};
  const STOP = ${JSON.stringify(STOP)};
  const RESPONSE = ${JSON.stringify(RESPONSE)};
  const REPORT = ${JSON.stringify(REPORT)};
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const buttonByText = (pattern) =>
    Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], [role="menuitemcheckbox"]'))
      .filter(visible)
      .find((el) => pattern.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
  const input = () => Array.from(document.querySelectorAll(INPUT)).find(visible) || null;
${body}
})()`;
}

/** 页面现状：要不要登录、有没有输入框、在不在写、最后一条回答（或深度研究报告）的文字和链接。 */
export const PROBE = script(`
  const login =
    location.hostname.startsWith('accounts.') ||
    !!document.querySelector('a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/signin"]');
  const responses = Array.from(document.querySelectorAll(RESPONSE));
  const last = responses[responses.length - 1] || null;
  const reports = Array.from(document.querySelectorAll(REPORT)).filter(visible);
  const report = reports.sort((a, b) => b.innerText.length - a.innerText.length)[0] || null;
  const root = report || last;
  const body = root ? root.querySelector('.markdown, message-content, .model-response-text') || root : null;
  const text = body ? body.innerText.trim() : '';
  const seen = new Set();
  const links = [];
  for (const a of body ? body.querySelectorAll('a[href^="http"]') : []) {
    if (seen.has(a.href)) continue;
    seen.add(a.href);
    links.push({ title: (a.innerText || a.title || '').trim().slice(0, 200), url: a.href });
  }
  const controls = last
    ? Array.from(last.querySelectorAll('button, [role="button"]')).some((el) =>
        /(复制|copy|赞|踩|good response|bad response|重试|redo|retry)/i.test(
          (el.getAttribute('aria-label') || el.innerText || '').trim(),
        ),
      )
    : false;
  const generating =
    Array.from(document.querySelectorAll(STOP)).some(visible) ||
    Array.from(document.querySelectorAll('mat-progress-bar')).some(visible);
  const startResearch = !!buttonByText(/^(Start research|开始研究)$/i);
  const alerts = Array.from(document.querySelectorAll('snack-bar-container, mat-snack-bar-container, [role="alert"]'))
    .filter(visible)
    .map((el) => el.innerText.trim())
    .filter((t) => t !== '' && t.length < 300);
  const tail = text.length < 300 ? text : '';
  const error =
    [...alerts, tail].find((t) =>
      /(something went wrong|出了点问题|出错了|reached your limit|limit reached|已达到.*上限|try again later|稍后再试)/i.test(t),
    ) || '';
  return { login, hasInput: !!input(), generating, count: responses.length, text, links, controls, startResearch, error };
`);

/** 点进输入框并清空原有内容；找不到返回 false。 */
export const FOCUS_INPUT = script(`
  const el = input();
  if (!el) return false;
  el.focus();
  if ('value' in el && el.tagName === 'TEXTAREA') {
    el.value = '';
  } else {
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
  }
  return true;
`);

/** 输入框里现在的文字，核对提示词填进去没有。 */
export const INPUT_TEXT = script(`
  const el = input();
  if (!el) return '';
  return (el.tagName === 'TEXTAREA' ? el.value : el.innerText) || '';
`);

/** 点发送；按钮还灰着或找不到返回 false，交给回车。 */
export const CLICK_SEND = script(`
  const button = Array.from(document.querySelectorAll(SEND)).filter(visible).find((el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true');
  if (!button) return false;
  button.click();
  return true;
`);

/** 深度研究的计划出来后，点「开始研究」。 */
export const CLICK_START_RESEARCH = script(`
  const button = buttonByText(/^(Start research|开始研究)$/i);
  if (!button) return false;
  button.click();
  return true;
`);

/**
 * 打开深度研究：开关就在输入框边上就直接点；收在「工具」菜单里就先点开菜单，下一次再点菜单项。
 * 返回 on（已开着）、clicked（刚点了）、menu（刚点开工具菜单）、missing（找不到）。
 */
export const TOGGLE_DEEP_RESEARCH = script(`
  const toggle = buttonByText(/^(Deep Research|深度研究)$/i);
  if (toggle) {
    const pressed =
      toggle.getAttribute('aria-pressed') === 'true' ||
      toggle.getAttribute('aria-checked') === 'true' ||
      /(selected|is-selected|active)/.test(toggle.className || '');
    if (pressed) return 'on';
    toggle.click();
    return 'clicked';
  }
  const tools = buttonByText(/^(Tools|工具)$/i);
  if (tools) {
    tools.click();
    return 'menu';
  }
  return 'missing';
`);

/** 深度研究开关现在是不是开着（点完核一遍）。 */
export const DEEP_RESEARCH_ON = script(`
  const chip = Array.from(document.querySelectorAll('button, [role="button"]'))
    .filter(visible)
    .find((el) => /(Deep Research|深度研究)/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
  if (!chip) return false;
  return (
    chip.getAttribute('aria-pressed') === 'true' ||
    chip.getAttribute('aria-checked') === 'true' ||
    /(selected|is-selected|active)/.test(chip.className || '') ||
    !!chip.closest('.input-area, .input-area-container, input-area-v2, .toolbox-drawer-item-deselect-button')
  );
`);
