/**
 * 出发布里和文件打交道的几步：列「程序」里的文件 → 写完整包和差量包 → 把上一版挪进「历史」→ 最后写清单。
 * 清单最后写：更新程序读到清单时，它点名的包一定已经在了。scripts/build-release.mjs 调它，单测拿临时文件夹测。
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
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

async function describe(path, name) {
  return { name, size: (await stat(path)).size, sha256: await sha256Of(path) };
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
 * 返回写好的清单。
 */
export async function writeRelease({ programDir, publishDir, info, notes, keep = KEEP_HISTORY }) {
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
  const time = new Date(info.builtAt);
  const entry = (path) => ({
    name: `${PROGRAM_DIR}/${path}`,
    path: join(programDir, ...path.split('/')),
  });
  const fullEntry = (path) => ({
    name: `${FULL_PACKAGE_DIR}/${PROGRAM_DIR}/${path}`,
    path: join(programDir, ...path.split('/')),
  });

  const fullName = `Feng-${info.version}-win-x64.zip`;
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
  const full = await describe(join(publishDir, fullName + WRITING), fullName);

  let delta = null;
  if (previous !== null) {
    const before = new Map(previous.files.map((file) => [file.path, file.sha256]));
    const changed = files.filter((file) => before.get(file.path) !== file.sha256);
    const deltaName = `Feng-${info.version}-from-${previous.version}.zip`;
    await writeZip(
      join(publishDir, deltaName + WRITING),
      changed.map((file) => entry(file.path)),
      { time },
    );
    delta = {
      ...(await describe(join(publishDir, deltaName + WRITING), deltaName)),
      from: previous.version,
      fromBuiltAt: previous.builtAt,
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
    notes,
  };
  if (parseReleaseManifest(manifest) === null) throw new Error('写出来的更新清单过不了校验');

  // 上一版挪进「历史」：清单和完整包改名过去（同一块盘上只是改名，不多写一份）；它的差量包只对它的底版有用，删掉。
  if (previous !== null) {
    const historyDir = join(
      publishDir,
      RELEASE_HISTORY_DIR,
      `${previous.version}-${stamp(previous.builtAt)}`,
    );
    await rm(historyDir, { recursive: true, force: true });
    await mkdir(historyDir, { recursive: true });
    await rename(join(publishDir, previous.full.name), join(historyDir, previous.full.name)).catch(
      () => undefined,
    );
    await rename(join(publishDir, RELEASE_MANIFEST_NAME), join(historyDir, RELEASE_MANIFEST_NAME));
    await pruneHistory(join(publishDir, RELEASE_HISTORY_DIR), keep);
  }
  await rename(join(publishDir, fullName + WRITING), join(publishDir, fullName));
  if (delta !== null)
    await rename(join(publishDir, delta.name + WRITING), join(publishDir, delta.name));
  const manifestPath = join(publishDir, RELEASE_MANIFEST_NAME);
  await writeFile(manifestPath + WRITING, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(manifestPath + WRITING, manifestPath);

  // 清单没点名的包都是没用的了（上一版的差量包、半路失败留下的），删掉，不留着干扰。
  const keepNames = new Set([fullName, delta?.name, RELEASE_MANIFEST_NAME, RELEASE_HISTORY_DIR]);
  for (const name of await readdir(publishDir)) {
    if (!keepNames.has(name) && name.endsWith('.zip'))
      await rm(join(publishDir, name), { force: true });
  }
  return manifest;
}
