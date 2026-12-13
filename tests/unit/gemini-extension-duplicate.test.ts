import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const SRC = new URL('../../plugins/gemini-bridge/extension/src/', import.meta.url);

interface Posted {
  readonly type: string;
  readonly id?: string;
  readonly reason?: string;
}
type AskListener = (
  msg: { type: string; id: string; prompt: string },
  sender: unknown,
  sendResponse: (value?: unknown) => void,
) => void;

function loadAskListener(script: string, href: string) {
  const code = readFileSync(new URL(script, SRC), 'utf8');
  const posted: Posted[] = [];
  let listener: AskListener | undefined;
  const noop = () => undefined;
  const context = {
    chrome: {
      runtime: {
        onMessage: {
          addListener: (fn: AskListener) => {
            listener = fn;
          },
        },
        sendMessage: (msg: Posted) => {
          posted.push(msg);
          return undefined;
        },
      },
    },
    window: {
      addEventListener: noop,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      getSelection: () => ({ removeAllRanges: noop, addRange: noop }),
    },
    document: {
      visibilityState: 'visible',
      body: { innerText: '', querySelectorAll: () => [] },
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    location: new URL(href),
    URL,
    // 让 handleAsk 停在等页面那一步，busy 一直保持；测试不靠真实定时器。
    setTimeout: () => 0,
  };
  runInNewContext(code, context);
  if (listener === undefined) throw new Error(script + ' 没注册 onMessage');
  return { listener, posted };
}

const CASES = [
  { name: 'Gemini 页面脚本', script: 'content.js', href: 'https://gemini.google.com/app' },
  {
    name: '谷歌搜索 AI 模式脚本',
    script: 'ai-mode-content.js',
    href: 'https://www.google.com/search?udm=50',
  },
];

describe('Gemini 扩展：同一次提问重发', () => {
  it.each(CASES)('$name 不把同一编号的重投报成 busy', ({ script, href }) => {
    const { listener, posted } = loadAskListener(script, href);
    const firstAck = vi.fn();
    const retryAck = vi.fn();
    const job = { type: 'ask', id: '7', prompt: '同一道题' };
    listener(job, undefined, firstAck);
    listener({ ...job }, undefined, retryAck);

    expect(posted.filter((m) => m.type === 'error' && m.reason === 'busy')).toEqual([]);
    expect(firstAck).toHaveBeenCalledWith({ ok: true });
    expect(retryAck).toHaveBeenCalledWith({ ok: true, duplicate: true });
  });

  it.each(CASES)('$name 别的编号并发进来仍报 busy', ({ script, href }) => {
    const { listener, posted } = loadAskListener(script, href);
    listener({ type: 'ask', id: '7', prompt: '第一道' }, undefined, vi.fn());
    listener({ type: 'ask', id: '8', prompt: '第二道' }, undefined, vi.fn());

    expect(posted).toContainEqual({ type: 'error', id: '8', reason: 'busy' });
  });
});
