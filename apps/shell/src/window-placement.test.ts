import { describe, expect, it } from 'vitest';
import {
  isFullScreenToggle,
  parsePlacement,
  placementOnScreen,
  readPlacement,
  writePlacement,
  type Rect,
} from './window-placement';

const MAIN: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const RIGHT: Rect = { x: 1920, y: 0, width: 1280, height: 984 };

describe('主窗口位置', () => {
  it('只认数字齐全、宽高为正的记录，缺了就当没记过', () => {
    expect(
      parsePlacement({
        x: 10.4,
        y: 20,
        width: 1300,
        height: 820,
        maximized: true,
      }),
    ).toEqual({
      x: 10,
      y: 20,
      width: 1300,
      height: 820,
      maximized: true,
    });
    expect(parsePlacement({ x: 0, y: 0, width: 1300 })).toBeNull();
    expect(parsePlacement({ x: 0, y: 0, width: 0, height: 800 })).toBeNull();
    expect(parsePlacement({ x: '0', y: 0, width: 1300, height: 800 })).toBeNull();
    expect(parsePlacement([1, 2, 3, 4])).toBeNull();
  });

  it('落在副屏上就摆回副屏；副屏拔了回到首启', () => {
    const saved = {
      x: 2000,
      y: 40,
      width: 1100,
      height: 800,
      maximized: false,
    };
    expect(placementOnScreen(saved, [MAIN, RIGHT])).toEqual(saved);
    expect(placementOnScreen(saved, [MAIN])).toBeNull();
  });

  it('分辨率改小后收小并整个挪进可用区域', () => {
    const saved = {
      x: -500,
      y: -30,
      width: 2400,
      height: 1400,
      maximized: true,
    };
    expect(placementOnScreen(saved, [MAIN])).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1040,
      maximized: true,
    });
  });

  it('只露出一条缝不算看得见', () => {
    const saved = {
      x: 1850,
      y: 100,
      width: 1200,
      height: 800,
      maximized: false,
    };
    expect(placementOnScreen(saved, [MAIN])).toBeNull();
  });

  it('文件没有、写坏了都当第一次打开；写的时候先写临时文件再换名', () => {
    expect(
      readPlacement('窗口位置.json', [MAIN], () => {
        throw new Error('ENOENT');
      }),
    ).toBeNull();
    expect(readPlacement('窗口位置.json', [MAIN], () => '{ 写坏了')).toBeNull();
    const placement = {
      x: 100,
      y: 80,
      width: 1400,
      height: 880,
      maximized: false,
    };
    const written = new Map<string, string>();
    const renamed: string[] = [];
    writePlacement('D:/数据/设置/窗口位置.json', placement, {
      write: (path, text) => written.set(path, text),
      rename: (from, to) => renamed.push(`${from} -> ${to}`),
    });
    const [temp] = [...written.keys()];
    expect(temp).toMatch(/窗口位置\.json\.\d+\.tmp$/u);
    expect(renamed).toEqual([`${temp} -> D:/数据/设置/窗口位置.json`]);
    expect(readPlacement('x', [MAIN], () => written.get(temp!)!)).toEqual(placement);
  });
});

describe('F11 进出全屏', () => {
  it('只认按下那一下、不带修饰键的 F11', () => {
    expect(isFullScreenToggle({ type: 'keyDown', key: 'F11' })).toBe(true);
    expect(isFullScreenToggle({ type: 'keyUp', key: 'F11' })).toBe(false);
    expect(isFullScreenToggle({ type: 'keyDown', key: 'F11', control: true })).toBe(false);
    expect(isFullScreenToggle({ type: 'keyDown', key: 'F11', shift: true })).toBe(false);
    expect(isFullScreenToggle({ type: 'keyDown', key: 'F10' })).toBe(false);
  });
});
