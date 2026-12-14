import { acquireMachineE2ELock } from './e2eLock.mjs';
import process from 'node:process';
import { basename } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { findStaleProducts, staleProductMessage } from './e2eProductFreshness.mjs';
import { keepOutputSince, sweepStaleOutputDirs } from './e2eOutputDir.mjs';
import { findUnloadableRequires, unloadableRequireMessage } from './e2eProductLoads.mjs';
import { fingerprintRealFiles } from './realFiles.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

export default async function globalSetup(config) {
  // e2e 开跑前先查产物新旧：契约包、基座、壳的构建产物必须比各自源码新，否则停下不起应用。
  const stale = findStaleProducts(repoRoot);
  if (stale.length > 0) {
    throw new Error(staleProductMessage(stale));
  }
  // 再查产物加载不加载得起来：有包找不到，应用开不了窗口，每条用例都要等到超时。
  const unloadable = findUnloadableRequires(repoRoot);
  if (unloadable.length > 0) {
    throw new Error(unloadableRequireMessage(unloadable));
  }
  await acquireMachineE2ELock();
  // 每轮写自己的输出子目录；测试结果只留最近一次运行的（省硬盘）：这一趟以前的轮次全清，本轮自己的不碰。
  // 握着机器锁才清，别的 e2e 这时不会在写。
  const own = config?.projects?.[0]?.outputDir;
  const swept = sweepStaleOutputDirs(
    repoRoot,
    keepOutputSince(),
    typeof own === 'string' ? basename(own) : '',
  );
  if (swept.length > 0) {
    process.stderr.write(
      '[e2e 输出] 只留最近一次运行的结果，清掉 ' + swept.length + ' 个旧的输出目录\n',
    );
  }
  // 跑前记下真文件的指纹，收尾时比对：有用例漏了改道、写了真文件，这次 e2e 就报错。
  process.env['PA_E2E_REAL_FILES'] = JSON.stringify(fingerprintRealFiles());
}
