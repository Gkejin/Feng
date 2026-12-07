import { describe, expect, it } from 'vitest';

const { evaluateAction } = await import('../../plugins/guard/rules.mjs');

function action(command: string, paths: string[] = []) {
  return { command, paths, workCopy: 'D:/work', allowedPaths: ['D:/work', 'D:/allowed'] };
}

describe('guard/rules 路径与命令判定', () => {
  it('带 .. 逃出工作副本或白名单的路径一律拦', () => {
    for (const path of [
      'D:/work/sub/../../secret.txt',
      'D:\\work\\sub\\..\\..\\secret.txt',
      'D:/allowed/../../etc/passwd',
      '../secret.txt',
    ]) {
      expect(evaluateAction(action('read', [path]))).toMatchObject({
        blocked: true,
        rule: '路径不在白名单工作副本内',
      });
    }
  });

  it('反斜杠续行的 git push 照样拦', () => {
    expect(evaluateAction(action('git \\\npush origin main'))).toMatchObject({
      blocked: true,
      category: 'push',
    });
  });

  it('普通换行和空格写法的 git push 照旧拦', () => {
    for (const command of ['git push origin main', 'git\npush origin main']) {
      expect(evaluateAction(action(command))).toMatchObject({ blocked: true, category: 'push' });
    }
  });

  it('git clean -fd 算删除', () => {
    expect(evaluateAction(action('git clean -fd'))).toMatchObject({
      blocked: true,
      category: 'delete',
      rule: '删除改走回收站',
    });
  });

  it('项目里的配置和 AppData 路径段照旧拦', () => {
    for (const path of ['C:/Users/x/.npmrc', 'D:/work/.npmrc', 'D:/work/.claude/settings.json']) {
      expect(evaluateAction(action('read', [path]))).toMatchObject({
        blocked: true,
        category: 'config',
      });
    }
  });

  it('工作副本里的绝对路径和相对路径放行', () => {
    expect(evaluateAction(action('read', ['D:/work/src/app.ts']))).toMatchObject({
      blocked: false,
    });
    expect(evaluateAction(action('read', ['src/app.ts']))).toMatchObject({ blocked: false });
  });

  it('npm 脚本名里的 del/rm 字样不误拦', () => {
    for (const command of ['npm run build:del', 'npm run rm-task']) {
      expect(evaluateAction(action(command))).toMatchObject({ blocked: false });
    }
  });

  it('文件名里的 appdata 字样不算配置', () => {
    expect(evaluateAction(action('cat D:/work/docs/appdata-notes.md'))).toMatchObject({
      blocked: false,
    });
  });
});
