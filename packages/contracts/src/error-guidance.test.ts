import { describe, expect, it } from 'vitest';
import { explainError, type ErrorGuidance } from './error-guidance';

const actionsOf = (result: ErrorGuidance) => result.actions.map((item) => item.kind);

describe('错误的人话指引', () => {
  it('识别离线和网络请求失败', () => {
    for (const input of ['ERR_INTERNET_DISCONNECTED', '网络已断开', 'fetch failed']) {
      expect(explainError(input).title).toBe('网络连接不上');
    }
  });

  it('区分连接超时与普通网络故障', () => {
    expect(explainError(new Error('connect ETIMEDOUT')).title).toBe('等待回应超时');
    expect(explainError(Object.assign(new Error('慢'), { code: 'ECONNRESET' })).title).toBe(
      '等待回应超时',
    );
    expect(explainError('getaddrinfo ENOTFOUND example.invalid').title).toBe('网络连接不上');
  });

  it('权限不足给出设置和重试入口', () => {
    const result = explainError({ code: 'EACCES', message: 'open C:\\private\\secret.txt' });
    expect(result.title).toBe('没有操作权限');
    expect(actionsOf(result)).toEqual(['settings', 'retry', 'dismiss']);
    expect(result.actions[0]?.label).toBe('检查权限设置');
  });

  it('路径不存在与命令不存在分别归类', () => {
    expect(explainError({ code: 'ENOENT', message: 'no such file or directory' }).title).toBe(
      '找不到文件或目录',
    );
    expect(explainError('spawn git ENOENT').title).toBe('找不到所需命令');
    expect(explainError("'feng-tool' 命令不存在").title).toBe('找不到所需命令');
  });

  it('识别依赖与代码合并的版本冲突', () => {
    for (const input of ['ERESOLVE: unable to resolve dependency tree', 'git merge conflict']) {
      expect(explainError(input).title).toBe('版本不兼容');
    }
  });

  it('容量超限不误报成磁盘空间不足', () => {
    expect(explainError('quota exceeded: storage limit reached').title).toBe('容量已达上限');
    expect(explainError('文件容量超限').title).toBe('容量已达上限');
  });

  it('磁盘空间不足单独归类', () => {
    for (const input of [{ code: 'ENOSPC' }, 'no space left on device', '磁盘空间不足']) {
      expect(explainError(input).title).toBe('磁盘空间不足');
    }
  });

  it('插件装载失败提供重新加载和关闭入口', () => {
    const result = explainError('Failed to load plugin: bad manifest');
    expect(result.title).toBe('插件加载失败');
    expect(result.actions.map((item) => item.label)).toEqual([
      '检查插件设置',
      '重新加载',
      '暂时关闭插件',
      '知道了',
    ]);
  });

  it('更新失败优先于它内层的网络错误', () => {
    const result = explainError(new Error('update failed: fetch failed'));
    expect(result.title).toBe('更新未完成');
    expect(result.actions[0]).toEqual({ label: '重试更新', kind: 'retry' });
  });

  it('识别风自己的命令错误码', () => {
    expect(explainError('PLUGIN_NOT_FOUND').title).toBe('插件加载失败');
    expect(explainError('BASE_DISCONNECTED').title).toBe('网络连接不上');
    expect(explainError('COMMAND_TIMEOUT').title).toBe('等待回应超时');
    expect(explainError('UNLOAD_BLOCKED').title).toBe('成员还在忙');
  });

  it('六类常见失败按原始信息分对', () => {
    const cases: readonly [unknown, string][] = [
      [{ code: 'EACCES', message: 'open secret' }, '没有操作权限'],
      [{ code: 'COMMAND_FAILED', message: 'connect ETIMEDOUT' }, '等待回应超时'],
      [{ code: 'COMMAND_FAILED', message: 'spawn git ENOENT' }, '找不到所需命令'],
      [{ code: 'COMMAND_FAILED', message: 'quota exhausted' }, '额度已用完'],
      [{ code: 'COMMAND_FAILED', message: '登录过期，请重新登录' }, '登录已过期'],
      [{ code: 'COMMAND_FAILED', message: 'something odd happened' }, '操作没有完成'],
    ];
    for (const [input, title] of cases) {
      expect(explainError(input).title).toBe(title);
    }
  });

  it('cause 里的分类线索也能读到', () => {
    expect(
      explainError({ code: 'COMMAND_FAILED', message: '失败', cause: { code: 'EACCES' } }).title,
    ).toBe('没有操作权限');
  });

  it('读取嵌套 cause 分类，循环对象不会卡住', () => {
    const outer = new Error('外层');
    Object.defineProperty(outer, 'cause', { value: { code: 'EPERM' } });
    expect(explainError(outer).title).toBe('没有操作权限');
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    expect(explainError(cyclic).title).toBe('操作没有完成');
  });

  it('空值、未知对象和抛错的 getter 都走安全中文兜底', () => {
    const broken = Object.defineProperty({}, 'message', {
      get: () => {
        throw new Error('坏字段');
      },
    });
    for (const input of [undefined, null, 42, {}, { detail: '内部详情' }, broken]) {
      expect(explainError(input)).toEqual({
        title: '操作没有完成',
        explanation: '遇到暂时无法识别的错误，请重试；如果仍然失败，可以问风怎么处理。',
        actions: [
          { label: '重试', kind: 'retry' },
          { label: '问风怎么处理', kind: 'butler' },
          { label: '知道了', kind: 'dismiss' },
        ],
      });
    }
  });

  it('展示文本不含原文令牌、密码、绝对路径或 URL', () => {
    const secrets = [
      'https://user:pass@example.com/token?key=abc',
      'C:\\Users\\Alice\\secret.txt',
      '/home/alice/.ssh/id_rsa',
      'token=sk-secret password=hunter2',
    ];
    for (const raw of [...secrets, 'update failed ' + secrets[0], '未知错误 ' + secrets[2]]) {
      const result = explainError(raw);
      expect(JSON.stringify(result)).not.toContain(raw);
      expect(JSON.stringify(result)).not.toMatch(
        /https?:\/\/|[A-Za-z]:\\|\/home\/|sk-secret|hunter2|Alice/,
      );
      expect(
        result.actions.every((item) =>
          ['retry', 'settings', 'switchModel', 'butler', 'dismiss'].includes(item.kind),
        ),
      ).toBe(true);
    }
  });
});
