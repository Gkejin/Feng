import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 打包后风执行器的家（FENG_HOME）在数据文件夹的「设置」下（位置由 data-root.ts 定）：
 * 程序文件夹里那份在只读的包里，会话记录写不进去、系统提示词改不了；配置和会话删了也回不来，不放「缓存」。
 * 开发时不设，风照旧用仓库里的 apps/风/。
 */

/** 随包带的默认文件，第一次打开时补进风的家；目录连同下面各层一起补。 */
const DEFAULT_ENTRIES = ['设置.json', '系统提示词.json', 'MCP服务器.json', '系统提示词'] as const;

/**
 * 风自带的技能（「改风」）：每次打开都换成随包那份，新版改了技能跟着换；用户自己的技能放「我的」里。
 */
const BUILTIN_SKILLS = ['技能/改风'] as const;

/**
 * 把随包默认补进风的家：缺哪份补哪份，已有的一律不动（用户改过的设置和系统提示词都留着）。
 * 只用逐层 readdirSync、statSync、readFileSync：默认在 app.asar 里，这几个 Electron 都认。
 * 返回补进去的相对路径。
 */
export function seedFengHome(home: string, defaultsDir: string): string[] {
  const added: string[] = [];
  const copyMissing = (relative: string): void => {
    const from = join(defaultsDir, relative);
    if (!existsSync(from)) return;
    const to = join(home, relative);
    if (statSync(from).isDirectory()) {
      mkdirSync(to, { recursive: true });
      for (const name of readdirSync(from)) copyMissing(join(relative, name));
      return;
    }
    if (existsSync(to)) return;
    writeFileSync(to, readFileSync(from));
    added.push(relative);
  };
  const refresh = (relative: string): void => {
    const from = join(defaultsDir, relative);
    if (!existsSync(from)) return;
    const to = join(home, relative);
    if (statSync(from).isDirectory()) {
      mkdirSync(to, { recursive: true });
      for (const name of readdirSync(from)) refresh(join(relative, name));
      return;
    }
    const next = readFileSync(from);
    if (existsSync(to) && readFileSync(to).equals(next)) return;
    writeFileSync(to, next);
    added.push(relative);
  };
  mkdirSync(home, { recursive: true });
  upgradePrompts(home, defaultsDir, added);
  for (const entry of DEFAULT_ENTRIES) copyMissing(entry);
  for (const entry of BUILTIN_SKILLS) refresh(entry);
  return added;
}

/** 系统提示词的出厂那份放在这里，「恢复默认」从这里取。 */
const PROMPT_DIR = '系统提示词';
const PROMPT_DEFAULT_DIR = join(PROMPT_DIR, '默认');

/**
 * 新版改了出厂的系统提示词：风的家里那份「默认」换成新的（恢复默认才拿得到新版）；
 * 正文和旧「默认」一字不差的（用户没改过）跟着换成新版，用户改过的正文留着不动。
 */
function upgradePrompts(home: string, defaultsDir: string, added: string[]): void {
  const fromDir = join(defaultsDir, PROMPT_DEFAULT_DIR);
  if (!existsSync(fromDir) || !statSync(fromDir).isDirectory()) return;
  for (const name of readdirSync(fromDir)) {
    const from = join(fromDir, name);
    if (!statSync(from).isFile()) continue;
    const oldDefault = join(home, PROMPT_DEFAULT_DIR, name);
    if (!existsSync(oldDefault)) continue;
    const next = readFileSync(from);
    const previous = readFileSync(oldDefault);
    if (previous.equals(next)) continue;
    const live = join(home, PROMPT_DIR, name);
    if (existsSync(live) && readFileSync(live).equals(previous)) {
      const shipped = join(defaultsDir, PROMPT_DIR, name);
      writeFileSync(live, existsSync(shipped) ? readFileSync(shipped) : next);
      added.push(join(PROMPT_DIR, name));
    }
    writeFileSync(oldDefault, next);
    added.push(join(PROMPT_DEFAULT_DIR, name));
  }
}
