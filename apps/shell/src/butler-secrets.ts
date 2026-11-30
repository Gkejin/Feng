import * as nodeFs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  maskSecret,
  type ButlerProviderType,
  type ButlerSecretClearResult,
  type ButlerSecretRefRequest,
  type ButlerSecretRevealResult,
  type ButlerSecretSetRequest,
  type ButlerSecretSetResult,
  type ButlerSecretStatus,
} from '@feng/contracts';
import type { SafeStorageService } from './safe-storage';

export const SECRETS_DIR_NAME = '密钥';
export const SECRETS_FILE_NAME = 'butler-secrets.json';

/** 密文文件只放在外壳算好的目录下（数据文件夹的「设置」里，删了回不来，不放「缓存」）。 */
export function resolveButlerSecretsPath(appDataDir: string): string {
  return join(appDataDir, SECRETS_DIR_NAME, SECRETS_FILE_NAME);
}

/** 一条记录只存密文、时间、服务商类型和掩码；掩码最多露末尾 4 位。 */
export interface ButlerSecretRecord {
  readonly cipher: string;
  readonly updatedAt: number;
  readonly providerType: ButlerProviderType;
  readonly maskedTail: string;
}

export interface ButlerSecretsFile {
  readonly version: 1;
  readonly secrets: Record<string, ButlerSecretRecord>;
}

/** 文件操作做成可注入，单测用内存文件系统验证原子写与失败清理。 */
export interface ButlerSecretFs {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<void>;
  rm(path: string, options: { force: true }): Promise<void>;
}

const nodeSecretFs: ButlerSecretFs = {
  readFile: (path) => nodeFs.readFile(path, 'utf8'),
  writeFile: (path, data) => nodeFs.writeFile(path, data, 'utf8'),
  rename: (from, to) => nodeFs.rename(from, to),
  mkdir: (path) => nodeFs.mkdir(path, { recursive: true }).then(() => undefined),
  rm: (path) => nodeFs.rm(path, { force: true }),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProviderType(value: unknown): value is ButlerProviderType {
  return value === 'openai-compatible' || value === 'anthropic';
}

function parseRecord(value: unknown): ButlerSecretRecord | null {
  if (!isRecord(value)) {
    return null;
  }
  const { cipher, updatedAt, providerType, maskedTail } = value;
  if (
    typeof cipher !== 'string' ||
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt) ||
    !isProviderType(providerType) ||
    typeof maskedTail !== 'string'
  ) {
    return null;
  }
  return { cipher, updatedAt, providerType, maskedTail };
}

function parseSecretsFile(value: unknown): ButlerSecretsFile | null {
  if (!isRecord(value) || value['version'] !== 1 || !isRecord(value['secrets'])) {
    return null;
  }
  const secrets: Record<string, ButlerSecretRecord> = {};
  for (const [key, raw] of Object.entries(value['secrets'])) {
    if (!/^[1-9]\d*$/.test(key)) {
      return null;
    }
    const record = parseRecord(raw);
    if (record === null) {
      return null;
    }
    secrets[key] = record;
  }
  return { version: 1, secrets };
}

async function readSecretsFile(io: ButlerSecretFs, path: string): Promise<ButlerSecretsFile> {
  let text: string;
  try {
    text = await io.readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, secrets: {} };
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(text);
  const file = parseSecretsFile(parsed);
  if (file === null) {
    throw new Error('密钥文件格式不对');
  }
  return file;
}

