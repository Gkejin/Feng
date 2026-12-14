/*
 * 风 · Gemini 助手 ai-mode-content.js 单测：取回答判定 answerReady。
 * 跑法：npx vitest run plugins/gemini-bridge/extension/src/ai-mode-content.test.js
 * 脚本顶层定义纯函数 answerReady，用 vm 装进最小假环境跑一遍拿到它；
 * location 指到非 AI 模式页，让脚本 IIFE 早退，不碰 chrome、不起浏览器。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const CODE = readFileSync(new URL('./ai-mode-content.js', import.meta.url), 'utf8');

function loadContext() {
  const context = {
    window: { addEventListener: () => undefined },
    location: { href: 'https://www.example.com/' },
    URL,
    Date,
  };
  runInNewContext(CODE, context);
  return context;
}

function loadAnswerReady() {
  const context = {
    window: { addEventListener: () => undefined },
    location: { href: 'https://www.example.com/' },
    URL,
    Date,
  };
  runInNewContext(CODE, context);
  if (typeof context.answerReady !== 'function') {
    throw new Error('ai-mode-content.js 没在顶层导出 answerReady');
  }
  return context.answerReady;
}

describe('Gemini 助手 ai-mode-content.js · answerReady', () => {
  const answerReady = loadAnswerReady();

  it('标了完成：文字静满 SETTLE_MS 就收', () => {
    expect(answerReady({ textLength: 50, stopping: false, stableMs: 999, complete: true })).toBe(
      false,
    );
    expect(answerReady({ textLength: 50, stopping: false, stableMs: 1000, complete: true })).toBe(
      true,
    );
  });

  it('没标完成：静满 1 倍 SETTLE_MS 不收，静满 3 倍 SETTLE_MS 才收', () => {
    expect(answerReady({ textLength: 50, stopping: false, stableMs: 1000, complete: false })).toBe(
      false,
    );
    expect(answerReady({ textLength: 50, stopping: false, stableMs: 2999, complete: false })).toBe(
      false,
    );
    expect(answerReady({ textLength: 50, stopping: false, stableMs: 3000, complete: false })).toBe(
      true,
    );
  });

  it('停止按钮还在：再静再标完成也不收', () => {
    expect(answerReady({ textLength: 50, stopping: true, stableMs: 3000, complete: true })).toBe(
      false,
    );
    expect(answerReady({ textLength: 50, stopping: true, stableMs: 3000, complete: false })).toBe(
      false,
    );
  });

  it('不够长：再静也不收', () => {
    expect(answerReady({ textLength: 5, stopping: false, stableMs: 3000, complete: true })).toBe(
      false,
    );
    expect(answerReady({ textLength: 9, stopping: false, stableMs: 9999, complete: false })).toBe(
      false,
    );
  });
});

describe('Gemini 助手 ai-mode-content.js · pageProblemReason', () => {
  const { pageProblemReason } = loadContext();

  it('服务器负载上限：哪怕带着「请稍后再试」也先认成服务器负载，不当限流', () => {
    expect(pageProblemReason('我们的服务器已达负载上限。请稍后再试。', false)).toMatch(
      /^server-busy：.*负载上限/,
    );
    expect(pageProblemReason('Our servers are at capacity right now.', false)).toMatch(
      /^server-busy：/,
    );
  });

  it('限流、网络中断、出错了各有各的原因；平常的话不算报错', () => {
    expect(pageProblemReason('请求过于频繁，请稍后再试', false)).toBe('rate-limited');
    expect(pageProblemReason('网络连接已中断', false)).toMatch(/^network-error：/);
    expect(pageProblemReason('Something went wrong', false)).toMatch(/^page-error：/);
    expect(pageProblemReason('出了点问题', false)).toMatch(/^page-error：/);
    expect(pageProblemReason('这是一段普通的回答。', false)).toBe('');
  });

  it('回答里不认泛泛的「请稍后再试」，只认明确的报错', () => {
    expect(pageProblemReason('高峰期请稍后再试即可', true)).toBe('');
    expect(pageProblemReason('出了点问题', true)).toMatch(/^page-error：/);
  });
});
