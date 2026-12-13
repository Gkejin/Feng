import { describe, expect, it } from 'vitest';
import { checkSpawnHidden, spawnCallProblems } from '../../scripts/check-spawn-hidden.mjs';

// 风运行时不弹终端黑窗：起子进程没写 windowsHide 就得在提交前被拦下。
// 样例源码都带一行 child_process 的 import，检查器只查真引了它的文件。

const IMPORT = "import { spawn, spawnSync, execFile, exec } from 'node:child_process';\n";

function problems(code: string): string[] {
  return spawnCallProblems(IMPORT + code, '样例.mjs').map((problem) => problem.message);
}

describe('起子进程不弹窗检查', () => {
  it('spawn 没写 windowsHide 报错，写了放行', () => {
    expect(problems("spawn('git', ['status']);")).toHaveLength(1);
    expect(problems("spawn('git', ['status'], { windowsHide: true });")).toEqual([]);
  });

  it('多行写的选项照样认', () => {
    const code = [
      "const child = spawn('powershell.exe', ['-NoProfile'], {",
      "  stdio: ['pipe', 'pipe', 'pipe'],",
      '  windowsHide: true,',
      '});',
    ].join('\n');
    expect(problems(code)).toEqual([]);
  });

  it('两个参数的写法（命令 + 选项）也查', () => {
    expect(problems("spawnSync('taskkill', { encoding: 'utf8' });")).toHaveLength(1);
    expect(problems("spawnSync('taskkill', { encoding: 'utf8', windowsHide: true });")).toEqual([]);
  });

  it('exec / execFile 带回调时选项仍要 windowsHide', () => {
    expect(problems("exec('npm install', () => {});")).toHaveLength(1);
    expect(problems("exec('npm install', { windowsHide: true }, () => {});")).toEqual([]);
    expect(problems("execFile('taskkill', ['/F'], () => {});")).toHaveLength(1);
    expect(problems("execFile('taskkill', ['/F'], { windowsHide: true }, () => {});")).toEqual([]);
  });

  it('选项是同一份文件里定义的对象也要带 windowsHide', () => {
    const ok = [
      "const options = { cwd: '/', windowsHide: true };",
      "spawn('git', ['status'], options);",
    ].join('\n');
    expect(problems(ok)).toEqual([]);
    const bad = ["const options = { cwd: '/' };", "spawn('git', ['status'], options);"].join('\n');
    expect(problems(bad)).toEqual(['选项里没有写死的 windowsHide: true']);
  });

  it('选项从函数参数传进来、就地看不出 windowsHide 时拦住', () => {
    const code = [
      'export function run(file, args, options) {',
      '  return spawn(file, args, options);',
      '}',
    ].join('\n');
    expect(problems(code)).toHaveLength(1);
  });

  it('detached 起的后台进程不许继承控制台', () => {
    const inherit = [
      "spawn('node', ['server.js'], {",
      '  detached: true,',
      "  stdio: 'inherit',",
      '  windowsHide: true,',
      '});',
    ].join('\n');
    expect(problems(inherit)).toEqual([
      'detached 起的后台进程还继承控制台（stdio 里有 inherit），照样会弹窗',
    ]);
    const ignored = [
      "spawn('node', ['server.js'], {",
      '  detached: true,',
      "  stdio: 'ignore',",
      '  windowsHide: true,',
      '});',
    ].join('\n');
    expect(problems(ignored)).toEqual([]);
  });

  it('正则和数据库的 exec、没引 child_process 的文件都不算起进程', () => {
    expect(problems('const match = /(?:a|b)/.exec(text);')).toEqual([]);
    expect(problems("store.db.exec('PRAGMA busy_timeout = 5000;');")).toEqual([]);
    expect(spawnCallProblems("spawn('git', ['status']);", '样例.mjs')).toEqual([]);
  });

  it('方法定义不是调用，不当成漏 windowsHide', () => {
    const code = [
      'export const ctx = {',
      '  child: {',
      '    async spawn(command, args) {',
      '      return spawnInJob(command, args);',
      '    },',
      '  },',
      '};',
    ].join('\n');
    expect(problems(code)).toEqual([]);
  });

  it('本仓库的源码一处都不漏', () => {
    expect(checkSpawnHidden().map((problem) => problem.file + ':' + problem.line)).toEqual([]);
  });
});
