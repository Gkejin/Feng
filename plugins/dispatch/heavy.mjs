/**
 * 认重活：会拉起整套界面跑测试的件（端到端、playwright、verify:e2e 这些）和出测试版的件，
 * 跑起来时别的会话都得让路。判法照派满风的 e2eMode（t647）：标题、补充、步骤、验收一起看，
 * 先把「不跑端到端」这类禁令去掉再认，只认 Feng 仓库的件；再加「出测试版」。
 * '独占'：改代码的这类件，轮到它得等在跑的都交回；'副本'：只读或验收类，一次也只跑一件；null：不是重活。
 */

/** 这件活是不是在 Feng 仓库里干：repoPath 没写按 Feng 算。 */
const inFengRepo = (task) =>
  String(task?.repoPath || '开源项目/Feng')
    .replace(/\\/g, '/')
    .includes('开源项目/Feng');

/** 只读或标题带「验收」的算副本，其余算独占。 */
const isCopy = (task) => task?.readOnly === true || /验收/u.test(String(task?.title ?? ''));

/**
 * 「不跑端到端」「不要跑全量端到端」「不用带端到端」这类禁令拼好整段后先去掉再判，
 * 免得卡里写了「不跑全量端到端」反而被当成重活（2026-12-03 t461–t463）。
 */
const BAN = /不(?:要|用)?(?:跑|带)[^。；，\n]*端到端/gu;

/** 会拉起整套界面测试或出测试版的记号。 */
const HEAVY_HINT = /\.spec\.ts|pack:发布|端到端|playwright|verify:e2e|verify:visual|出测试版/u;

/**
 * @param {*} task
 * @returns {string|null}
 */
export function heavyModeOf(task) {
  // 显式字段 heavy 优先：布尔以它为准（true 按只读/验收判副本，其余独占；false 不是重活），
  // 老说法 '独占'/'副本' 也照写；没写才回去照文字认。
  const explicit = task?.heavy;
  if (typeof explicit === 'boolean') return explicit ? (isCopy(task) ? '副本' : '独占') : null;
  if (explicit === '独占' || explicit === '副本') return explicit;
  if (!inFengRepo(task)) return null;
  const steps = Array.isArray(task?.steps) ? task.steps.join('\n') : String(task?.steps ?? '');
  const text = [task?.title, task?.notes, steps, task?.verify]
    .filter((value) => value != null)
    .join('\n')
    .replace(BAN, '');
  if (!HEAVY_HINT.test(text)) return null;
  return isCopy(task) ? '副本' : '独占';
}
