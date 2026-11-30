import type { DecryptStringAsyncReturnValue } from 'electron';
import { describe, expect, it } from 'vitest';
import { BUTLER_PROVIDER_TYPES, type ButlerSecretSetRequest } from '@feng/contracts';
import {
  createButlerSecretManager,
  createButlerSecretStore,
  resolveButlerSecretsPath,
  type ButlerSecretFs,
} from './butler-secrets';
import {
  createSafeStorageService,
  SafeStorageUnavailableError,
  type SafeStorageAsync,
} from './safe-storage';

const TEST_PLAINTEXT = 'unit-test-plain-1234';
const FAKE_PREFIX = 'fake:';
const FIXED_NOW = 1700000000000;
const APP_DATA_DIR = 'app-data';

class MemoryFs implements ButlerSecretFs {
  readonly files = new Map<string, string>();
  failNextWrite = false;

  readFile(path: string): Promise<string> {
    const text = this.files.get(path);
    if (text === undefined) {
      const error = new Error('missing file') as NodeJS.ErrnoException;
      error.code = 'ENOENT';
      return Promise.reject(error);
    }
    return Promise.resolve(text);
  }

  writeFile(path: string, data: string): Promise<void> {
    if (this.failNextWrite) {
      this.failNextWrite = false;
      this.files.set(path, data.slice(0, 8));
      return Promise.reject(new Error('fake write failure'));
    }
    this.files.set(path, data);
    return Promise.resolve();
  }

  rename(from: string, to: string): Promise<void> {
    const text = this.files.get(from);
    if (text === undefined) {
      return Promise.reject(new Error('missing temp file'));
    }
    this.files.set(to, text);
    this.files.delete(from);
    return Promise.resolve();
  }

  mkdir(): Promise<void> {
    return Promise.resolve();
  }

  rm(path: string): Promise<void> {
    this.files.delete(path);
    return Promise.resolve();
  }
}

interface FakeOptions {
  readonly available?: boolean;
  readonly throwOnDecrypt?: boolean;
}

function createFakeStorage(options: FakeOptions): SafeStorageAsync {
  return {
    isAsyncEncryptionAvailable(): Promise<boolean> {
      return Promise.resolve(options.available ?? true);
    },
    encryptStringAsync(plainText: string): Promise<Buffer> {
      return Promise.resolve(Buffer.from(`${FAKE_PREFIX}${plainText}`));
    },
    decryptStringAsync(encrypted: Buffer): Promise<DecryptStringAsyncReturnValue> {
      if (options.throwOnDecrypt === true) {
        return Promise.reject(new Error('fake decrypt failure'));
      }
      const text = encrypted.toString('utf8');
      if (!text.startsWith(FAKE_PREFIX)) {
        return Promise.reject(new Error('fake bad cipher'));
      }
      return Promise.resolve({ result: text.slice(FAKE_PREFIX.length), shouldReEncrypt: false });
    },
  };
}

function makeHarness(options: FakeOptions = {}) {
  const fs = new MemoryFs();
  const store = createButlerSecretStore({ appDataDir: APP_DATA_DIR, io: fs });
  const safeStorage = createSafeStorageService({
    safeStorage: createFakeStorage(options),
    whenReady: () => Promise.resolve(),
  });
  const manager = createButlerSecretManager({ store, safeStorage, now: () => FIXED_NOW });
  return { fs, store, manager };
}

const SET_REQUEST: ButlerSecretSetRequest = {
  secretRef: 1,
  plaintext: TEST_PLAINTEXT,
  providerType: BUTLER_PROVIDER_TYPES[0],
};

