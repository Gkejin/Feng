import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '@host';
import { resendTextOf } from './resend';

function item(
  id: string,
  role: string,
  text: string,
  detail: Record<string, unknown>,
): TimelineItem {
  return {
    id,
    sessionId: 's1',
    memberId:
      role === 'user' || typeof detail['memberId'] !== 'string' ? 'user' : detail['memberId'],
    role,
    text,
    at: 0,
    seq: 0,
    round: 0,
    updatedAt: 0,
    streaming: false,
    detail,
  };
}

const error = item('e1', 'member_error', '成员程序退出了，再发一次会重新拉起。', {
  memberId: 'codex',
});

describe('成员没回话那行的「重发这句」：找它没回的那句原话', () => {
  it('取出错前最近一条发给这个成员的话；原话点了名就照原样发', () => {
    const items = [
      item('u1', 'user', '@codex 先看看', { to: ['codex'] }),
      item('u2', 'user', '@codex 改登录页', { to: ['codex'] }),
      error,
      item('u3', 'user', '@codex 之后的话', { to: ['codex'] }),
    ];
    expect(resendTextOf(items, error)).toBe('@codex 改登录页');
  });

  it('原话没点名（发给了默认对象）：前面补上点名，免得默认对象换了发错人', () => {
    const items = [item('u1', 'user', '改登录页', { to: ['codex'] }), error];
    expect(resendTextOf(items, error)).toBe('@codex 改登录页');
  });

  it('原话没点名、当时发给了好几个：补上点名只发给它', () => {
    const items = [item('u1', 'user', '大家看看', { to: ['codex', 'claude'] }), error];
    expect(resendTextOf(items, error)).toBe('@codex 大家看看');
  });

  it('原话点了好几个成员：照原样会发给所有人，不给按钮', () => {
    const items = [item('u1', 'user', '@codex @claude 看看', { to: ['codex', 'claude'] }), error];
    expect(resendTextOf(items, error)).toBeNull();
  });

  it('暂停时存起来没发出去的那句也算发给它的', () => {
    const items = [item('u1', 'user', '改登录页', { to: [], paused: ['codex'] }), error];
    expect(resendTextOf(items, error)).toBe('@codex 改登录页');
  });

  it('找不到原话、出错行没带成员、不是成员出错行：都不给', () => {
    expect(resendTextOf([item('u1', 'user', '改', { to: ['claude'] }), error], error)).toBeNull();
    expect(resendTextOf([error], error)).toBeNull();
    const noMember = item('e2', 'member_error', '出错了', {});
    expect(
      resendTextOf([item('u1', 'user', '改', { to: ['codex'] }), noMember], noMember),
    ).toBeNull();
    const config = item('c1', 'config', '换了模型', { memberId: 'codex' });
    expect(resendTextOf([item('u1', 'user', '改', { to: ['codex'] }), config], config)).toBeNull();
  });
});
