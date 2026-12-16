/** M9 派活插件：派活卡开头的统一规矩、成员读项目规则的提醒，以及 .git/index.lock 死锁的判定和清锁命令。 */
import { join } from 'node:path';

/**
 * 成员会不会自己读项目规则文件（AGENTS.md）：风、Claude Code、Codex、Antigravity 开会话时自己带；
 * Marvis 不会，派活卡要在开头提醒它先读仓库根的那份。
 */
export const MEMBERS_READ_PROJECT_RULES = {
  feng: true,
  claude: true,
  codex: true,
  antigravity: true,
  marvis: false,
};

/**
 * 拼卡片正文：不会自己读项目规则的成员（Marvis），仓库根有 AGENTS.md 时在卡开头加一句提醒。
 * 风、Claude Code、Codex、Antigravity 自己会读，不加；卡里已经写过 AGENTS.md 的不重复加。
 * exists(path) 由调用方注入：插件里走 ctx.fs，测试里换成假的。
 */
export async function withProjectRulesCard(prompt, memberId, cwd, exists) {
  if (MEMBERS_READ_PROJECT_RULES[memberId] !== false) return prompt;
  if (typeof cwd !== 'string' || cwd === '') return prompt;
  if (prompt.includes('AGENTS.md')) return prompt;
  let hit;
  try {
    hit = (await exists(join(cwd, 'AGENTS.md'))) === true;
  } catch {
    return prompt;
  }
  return hit ? `动手前先读 ${cwd}/AGENTS.md，照里面的规矩做\n${prompt}` : prompt;
}

/** .git/index.lock 的修改时间超过这么久，才算死掉的 git 留下的死锁。 */
const STALE_INDEX_LOCK_MINUTES = 2;
const STALE_INDEX_LOCK_MS = STALE_INDEX_LOCK_MINUTES * 60 * 1000;

/**
 * .git/index.lock 该不该清：没有任何 git 进程在跑，锁文件修改时间又超过 2 分钟，就是死掉的 git 留下的死锁，
 * 清掉再提交；有 git 进程在跑说明有人在正常提交，只能等。
 * gitProcessCount：本机在跑的 git 进程数；lockMtimeMs：锁文件修改时间；nowMs：现在（都是毫秒）。
 * 数不清有没有 git 进程时（传 undefined 或非数字）当作还在跑，不清锁。
 */
