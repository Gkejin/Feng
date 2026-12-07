import { describe, expect, it } from 'vitest';
import { failureReason, sendFailureText } from './send-failure';

const remote = (message: string) =>
  new Error(`Error invoking remote method 'feng:groups-command': ${message}`);

describe('发话失败说人话', () => {
  it('后台没连上：不贴错误码和英文', () => {
    const text = sendFailureText(
      'send',
      remote('AppError: [BASE_DISCONNECTED] 基座连接已关闭，插件命令没发出去。'),
    );
    expect(text).toBe(
      '没能发出这条消息：风的后台没连上，稍等一下。消息还在输入框里，再点「发送」试试',
    );
    expect(sendFailureText('send', new Error('connect ECONNREFUSED 127.0.0.1:4100'))).toBe(text);
  });

  it('等太久：说可能已经发出去了，先看再重发', () => {
    expect(
      sendFailureText(
        'send',
        remote('AppError: [COMMAND_TIMEOUT] 插件命令超时：plugin:event groups'),
      ),
    ).toBe(
      '没能发出这条消息：等太久没有回话，说不定已经发出去了。消息还在输入框里，先看看对话里有没有这句，没有再点「发送」',
    );
  });

  it('服务端给的中文原因去掉错误码原样说', () => {
    expect(sendFailureText('send', remote('AppError: [GROUP_NOT_FOUND] 这个群已经不在了。'))).toBe(
      '没能发出这条消息：这个群已经不在了。消息还在输入框里，再点「发送」试试',
    );
  });

  it('认不出的保留原文，不替用户猜', () => {
    expect(
      sendFailureText(
        'send',
        remote("AppError: [COMMAND_FAILED] Cannot read properties of undefined (reading 'id')"),
      ),
    ).toBe(
      "没发出去，原因是：Cannot read properties of undefined (reading 'id')。消息还在输入框里，再点「发送」试试",
    );
    expect(sendFailureText('send', '')).toBe(
      '没发出去，原因没说清。消息还在输入框里，再点「发送」试试',
    );
  });

  it('排进队没成走同一套说法', () => {
    expect(sendFailureText('enqueue', remote('AppError: [BASE_NOT_READY] 基座连接还没就绪'))).toBe(
      '没能把这条排进队：风的后台没连上，稍等一下。消息还在输入框里，再发一次试试',
    );
    expect(sendFailureText('enqueue', new Error('界面插件 groups 已经卸下'))).toBe(
      '没能把这条排进队：群聊功能刚被关掉或正在重新载入，稍等一下。消息还在输入框里，再发一次试试',
    );
  });

  it('原因一句话给别的群聊操作复用', () => {
    expect(failureReason(remote('Error: [PLUGIN_NOT_FOUND] 插件不存在'))).toEqual({
      kind: 'said',
      text: '插件不存在',
    });
  });

  it('认不出的英文系统报错先换成人话再说', () => {
    expect(
      failureReason(
        remote("AppError: [COMMAND_FAILED] ENOENT: no such file or directory, open 'x'"),
      ),
    ).toEqual({ kind: 'said', text: '找不到这个文件或文件夹' });
  });
});
