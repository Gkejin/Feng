import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const scannerPath = join(repoRoot, 'scripts', 'scan-secrets.mjs');
const FAKE_KEY = 'sk-TESTABCDEF123456';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'redact-scan-'));
  tempDirs.push(dir);
  return dir;
}

const PRIVATE_KEY_BLOCK = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEowIBAAKCAQEAx7Vv3kPq9mLb2Nc4Yt8Wz1aB6dE0fG3hJ5kL7mN9pQ2rS4tU6vW8xY0z',
  '-----END RSA PRIVATE KEY-----',
].join('\n');

interface RuleSample {
  readonly rule: string;
  readonly hit: string;
  readonly miss: string;
}

const SAMPLES: readonly RuleSample[] = [
  { rule: 'private-key', hit: PRIVATE_KEY_BLOCK, miss: '-----BEGIN SSH2 PUBLIC KEY-----' },
  { rule: 'aws-access-token', hit: 'AKIAIOSFODNN7EXAMPLE', miss: 'AKIAAAAAAAAAAAAAAAAA' },
  {
    rule: 'anthropic-key',
    hit: 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv',
    miss: 'sk-ant-short',
  },
  { rule: 'openai-key', hit: FAKE_KEY, miss: 'sk-short' },
  { rule: 'github-token', hit: `ghp_${'a1'.repeat(18)}`, miss: 'ghp_tooshort' },
  { rule: 'generic-assignment', hit: 'password: Xk92mPq7LzR4wT', miss: 'password: hunter2' },
];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('findSecrets 规则', () => {
  it.each(SAMPLES)('$rule 命中样本只由本条规则认出', ({ rule, hit }) => {
    expect(findSecrets(hit).map((item) => item.rule)).toEqual([rule]);
  });

  it.each(SAMPLES)('$rule 不该命中的样本一条都不报', ({ miss }) => {
    expect(findSecrets(miss)).toEqual([]);
  });

  it('命中带规则名、起止位置与长度', () => {
    const hits = findSecrets('前缀 AKIAIOSFODNN7EXAMPLE 后缀');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toEqual({ rule: 'aws-access-token', start: 3, end: 23, length: 20 });
  });

  it('熵值不足的 AWS 串被滤掉', () => {
    expect(findSecrets('AKIAAAAAAAAAAAAAAAAA')).toEqual([]);
  });

  it('空文本不报错', () => {
    expect(findSecrets('')).toEqual([]);
    expect(redact('')).toBe('');
  });
});

describe('redact 打码', () => {
  it('打码后找不到假密钥的任一连续 4 个字符', () => {
    const text = `刚才那串 ${FAKE_KEY} 别再贴出来了，${FAKE_KEY} 也一样。`;
    const masked = redact(text);
    expect(masked).toContain('«redacted');
    for (let index = 0; index + 4 <= FAKE_KEY.length; index += 1) {
      expect(masked.includes(FAKE_KEY.slice(index, index + 4))).toBe(false);
    }
  });

  it('打码标记里的 N 是被换掉的字符数', () => {
    const masked = redact(FAKE_KEY);
    expect(masked).toBe(`«redacted ${FAKE_KEY.length} chars»`);
  });

  it('短值不命中，长值命中且键名留着', () => {
    expect(findSecrets('password: hunter2')).toEqual([]);
    const masked = redact('password: Xk92mPq7LzR4wT');
    expect(masked.startsWith('password: ')).toBe(true);
    expect(masked).toContain('«redacted');
    expect(masked).not.toContain('Xk92mPq7LzR4wT');
  });
});

describe('scan-secrets 命令', () => {
  it('临时目录里有假密钥时退出码 1，删掉后退出码 0', () => {
    const dir = makeTempDir();
    const file = join(dir, 'memory.txt');
    writeFileSync(file, `成员写入的记忆里落了假密钥 ${FAKE_KEY}\n`, 'utf8');

    const failing = spawnSync(process.execPath, [scannerPath, '--target', dir], {
      encoding: 'utf8',
    });
    expect(failing.status).toBe(1);
    expect(failing.stdout).toContain('openai-key');

    rmSync(file);
    const passing = spawnSync(process.execPath, [scannerPath, '--target', dir], {
      encoding: 'utf8',
    });
    expect(passing.status).toBe(0);
    expect(passing.stdout).toContain('命中 0 条');
  });
});
