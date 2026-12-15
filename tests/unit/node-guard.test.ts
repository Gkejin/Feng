import { describe, expect, it } from 'vitest';
import { assertNotMarvisNode, marvisNodeProblem } from '../../scripts/node-guard.mjs';

describe('出包、受影响检查不拿 Marvis 自带的 Node 跑', () => {
  it('执行文件落在 Marvis 目录下就报，系统装的 Node 不报', () => {
    expect(marvisNodeProblem('C:\\Program Files\\nodejs\\node.exe')).toBe('');
    expect(marvisNodeProblem('/usr/local/bin/node')).toBe('');
    expect(marvisNodeProblem('D:\\Apps\\Marvis\\runtime\\node.exe')).toContain('Marvis 自带');
    expect(marvisNodeProblem('C:/Users/某人/AppData/Local/marvis/node/node.exe')).not.toBe('');
    // 名字里带 marvis 但不是那一层目录的不算。
    expect(marvisNodeProblem('D:\\tools\\marvis-notes\\node.exe')).toBe('');
    expect(() => assertNotMarvisNode('D:\\Apps\\Marvis\\node.exe')).toThrow(/PATH/u);
    expect(() => assertNotMarvisNode('C:\\Program Files\\nodejs\\node.exe')).not.toThrow();
  });
});
