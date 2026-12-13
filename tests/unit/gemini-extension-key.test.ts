import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const EXTENSION = new URL('../../plugins/gemini-bridge/extension/', import.meta.url);

/**
 * manifest 里那把公钥算出的扩展 ID：挪扩展目录、换台机器放另一条路径都不变。
 * 私钥生成后没有落盘，仓库里只有这把公钥。
 */
const FIXED_ID = 'dkfjckffdmlmjhciddfibbopjpnllnmd';

/** 照 Chrome 的算法：公钥 DER（SubjectPublicKeyInfo）取 SHA-256 前 16 字节，每个半字节换成 a–p。 */
function extensionId(publicKeyBase64: string): string {
  const digest = createHash('sha256').update(Buffer.from(publicKeyBase64, 'base64')).digest();
  return [...digest.subarray(0, 16)]
    .flatMap((byte) => [byte >> 4, byte & 0x0f])
    .map((nibble) => String.fromCharCode(97 + nibble))
    .join('');
}

const manifest = JSON.parse(readFileSync(new URL('manifest.json', EXTENSION), 'utf8')) as {
  key?: string;
};
const key = manifest.key ?? '';

describe('Gemini 扩展：固定 ID', () => {
  it('manifest 带一把 RSA 公钥当 key', () => {
    expect(key.startsWith('MII')).toBe(true);
    const publicKey = createPublicKey({
      key: Buffer.from(key, 'base64'),
      format: 'der',
      type: 'spki',
    });
    expect(publicKey.asymmetricKeyType).toBe('rsa');
    expect(publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048);
  });

  it('由 key 算出的扩展 ID 固定，且不随扩展目录位置变', () => {
    expect(FIXED_ID).toMatch(/^[a-p]{32}$/);
    expect(extensionId(key)).toBe(FIXED_ID);
    // 同一把 key 换个方式读一遍仍是同一个 ID：算的是公钥，不是目录。
    expect(extensionId(Buffer.from(key, 'base64').toString('base64'))).toBe(FIXED_ID);
  });

  it('README 写的扩展 ID 和算出来的一致，manifest 里没有私钥', () => {
    const readme = readFileSync(new URL('README.md', EXTENSION), 'utf8');
    expect(readme).toContain(FIXED_ID);
    expect(readFileSync(new URL('manifest.json', EXTENSION), 'utf8')).not.toContain('PRIVATE');
  });
});
