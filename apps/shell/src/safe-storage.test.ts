import type { DecryptStringAsyncReturnValue } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  createSafeStorageService,
  SafeStorageUnavailableError,
  type SafeStorageAsync,
} from './safe-storage';

const TEST_PLAINTEXT = 'unit-test-plain-1234';
const FAKE_PREFIX = 'fake:';

interface FakeOptions {
  readonly available?: boolean;
  readonly reEncrypt?: boolean;
  readonly throwOnDecrypt?: boolean;
}

function createFakeStorage(options: FakeOptions): {
  readonly storage: SafeStorageAsync;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const storage: SafeStorageAsync = {
    isAsyncEncryptionAvailable(): Promise<boolean> {
      calls.push('available');
      return Promise.resolve(options.available ?? true);
    },
    encryptStringAsync(plainText: string): Promise<Buffer> {
      calls.push('encrypt');
      return Promise.resolve(Buffer.from(`${FAKE_PREFIX}${plainText}`));
    },
    decryptStringAsync(encrypted: Buffer): Promise<DecryptStringAsyncReturnValue> {
      calls.push('decrypt');
      if (options.throwOnDecrypt === true) {
        return Promise.reject(new Error('fake decrypt failure'));
      }
      const text = encrypted.toString('utf8');
      if (!text.startsWith(FAKE_PREFIX)) {
        return Promise.reject(new Error('fake bad cipher'));
      }
      return Promise.resolve({
        result: text.slice(FAKE_PREFIX.length),
        shouldReEncrypt: options.reEncrypt ?? false,
      });
    },
  };
  return { storage, calls };
}

describe('safeStorage 异步封装', () => {
  it('先等 app ready，再查可用性并加密', async () => {
    const { storage, calls } = createFakeStorage({});
    const whenReady = vi.fn(() => {
      calls.push('ready');
      return Promise.resolve();
    });
    const service = createSafeStorageService({ safeStorage: storage, whenReady });
    const cipher = await service.encrypt(TEST_PLAINTEXT);

    expect(cipher.toString('utf8')).toBe(`${FAKE_PREFIX}${TEST_PLAINTEXT}`);
    expect(calls).toEqual(['ready', 'available', 'encrypt']);
  });

  it('不可用时明确失败，不调用加密接口', async () => {
    const { storage, calls } = createFakeStorage({ available: false });
    const service = createSafeStorageService({
      safeStorage: storage,
      whenReady: () => Promise.resolve(),
    });

    await expect(service.encrypt(TEST_PLAINTEXT)).rejects.toBeInstanceOf(
      SafeStorageUnavailableError,
    );
    await expect(service.encrypt(TEST_PLAINTEXT)).rejects.toMatchObject({
      code: 'SAFE_STORAGE_UNAVAILABLE',
    });
    expect(calls).toEqual(['available', 'available']);
  });

  it('解密要求重加密时用新密文覆盖旧密文', async () => {
    const { storage, calls } = createFakeStorage({ reEncrypt: true });
    const service = createSafeStorageService({
      safeStorage: storage,
      whenReady: () => Promise.resolve(),
    });
    const seen: string[] = [];
    const persist = vi.fn((cipher: Buffer): Promise<void> => {
      seen.push(cipher.toString('utf8'));
      return Promise.resolve();
    });
    const cipher = Buffer.from(`${FAKE_PREFIX}${TEST_PLAINTEXT}`);

    const result = await service.decrypt(cipher, persist);

    expect(result).toBe(TEST_PLAINTEXT);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([`${FAKE_PREFIX}${TEST_PLAINTEXT}`]);
    expect(calls).toEqual(['available', 'decrypt', 'encrypt']);
  });

  it('不需要重加密时不写回', async () => {
    const { storage, calls } = createFakeStorage({});
    const service = createSafeStorageService({
      safeStorage: storage,
      whenReady: () => Promise.resolve(),
    });
    const seen: string[] = [];
    const persist = vi.fn((cipher: Buffer): Promise<void> => {
      seen.push(cipher.toString('utf8'));
      return Promise.resolve();
    });

    const result = await service.decrypt(Buffer.from(`${FAKE_PREFIX}${TEST_PLAINTEXT}`), persist);

    expect(result).toBe(TEST_PLAINTEXT);
    expect(persist).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    expect(calls).toEqual(['available', 'decrypt']);
  });

  it('解密抛错时向上抛出，不吞成可用', async () => {
    const { storage } = createFakeStorage({ throwOnDecrypt: true });
    const service = createSafeStorageService({
      safeStorage: storage,
      whenReady: () => Promise.resolve(),
    });

    await expect(
      service.decrypt(Buffer.from(FAKE_PREFIX), () => Promise.resolve()),
    ).rejects.toThrow('fake decrypt failure');
  });
});
