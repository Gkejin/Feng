/**
 * 斜杠菜单「技能」一类的数据：「我的」里「技能」文件夹下的技能（记忆插件的 listSkills，和记忆页、风的技能索引同一份）。
 * 经宿主的 memoryCommand 问，记忆插件按 requestId 在 memory/state 事件里回；记忆插件没装、没回话按出错算。
 * 挑中一个：框里写上用哪个技能，把它的 SKILL.md 按本机位置挂成附件，哪个成员都读得到正文。
 */
import { MEMORY_STATE_EVENT, parseMemoryStateEvent } from '@feng/contracts';
import { memoryCommand, messageOf, onPluginEvent, type Attachment } from '@host';

export interface SkillItem {
  readonly name: string;
  readonly path: string;
  readonly description: string;
}

/** 记忆插件这么久没回就按没读到。 */
export const SKILLS_TIMEOUT_MS = 8000;

/** 记忆插件「还没设记忆文件夹」的原因码。 */
const NO_MEMORY_FOLDER = 'memory-rules-path-missing';

let sequence = 0;

/** 收记忆插件回的技能：逐条兜底，名字或位置空的丢掉。 */
export function skillsFrom(raw: unknown): readonly SkillItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SkillItem[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const name = typeof record['name'] === 'string' ? record['name'].trim() : '';
    const path = typeof record['path'] === 'string' ? record['path'].trim() : '';
    if (name === '' || path === '') continue;
    const description = typeof record['description'] === 'string' ? record['description'] : '';
    out.push({ name, path, description });
  }
  return out;
}

export interface SkillsBridge {
  readonly command: (payload: Record<string, unknown>) => Promise<unknown>;
  readonly subscribe: (listener: (event: Record<string, unknown>) => void) => () => void;
  readonly setTimer: (run: () => void, ms: number) => () => void;
}

const HOST_BRIDGE: SkillsBridge = {
  command: memoryCommand,
  subscribe: onPluginEvent,
  setTimer: (run, ms) => {
    const id = window.setTimeout(run, ms);
    return () => window.clearTimeout(id);
  },
};

/** 问一次技能清单；记忆插件报错、没回话都 reject，原因是一句中文。 */
export function fetchSkills(bridge: SkillsBridge = HOST_BRIDGE): Promise<readonly SkillItem[]> {
  sequence += 1;
  const requestId = `chat-skills-${String(sequence)}`;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (): void => {
      done = true;
      stopListen();
      stopTimer();
    };
    const stopListen = bridge.subscribe((event) => {
      if (done || event['type'] !== MEMORY_STATE_EVENT) return;
      const parsed = parseMemoryStateEvent(event);
      if (parsed?.state.requestId !== requestId) return;
      finish();
      const { code, error } = parsed.state;
      // 还没设记忆文件夹：没有放技能的地方，按一个技能都没有算。
      if (code === NO_MEMORY_FOLDER) {
        resolve([]);
        return;
      }
      if (typeof error === 'string' && error !== '') {
        reject(new Error(error));
        return;
      }
      resolve(skillsFrom(parsed.state.skills));
    });
    const stopTimer = bridge.setTimer(() => {
      if (done) return;
      finish();
      reject(new Error('记忆插件没回话'));
    }, SKILLS_TIMEOUT_MS);
    bridge.command({ op: 'listSkills', requestId }).catch((error: unknown) => {
      if (done) return;
      finish();
      reject(new Error(messageOf(error)));
    });
  });
}

/** 按名字和说明筛：去掉空格、不分大小写，包含就留下；没打字全留。 */
export function filterSkills(skills: readonly SkillItem[], keyword: string): readonly SkillItem[] {
  const wanted = keyword.replace(/\s+/gu, '').toLowerCase();
  if (wanted === '') return skills;
  return skills.filter((skill) =>
    [skill.name, skill.description].some((word) =>
      word.replace(/\s+/gu, '').toLowerCase().includes(wanted),
    ),
  );
}

/** 挑中一个技能：换掉「/…」的那句话和挂上的附件。 */
export function skillInsert(skill: SkillItem): {
  readonly text: string;
  readonly file: Attachment;
} {
  return {
    text: `用技能「${skill.name}」：`,
    file: { name: `${skill.name.replace(/[:\]\r\n]/gu, ' ')} 技能说明`, path: skill.path },
  };
}
