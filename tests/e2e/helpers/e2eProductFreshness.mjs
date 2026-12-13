import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * e2e 开跑前的产物新旧检查。
 * U45 查明：只跑了界面那一份构建，契约包、基座还是旧产物，启动时拿到的启动阶段文件名是空的，
 * path.join 直接报错。靠记性挡不住，故在 e2e 全局准备里加一道：这几份的构建产物必须比各自源码新，
 * 否则停下并提示先跑完整构建，不往下起应用。
 * S26c6c 又查明：界面打包读的是契约包的产物，完整构建原先先打界面、后编契约包，
 * 契约包新加的函数在界面里是 undefined。界面一项把契约包产物和各插件的界面代码都算作它的源。
 * srcRel 可以是一串；中间带「/*」的，展开成上级目录下每个子目录里的同名目录。
 * 单测文件（*.test.*、*.spec.*）不进产物，改了不算源码变了，免得只改单测也被拦下要求整套重建。
 * 源也可以是单个文件：壳的 main.ts、preload.ts 在 src 外面，原先漏看，改了主进程也照跑旧产物。
 */
export const PRODUCT_CHECKS = [
  { name: '契约包', srcRel: 'packages/contracts/src', distRel: 'packages/contracts/dist' },
  { name: '基座', srcRel: 'apps/base/src', distRel: 'apps/base/dist' },
  {
    name: '壳',
    srcRel: ['apps/shell/src', 'apps/shell/main.ts', 'apps/shell/preload.ts'],
    distRel: 'apps/shell/dist',
  },
  {
    name: '界面',
    srcRel: ['apps/ui/src', 'packages/contracts/dist', 'plugins/*/client'],
    distRel: 'apps/ui/dist',
  },
];

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** 递归取目录里所有文件里最新的修改时间（毫秒）；目录不存在返回 null。skipTests 时不看单测文件。 */
function newestMtime(root, skipTests = false) {
  if (!existsSync(root)) return null;
  const self = statSync(root);
  if (self.isFile()) {
    return skipTests && TEST_FILE.test(basename(root)) ? null : self.mtimeMs;
  }
  const entries = readdirSync(root, { withFileTypes: true });
  let newest = null;
  for (const entry of entries) {
    const full = join(root, entry.name);
    let mtime;
    if (entry.isDirectory()) {
      mtime = newestMtime(full, skipTests);
    } else if (entry.isFile()) {
      if (skipTests && TEST_FILE.test(entry.name)) continue;
      mtime = statSync(full).mtimeMs;
    } else {
      continue;
    }
    if (mtime != null && (newest == null || mtime > newest)) newest = mtime;
  }
  return newest;
}

/** 把一项的源展开成目录列表：plugins 加「/*」再加 client，展开成每个插件下的 client 目录。 */
function sourceRoots(repoRoot, srcRel) {
  const roots = [];
  for (const rel of Array.isArray(srcRel) ? srcRel : [srcRel]) {
    const [parent, child] = rel.split('/*/');
    if (child === undefined) {
      roots.push(join(repoRoot, rel));
      continue;
    }
    const base = join(repoRoot, parent ?? '');
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory()) roots.push(join(base, entry.name, child));
    }
  }
  return roots;
}

/** 返回构建产物比各自源码旧（或没有产物）的几份名字。产物新的照跑，返回空数组。 */
export function findStaleProducts(repoRoot, checks = PRODUCT_CHECKS) {
  const stale = [];
  for (const check of checks) {
    let srcTime = null;
    for (const src of sourceRoots(repoRoot, check.srcRel)) {
      const time = newestMtime(src, true);
      if (time != null && (srcTime == null || time > srcTime)) srcTime = time;
    }
    const distTime = newestMtime(join(repoRoot, check.distRel));
    if (distTime == null || (srcTime != null && srcTime > distTime)) {
      stale.push(check.name);
    }
  }
  return stale;
}

/** 拦下时输出的一句话。 */
export function staleProductMessage(staleNames) {
  return `产物比源码旧：${staleNames.join('、')}，先跑 npx pnpm run build`;
}