export function shouldRecycleIndexLock({ gitProcessCount, lockMtimeMs, nowMs }) {
  if (!Number.isFinite(gitProcessCount) || gitProcessCount > 0) return false;
  if (!Number.isFinite(lockMtimeMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - lockMtimeMs > STALE_INDEX_LOCK_MS;
}

/**
 * 清死锁那条命令：把 .git/index.lock 送回收站，不用 rm / del / Remove-Item 直接删。
 * 只给成员照着跑，风自己不执行；跑之前先按 shouldRecycleIndexLock 判定确实是死锁。
 */
export function recycleIndexLockCommand(lockPath = '.git/index.lock') {
  return `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile((Resolve-Path '${lockPath}').Path,'OnlyErrorDialogs','SendToRecycleBin')`;
}

/**
 * 以下几句口径照派满风 cardOf 的同名常量（对照表见 docs/诊断/内置派活收编派满风缺口.md「卡开头加的规矩」行），
 * 原句里提到本机脚本路径的已去掉，照搬正文。
 */
/** 只读件的规矩：不改文件、不提交、结论写交回；临时文件放系统临时目录用完删。 */
const READONLY_CARD =
  '只读件：不改仓库里的任何文件、不提交，结论只写在交回里（要用的临时文件放系统临时目录、用完删）；仓库 AGENTS.md 里调研结论写进 docs/ 那条对只读件不适用。';
/** 只读件判错前的口径：写明是有意这样的不算错。 */
const READONLY_INTENT =
  '判成错之前先对规格、docs 里的说明、现有单测和注释：写明是有意这样的不算错，另列「按规格如此」。';
/** 改文件的件动手前的口径：要改的行为写明是有意的先别改、停下交回。 */
const INTENT_CHECK =
  '要改的行为如果规格、docs 里的说明、现有单测或注释写明是有意这样的，先别改，停下交回写清冲突。';
/** 改了源码的件提交前跑受影响的单测（vitest related 加按路径载入的测试），带坏范围外的单测不改不提交。 */
const RELATED_TESTS =
  '改了源码的，提交前再跑一遍受影响的单测：npx vitest related <改过的源文件> --run --config config/vitest.config.ts --maxWorkers=2；用 new URL 动态载入的插件它认不出，再用 grep -rlF "<改过的源文件路径>" tests/unit 找出按路径载入它的测试一起跑。这次改动带坏的 0 个才提交（失败的用例读了你改的函数、字段或文案）；别人没提交的改动带来的不算。带坏的测试在写范围里就照新行为改；在写范围外的不改、这次也不提交，停下交回写清是哪个文件哪几例、它断言的是什么。';
/**
 * 挂任务中心上的件用的那一句：这类件在工作副本里做、由任务中心验收后自己提交并回，
 * 卡首不说「提交前」「才提交」（卡尾 center-dispatch.mjs 的 RULES 第 2 条写的是不要提交）。
 * 只把这两处换成「交回前」「才交回」，别的措辞和直派件一致。
 */
const RELATED_TESTS_ON_RETURN = RELATED_TESTS.replace(
  '提交前再跑一遍受影响的单测',
  '交回前再跑一遍受影响的单测',
).replace('0 个才提交', '0 个才交回');
/**
 * 除 Marvis 外的成员：不开浏览器、不点浏览器；浏览器没开就在交回写卡住。
 * Marvis 的本职就是在真实浏览器（Edge）里打开页面、点击、截图，对它加这句会跟卡里的活打架，
 * 所以换成 BROWSER_ALLOW_MARVIS 那句（依据：记忆仓库 CLAUDE.md 边界第 9 条、AI应用专属规则 Claude Code「浏览器操作」）。
 */
const BROWSER_BAN = '不启动、不操作浏览器（Chrome、Edge），浏览器没开就在交回写卡住。';
/** Marvis 的浏览器规矩：放行 Edge，不用 Chrome，不碰 Claude 相关网站，要登录/凭据/验证码/扫码/本人确认就停下。 */
const BROWSER_ALLOW_MARVIS =
  '可以开 Edge、在 Edge 里打开、点击、读页面和截图；不用 Chrome；不开 Claude 相关网站；遇到要登录、填密码或验证码、扫码、本人身份确认就停下，交回写卡住。';
/** 所有件都带：临时脚本放系统临时目录交回前删；脚本和测试不放后台跑。 */
const TEMP_AND_NO_BACKGROUND =
  '自己建的临时脚本和临时文件放系统临时目录，交回前删掉，交回里不留「要不要删」；脚本和测试不放后台跑（不用 nohup、start、末尾 &），不调大 Node 堆上限；一条命令跑超过 8 分钟或卡里停下条件写的时限，停掉它并交回写卡在哪。';
/** 打包/关口/测试版/换版卡追加的本机轻量增量指引：只在命中时注入，不给普通开发卡添冗余。 */
const LOCAL_TEST_BUILD_GUIDANCE =
  '本机测试更新先看仓库根 AGENTS.md 测试版条款：只检改动部分与受影响单测、只用轻量增量 npx pnpm 出测试版出差量包，禁止跑全量单测、全量端到端或重压完整包。';
const LOCAL_TEST_GUIDANCE_TYPE = /打包|关口/u;
const LOCAL_TEST_GUIDANCE_TEXT = /出测试版|换版/u;
const LOCAL_TEST_GUIDANCE_BAN =
  /(?:禁止|严禁|不许|不得|不能|不要|不用|不必|无需|切勿|勿|别|非|不是|不)[^。；，,\n]{0,8}(?:出测试版|换版)/gu;
const FORMAL_RELEASE_BAN =
  /(?:禁止|严禁|不许|不得|不能|不要|不用|不必|无需|切勿|勿|别|非|不是|不)[^。；，,\n]{0,8}(?:正式版|对外发布|推送)/gu;
const FORMAL_RELEASE_HINT = /正式版|对外发布|推送/u;
const CARD_TYPE_LINE = /^\s*(?:任务类型|类型)\s*[：:]\s*(.+)$/u;
const CARD_TITLE_OR_GOAL_LINE =
  /^\s*(?:任务\s+\S+（第\s*\d+\s*版）\s*[：:]|【任务卡】\s*|(?:标题|目标|要做成)\s*[：:])\s*(.+)$/u;

/** 判断是否需要给执行成员在卡头追加本机测试版轻量增量指引（放行正式对外发布卡与普通开发卡）。 */
function needsLocalTestBuildGuidance(card, task) {
  const types = [];
  const titleGoals = [];
  if (typeof task?.taskType === 'string' && task.taskType !== '') types.push(task.taskType);
  if (typeof task?.title === 'string' && task.title !== '') titleGoals.push(task.title);
  if (typeof task?.goal === 'string' && task.goal !== '') titleGoals.push(task.goal);
  for (const line of String(card ?? '').split(/\r?\n/u)) {
    const typeMatch = CARD_TYPE_LINE.exec(line);
    if (typeMatch !== null) types.push(typeMatch[1]);
    const headerMatch = CARD_TITLE_OR_GOAL_LINE.exec(line);
    if (headerMatch !== null) titleGoals.push(headerMatch[1]);
  }
  const metaText = [...types, ...titleGoals].join('\n');
  if (FORMAL_RELEASE_HINT.test(metaText.replace(FORMAL_RELEASE_BAN, ''))) return false;
  if (LOCAL_TEST_GUIDANCE_TYPE.test(types.join('\n'))) return true;
  const targetText = titleGoals.join('\n').replace(LOCAL_TEST_GUIDANCE_BAN, '');
  return LOCAL_TEST_GUIDANCE_TEXT.test(targetText);
}

/**
 * 拼卡首规矩（口径照派满风 cardOf，对照表见 docs/诊断/内置派活收编派满风缺口.md「卡开头加的规矩」行）：
 * 所有成员的卡开头都加统一规矩：交回第一行写「状态：做完」或「状态：没做完：原因」、做完写提交号；
 * 有写范围（task.writeScope 非空且 task.readOnly 不是 true）的再加提交规矩——只用
 * git commit -m "<说明>" -- <文件> 提交、不 git add；碰到 .git/index.lock 被占，先看有没有 git 进程在跑，
 * 没有 git 进程且锁文件修改时间超过 2 分钟（死掉的 git 留下的死锁）就把锁送回收站再提交，
 * 有 git 进程在跑才照旧每 15 秒重试、最多等 10 分钟、不删锁；
 * 不启动、不操作浏览器（Marvis 换成「可以开 Edge…」那句）；删文件一律送回收站（附 Windows 自带 FileSystem + SendToRecycleBin 的写法，
 * 不写本机脚本路径），只有测试代码自己建的临时目录由测试收尾时自己删；单测只跑改动碰到的文件，
 * 不跑整个 tests/unit，不跑全量端到端。
 * 只读件（writeScope 空或 readOnly）不加提交那句，改带只读件规矩和判错前对规格那两句；
 * 有写范围的件加「有意行为先别改、停下交回」和「跑受影响单测」那两句；
 * 挂在任务中心上的件（center 为真）由任务中心验收后自己提交并回，卡首不加提交那句，
 * 受影响单测那句写成「交回前」；经 dispatch_task 直派、没挂中心的照旧加提交那句。
 * 所有件都带临时脚本清理和不放后台跑那句。Marvis 另加「先读 AGENTS.md」（现有那句）。
 * task：{ cwd?, exists?, writeScope?, readOnly?, center? }；cwd/exists 给 Marvis 那句用，缺了就不加。
 */
/**
 * 项目工作台登记过的项目，派活时卡首先说清这是哪个项目、开源还是私人，再附那一类的规矩
 * （开源项目的公开仓库红线、私人项目照 AGENTS.md 办、只读保护）。rules 是 projects:registry
 * rulesForPath 交回的那份；没登记、项目插件没开都是 null，卡首不加。
 */
export function projectRulesLines(rules) {
  if (!isRecordLike(rules) || !Array.isArray(rules.firstLine)) return [];
  const lines = rules.firstLine.filter((line) => typeof line === 'string' && line.trim() !== '');
  if (lines.length === 0) return [];
  const name = typeof rules.name === 'string' && rules.name.trim() !== '' ? rules.name.trim() : '';
  const kind = rules.visibility === 'open-source' ? '开源' : '私人';
  const title =
    name === '' ? `这件活在登记的${kind}项目里：` : `这件活在登记的${kind}项目「${name}」里：`;
  return [title, ...lines];
}

function isRecordLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function cardWithRules(memberId, card, task) {
  const readOnly =
    task?.readOnly === true || (Array.isArray(task?.writeScope) && task.writeScope.length === 0);
  // 挂在任务中心上的件：在工作副本里做、由任务中心验收后自己提交并回，卡首不加提交那句
  const center = task?.center === true;
  const head = [
    ...projectRulesLines(task?.projectRules),
    '交回第一行写「状态：做完」或「状态：没做完：原因」，做完写提交号。',
  ];
  if (readOnly) {
    head.push(READONLY_CARD, READONLY_INTENT);
  } else {
    if (!center) {
      head.push(
        `只用 git commit -m "<说明>" -- <文件> 提交、不 git add；碰到 .git/index.lock 被占，先看有没有 git 进程在跑（tasklist | findstr /i git）：没有 git 进程、锁文件修改时间又超过 ${STALE_INDEX_LOCK_MINUTES} 分钟，就是死掉的 git 留下的死锁，先把锁送回收站再照原样提交（${recycleIndexLockCommand()}）；有 git 进程在跑才照旧每 15 秒重试一次、最多等 10 分钟，不删锁。`,
      );
    }
    head.push(INTENT_CHECK, center ? RELATED_TESTS_ON_RETURN : RELATED_TESTS);
  }
  head.push(memberId === 'marvis' ? BROWSER_ALLOW_MARVIS : BROWSER_BAN);
  head.push(
    "删文件一律送回收站，不用 rm、del、Remove-Item、rimraf；只有测试代码自己建的临时目录由测试收尾时自己删。送法：PowerShell 先 Add-Type -AssemblyName Microsoft.VisualBasic，再用 [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删文件、DeleteDirectory('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删目录。",
  );
  head.push(TEMP_AND_NO_BACKGROUND);
  head.push('单测只跑改动碰到的文件，不跑整个 tests/unit，不跑全量端到端。');
  if (
    needsLocalTestBuildGuidance(card, task) &&
    !String(card ?? '').includes(LOCAL_TEST_BUILD_GUIDANCE)
  ) {
    head.push(LOCAL_TEST_BUILD_GUIDANCE);
  }
  let text = `${head.join('\n')}\n${card}`;
  if (typeof task?.cwd === 'string' && task.cwd !== '') {
    const exists = typeof task?.exists === 'function' ? task.exists : async () => false;
    text = await withProjectRulesCard(text, memberId, task.cwd, exists);
  }
  return text;
}
