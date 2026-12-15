// 覆盖：托盘「新对话」交给界面开
import { describe, expect, it, vi } from 'vitest';
import { NEW_CHAT_COMMAND, runTrayCommand } from './useTrayCommand';

function fakeSchedule() {
  const queue: (() => void)[] = [];
  const schedule = vi.fn((callback: () => void) => {
    queue.push(callback);
    return () => {
      const index = queue.indexOf(callback);
      if (index >= 0) queue.splice(index, 1);
    };
  });
  const tick = (): void => {
    queue.shift()?.();
  };
  return { schedule, tick, queue };
}

describe('托盘新对话', () => {
  it('命令已登记：直接开新对话，不再重试', () => {
    const run = vi.fn(() => true);
    const { schedule } = fakeSchedule();
    runTrayCommand(run, schedule);
    expect(run).toHaveBeenCalledWith(NEW_CHAT_COMMAND);
    expect(schedule).not.toHaveBeenCalled();
  });

  it('群聊插件还在加载：隔一会儿再试，登记上就开', () => {
    let ready = false;
    const run = vi.fn(() => ready);
    const { schedule, tick } = fakeSchedule();
    runTrayCommand(run, schedule);
    tick();
    expect(run).toHaveBeenCalledTimes(2);
    ready = true;
    tick();
    expect(run).toHaveBeenCalledTimes(3);
    tick();
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('试满次数就算了；界面卸载时停掉还在等的重试', () => {
    const run = vi.fn(() => false);
    const { schedule, tick, queue } = fakeSchedule();
    runTrayCommand(run, schedule, 3);
    tick();
    tick();
    tick();
    expect(run).toHaveBeenCalledTimes(3);
    const second = vi.fn(() => false);
    const cancel = runTrayCommand(second, schedule, 5);
    cancel();
    expect(queue).toHaveLength(0);
  });
});
