import { describe, expect, it } from 'vitest';
import { actionFailureReason, actionFailureText, runHealthAction } from './action-failure';

describe('体检卡动作没成：行里写一句原因和下一步', () => {
  it('外壳回执 ok:false 带原因时取原因；成了或没原因（挑文件夹时点了取消）不说', () => {
    expect(actionFailureReason({ ok: false, reason: '找不到这个文件夹。' })).toBe(
      '找不到这个文件夹',
    );
    expect(actionFailureReason({ ok: true })).toBe('');
    expect(actionFailureReason({ ok: false })).toBe('');
    expect(actionFailureReason(undefined)).toBe('');
  });

  it('三种动作各写各的按钮名和下一步', () => {
    expect(actionFailureText('logs', '拒绝访问')).toBe(
      '没能打开日志文件夹：拒绝访问。再点一次「打开日志文件夹」试试',
    );
    expect(actionFailureText('login', '只有 Windows 上能打开登录窗口')).toBe(
      '没能打开登录窗口：只有 Windows 上能打开登录窗口。再点一次「去登录」试试，或点「问风怎么处理」',
    );
    expect(actionFailureText('path', '这个文件夹也写不进去：只读')).toBe(
      '没能换数据目录：这个文件夹也写不进去：只读。再点一次「换个数据目录」，挑一个能写的文件夹',
    );
  });

  it('没有原因时不说话', () => {
    expect(actionFailureText('logs', '')).toBe('');
  });
});

describe('调外壳动作：入口不在、抛错、回执没成都算没成', () => {
  it('成了不说话，挑文件夹点了取消也不说', async () => {
    expect(await runHealthAction('path', () => Promise.resolve({ ok: true }))).toBe('');
    expect(await runHealthAction('path', () => Promise.resolve({ ok: false }))).toBe('');
  });

  it('抛错照错的原话写', async () => {
    expect(await runHealthAction('logs', () => Promise.reject(new Error('页面来源不被允许')))).toBe(
      '没能打开日志文件夹：页面来源不被允许。再点一次「打开日志文件夹」试试',
    );
  });

  it('外壳没给入口也说一句', async () => {
    expect(await runHealthAction('login', undefined)).toContain('这个版本的风没有这个入口');
  });
});
