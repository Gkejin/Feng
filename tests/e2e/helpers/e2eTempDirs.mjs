import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * e2e 在系统临时目录里建的东西：起应用的数据、开始菜单、风夹具、派活配置副本，几条用例自己的仓库和占位目录。
 * 单测打 pa-ut- 标记；e2e 锁单测用的 pa-e2e-lock- 是管道名，不是目录，都不算。
 */
const PREFIXES = ['pa-e2e-', 'pa-o6-block-', 'pa-o6d-block-', 'pa-m10-e2e-repo-'];
const NOT_OURS = ['pa-e2e-lock-'];

/** @param {readonly string[]} names */
export function e2eTempNames(names) {
  return names
    .filter(
      (name) =>
        PREFIXES.some((prefix) => name.startsWith(prefix)) &&
        !NOT_OURS.some((prefix) => name.startsWith(prefix)),
    )
    .sort();
}

/**
 * 整轮 e2e 跑完、还握着机器锁时扫一遍：这时没有别的 e2e 在用这些目录，进程被强关漏下的也一起收。
 * 删不掉的（多半还被占着）交回名字，下一轮跑完再收。
 */
export function sweepE2ETempDirs(root = tmpdir()) {
  const left = [];
  for (const name of e2eTempNames(readdirSync(root))) {
    try {
      rmSync(join(root, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      left.push(name);
    }
  }
  return left;
}
