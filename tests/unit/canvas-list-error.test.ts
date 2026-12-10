// 画布清单读不出来时的人话（t2008）：目录不存在当还没有画布；别的错换人话，原文只进详情。
import { describe, expect, it } from 'vitest';
import { listErrorOf, reasonOf } from '../../plugins/canvas/client/ui/list-error';

const NOT_FOUND =
  "画布目录读不出来：ENOENT: no such file or directory, scandir 'C:\\Users\\某人\\AppData\\Local\\Temp\\e2e-data\\canvas\\画布'";

describe('画布清单出错', () => {
  it('目录不存在：不算出错，按还没有画布显示空状态', () => {
    expect(listErrorOf(NOT_FOUND)).toBeNull();
  });

  it('没权限：左栏写人话，英文原文和路径只在详情里', () => {
    const raw = "画布目录读不出来：EACCES: permission denied, scandir 'C:\\Users\\某人\\canvas'";
    const shown = listErrorOf(raw);
    expect(shown?.text).toBe('没能读到画布清单：没有权限读这个文件夹。重启风再试');
    expect(shown?.text).not.toMatch(/[A-Za-z]{4,}|\\/u);
    expect(shown?.detail).toBe(raw);
  });

  it('认不出的英文报错不贴原文；纯中文、不带路径的照写', () => {
    expect(reasonOf('Error: something odd happened')).toBe('出了没认出来的错');
    expect(reasonOf('画布文件能力不可用')).toBe('画布文件能力不可用');
    expect(reasonOf("画布目录读不出来：'C:\\x'")).toBe('出了没认出来的错');
  });

  it('占用、不是文件夹也各有说法', () => {
    expect(reasonOf('EBUSY: resource busy or locked')).toBe('文件夹被别的程序占着');
    expect(reasonOf('ENOTDIR: not a directory')).toBe('放画布的地方是个文件，不是文件夹');
  });
});
