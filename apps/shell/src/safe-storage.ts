import { app, safeStorage } from 'electron';
import type { DecryptStringAsyncReturnValue } from 'electron';

/** 只允许这三个异步接口；同步接口和后端探测接口一律不碰。 */
export interface SafeStorageAsync {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<DecryptStringAsyncReturnValue>;
}

export interface SafeStorageService {
  /** app ready 之后查一次异步加密器是否可用。 */
  isAvailable(): Promise<boolean>;
  /** 不可用时直接失败，绝不退回明文保存。 */
  encrypt(plainText: string): Promise<Buffer>;
  /**
   * 解密并要求在密钥轮换时把新密文写回调用方指定的位置。
   * 第三个参数是持久化回调，只有加密成功才被调用。
   */
  decrypt(
    encrypted: Buffer,
    persistReEncrypted: (cipher: Buffer) => Promise<void>,
  ): Promise<string>;
}

export class SafeStorageUnavailableError extends Error {
  readonly code = 'SAFE_STORAGE_UNAVAILABLE';

  constructor() {
    super('系统加密不可用，密钥未保存');
    this.name = 'SafeStorageUnavailableError';
  }
}

export interface SafeStorageServiceOptions {
  readonly safeStorage: SafeStorageAsync;
  readonly whenReady: () => Promise<void>;
}

export function createSafeStorageService(options: SafeStorageServiceOptions): SafeStorageService {
  const storage = options.safeStorage;

  async function ensureAvailable(): Promise<void> {
    await options.whenReady();
    let available: boolean;
    try {
      available = await storage.isAsyncEncryptionAvailable();
    } catch {
      available = false;
    }
    if (!available) {
      throw new SafeStorageUnavailableError();
    }
  }

  return {
    async isAvailable(): Promise<boolean> {
      await options.whenReady();
      try {
        return await storage.isAsyncEncryptionAvailable();
      } catch {
        return false;
      }
    },
    async encrypt(plainText: string): Promise<Buffer> {
      await ensureAvailable();
      return storage.encryptStringAsync(plainText);
    },
    async decrypt(
      encrypted: Buffer,
      persistReEncrypted: (cipher: Buffer) => Promise<void>,
    ): Promise<string> {
      await ensureAvailable();
      const decrypted = await storage.decryptStringAsync(encrypted);
      if (decrypted.shouldReEncrypt) {
        const freshCipher = await storage.encryptStringAsync(decrypted.result);
        await persistReEncrypted(freshCipher);
      }
      return decrypted.result;
    },
  };
}

/** 外壳主进程共用的实例：所有调用都先过 app.whenReady()。 */
export const shellSafeStorage = createSafeStorageService({
  safeStorage,
  whenReady: () => app.whenReady(),
});
