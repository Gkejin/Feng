/**
 * 共用工作区保护：拦下会冲掉别人改动的 git 命令。
 *
 * 几个辅助蜂群同时在同一个工作区干活，git reset / checkout / switch / restore /
 * stash / clean 会把别人没提交的改动一起还原。要撤自己的改动，只把自己的文件改回去；
 * 提交只按路径 git commit。这里在真正 spawn 之前挡回去，不碰仓库也不产生输出。
 *
 * 套壳、引号、别名、全局选项、续行都会先展开再看子命令；看不出真正跑什么也拦。
 */

import { parseShellCommand } from './shell-words.ts';

/** 拦下时回给模型的一句话，指向派活固定规矩.txt 的共用工作区那条。 */
export const SHARED_GIT_GUARD_MESSAGE =
  '共用工作区里不跑 git reset、git checkout、git switch、git restore、git stash、git clean；要撤自己的改动，只把自己的文件改回去；提交只用 git commit -m <说明> -- <改过的文件>，新文件先 git add -N -- <文件>。';

export type SharedGitCheck =
  { readonly verdict: 'allow' } | { readonly verdict: 'block'; readonly reason: string };

type GitVerdict =
  | { readonly kind: 'allow' }
  | { readonly kind: 'block'; readonly subcommand: string }
  | { readonly kind: 'unsure' };

const block = (reason: string): SharedGitCheck => ({ verdict: 'block', reason });
const allow: SharedGitCheck = { verdict: 'allow' };

/** 会动到别人改动的六种 git 子命令。 */
const DANGEROUS_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'reset',
  'checkout',
  'switch',
  'restore',
  'clean',
]);
/** git stash 的这两个用法只读，其余（pop / apply / push / drop / clear / 单独 stash）照拦。 */
const READ_ONLY_GIT_STASH_SUBCOMMANDS: ReadonlySet<string> = new Set(['list', 'show']);
/** git 的全局选项里要吃掉后面一个词（--xxx=值 的写法自己带值）。 */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(['--git-dir', '--work-tree', '--namespace']);
/** git 的全局开关，后面紧跟子命令；--no-pager 也在这里。 */
const GIT_FLAG_OPTIONS: ReadonlySet<string> = new Set([
  '-p',
  '-P',
  '-h',
  '--paginate',
  '--no-pager',
  '--bare',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-optional-locks',
  '--version',
  '--help',
  '--html-path',
  '--man-path',
  '--info-path',
]);
/** 别名最多顺着解几层；成环或超深按拿不准处理。 */
const MAX_ALIAS_DEPTH = 8;

/** 记住 -c alias.X=Y 定义的别名；只认别名配置，其余 -c 键值不管。 */
function rememberAlias(aliases: Map<string, string>, config: string): void {
  const match = /^alias\.([^=]+)=(.*)$/is.exec(config);
  if (match === null) return;
  const name = (match[1] ?? '').toLowerCase();
  if (name === '') return;
  aliases.set(name, match[2] ?? '');
}

