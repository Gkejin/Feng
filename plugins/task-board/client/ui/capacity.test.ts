/**
 * 右栏成员名额的文字：拆派活给的上限、在跑几件、空着的原因，拼组头、组尾和没开动那句话。
 * 这些字符串就是用户看到的话，改一个字都要在这里有对应的一例。
 */
import { describe, expect, it } from 'vitest';
import { blockedText, idleReason, laneRoom, laneRoomSpoken, parseCapacity } from './capacity';

describe('拆派活给的名额', () => {
  it('不是数组时整份为空', () => {
    expect(parseCapacity('不是数组')).toEqual([]);
    expect(parseCapacity(null)).toEqual([]);
    expect(parseCapacity(undefined)).toEqual([]);
  });

  it('没有 id 的项丢掉', () => {
    expect(
      parseCapacity([
        { id: 'm1', limit: 3, running: 1, reason: '' },
        { limit: 3, running: 1 }, // 没 id
        { id: '', limit: 3 }, // 空 id
        { id: 5, limit: 3 }, // 非字符串 id
        null,
        '一段话',
      ]),
    ).toEqual([{ id: 'm1', limit: 3, running: 1, reason: '' }]);
  });

  it('非数字上限和在做按 0 算，原因照原样', () => {
    expect(
      parseCapacity([
        { id: 'm1', limit: '3', running: 2, reason: 'quota' },
        { id: 'm2', limit: 3, running: '2', reason: '' },
        { id: 'm3', limit: 1.5, running: 0.5, reason: 7 },
      ]),
    ).toEqual([
      { id: 'm1', limit: 0, running: 2, reason: 'quota' },
      { id: 'm2', limit: 3, running: 0, reason: '' },
      { id: 'm3', limit: 1.5, running: 0.5, reason: '' },
    ]);
  });
});

describe('空着的成员为什么空', () => {
  const cap = (reason: string) => ({ id: 'm1', limit: 3, running: 0, reason });

  it('没有名额或没原因为空串', () => {
    expect(idleReason(undefined)).toBe('');
    expect(idleReason(cap(''))).toBe('');
    expect(idleReason(cap('说不上来的原因'))).toBe('');
  });

  it('认得的原因按表说，offDuty 不在这张表里', () => {
    expect(idleReason(cap('quota'))).toBe('额度用完');
    expect(idleReason(cap('rest'))).toBe('在休息');
    expect(idleReason(cap('memory'))).toBe('内存不够');
    expect(idleReason(cap('offDuty'))).toBe('');
  });
});

describe('组头组尾那一截', () => {
  const cap = (overrides: Partial<{ limit: number; reason: string }> = {}) => ({
    id: 'm1',
    limit: 3,
    running: 0,
    reason: '',
    ...overrides,
  });

  it('没有名额或上限 0 不接', () => {
    expect(laneRoom(undefined, 1)).toBe('');
    expect(laneRoom(cap({ limit: 0 }), 1)).toBe('');
    expect(laneRoom(cap({ limit: -1 }), 1)).toBe('');
  });

  it('在做大于等于上限写已满', () => {
    expect(laneRoom(cap({ limit: 2 }), 2)).toBe('已满');
    expect(laneRoom(cap({ limit: 2 }), 5)).toBe('已满');
  });

  it('额度用完、内存不够、在休息写原因', () => {
    expect(laneRoom(cap({ reason: 'quota' }), 1)).toBe('额度用完');
    expect(laneRoom(cap({ reason: 'memory' }), 1)).toBe('内存不够');
    expect(laneRoom(cap({ reason: 'rest' }), 1)).toBe('在休息');
  });

  it('关掉的成员手上还有件写没开，不写空的几件', () => {
    // 名额原因是 offDuty：写「空 M」会让人以为还能派给它；读屏念的也照字面念「没开」。
    expect(laneRoom(cap({ reason: 'offDuty' }), 1)).toBe('没开');
    expect(laneRoomSpoken(cap({ reason: 'offDuty' }), 1)).toBe('没开');
  });

  it('没原因写空的几件', () => {
    expect(laneRoom(cap({ limit: 3, reason: '' }), 1)).toBe('空 2');
    expect(laneRoom(cap({ limit: 3, reason: '' }), 0)).toBe('空 3');
  });
});

describe('组头读屏念的那截', () => {
  const cap = (overrides: Partial<{ limit: number; reason: string }> = {}) => ({
    id: 'm1',
    limit: 3,
    running: 0,
    reason: '',
    ...overrides,
  });

  it('知道上限没占满念还能接几件', () => {
    expect(laneRoomSpoken(cap({ limit: 3 }), 1)).toBe('还能接 2 件');
    expect(laneRoomSpoken(cap({ limit: 3 }), 0)).toBe('还能接 3 件');
  });

  it('占满念已满', () => {
    expect(laneRoomSpoken(cap({ limit: 2 }), 2)).toBe('已满');
    expect(laneRoomSpoken(cap({ limit: 2 }), 5)).toBe('已满');
  });

  it('额度用完念额度用完，别的照组头', () => {
    expect(laneRoomSpoken(cap({ reason: 'quota' }), 1)).toBe('额度用完');
    expect(laneRoomSpoken(cap({ reason: 'rest' }), 1)).toBe('在休息');
  });

  it('不知道上限回空串', () => {
    expect(laneRoomSpoken(undefined, 1)).toBe('');
    expect(laneRoomSpoken(cap({ limit: 0 }), 1)).toBe('');
  });
});

describe('没开动那句话', () => {
  const nameOf = (id: string) => (id === 'feng' ? '风' : id);

  it('西文名后空一格，中文名不空', () => {
    expect(
      blockedText([{ id: 'Antigravity', limit: 2, running: 2, reason: 'quota' }], (id) => id),
    ).toBe('Antigravity 额度用完');
    expect(blockedText([{ id: 'feng', limit: 2, running: 2, reason: 'rest' }], nameOf)).toBe(
      '风在休息',
    );
  });

  it('内存是整台电脑的事，合成一句放最前', () => {
    expect(blockedText([{ id: 'feng', limit: 2, running: 2, reason: 'memory' }], nameOf)).toBe(
      '电脑内存不够，暂缓开新任务',
    );
  });

  it('offDuty 和没原因的不列', () => {
    expect(
      blockedText(
        [
          { id: 'm1', limit: 1, running: 1, reason: 'offDuty' },
          { id: 'm2', limit: 1, running: 1, reason: '' },
          { id: 'm3', limit: 1, running: 1, reason: 'rest' },
        ],
        (id) => id,
      ),
    ).toBe('m3 在休息');
  });

  it('几条按顿号连', () => {
    expect(
      blockedText(
        [
          { id: 'm1', limit: 1, running: 1, reason: 'quota' },
          { id: 'm2', limit: 1, running: 1, reason: 'rest' },
        ],
        (id) => id,
      ),
    ).toBe('m1 额度用完、m2 在休息');
  });

  it('内存那句在前，成员的按顿号跟在后面用分号隔开', () => {
    expect(
      blockedText(
        [
          { id: 'm1', limit: 1, running: 1, reason: 'quota' },
          { id: '风', limit: 1, running: 1, reason: 'memory' },
        ],
        (id) => id,
      ),
    ).toBe('电脑内存不够，暂缓开新任务；m1 额度用完');
  });

  it('没有要说的回空串', () => {
    expect(blockedText([], (id) => id)).toBe('');
    expect(blockedText([{ id: 'm1', limit: 1, running: 1, reason: '' }], (id) => id)).toBe('');
  });
});
