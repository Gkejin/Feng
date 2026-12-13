import { describe, expect, it } from 'vitest';
import { COPY_ONE_ONLY, copyState, exportedPath } from './ExportDialog';
import { UNDO_HINT } from './ImageNode';

describe('导出弹窗复制到剪贴板、撤销说明', () => {
  it('只导一张时能复制；多张灰着并说明；一张都没有只灰着', () => {
    expect(copyState(1)).toEqual({ enabled: true });
    expect(copyState(3)).toEqual({ enabled: false, title: COPY_ONE_ONLY });
    expect(copyState(0)).toEqual({ enabled: false });
    expect(COPY_ONE_ONLY).toBe('一次只能复制一张，多张请导出到文件夹');
  });

  it('外壳只回文件名：拼回完整路径，分隔符跟着文件夹走，已是完整路径的不动', () => {
    expect(exportedPath('D:\\导出', '海报.png')).toBe('D:\\导出\\海报.png');
    expect(exportedPath('D:\\导出\\', '海报.png')).toBe('D:\\导出\\海报.png');
    expect(exportedPath('/home/a/导出', '海报.png')).toBe('/home/a/导出/海报.png');
    expect(exportedPath('D:\\导出', 'E:\\别处\\海报.png')).toBe('E:\\别处\\海报.png');
  });

  it('撤销悬停说清只在这次有效、要回原图去哪儿', () => {
    expect(UNDO_HINT).toBe('撤销只在这次打开画布时有效；要回到原图，点裁剪里的「还原原图」');
  });
});
