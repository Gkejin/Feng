import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BASE_VERSION } from './version';

const repoManifestUrl = new URL('../../../package.json', import.meta.url);
const repoVersion = (
  JSON.parse(readFileSync(fileURLToPath(repoManifestUrl), 'utf8')) as { version: string }
).version;

describe('BASE_VERSION', () => {
  it('跟着根 package.json 的版本走', () => {
    expect(BASE_VERSION).toBe(repoVersion);
    expect(BASE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
