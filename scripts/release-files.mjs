/**
 * 出发布里和文件打交道的几步：列「程序」里的文件 → 写完整包和差量包 → 把上一版挪进「历史」→ 最后写清单。
 * 清单最后写：更新程序读到清单时，它点名的包一定已经在了。scripts/build-release.mjs 调它，单测拿临时文件夹测。
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  isSafeUpdatePath,
  parseReleaseManifest,
  RELEASE_HISTORY_DIR,
  RELEASE_MANIFEST_NAME,
} from '@feng/contracts';
import { writeZip } from './release-zip.mjs';

export const PROGRAM_DIR = '程序';
export const MAIN_EXE = '风.exe';
/** 完整包多套这一层，用户用「解压到当前文件夹」时也只会得到一个「风」文件夹。 */
export const FULL_PACKAGE_DIR = '风';
export const BUNDLED_LAUNCHER = '启动器/风.exe';
/** 「历史」里留几版旧的，给「装别的版本」用；再早的删掉。 */
export const KEEP_HISTORY = 3;
const WRITING = '.写入中';

async function sha256Of(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** 「程序」里的每个文件：相对路径（/ 分隔）、校验值、大小；有链接、特殊文件或不该有的路径就报错。 */
export async function listProgramFiles(dir) {
  const files = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`程序里不能有链接：${full}`);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) throw new Error(`程序里有特殊文件：${full}`);
      const path = relative(dir, full).split(sep).join('/');
      if (!isSafeUpdatePath(path)) throw new Error(`程序里有不该进包的路径：${path}`);
      files.push({ path, sha256: await sha256Of(full), size: (await stat(full)).size });
    }
  }
  await walk(dir);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** 20261129T101500Z：放进「历史」的文件夹名用它，按名字排就是按时间排。 */
function stamp(iso) {
  return iso.replace(/[-:]/gu, '').replace(/\.\d+Z$/u, 'Z');
}

async function readManifest(dir) {
  try {
    const raw = await readFile(join(dir, RELEASE_MANIFEST_NAME), 'utf8');
    return parseReleaseManifest(JSON.parse(raw.replace(/^\uFEFF/u, '')));
  } catch {
    return null;
  }
}

/** 「发布」里清单点名的完整包还在、且和清单记的校验值一致，才能拿来当底版。 */
async function publishFullAvailable(publishDir, full) {
  const path = join(publishDir, full.name);
  try {
    await stat(path);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return false;
    throw error;
  }
  return (await sha256Of(path)) === full.sha256;
}

/**
 * 差量包的底版：「发布」里那份完整包对应的清单。上一版自带完整包就是它；上一版是纯差量测试版，
 * 就到「历史」里找完整包和它同一份的清单；历史里的清单还要核对「发布」里那份完整包真在、校验值一致。
 * 底版不可用就返回 null，这次重压完整包。
 * 差量包一律对着底版出，免得测试版一版接一版只对着上一版出：中间哪一版没装上，后面的差量包就用不上。
 */
async function deltaBase(publishDir, previous) {
  if (previous === null || previous.deltaOnly !== true) return previous;
  const historyRoot = join(publishDir, RELEASE_HISTORY_DIR);
  let names;
  try {
    names = await readdir(historyRoot);
  } catch {
    return null;
  }
  for (const name of names) {
    const manifest = await readManifest(join(historyRoot, name));
    if (
      manifest !== null &&
      manifest.deltaOnly !== true &&
      manifest.full.sha256 === previous.full.sha256 &&
      (await publishFullAvailable(publishDir, manifest.full))
    )
      return manifest;
  }
  return null;
}

async function describe(path, name) {
  return { name, size: (await stat(path)).size, sha256: await sha256Of(path) };
}

/** 把文件放进「历史」的同时把发布目录里的原文件留在原地：优先硬链接零拷贝，不行再复制，源不存在就跳过。 */
async function linkOrCopyIfExists(src, dst) {
  try {
    await link(src, dst);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return;
    try {
      await copyFile(src, dst);
    } catch (copyError) {
      if (copyError && typeof copyError === 'object' && copyError.code === 'ENOENT') return;
      throw copyError;
    }
  }
}

/** 「历史」只留最近 keep 版：旧的整夹删掉，它们是打包出来的东西，不是用户的数据。 */
async function pruneHistory(historyRoot, keep) {
  let names;
  try {
    names = await readdir(historyRoot);
  } catch {
    return;
  }
  const dated = [];
  for (const name of names) {
    const manifest = await readManifest(join(historyRoot, name));
    dated.push({ name, at: manifest === null ? 0 : Date.parse(manifest.builtAt) });
  }
  dated.sort((a, b) => b.at - a.at);
  for (const stale of dated.slice(keep)) {
    await rm(join(historyRoot, stale.name), { recursive: true, force: true });
  }
}

/**
 * 把拼好的「程序」（含版本文件和「启动器/风.exe」）写成一版发布，放进 publishDir：
 * 完整包是「风」文件夹里的根目录启动器加整个「程序」，普通用户第一次下的就是它；差量包只装相对上一版变了的文件。
 * 传 deltaOnly: true 且找得到底版（「发布」里完整包对应的清单，且那份完整包真在、校验值一致）时，
 * 跳过重压完整包、沿用底版的完整包，只出对着底版的差量包；底版完整包不在了就照常重压，清单的 full 不指向不存在的文件。
 * 返回写好的清单。
 */
