import { describe, expect, it } from 'vitest';
import { SHOT_WIDTHS, THEMES, shotFileName, themeLabel } from '../../tests/e2e/helpers/appWindow';

describe('窗口 helper 的纯逻辑', () => {
  it('主题标签是中文，截图文件名与基线名共用同一套', () => {
    expect(themeLabel('light')).toBe('浅色');
    expect(themeLabel('dark')).toBe('深色');
  });

  it('文件名写清界面、主题与宽度', () => {
    expect(shotFileName('主窗口', 'light', 1280)).toBe('主窗口-浅色-1280.png');
    expect(shotFileName('主窗口', 'dark', 1024)).toBe('主窗口-深色-1024.png');
    expect(shotFileName('设置页', 'dark', 1280)).toBe('设置页-深色-1280.png');
  });

  it('主题与宽度档位只有一处定义，示意图与门禁按同一顺序遍历', () => {
    expect(THEMES).toEqual(['light', 'dark']);
    expect(SHOT_WIDTHS).toEqual([1280, 1024]);
  });
});
