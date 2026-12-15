import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * 端到端起应用用的临时目录，固定几格轮流用（用户要求省硬盘）：不再每起一次就在系统临时目录
 * 新建 pa-e2e-data-* 这一串、跑完再删。每个并行工位（Playwright 的 TEST_PARALLEL_INDEX）按
 * 「这条用例里第几次全新起应用」用一格：w<工位>-<第几次>。同一个工位的用例一条接一条跑，
 * 下一条用同一格时先停掉上一条留在格里的后台，再清空重用；跑完不删，留到下次清空。
 *
 * 一格里放：data（数据文件夹）、startmenu（开始菜单）、clean（会话清理隔离目录）、
 * dispatch（派活配置副本）、feng（风根目录夹具）。根目录名不带 pa-e2e- 前缀，
 * 整轮收尾扫临时目录（e2eTempDirs.mjs）不会把它当残留删掉。
 */
export const SLOT_ROOT_NAME = 'feng-e2e-slots';

/** 一格里各放什么。 */
export const SLOT_PARTS = Object.freeze({
  data: 'data',
  startMenu: 'startmenu',
  clean: 'clean',
  dispatch: 'dispatch',
  feng: 'feng',
});

export function slotRoot(root = tmpdir()) {
  return join(root, SLOT_ROOT_NAME);
}

/** 工位号只认非负整数，别的（没设、写坏）按 0。 */
function workerOf(worker) {
  const value = Number(worker);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

/** 第几个工位、这条用例里第几次全新起应用 → 那一格的目录。 */
export function slotDir(worker, launch, root = tmpdir()) {
  const index = Number.isInteger(launch) && launch > 0 ? launch : 1;
  return join(slotRoot(root), `w${workerOf(worker)}-${index}`);
}

/** 数据文件夹是不是某一格里的 data：是就回那一格，重启类用例拿同一个数据文件夹再起时复用同一格。 */
export function slotOfDataDir(dataDir, root = tmpdir()) {
  if (typeof dataDir !== 'string' || dataDir === '') return null;
  const full = resolve(dataDir);
  if (basename(full) !== SLOT_PARTS.data) return null;
  const slot = dirname(full);
  return resolve(dirname(slot)) === resolve(slotRoot(root)) ? slot : null;
}

/** 一格的主格被占着时最多再试几个备用格（w0-1~2 …）。 */
export const SLOT_ALTERNATES = 8;

/** 谁在用这一格：放在格旁边（格里的东西每次整格清空），内容是占用它的工位进程号。 */
function ownerFile(dir) {
  return `${dir}.owner`;
}

function readOwner(dir) {
  try {
    const pid = Number(readFileSync(ownerFile(dir), 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * 认领一格：同一台机器上可能有几个会话同时跑端到端，工位号都从 0 数，固定格会撞上。
 * 主格没人占、是自己占的、或占着的进程已经没了，就记上自己用它；被别的活进程占着就换备用格，
 * 不去清别人正在用的格、更不停别人格里的应用。备用格都被占就抛。
 */
export function claimSlotDir(
  worker,
  launch,
  { pid = process.pid, isAlive = pidAlive, root = tmpdir() } = {},
) {
  const first = slotDir(worker, launch, root);
  mkdirSync(slotRoot(root), { recursive: true });
  for (let n = 1; n <= SLOT_ALTERNATES; n += 1) {
    const dir = n === 1 ? first : `${first}~${String(n)}`;
    const owner = readOwner(dir);
    if (owner !== null && owner !== pid && isAlive(owner)) continue;
    writeFileSync(ownerFile(dir), String(pid));
    // 两个进程同时认同一格：后写的赢，先写的读回来不是自己就换下一格。
    if (readOwner(dir) === pid) return dir;
  }
  throw new Error(
    `端到端固定格 ${first} 和 ${String(SLOT_ALTERNATES - 1)} 个备用格都被别的进程占着`,
  );
}

/**
 * 清空一格再用：调用方先停掉格里上次留下的后台（它占着数据文件夹就删不掉），
 * 这里整格删掉重建，各部分的目录建好。删不掉就抛，让用例当场报，不在脏格里跑。
 */
export function resetSlot(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  for (const part of Object.values(SLOT_PARTS)) mkdirSync(join(dir, part), { recursive: true });
  return dir;
}

/** 固定测试数据放这里：跟固定格一样不带 pa-e2e- 前缀，整轮收尾不删，下次接着用。 */
export const FIXTURE_ROOT_NAME = 'feng-e2e-fixtures';
const FIXTURE_MARK = '.fixture-hash';

function hashOf(files) {
  const hash = createHash('sha256');
  for (const name of Object.keys(files).sort()) hash.update(`${name}\0${files[name]}\0`);
  return hash.digest('hex');
}

/** 文件夹里正好是这些文件、内容一字不差（标记文件除外）。 */
function sameFiles(dir, files) {
  const names = readdirSync(dir).filter((name) => name !== FIXTURE_MARK);
  if (names.length !== Object.keys(files).length) return false;
  return names.every(
    (name) => Object.hasOwn(files, name) && readFileSync(join(dir, name), 'utf8') === files[name],
  );
}

/**
 * 有复用价值的测试数据做成固定的一份留着（用户要求省硬盘、省时间）：同名同内容就直接用上次那份，
 * 测试改了数据（内容变了）或上次被动过（文件对不上）才整份删掉重建。只放平铺的文本文件；
 * 用例只能读它，不能往里写，要写的东西放固定格。
 */
export function fixedFixture(name, files, root = tmpdir()) {
  const dir = join(root, FIXTURE_ROOT_NAME, name);
  const hash = hashOf(files);
  const mark = join(dir, FIXTURE_MARK);
  try {
    if (readFileSync(mark, 'utf8') === hash && sameFiles(dir, files)) return dir;
  } catch {
    // 还没建过或标记读不出：往下重建。
  }
  if (existsSync(dir))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  writeFileSync(mark, hash);
  return dir;
}
