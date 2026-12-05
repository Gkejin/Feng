import { describe, expect, it } from 'vitest';
import { failureMessage, specificFailureMessage, toCommandFailure } from './command-failure';

describe('命令失败首层文案', () => {
  it('把英文错误码翻成中文，不把原始码塞进主句', () => {
    expect(failureMessage('PLUGIN_NOT_FOUND')).toBe('没能改插件开关：找不到这个插件，什么都没动。');
    expect(failureMessage('PLUGIN_NOT_FOUND')).not.toContain('PLUGIN_NOT_FOUND');
  });

  it('只有专门码才有专门文案，笼统码交给错误指引', () => {
    expect(specificFailureMessage('PLUGIN_NOT_FOUND')).toBe(
      '没能改插件开关：找不到这个插件，什么都没动。',
    );
    expect(specificFailureMessage('COMMAND_FAILED')).toBeUndefined();
    expect(failureMessage('COMMAND_FAILED')).toBe(
      '没能改插件开关：原因不明，插件状态没动。再试一次。',
    );
  });

  it('保留错误码与原始信息供错误指引分类', () => {
    const failure = toCommandFailure(
      { code: 'PLUGIN_NOT_FOUND', message: '插件不存在', cause: { code: 'ENOENT' } },
      'plugin:unload',
      'sample-panel',
    );
    expect(failure).toEqual({
      code: 'PLUGIN_NOT_FOUND',
      message: '插件不存在',
      cause: { code: 'ENOENT' },
      action: 'plugin:unload',
      pluginId: 'sample-panel',
    });
  });

  it('message 里的令牌被脱敏，原文不留在视图里', () => {
    // 假令牌和假密码在运行时拼出来，源码里不留像真凭据的整串，公开前的令牌扫描不会误报。
    const fakeKey = ['sk', 'abcdefghijklmnop'].join('-');
    const fakePassword = 'hunter2'.repeat(2);
    const raw = ['token', fakeKey].join('=') + ' ' + ['password', fakePassword].join('=');
    const failure = toCommandFailure(
      { code: 'COMMAND_FAILED', message: raw },
      'plugin:load',
      'sample-panel',
    );
    expect(failure.message).not.toContain(fakeKey);
    expect(failure.message).not.toContain(fakePassword);
    expect(failure.message).toContain('«redacted');
  });
});