/** 沿 -c 定义的别名解到真正的子命令；! 开头的 shell 别名和变量替换看不透，按拿不准处理。 */
function resolveGitAlias(
  aliases: ReadonlyMap<string, string>,
  subcommand: string,
  rest: readonly string[],
): readonly string[] | null {
  let words: string[] = [subcommand, ...rest];
  const seen = new Set<string>();
  for (let depth = 0; depth < MAX_ALIAS_DEPTH; depth += 1) {
    const head = (words[0] ?? '').toLowerCase();
    if (head === '') return null;
    const alias = aliases.get(head);
    if (alias === undefined) return words;
    if (seen.has(head)) return null;
    seen.add(head);
    const value = alias.trim();
    if (value === '' || value.startsWith('!') || /[$%`]/.test(value)) return null;
    words = [...value.split(/\s+/).filter((part) => part !== ''), ...words.slice(1)];
  }
  return null;
}

/** 拿到子命令后判危险；git stash 只读的 list / show 放行，单独的 git stash 照拦。 */
function judgeSubcommand(
  aliases: ReadonlyMap<string, string>,
  subcommand: string | undefined,
  rest: readonly string[],
): GitVerdict {
  if (subcommand === undefined) return { kind: 'allow' };
  const resolved = resolveGitAlias(aliases, subcommand, rest);
  if (resolved === null) return { kind: 'unsure' };
  const name = (resolved[0] ?? '').toLowerCase();
  if (name === '') return { kind: 'unsure' };
  if (DANGEROUS_GIT_SUBCOMMANDS.has(name)) return { kind: 'block', subcommand: name };
  if (name === 'stash') {
    const next = (resolved[1] ?? '').toLowerCase();
    return READ_ONLY_GIT_STASH_SUBCOMMANDS.has(next)
      ? { kind: 'allow' }
      : { kind: 'block', subcommand: name };
  }
  return { kind: 'allow' };
}

/**
 * 一条 git 语句分类：跳过 -C 路径、-c 键值、--no-pager 等全局选项后取子命令；
 * -c alias.X=Y 定义的别名按 Y 判；没见过的选项按拿不准处理，不猜它是安全的。
 */
function classifyGit(words: readonly string[]): GitVerdict {
  const aliases = new Map<string, string>();
  let index = 1;
  while (index < words.length) {
    const token = words[index] ?? '';
    if (token === '') {
      index += 1;
      continue;
    }
    if (token === '--') {
      return judgeSubcommand(aliases, words[index + 1], words.slice(index + 2));
    }
    if (token === '-c' || token === '-C') {
      const value = words[index + 1];
      if (value === undefined) return { kind: 'unsure' };
      if (token === '-c') rememberAlias(aliases, value);
      index += 2;
      continue;
    }
    if (token.startsWith('-c') && token.length > 2) {
      rememberAlias(aliases, token.slice(2));
      index += 1;
      continue;
    }
    if (token.startsWith('-C') && token.length > 2) {
      index += 1;
      continue;
    }
    if (token.startsWith('--')) {
      const equals = token.indexOf('=');
      const name = equals === -1 ? token : token.slice(0, equals);
      // --config-env 从环境变量取值，这个别名到底是什么在这里看不出来。
      if (name === '--config-env') return { kind: 'unsure' };
      if (GIT_VALUE_OPTIONS.has(name)) {
        if (equals !== -1) {
          index += 1;
          continue;
        }
        if (words[index + 1] === undefined) return { kind: 'unsure' };
        index += 2;
        continue;
      }
      if (GIT_FLAG_OPTIONS.has(name)) {
        index += 1;
        continue;
      }
      return { kind: 'unsure' };
    }
    if (token.startsWith('-')) {
      if (GIT_FLAG_OPTIONS.has(token)) {
        index += 1;
        continue;
      }
      return { kind: 'unsure' };
    }
    return judgeSubcommand(aliases, token, words.slice(index + 1));
  }
  return { kind: 'allow' };
}

/** 执行前检查一条命令：套壳和续行都展开后按子命令判，拿不准的按危险处理。 */
export function checkSharedWorkspaceGitCommand(command: string): SharedGitCheck {
  const parsed = parseShellCommand(command);
  if (parsed.ambiguous) {
    return block('命令写法看不出真正跑的是什么，按会冲掉别人没提交的改动处理');
  }
  for (const statement of parsed.statements) {
    if (statement.command !== 'git') continue;
    const verdict = classifyGit(statement.words);
    if (verdict.kind === 'block') {
      return block(`git ${verdict.subcommand} 会冲掉别人没提交的改动`);
    }
    if (verdict.kind === 'unsure') {
      return block('git 的选项或别名拿不准，按会冲掉别人没提交的改动处理');
    }
  }
  return allow;
}