/** 临时文件与正式文件同目录，改名成功才算写完；失败时清掉临时文件，不留半截文件。 */
async function writeSecretsFile(
  io: ButlerSecretFs,
  path: string,
  file: ButlerSecretsFile,
): Promise<void> {
  await io.mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await io.writeFile(tempPath, JSON.stringify(file));
    await io.rename(tempPath, path);
  } catch (error) {
    await io.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export interface ButlerSecretStore {
  readonly filePath: string;
  read(secretRef: number): Promise<ButlerSecretRecord | null>;
  write(secretRef: number, record: ButlerSecretRecord): Promise<void>;
  remove(secretRef: number): Promise<void>;
}

export interface ButlerSecretStoreOptions {
  readonly appDataDir: string;
  readonly io?: ButlerSecretFs;
}

export function createButlerSecretStore(options: ButlerSecretStoreOptions): ButlerSecretStore {
  const io = options.io ?? nodeSecretFs;
  const filePath = resolveButlerSecretsPath(options.appDataDir);
  return {
    filePath,
    async read(secretRef: number): Promise<ButlerSecretRecord | null> {
      const file = await readSecretsFile(io, filePath);
      return file.secrets[String(secretRef)] ?? null;
    },
    async write(secretRef: number, record: ButlerSecretRecord): Promise<void> {
      const file = await readSecretsFile(io, filePath);
      file.secrets[String(secretRef)] = record;
      await writeSecretsFile(io, filePath, file);
    },
    async remove(secretRef: number): Promise<void> {
      const file = await readSecretsFile(io, filePath);
      delete file.secrets[String(secretRef)];
      await writeSecretsFile(io, filePath, file);
    },
  };
}

export interface ButlerSecretManager {
  set(request: ButlerSecretSetRequest): Promise<ButlerSecretSetResult>;
  status(request: ButlerSecretRefRequest): Promise<ButlerSecretStatus>;
  reveal(request: ButlerSecretRefRequest): Promise<ButlerSecretRevealResult>;
  clear(request: ButlerSecretRefRequest): Promise<ButlerSecretClearResult>;
}

export interface ButlerSecretManagerOptions {
  readonly store: ButlerSecretStore;
  readonly safeStorage: SafeStorageService;
  readonly now?: () => number;
}

/** 三个 IPC 的实现都在这里；明文只走进加密器，状态只返回掩码与时间。 */
export function createButlerSecretManager(
  options: ButlerSecretManagerOptions,
): ButlerSecretManager {
  const now = options.now ?? (() => Date.now());
  const { store, safeStorage } = options;

  return {
    async set(request: ButlerSecretSetRequest): Promise<ButlerSecretSetResult> {
      const cipher = await safeStorage.encrypt(request.plaintext);
      const updatedAt = now();
      const maskedTail = maskSecret(request.plaintext);
      await store.write(request.secretRef, {
        cipher: cipher.toString('base64'),
        updatedAt,
        providerType: request.providerType,
        maskedTail,
      });
      return { ok: true, state: 'available', maskedTail, updatedAt };
    },

    async status(request: ButlerSecretRefRequest): Promise<ButlerSecretStatus> {
      const record = await store.read(request.secretRef);
      if (record === null) {
        return { state: 'unconfigured', maskedTail: null, updatedAt: null };
      }
      try {
        await safeStorage.decrypt(Buffer.from(record.cipher, 'base64'), async (freshCipher) => {
          await store.write(request.secretRef, {
            ...record,
            cipher: freshCipher.toString('base64'),
          });
        });
        return {
          state: 'available',
          maskedTail: record.maskedTail,
          updatedAt: record.updatedAt,
        };
      } catch {
        return {
          state: 'undecryptable',
          maskedTail: record.maskedTail,
          updatedAt: record.updatedAt,
        };
      }
    },

    async reveal(request: ButlerSecretRefRequest): Promise<ButlerSecretRevealResult> {
      const record = await store.read(request.secretRef);
      if (record === null) {
        return { ok: false, state: 'unconfigured' };
      }
      try {
        const plaintext = await safeStorage.decrypt(
          Buffer.from(record.cipher, 'base64'),
          async (freshCipher) => {
            await store.write(request.secretRef, {
              ...record,
              cipher: freshCipher.toString('base64'),
            });
          },
        );
        return { ok: true, plaintext, providerType: record.providerType };
      } catch {
        return { ok: false, state: 'undecryptable' };
      }
    },

    async clear(request: ButlerSecretRefRequest): Promise<ButlerSecretClearResult> {
      await store.remove(request.secretRef);
      return { ok: true, state: 'unconfigured' };
    },
  };
}
