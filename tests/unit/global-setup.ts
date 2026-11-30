import { readdirSync, rmSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leakedTempDirs, staleTempDirs } from './helpers/leaked-temp-dirs';

/** 本次测试运行专属标记，供本运行建的 pa- 目录打标；别的会话不带这个标记。 */
const runMarker = `ut-${process.pid}-${Date.now().toString(36)}-`;
process.env['FENG_TEST_RUN_MARKER'] = runMarker;

/**
 * 单测防复发检查：跑测试前记下 %TEMP% 下已有的 pa- 目录名，全部用例结束后再对比一次，
 * 只把「本次新增且带本次运行标记」的目录判成漏删，打印名字并让本次测试判失败。
 * 别的会话/辅助蜂群同时在跑留下的 pa- 目录不带本次标记，不算本次残留。
 * 挂在 config/vitest.config.ts 的 test.globalSetup 上，globalSetup 返回的收尾函数就是对比点。
 */
function listPaTempDirs(): string[] {
  const root = tmpdir();
  const entries = readdirSync(root, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('pa-'))
    .map((entry) => entry.name)
    .sort();
}

/**
 * 全量并行跑时，globalSetup 的收尾可能在个别 worker 的 afterEach 还没收完时就开始；
 * 撞上那扇窗会把“正在删、马上删完”的目录误判成漏删。分两遍：先等一小段让 worker 收完，
 * 还看得到疑似漏删的目录时再等久一点（给超时用例里还活着的 git 子进程让出句柄的时间），
 * 第二次对比后还在的才是真漏删。收尾只读不删；开跑前把一天前的 pa- 目录收掉，进程被强关漏下的不会一直堆着。
 */
const STALE_MS = 24 * 60 * 60 * 1000;

function sweepStaleTempDirs(): void {
  const root = tmpdir();
  const entries = listPaTempDirs().flatMap((name) => {
    try {
      return [{ name, mtimeMs: statSync(join(root, name)).mtimeMs }];
    } catch {
      return [];
    }
  });
  for (const name of staleTempDirs(entries, Date.now(), STALE_MS)) {
    try {
      rmSync(join(root, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // 还被占着就留到下一轮
    }
  }
}

export default function globalSetup(): () => Promise<void> {
  sweepStaleTempDirs();
  const before = new Set(listPaTempDirs());
  return async () => {
    await delay(2000);
    let leaked = leakedTempDirs(before, listPaTempDirs(), runMarker);
    if (leaked.length > 0) {
      // 可能是某个 worker 还在收尾，多等一会再看；真的漏删会一直留着。
      await delay(15000);
      leaked = leakedTempDirs(before, listPaTempDirs(), runMarker);
    }
    if (leaked.length > 0) {
      console.error(`\n[pa- 临时目录检查] 本次跑完在 %TEMP% 下多出 ${leaked.length} 个 pa- 目录：`);
      for (const name of leaked) {
        console.error(`  ${join(tmpdir(), name)}`);
      }
      throw new Error(`单测残留 ${leaked.length} 个 pa- 临时目录，本次测试判失败`);
    }
  };
}
