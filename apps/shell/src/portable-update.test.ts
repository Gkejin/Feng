import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseManifest } from '@feng/contracts';
import { PORTABLE_LAYOUT as L } from './portable-layout';
import {
  createPortableUpdateService,
  PINNED_FILE,
  refreshLauncher,
  resolveUpdateSource,
  type PortableUpdateDeps,
} from './portable-update';
import { writeZip } from '../../../scripts/release-zip.mjs';

const roots: string[] = [];
/** 外面可能设了 FENG_DATA_DIR（e2e 用）：单测不读用户真实的「数据」，跑完还原。 */
const savedDataDir = process.env['FENG_DATA_DIR'];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env['FENG_DATA_DIR'];
  else process.env['FENG_DATA_DIR'] = savedDataDir;
});

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const T1 = '2026-11-28T10:00:00.000Z';
const T2 = '2026-11-29T10:00:00.000Z';

type Files = Record<string, string>;

function versionFile(version: string, builtAt: string): string {
  return JSON.stringify({ product: '风', version, builtAt, commit: '', dirty: false });
}

function writeTree(dir: string, files: Files): void {
  for (const [path, data] of Object.entries(files)) {
    const target = join(dir, ...path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
}

const OLD: Files = {
  '风.exe': 'electron',
  'resources/app.asar': 'code v1',
  [L.versionFile]: versionFile('1.0.0', T1),
  '启动器/风.exe': 'launcher v1',
};
const NEW: Files = {
  '风.exe': 'electron',
  'resources/app.asar': 'code v2',
  [L.versionFile]: versionFile('1.1.0', T2),
  '启动器/风.exe': 'launcher v2',
};

/** 出一版发布：完整包、相对 OLD 的差量包、清单，放进 dir。 */
async function release(
  dir: string,
  files: Files,
  version: string,
  builtAt: string,
  options: { delta?: boolean; extra?: Files; fullPrefix?: string; outside?: Files } = {},
) {
  mkdirSync(dir, { recursive: true });
  const src = mkdtempSync(join(tmpdir(), 'pa-unit-update-src-'));
  roots.push(src);
  writeTree(join(src, L.programDir), { ...files, ...(options.extra ?? {}) });
  writeFileSync(join(src, L.launcher), files['启动器/风.exe'] ?? '');
  const entry = (path: string) => ({
    name: `${L.programDir}/${path}`,
    path: join(src, L.programDir, ...path.split('/')),
  });
  const fullName = `Feng-${version}-win-x64.zip`;
  const fullPrefix = options.fullPrefix ?? '风/';
  writeTree(join(src, '包外'), options.outside ?? {});
  await writeZip(join(dir, fullName), [
    { name: `${fullPrefix}${L.launcher}`, path: join(src, L.launcher) },
    ...Object.keys({ ...files, ...(options.extra ?? {}) }).map((path) => ({
      ...entry(path),
      name: `${fullPrefix}${entry(path).name}`,
    })),
    ...Object.keys(options.outside ?? {}).map((name) => ({
      name,
      path: join(src, '包外', ...name.split('/')),
    })),
  ]);
  const changed = Object.keys(files).filter((path) => OLD[path] !== files[path]);
  const deltaName = `Feng-${version}-from-1.0.0.zip`;
  if (options.delta !== false) await writeZip(join(dir, deltaName), changed.map(entry));
  const info = (name: string) => {
    const data = readFileSync(join(dir, name));
    return { name, size: data.length, sha256: sha(data) };
  };
  const manifest: ReleaseManifest = {
    product: '风',
    version,
    builtAt,
    commit: '',
    executable: L.mainExe,
    files: Object.entries(files).map(([path, data]) => ({
      path,
      sha256: sha(data),
      size: Buffer.byteLength(data),
    })),
    full: info(fullName),
    delta: options.delta === false ? null : { ...info(deltaName), from: '1.0.0', fromBuiltAt: T1 },
    notes: '修了几处',
  };
  writeFileSync(join(dir, 'feng-update.json'), JSON.stringify(manifest));
  return manifest;
}

function portable(files: Files = OLD) {
  const root = mkdtempSync(join(tmpdir(), 'pa-unit-update-'));
  roots.push(root);
  writeFileSync(join(root, L.launcher), 'launcher v1');
  writeTree(join(root, L.programDir), files);
  const publish = join(root, '发布');
  return { root, program: join(root, L.programDir), staged: join(root, L.stagedDir), publish };
}

function service(root: string, publish: string, extra: Partial<PortableUpdateDeps> = {}) {
  // 数据文件夹压进这一份临时根目录：找基座地址文件、请后台收手都不碰用户真实的「数据」。
  process.env['FENG_DATA_DIR'] = join(root, L.dataDir);
  const spawned: { file: string; args: readonly string[] }[] = [];
  const update = createPortableUpdateService({
    programRoot: join(root, L.programDir),
    portableRoot: root,
    packaged: true,
    fallbackVersion: '0.0.0',
    source: () => publish,
    mode: () => 'auto',
    tempRoot: join(root, '临时'),
    argv: ['风.exe', '--数据目录=E:\\数据'],
    log: () => undefined,
    spawnImpl: ((file: string, args: readonly string[]) => {
      spawned.push({ file, args });
      return { unref: () => undefined };
    }) as never,
    ...extra,
  });
  return { update, spawned };
}

function tree(dir: string, files: Files): boolean {
  return Object.entries(files).every(
    ([path, data]) => readFileSync(join(dir, ...path.split('/')), 'utf8') === data,
  );
}

describe('更新来源', () => {
  it('留空走 GitHub；https 地址、带盘符的文件夹都认；别的不认', () => {
    expect(resolveUpdateSource('')).toMatchObject({ kind: 'web', github: true });
    expect(resolveUpdateSource('https://example.com/rel/')).toMatchObject({
      kind: 'web',
      manifestUrl: 'https://example.com/rel/feng-update.json',
      github: false,
    });
    expect(resolveUpdateSource('D:\\源码\\发布')).toMatchObject({ kind: 'folder' });
    expect(resolveUpdateSource('http://example.com').kind).toBe('invalid');
    expect(resolveUpdateSource('https://u:p@example.com/x').kind).toBe('invalid');
    expect(resolveUpdateSource('相对/路径').kind).toBe('invalid');
  });
});

describe('便携版一键更新', () => {
  it('自动：查到新版、正好是差量包的底版，只解改过的文件，其余从「程序」里拿，拼好写就绪标记', async () => {
    const { root, staged, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    const { update } = service(root, publish);
    const state = await update.check(false);
    expect(state).toMatchObject({ phase: 'staged', latestVersion: '1.1.0', delta: true });
    expect(state.notice).toContain('已备好');
    expect(tree(staged, NEW)).toBe(true);
    expect(JSON.parse(readFileSync(join(staged, L.readyMarker), 'utf8'))).toMatchObject({
      version: '1.1.0',
      builtAt: T2,
    });
  });

  it.each([
    { label: '带「风」文件夹', fullPrefix: '风/' },
    { label: '旧平铺格式', fullPrefix: '' },
  ])('现在的程序被改过、对不上差量包的底版：自动改下$label完整包', async ({ fullPrefix }) => {
    const { root, program, staged, publish } = portable();
    writeFileSync(join(program, '风.exe'), '被改过');
    await release(publish, NEW, '1.1.0', T2, { fullPrefix });
    const state = await service(root, publish).update.check(false);
    expect(state).toMatchObject({ phase: 'staged', delta: false });
    expect(tree(staged, NEW)).toBe(true);
  });

  it('手动：点「检查更新」只报有新版，点「更新到」才拼', async () => {
    const { root, staged, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    const { update } = service(root, publish, { mode: () => 'manual' });
    const checked = await update.check(true);
    expect(checked.phase).toBe('idle');
    expect(checked.message).toContain('有新版');
    expect(existsSync(staged)).toBe(false);
    expect(await update.install('latest')).toMatchObject({ phase: 'staged' });
    expect(tree(staged, NEW)).toBe(true);
  });

  it('已经是最新：不拼，「更新到」也不重装同一份', async () => {
    const { root, staged, publish } = portable();
    await release(publish, OLD, '1.0.0', T1, { delta: false });
    const { update } = service(root, publish);
    const checked = await update.check(true);
    expect(checked.phase).toBe('idle');
    expect(checked.message).toContain('已经是最新版');
    expect(await update.install('latest')).toMatchObject({ phase: 'idle' });
    expect(existsSync(staged)).toBe(false);
  });

  it('包被改过或多了清单里没有的文件：报错，拼了一半的「程序.新」删掉', async () => {
    const { root, staged, publish } = portable();
    await release(publish, NEW, '1.1.0', T2, { delta: false, extra: { '多出来.dll': 'x' } });
    const state = await service(root, publish).update.check(false);
    expect(state.phase).toBe('error');
    expect(state.message).toContain('清单里没有');
    expect(existsSync(staged)).toBe(false);

    const second = portable();
    const manifest = await release(second.publish, NEW, '1.1.0', T2, { delta: false });
    writeFileSync(join(second.publish, manifest.full.name), 'not a zip');
    const broken = await service(second.root, second.publish).update.check(false);
    expect(broken.phase).toBe('error');
    expect(existsSync(second.staged)).toBe(false);
  });

  it('完整包里混进不在「风」文件夹里的条目：拒绝，不留下拼了一半的程序', async () => {
    const { root, staged, publish } = portable();
    await release(publish, NEW, '1.1.0', T2, {
      delta: false,
      outside: { '风.exe': 'outside launcher' },
    });
    const state = await service(root, publish).update.check(false);
    expect(state.phase).toBe('error');
    expect(state.message).toContain('不在「风」文件夹里');
    expect(existsSync(staged)).toBe(false);
  });

  it('启动器换回过旧版：报原因、状态栏提示，同一份不再自动装，用户点了照样能装', async () => {
    const { root, program, staged, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    writeFileSync(
      join(program, L.resultFile),
      JSON.stringify({
        kind: 'rolledBack',
        from: '1.0.0',
        to: '1.1.0',
        toBuiltAt: T2,
        reason: '新版一启动就退出了',
      }),
    );
    const { update } = service(root, publish);
    await update.afterStart();
    expect(update.state().phase).toBe('error');
    expect(update.state().notice).toContain('更新没成');
    expect((await update.check(false)).phase).toBe('error');
    expect(existsSync(staged)).toBe(false);
    expect(await update.install('latest')).toMatchObject({ phase: 'staged' });
    expect(existsSync(join(program, L.resultFile))).toBe(false);
    update.dispose();
  });

  it('换回过旧版只报一次：下次启动不再弹，同一份照样不自动装', async () => {
    const { root, program, staged, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    writeFileSync(
      join(program, L.resultFile),
      JSON.stringify({
        kind: 'rolledBack',
        from: '1.0.0',
        to: '1.1.0',
        toBuiltAt: T2,
        reason: '新版一启动就退出了',
      }),
    );
    const first = service(root, publish).update;
    await first.afterStart();
    expect(first.state()).toMatchObject({ phase: 'error' });
    expect(first.state().notice).toContain('更新没成');
    expect(existsSync(join(program, L.resultFile))).toBe(false);
    first.dispose();

    // 下次启动：结果读过了，界面上不再说；「这一版装失败过、不再自动装」还记着。
    const second = service(root, publish).update;
    await second.afterStart();
    expect(second.state()).toMatchObject({ phase: 'idle', notice: '', message: '' });
    expect((await second.check(false)).phase).toBe('error');
    expect(existsSync(staged)).toBe(false);
    second.dispose();
  });

  it('重启完成更新：起根目录的启动器，带 --完成更新 和这次的参数', async () => {
    const { root, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    const { update, spawned } = service(root, publish);
    expect((await update.apply()).phase).toBe('error');
    await update.check(false);
    expect((await update.apply()).phase).toBe('applying');
    expect(spawned).toEqual([
      { file: join(root, L.launcher), args: [L.finishArg, '--数据目录=E:\\数据'] },
    ]);
  });

  it('命令行动作参数不转交：--更新、--退出、--启动档=… 都滤掉，只把普通参数交给启动器', async () => {
    const { root, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    const { update, spawned } = service(root, publish, {
      argv: ['风.exe', '--更新', '--退出', '--启动档=last-good', '--数据目录=E:\\数据'],
    });
    expect((await update.check(false)).phase).toBe('staged');
    expect((await update.apply()).phase).toBe('applying');
    expect(spawned).toEqual([
      { file: join(root, L.launcher), args: [L.finishArg, '--数据目录=E:\\数据'] },
    ]);
  });

  it('开机自启起的风换版：--开机启动、--background 不转交，新版把窗口打开', async () => {
    // 2026-12-15 换 d093998：风是 --开机启动 --background 起的，新版照样只起后台，任务栏和窗口都没有。
    const { root, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    const { update, spawned } = service(root, publish, {
      argv: ['风.exe', '--开机启动', '--background', '--数据目录=E:\\数据'],
    });
    expect((await update.check(false)).phase).toBe('staged');
    expect((await update.apply()).phase).toBe('applying');
    expect(spawned).toEqual([
      { file: join(root, L.launcher), args: [L.finishArg, '--数据目录=E:\\数据'] },
    ]);
  });

  it('带 --更新完成 起来的新版连上基座才写「启动成功」', () => {
    const { root, program, publish } = portable();
    service(root, publish).update.markHealthy();
    expect(existsSync(join(program, L.healthyMarker))).toBe(false);
    service(root, publish, { argv: ['风.exe', L.verifyArg] }).update.markHealthy();
    expect(existsSync(join(program, L.healthyMarker))).toBe(true);
  });

  it('装别的版本：列出发布文件夹和「历史」里的；装旧版后，比它新的那份不再自动装', async () => {
    const { root, publish, staged } = portable(NEW);
    await release(
      publish,
      { ...NEW, [L.versionFile]: versionFile('1.2.0', '2026-11-30T10:00:00.000Z') },
      '1.2.0',
      '2026-11-30T10:00:00.000Z',
      { delta: false },
    );
    await release(join(publish, '历史', '1.0.0'), OLD, '1.0.0', T1, { delta: false });
    const { update } = service(root, publish);
    await update.check(true);
    const list = await update.releases();
    expect(list.map((item) => item.version)).toEqual(['1.2.0', '1.0.0']);
    const old = list.find((item) => item.version === '1.0.0');
    expect(await update.install(old?.id ?? '')).toMatchObject({
      phase: 'staged',
      latestVersion: '1.0.0',
    });
    expect(tree(staged, OLD)).toBe(true);
    expect(JSON.parse(readFileSync(join(staged, PINNED_FILE), 'utf8'))).toMatchObject({
      version: '1.2.0',
    });
    expect((await update.install('不在列表里')).phase).toBe('error');
  });

  it('从网上取：下到临时目录、核过再拼，拼完删掉下好的包', async () => {
    const { root, staged, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    const asked: string[] = [];
    const fetchImpl = vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      asked.push(url);
      const path = join(publish, decodeURIComponent(url.split('/').pop() ?? ''));
      return Promise.resolve(
        existsSync(path) ? new Response(readFileSync(path)) : new Response('没有', { status: 404 }),
      );
    });
    const { update } = service(root, 'https://example.com/rel/', {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(await update.check(false)).toMatchObject({ phase: 'staged', delta: true });
    expect(tree(staged, NEW)).toBe(true);
    expect(existsSync(join(root, '临时'))).toBe(false);
    expect(asked).toEqual([
      'https://example.com/rel/feng-update.json',
      'https://example.com/rel/Feng-1.1.0-from-1.0.0.zip',
    ]);
  });

  it('开发时和旧的平铺结构：不能一键更新，说清怎么办', async () => {
    const { root, publish } = portable();
    const dev = service(root, publish, { packaged: false }).update;
    expect(dev.state().canUpdate).toBe(false);
    expect((await dev.check(true)).message).toContain('开发时不更新');
    const flat = service(root, publish, { portableRoot: null }).update;
    expect(flat.state().canUpdate).toBe(false);
  });
});

describe('点更新前请后台收手', () => {
  /** 基座脱离窗口常驻后写下的地址文件：数据文件夹\运行\基座地址.json。 */
  function withBase(root: string, port = 51234): void {
    writeTree(join(root, L.dataDir), {
      '运行/基座地址.json': JSON.stringify({
        pid: 4242,
        port,
        token: 'tok-123',
        version: '1.0.0',
        startedAt: T1,
      }),
    });
  }

  function urlOf(input: string | URL | Request): string {
    return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  }

  it('有后台：先带令牌请它收手，再请它关停，退了才交给启动器', async () => {
    const { root, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    withBase(root);
    const order: string[] = [];
    const messages: string[] = [];
    let alive = true;
    const { update } = service(root, publish, {
      // 数据文件夹跟着便携根目录走：这次不带 --数据目录，地址文件就在根目录的「数据」里。
      argv: ['风.exe'],
      onState: (state) => messages.push(state.message),
      fetchImpl: (input: string | URL | Request, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        order.push(
          `prepare ${init?.method ?? ''} ${urlOf(input)} ${headers['x-assistant-token'] ?? ''}`,
        );
        return Promise.resolve(new Response('{"sessions":0}', { status: 200 }));
      },
      spawnImpl: ((file: string, args: readonly string[]) => {
        order.push(`launcher ${file} ${args.join(' ')}`);
        return { unref: () => undefined };
      }) as never,
      baseShutdown: {
        alive: () => alive,
        signal: () => {
          order.push('signal');
          alive = false;
        },
        wait: () => Promise.resolve(),
      },
    });
    await update.check(false);
    order.length = 0;
    expect((await update.apply()).phase).toBe('applying');
    expect(order).toEqual([
      'prepare POST http://127.0.0.1:51234/shutdown/prepare tok-123',
      'signal',
      `launcher ${join(root, L.launcher)} ${L.finishArg}`,
    ]);
    expect(messages).toContain('等后台把手上的活收好');
  });

  it('读不到地址文件：不请后台，直接交给启动器', async () => {
    const { root, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    const asked: string[] = [];
    const { update, spawned } = service(root, publish, {
      argv: ['风.exe'],
      fetchImpl: (input: string | URL | Request) => {
        asked.push(urlOf(input));
        return Promise.resolve(new Response('{}', { status: 200 }));
      },
    });
    await update.check(false);
    expect((await update.apply()).phase).toBe('applying');
    expect(asked).toEqual([]);
    expect(spawned).toHaveLength(1);
  });

  it('后台没答应收手：不硬关停，照样交给启动器', async () => {
    const { root, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    withBase(root);
    const order: string[] = [];
    const { update, spawned } = service(root, publish, {
      argv: ['风.exe'],
      fetchImpl: (() =>
        Promise.resolve(new Response('', { status: 500 }))) as unknown as typeof fetch,
      baseShutdown: {
        alive: () => true,
        signal: () => order.push('signal'),
      },
    });
    await update.check(false);
    expect((await update.apply()).phase).toBe('applying');
    expect(order).toEqual([]);
    expect(spawned).toHaveLength(1);
  });

  it('后台没在上限内退出：照样往下走，交给启动器', async () => {
    const { root, publish } = portable();
    await release(publish, NEW, '1.1.0', T2);
    withBase(root);
    const order: string[] = [];
    const { update, spawned } = service(root, publish, {
      argv: ['风.exe'],
      fetchImpl: (() =>
        Promise.resolve(new Response('{}', { status: 200 }))) as unknown as typeof fetch,
      baseShutdown: {
        timeoutMs: 0,
        alive: () => true,
        signal: () => order.push('signal'),
        wait: () => {
          order.push('wait');
          return Promise.resolve();
        },
      },
    });
    await update.check(false);
    expect((await update.apply()).phase).toBe('applying');
    expect(order).toEqual(['signal']);
    expect(spawned).toHaveLength(1);
  });
});

describe('换根目录的启动器', () => {
  it('「程序」里带的和根目录的不一样就换上，一样就不动', async () => {
    const { root, program } = portable(NEW);
    expect(await refreshLauncher(root, program)).toBe(true);
    expect(readFileSync(join(root, L.launcher), 'utf8')).toBe('launcher v2');
    expect(existsSync(join(root, `${L.launcher}.旧`))).toBe(false);
    expect(await refreshLauncher(root, program)).toBe(false);
  });
});
