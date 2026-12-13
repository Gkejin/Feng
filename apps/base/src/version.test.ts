import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  APP_VERSION_ENV_KEY,
  BASE_VERSION,
  DEV_VERSION,
  packagedManifestPath,
  resolveBaseVersion,
} from './version';

const repoManifestPath = fileURLToPath(new URL('../../../package.json', import.meta.url));
const repoVersion = (JSON.parse(readFileSync(repoManifestPath, 'utf8')) as { version: string })
  .version;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-version-'));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一个发布版的 resources 目录：根 package.json 在 asar 里，和 electron-builder 打出来的样子一致。 */
function makePackagedResources(version: string): string {
  const resources = makeTempDir();
  mkdirSync(join(resources, 'app.asar'), { recursive: true });
  writeFileSync(join(resources, 'app.asar', 'package.json'), JSON.stringify({ version }), 'utf8');
  return resources;
}

describe('packagedManifestPath', () => {
  it('拼到发布版 resources 里的 app.asar/package.json', () => {
    expect(packagedManifestPath('D:\\程序\\resources')).toBe(
      join('D:\\程序\\resources', 'app.asar', 'package.json'),
    );
  });
});

describe('resolveBaseVersion', () => {
  it('外壳给了 FENG_APP_VERSION 就用它，先于 asar 和仓库里的版本', () => {
    expect(
      resolveBaseVersion({
        env: { [APP_VERSION_ENV_KEY]: ' 2.3.4 ' },
        resourcesPath: makePackagedResources('1.0.0'),
        repoManifestPath,
      }),
    ).toBe('2.3.4');
  });

  it('FENG_APP_VERSION 是空白就当没设，退回发布版 asar 里的版本', () => {
    expect(
      resolveBaseVersion({
        env: { [APP_VERSION_ENV_KEY]: '   ' },
        resourcesPath: makePackagedResources('1.2.3'),
        repoManifestPath,
      }),
    ).toBe('1.2.3');
  });

  it('发布版 asar 里读不到就用仓库里的根 package.json', () => {
    expect(
      resolveBaseVersion({
        env: {},
        resourcesPath: makeTempDir(),
        repoManifestPath,
      }),
    ).toBe(repoVersion);
  });

  it('开发态没有 resourcesPath 时照旧读仓库里的根 package.json', () => {
    expect(resolveBaseVersion({ env: {}, resourcesPath: '', repoManifestPath })).toBe(repoVersion);
  });

  it('哪里都读不到才退回开发占位版本', () => {
    expect(
      resolveBaseVersion({
        env: {},
        resourcesPath: makeTempDir(),
        repoManifestPath: join(makeTempDir(), '没有这个文件.json'),
      }),
    ).toBe(DEV_VERSION);
  });

  it('package.json 里没有版本号也退回开发占位版本', () => {
    const resources = makeTempDir();
    mkdirSync(join(resources, 'app.asar'), { recursive: true });
    writeFileSync(
      join(resources, 'app.asar', 'package.json'),
      JSON.stringify({ name: '风' }),
      'utf8',
    );
    expect(resolveBaseVersion({ env: {}, resourcesPath: resources, repoManifestPath: '' })).toBe(
      DEV_VERSION,
    );
  });
});

describe('BASE_VERSION', () => {
  it('跟着根 package.json 的版本走', () => {
    expect(BASE_VERSION).toBe(repoVersion);
    expect(BASE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