describe('管家密钥文件与三态', () => {
  it('密文文件路径由应用数据目录算出来', () => {
    expect(resolveButlerSecretsPath(APP_DATA_DIR)).toBe(
      `${APP_DATA_DIR}/密钥/butler-secrets.json`.replaceAll('/', '\\'),
    );
  });

  it('设置后状态可用，掩码只露末尾四位，文件里没有明文', async () => {
    const { fs, store, manager } = makeHarness();

    const set = await manager.set(SET_REQUEST);

    expect(set).toEqual({
      ok: true,
      state: 'available',
      maskedTail: '••••1234',
      updatedAt: FIXED_NOW,
    });
    await expect(manager.status({ secretRef: 1 })).resolves.toEqual({
      state: 'available',
      maskedTail: '••••1234',
      updatedAt: FIXED_NOW,
    });
    const raw = fs.files.get(store.filePath);
    expect(raw).toBeTypeOf('string');
    expect(raw).not.toContain(TEST_PLAINTEXT);
    const saved = JSON.parse(raw ?? '') as {
      readonly secrets: Record<string, { readonly cipher: string; readonly providerType: string }>;
    };
    expect(saved.secrets['1']?.providerType).toBe('openai-compatible');
    expect(saved.secrets['1']?.cipher).not.toContain(TEST_PLAINTEXT);
  });

  it('密文被改坏时状态是已配置但解不开', async () => {
    const { fs, store, manager } = makeHarness();
    await manager.set(SET_REQUEST);
    const raw = fs.files.get(store.filePath);
    expect(raw).toBeTypeOf('string');
    const saved = JSON.parse(raw ?? '') as {
      secrets: Record<string, { cipher: string }>;
    };
    const record = saved.secrets['1'];
    if (record === undefined) {
      throw new Error('missing record');
    }
    record.cipher = Buffer.from('broken cipher').toString('base64');
    fs.files.set(store.filePath, JSON.stringify(saved));

    await expect(manager.status({ secretRef: 1 })).resolves.toMatchObject({
      state: 'undecryptable',
      maskedTail: '••••1234',
      updatedAt: FIXED_NOW,
    });
  });

  it('解密抛错时状态是已配置但解不开', async () => {
    const options: FakeOptions = { throwOnDecrypt: true };
    const { manager } = makeHarness(options);
    await manager.set(SET_REQUEST);

    await expect(manager.status({ secretRef: 1 })).resolves.toMatchObject({
      state: 'undecryptable',
      maskedTail: '••••1234',
      updatedAt: FIXED_NOW,
    });
  });

  it('不可用时设置失败，文件里没有明文', async () => {
    const { fs, manager } = makeHarness({ available: false });

    await expect(manager.set(SET_REQUEST)).rejects.toBeInstanceOf(SafeStorageUnavailableError);
    expect([...fs.files.values()].some((text) => text.includes(TEST_PLAINTEXT))).toBe(false);
  });

  it('清除后状态是未配置', async () => {
    const { manager } = makeHarness();
    await manager.set(SET_REQUEST);

    await expect(manager.clear({ secretRef: 1 })).resolves.toEqual({
      ok: true,
      state: 'unconfigured',
    });
    await expect(manager.status({ secretRef: 1 })).resolves.toEqual({
      state: 'unconfigured',
      maskedTail: null,
      updatedAt: null,
    });
  });

  it('拿到明文只在内存返回，状态与文件都不写明文', async () => {
    const { fs, manager } = makeHarness();
    await manager.set(SET_REQUEST);

    await expect(manager.reveal({ secretRef: 1 })).resolves.toEqual({
      ok: true,
      plaintext: TEST_PLAINTEXT,
      providerType: 'openai-compatible',
    });
    await expect(manager.status({ secretRef: 1 })).resolves.toMatchObject({
      state: 'available',
      maskedTail: '••••1234',
    });
    expect([...fs.files.values()].some((text) => text.includes(TEST_PLAINTEXT))).toBe(false);
  });

  it('没配过的编号明确回未配置', async () => {
    const { manager } = makeHarness();
    await expect(manager.reveal({ secretRef: 9 })).resolves.toEqual({
      ok: false,
      state: 'unconfigured',
    });
  });

  it('解不开时明确回解不开，不回明文', async () => {
    const { manager } = makeHarness({ throwOnDecrypt: true });
    await manager.set(SET_REQUEST);
    await expect(manager.reveal({ secretRef: 1 })).resolves.toEqual({
      ok: false,
      state: 'undecryptable',
    });
  });

  it('写到一半出错时清掉临时文件，不留半截文件', async () => {
    const { fs, store, manager } = makeHarness();
    fs.failNextWrite = true;

    await expect(manager.set(SET_REQUEST)).rejects.toThrow('fake write failure');
    expect(fs.files.has(store.filePath)).toBe(false);
    expect([...fs.files.keys()].some((path) => path.endsWith('.tmp'))).toBe(false);
    expect([...fs.files.values()].some((text) => text.includes(TEST_PLAINTEXT))).toBe(false);
  });
});
