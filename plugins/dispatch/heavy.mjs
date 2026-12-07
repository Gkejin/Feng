/**
 * 认重活：会拉起整套界面跑测试的件（端到端、playwright、verify:e2e 这些）和出测试版的件，
 * 跑起来时别的会话都得让路。判法照派满风的 e2eMode（t647、2026-12-05 对齐）：
 * 先把「不跑端到端」这类禁令去掉再认，只认 Feng 仓库的件；只认「要跑」的信号
 * （步骤、验收、补充里有跑的命令，标题写明端到端，写范围碰到 tests/e2e/），
 * 只在补充或步骤里引用 .spec.ts 文件名、行号的不算重活。
 * '独占'：要改 tests/e2e/ 以外的代码再跑的这类件，轮到它得等在跑的都交回；
 * '副本'：只读或验收类，一次也只跑一件；'副本写'：只改 tests/e2e/ 的改写件，一次也只跑一件但不独占（不挡轻活）；null：不是重活。
 */

/** 这件活是不是在 Feng 仓库里干：repoPath 没写按 Feng 算。 */
export const inFengRepo = (task) =>
  String(task?.repoPath || '开源项目/Feng')
    .replace(/\\/g, '/')
    .includes('开源项目/Feng');

/** 只读或标题带「验收」的算副本，其余算独占。 */
const isCopy = (task) => task?.readOnly === true || /验收/u.test(String(task?.title ?? ''));

/** 写范围全在 tests/e2e/ 下：只碰端到端用例，不碰界面和后端源码，可以放进副本里改、跑、提交。 */
const writesOnlyE2e = (task) => {
  const scope = (Array.isArray(task?.writeScope) ? task.writeScope : []).map((path) =>
    String(path).replace(/\\/g, '/'),
  );
  return scope.length > 0 && scope.every((path) => path.startsWith('tests/e2e/'));
};

/** 写范围碰到 tests/e2e/ 下的用例：算要跑端到端（不认 .spec.ts 文件名本身）。 */
const touchesE2eScope = (task) =>
  (Array.isArray(task?.writeScope) ? task.writeScope : []).some((path) =>
    /(^|\/)tests\/e2e\//u.test(String(path).replace(/\\/g, '/')),
  );

/**
 * 「不跑端到端」「不要跑全量端到端」「不用带端到端」这类禁令拼好整段后先去掉再判，
 * 免得卡里写了「不跑全量端到端」反而被当成重活（2026-12-03 t461–t463）。
 */
const BAN = /不(?:要|用)?(?:跑|带)[^。；，\n]*端到端/gu;
const stripBan = (value) => String(value).replace(BAN, '');

/**
 * 要跑端到端的命令：步骤、验收、补充里写这些才算要跑（2026-12-05）。
 * 只认「要跑」的信号：playwright、verify:e2e、verify:visual、pack:发布、出测试版、跑…端到端 这些；
 * 只在补充里引用 .spec.ts 文件名、步骤里只当出处的行号不算（t810、t819 因此各等了 70 多和 106 分钟）。
 */
const HEAVY_HINT =
  /playwright|verify:e2e|verify:visual|visual:update|verify:leak|verify:发布|pack:发布|出测试版|跑(?!的)[^。；，\n]*(?:端到端|\.spec\.ts)/u;

/**
 * @param {*} task
 * @returns {string|null}
 */
export function heavyModeOf(task) {
  // 显式字段 heavy 优先：false 一律按普通件（不判重活，写范围碰到提交钩子文件也不独占，见 center-dispatch）；
  // true 按只读/验收判副本、只改 tests/e2e 的判副本写、其余独占；老说法 '独占'/'副本' 也照写；没写才回去照文字认。
  const explicit = task?.heavy;
  if (explicit === false) return null;
  if (explicit === true) return isCopy(task) ? '副本' : writesOnlyE2e(task) ? '副本写' : '独占';
  if (explicit === '独占' || explicit === '副本' || explicit === '副本写') return explicit;
  if (!inFengRepo(task)) return null;
  const steps = Array.isArray(task?.steps) ? task.steps.join('\n') : String(task?.steps ?? '');
  const cmdText = [task?.title, task?.notes, steps, task?.verify]
    .filter((value) => value != null)
    .map(stripBan)
    .join('\n');
  const runsE2e =
    HEAVY_HINT.test(cmdText) ||
    /端到端/u.test(stripBan(task?.title ?? '')) ||
    touchesE2eScope(task);
  if (!runsE2e) return null;
  if (isCopy(task)) return '副本';
  return writesOnlyE2e(task) ? '副本写' : '独占';
}
