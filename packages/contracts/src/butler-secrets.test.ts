import { describe, expect, it } from 'vitest';
import {
  BUTLER_COMMAND_EVENT,
  BUTLER_SECRET_CLEAR_CHANNEL,
  BUTLER_SECRET_PUSH_PATH,
  BUTLER_SECRET_SERVICE,
  BUTLER_SECRET_SET_CHANNEL,
  BUTLER_SECRET_STATUS_CHANNEL,
  BUTLER_SECRET_TTL_MS,
  BUTLER_STATE_EVENT,
  HOST_BUTLER_ASK_CHANNEL,
  maskSecret,
  parseButlerSecretAskRequest,
  parseButlerSecretPushRequest,
  parseButlerSecretRefRequest,
  parseButlerSecretSetRequest,
  parsePluginCommand,
} from './index';

const TEST_PLAINTEXT = 'unit-test-plain-1234';

describe('GJ6b 主助手一次性明文契约', () => {
  it('新通道、路径、服务名固定', () => {
    expect(BUTLER_SECRET_SET_CHANNEL).toBe('butler:secret-set');
    expect(BUTLER_SECRET_STATUS_CHANNEL).toBe('butler:secret-status');
    expect(BUTLER_SECRET_CLEAR_CHANNEL).toBe('butler:secret-clear');
    expect(HOST_BUTLER_ASK_CHANNEL).toBe('host:butler-ask');
    expect(BUTLER_SECRET_PUSH_PATH).toBe('/butler/secret');
    expect(BUTLER_SECRET_SERVICE).toBe('butler:secret');
    expect(BUTLER_SECRET_TTL_MS).toBe(30_000);
    expect(BUTLER_COMMAND_EVENT).toBe('butler/command');
    expect(BUTLER_STATE_EVENT).toBe('butler/state');
  });

  it('掩码只露末尾 4 位', () => {
    expect(maskSecret(TEST_PLAINTEXT)).toBe(`••••${TEST_PLAINTEXT.slice(-4)}`);
  });

  it('解析编号与设置请求', () => {
    expect(parseButlerSecretRefRequest({ secretRef: 1 })).toEqual({ secretRef: 1 });
    expect(parseButlerSecretRefRequest({ secretRef: 0 })).toBeNull();
    expect(parseButlerSecretRefRequest({ secretRef: '1' })).toBeNull();
    expect(
      parseButlerSecretSetRequest({
        secretRef: 1,
        plaintext: TEST_PLAINTEXT,
        providerType: 'openai-compatible',
      }),
    ).toEqual({ secretRef: 1, plaintext: TEST_PLAINTEXT, providerType: 'openai-compatible' });
    expect(
      parseButlerSecretSetRequest({ secretRef: 1, plaintext: '', providerType: 'anthropic' }),
    ).toBeNull();
  });

  it('解析一次性明文推送请求，拒绝空随机数和非法过期时间', () => {
    const valid = {
      secretRef: 7,
      plaintext: TEST_PLAINTEXT,
      providerType: 'anthropic',
      nonce: 'nonce-1',
      expiresAt: 1000,
    };
    expect(parseButlerSecretPushRequest(valid)).toEqual(valid);
    expect(parseButlerSecretPushRequest({ ...valid, nonce: '' })).toBeNull();
    expect(parseButlerSecretPushRequest({ ...valid, expiresAt: Number.NaN })).toBeNull();
  });

  it('解析问话请求，拒绝不带服务商编号或类别的payload', () => {
    const valid = {
      question: '你好',
      secretRef: 7,
      providerType: 'openai-compatible',
      provider: 'fake',
      secretNonce: 'nonce-1',
    };
    expect(parseButlerSecretAskRequest(valid)).toEqual({
      question: '你好',
      secretRef: 7,
      providerType: 'openai-compatible',
      provider: 'fake',
      secretNonce: 'nonce-1',
    });
    expect(parseButlerSecretAskRequest({ ...valid, secretRef: 0 })).toBeNull();
    expect(parseButlerSecretAskRequest({ question: '你好', secretRef: 1 })).toBeNull();
  });

  it('插件命令白名单接受 butler/command', () => {
    expect(
      parsePluginCommand({
        type: 'plugin:event',
        pluginId: 'butler',
        requestId: 'r1',
        event: BUTLER_COMMAND_EVENT,
        payload: { op: 'ask', question: '你好' },
      }),
    ).toMatchObject({ event: BUTLER_COMMAND_EVENT });
  });
});
