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
 * 拼卡首规矩（口径照派满风 cardOf，对照表见 docs/诊断/内置派活收编派满风缺口.md「卡开头加的规矩」行）：
 * 所有成员的卡开头都加统一规矩：交回第一行写「状态：做完」或「状态：没做完：原因」、做完写提交号；
 * 有写范围（task.writeScope 非空且 task.readOnly 不是 true）的再加提交规矩——只用
 * git commit -m "<说明>" -- <文件> 提交、不 git add；碰到 .git/index.lock 被占，先看有没有 git 进程在跑，
 * 没有 git 进程且锁文件修改时间超过 2 分钟（死掉的 git 留下的死锁）就把锁送回收站再提交，
 * 有 git 进程在跑才照旧每 15 秒重试、最多等 10 分钟、不删锁；
 * 不启动、不操作浏览器；删文件一律送回收站（附 Windows 自带 FileSystem + SendToRecycleBin 的写法，
 * 不写本机脚本路径），只有测试代码自己建的临时目录由测试收尾时自己删；单测只跑改动碰到的文件，
 * 不跑整个 tests/unit，不跑全量端到端。
 * 只读件（writeScope 空或 readOnly）不加提交那句；Marvis 另加「先读 AGENTS.md」（现有那句）。
 * task：{ cwd?, exists?, writeScope?, readOnly? }；cwd/exists 给 Marvis 那句用，缺了就不加。
 */
export async function cardWithRules(memberId, card, task) {
  const readOnly =
    task?.readOnly === true || (Array.isArray(task?.writeScope) && task.writeScope.length === 0);
  const head = ['交回第一行写「状态：做完」或「状态：没做完：原因」，做完写提交号。'];
  if (!readOnly) {
    head.push(
      `只用 git commit -m "<说明>" -- <文件> 提交、不 git add；碰到 .git/index.lock 被占，先看有没有 git 进程在跑（tasklist | findstr /i git）：没有 git 进程、锁文件修改时间又超过 ${STALE_INDEX_LOCK_MINUTES} 分钟，就是死掉的 git 留下的死锁，先把锁送回收站再照原样提交（${recycleIndexLockCommand()}）；有 git 进程在跑才照旧每 15 秒重试一次、最多等 10 分钟，不删锁。`,
    );
  }
  head.push('不启动、不操作浏览器（Chrome、Edge），浏览器没开就在交回写卡住。');
  head.push(
    "删文件一律送回收站，不用 rm、del、Remove-Item、rimraf；只有测试代码自己建的临时目录由测试收尾时自己删。送法：PowerShell 先 Add-Type -AssemblyName Microsoft.VisualBasic，再用 [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删文件、DeleteDirectory('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删目录。",
  );
  head.push('单测只跑改动碰到的文件，不跑整个 tests/unit，不跑全量端到端。');
  let text = `${head.join('\n')}\n${card}`;
  if (typeof task?.cwd === 'string' && task.cwd !== '') {
    const exists = typeof task?.exists === 'function' ? task.exists : async () => false;
    text = await withProjectRulesCard(text, memberId, task.cwd, exists);
  }
  return text;
}
