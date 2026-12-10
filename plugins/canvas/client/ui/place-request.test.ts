import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  finishPlace,
  PLACE_IN_CANVAS_EVENT,
  pendingPlace,
  placeTarget,
  requestPlace,
  subscribePlace,
} from './place-request';

describe('对话里图片路径放进画布', () => {
  it('路径菜单发的事件名和画布插件接的是同一个', () => {
    // 插件不能直引 apps/ui 的源码，读原文核对那一行。
    const menu = readFileSync(
      fileURLToPath(new URL('../../../../apps/ui/src/host/kit/path-link.tsx', import.meta.url)),
      'utf8',
    );
    expect(menu).toContain(`PLACE_IN_CANVAS_EVENT = '${PLACE_IN_CANVAS_EVENT}'`);
  });

  it('落到最近打开的那张；它不在了落清单第一张；清单空了要新建', () => {
    expect(placeTarget(['甲', '乙'], '乙')).toBe('乙');
    expect(placeTarget(['甲', '乙'], '丙')).toBe('甲');
    expect(placeTarget(['甲'], '')).toBe('甲');
    expect(placeTarget([], '乙')).toBe('');
  });

  it('只留最新一件；放完收掉，旧的那件放完不动新的', () => {
    let calls = 0;
    const off = subscribePlace(() => {
      calls += 1;
    });
    const first = requestPlace('D:/a.png');
    const second = requestPlace('D:/a.png');
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(pendingPlace()).toEqual(second);
    finishPlace(first);
    expect(pendingPlace()).toEqual(second);
    finishPlace(second);
    expect(pendingPlace()).toBeNull();
    expect(calls).toBe(3);
    off();
  });
});
