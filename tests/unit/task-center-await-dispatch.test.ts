import { describe, expect, it } from 'vitest';
import { TASK_CENTER_AWAIT_DISPATCH } from '@feng/contracts';
import { AWAIT_DISPATCH } from '../../plugins/task-board/center.mjs';
import {
  AWAIT_DISPATCH_TEXT,
  mainSessionWording,
} from '../../plugins/task-board/client/ui/center-view';

/** 排队原因「等主助手或你派」：契约里定义一份，后端、界面都引用它，不再各写一句；界面显示时把旧叫法换成「主会话」。 */
describe('排队原因只有一个出处', () => {
  it('后端和界面的「等谁派」都是契约里那一句', () => {
    expect(TASK_CENTER_AWAIT_DISPATCH).toBe('等主助手或你派');
    expect(AWAIT_DISPATCH).toBe(TASK_CENTER_AWAIT_DISPATCH);
    expect(AWAIT_DISPATCH_TEXT).toBe(mainSessionWording(TASK_CENTER_AWAIT_DISPATCH));
    expect(AWAIT_DISPATCH_TEXT).toBe('等主会话或你派');
  });
});
