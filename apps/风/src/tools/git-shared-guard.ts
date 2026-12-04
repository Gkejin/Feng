/**
 * 共用工作区保护：拦下会冲掉别人改动的 git 命令。
 *
 * 几个辅助蜂群同时在同一个工作区干活，git reset / checkout / switch / restore /
 * stash / clean 会把别人没提交的改动一起还原。要撤自己的改动，只把自己的文件改回去；
 * 提交只按路径 git commit。这里在真正 spawn 之前挡回去，不碰仓库也不产生输出。
 */

/** 拦下时回给模型的一句话，指向派活固定规矩.txt 的共用工作区那条。 */
export const SHARED_GIT_GUARD_MESSAGE =
  '共用工作区里不跑 git reset、git checkout、git switch、git restore、git stash、git clean；要撤自己的改动，只把自己的文件改回去；提交只用 git commit -m <说明> -- <改过的文件>，新文件先 git add -N -- <文件>。';

export type SharedGitCheck =
  { readonly verdict: 'allow' } | { readonly verdict: 'block'; readonly reason: string };

const block = (reason: string): SharedGitCheck => ({ verdict: 'block', reason });
const allow: SharedGitCheck = { verdict: 'allow' };

/**
 * 会动到别人改动的六种 git 子命令。允许 git -C <路径> / git -c <键值> 这类前缀，
 * 子命令必须独立成词（git reset-hard 之类不算）。git.exe 也一起认。
 * git stash list / git stash show 只读不还原，放行；git stash 其余用法照拦（2026-11-24）。
 */
const DANGEROUS_GIT_RE =
  /\bgit(?:\.exe)?\s+(?:-[cC]\s+\S+\s+)*\b(reset|checkout|switch|restore|stash(?!\s+(?:list|show)\b)|clean)\b/i;

/** 引号里的话和行内注释都不是真正执行的命令；整段替换成占位词，免得 echo/grep 里的字被误判。 */
function executableCommandText(command: string): string {
  const lines = String(command ?? '').split(/\r?\n/);
  return lines
    .map((line) => {
      let out = '';
      let quote: string | null = null;
      for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (quote) {
          if (c === quote) quote = null;
          if (c === '\\') i += 1;
          continue;
        }
        if (c === '#') break;
        if (c === "'" || c === '"' || c === '`') {
          quote = c;
          out += ' Q ';
          continue;
        }
        out += c;
      }
      return out;
    })
    .join('\n');
}

/** 执行前检查一条命令：命中那六种子命令就拦，其余放行。 */
export function checkSharedWorkspaceGitCommand(command: string): SharedGitCheck {
  const match = DANGEROUS_GIT_RE.exec(executableCommandText(command));
  return match ? block(`git ${(match[1] ?? '').toLowerCase()} 会冲掉别人没提交的改动`) : allow;
}