export async function writeRelease({
  programDir,
  publishDir,
  info,
  notes,
  keep = KEEP_HISTORY,
  deltaOnly = false,
}) {
  await mkdir(publishDir, { recursive: true });
  for (const name of await readdir(publishDir)) {
    if (name.endsWith(WRITING)) await rm(join(publishDir, name), { force: true });
  }
  const files = await listProgramFiles(programDir);
  if (!files.some((file) => file.path === MAIN_EXE))
    throw new Error(`程序里没有主程序 ${MAIN_EXE}`);
  if (!files.some((file) => file.path === BUNDLED_LAUNCHER)) {
    throw new Error(`程序里没有启动器 ${BUNDLED_LAUNCHER}`);
  }
  const previous = await readManifest(publishDir);
  const base = deltaOnly ? await deltaBase(publishDir, previous) : previous;
  const time = new Date(info.builtAt);
  const entry = (path) => ({
    name: `${PROGRAM_DIR}/${path}`,
    path: join(programDir, ...path.split('/')),
  });
  const fullEntry = (path) => ({
    name: `${FULL_PACKAGE_DIR}/${PROGRAM_DIR}/${path}`,
    path: join(programDir, ...path.split('/')),
  });

  const deltaName = base === null ? null : `Feng-${info.version}-from-${base.version}.zip`;
  const skipFull =
    deltaOnly &&
    base !== null &&
    base.full.name !== deltaName &&
    (await publishFullAvailable(publishDir, base.full));

  const fullName = `Feng-${info.version}-win-x64.zip`;
  let full;
  if (skipFull) {
    full = base.full;
  } else {
    await writeZip(
      join(publishDir, fullName + WRITING),
      [
        {
          name: `${FULL_PACKAGE_DIR}/${MAIN_EXE}`,
          path: join(programDir, ...BUNDLED_LAUNCHER.split('/')),
        },
        ...files.map((file) => fullEntry(file.path)),
      ],
      { time },
    );
    full = await describe(join(publishDir, fullName + WRITING), fullName);
  }

  let delta = null;
  if (base !== null && deltaName !== null) {
    const before = new Map(base.files.map((file) => [file.path, file.sha256]));
    const changed = files.filter((file) => before.get(file.path) !== file.sha256);
    await writeZip(
      join(publishDir, deltaName + WRITING),
      changed.map((file) => entry(file.path)),
      { time },
    );
    delta = {
      ...(await describe(join(publishDir, deltaName + WRITING), deltaName)),
      from: base.version,
      fromBuiltAt: base.builtAt,
    };
  }

  const manifest = {
    product: '风',
    version: info.version,
    builtAt: info.builtAt,
    commit: info.commit,
    executable: MAIN_EXE,
    files,
    full,
    delta,
    ...(skipFull ? { deltaOnly: true } : {}),
    notes,
  };
  if (parseReleaseManifest(manifest) === null) throw new Error('写出来的更新清单过不了校验');

  // 上一版挪进「历史」：只有自带完整包的上一版才归档进「历史」（纯差量测试版不占历史名额，免得冲掉正式底版）。
  // 本次复用上一版完整包时用硬链接放进「历史」，把 publishDir 里被复用的完整包留在原地；非复用时直接改名过去。
  if (previous !== null && previous.deltaOnly !== true) {
    const historyDir = join(
      publishDir,
      RELEASE_HISTORY_DIR,
      `${previous.version}-${stamp(previous.builtAt)}`,
    );
    await rm(historyDir, { recursive: true, force: true });
    await mkdir(historyDir, { recursive: true });
    const prevFullSrc = join(publishDir, previous.full.name);
    const prevFullDst = join(historyDir, previous.full.name);
    if (skipFull) {
      await linkOrCopyIfExists(prevFullSrc, prevFullDst);
    } else {
      await rename(prevFullSrc, prevFullDst).catch(() => undefined);
    }
    await rename(join(publishDir, RELEASE_MANIFEST_NAME), join(historyDir, RELEASE_MANIFEST_NAME));
    await pruneHistory(join(publishDir, RELEASE_HISTORY_DIR), keep);
  }
  if (!skipFull) {
    await rename(join(publishDir, fullName + WRITING), join(publishDir, fullName));
  }
  if (delta !== null)
    await rename(join(publishDir, delta.name + WRITING), join(publishDir, delta.name));
  const manifestPath = join(publishDir, RELEASE_MANIFEST_NAME);
  await writeFile(manifestPath + WRITING, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(manifestPath + WRITING, manifestPath);

  // 清单没点名的包都是没用的了（上一版的差量包、半路失败留下的），删掉，不留着干扰。
  const keepNames = new Set([full.name, delta?.name, RELEASE_MANIFEST_NAME, RELEASE_HISTORY_DIR]);
  for (const name of await readdir(publishDir)) {
    if (!keepNames.has(name) && name.endsWith('.zip'))
      await rm(join(publishDir, name), { force: true });
  }
  return manifest;
}
