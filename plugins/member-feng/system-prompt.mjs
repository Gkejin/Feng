/**
 * 风的系统提示词读写。清单是风根目录的「系统提示词.json」，列出几段正文各在哪个文件，可选「默认」指向出厂那份；
 * 风新开会话时照清单拼，派 Marvis 的脚本也直接读其中「派活固定规矩」那份文件，所以这里只改那些文件，不另存副本。
 * 每段被替换前的正文存进插件自己的数据目录，每段只留一版，用来对比和回到上一版。
 * 文件访问一律经注入的 openFs(允许的目录) 拿到受限的读写口，不直接碰 node:fs。
 * 整份怎么拼（各段、技能索引、段间空行）用契约包的 feng-prompt，和风自己拼的是同一份。
 */
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import {
  FENG_SKILL_FILE,
  FENG_SKILLS_DIR,
  joinSystemPrompt,
  normalizePromptText,
  parseSkillFrontMatter,
  skillIndexText,
} from '@feng/contracts';

export const MANIFEST_FILE = '系统提示词.json';
/** 插件数据目录里存各段上一版的文件：{ 段名: { text, replacedAt, replacedBy } }。 */
export const PREVIOUS_FILE = '系统提示词上一版.json';

const WRITE_OPS = new Set(['set', 'reset', 'restore']);

/** 和风拼提示词时同一个口径：去掉 BOM，换行统一成 LF，去掉首尾空白。 */
export function normalizeText(raw) {
  return normalizePromptText(String(raw));
}

/** 和风会话日志里 systemPrompt.digest 同一算法：sha256 前 12 位，空串记空串。 */
export function digestOf(text) {
  return text === '' ? '' : createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrevious(value) {
  return (
    isRecord(value) &&
    typeof value['text'] === 'string' &&
    value['text'] !== '' &&
    typeof value['replacedAt'] === 'string' &&
    WRITE_OPS.has(value['replacedBy'])
  );
}

function sectionPath(home, file) {
  return isAbsolute(file) ? file : join(home, file);
}

function optionalText(item, key) {
  const value = isRecord(item) ? item[key] : undefined;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** 读清单；格式不对直接报错，原样把原因交给界面。 */
async function readManifest(openFs, home) {
  const manifestPath = join(home, MANIFEST_FILE);
  const fs = openFs([home]);
  if (!(await fs.exists(manifestPath))) {
    throw new Error(`风的根目录里没有 ${MANIFEST_FILE}：${home}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(normalizeText(await fs.readText(manifestPath)));
  } catch (error) {
    throw new Error(
      `${MANIFEST_FILE} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const list = isRecord(parsed) ? parsed['段落'] : undefined;
  if (!Array.isArray(list)) {
    throw new Error(`${MANIFEST_FILE} 缺「段落」数组`);
  }
  return list.map((item, index) => {
    const name = optionalText(item, '名称');
    const file = optionalText(item, '文件');
    if (name === undefined || file === undefined) {
      throw new Error(`${MANIFEST_FILE} 第 ${index + 1} 段要有「名称」和「文件」`);
    }
    const note = optionalText(item, '说明');
    const defaultFile = optionalText(item, '默认');
    return {
      name,
      path: sectionPath(home, file),
      ...(note !== undefined ? { note } : {}),
      ...(defaultFile !== undefined ? { defaultPath: sectionPath(home, defaultFile) } : {}),
    };
  });
}

async function findEntry(openFs, home, name) {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error('要写明改哪一段');
  }
  const entry = (await readManifest(openFs, home)).find((item) => item.name === name.trim());
  if (entry === undefined) {
    throw new Error(`系统提示词里没有「${name.trim()}」这一段`);
  }
  return entry;
}

/** 读一份正文；文件不存在返回 undefined。 */
async function readTextIfExists(openFs, path) {
  const fs = openFs([dirname(path)]);
  return (await fs.exists(path)) ? normalizeText(await fs.readText(path)) : undefined;
}

/** 各段上一版。文件读不了或不是合法 JSON 就当没有：它只是备份，不该挡住读和改。 */
async function readPrevious(openFs, dataDir) {
  if (typeof dataDir !== 'string' || dataDir === '') {
    return {};
  }
  const fs = openFs([dataDir]);
  const file = join(dataDir, PREVIOUS_FILE);
  if (!(await fs.exists(file))) {
    return {};
  }
  try {
    const parsed = JSON.parse(await fs.readText(file));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 先写临时文件再改名换上，中途断电也不会留下半份。 */
async function writePrevious(openFs, dataDir, store) {
  if (typeof dataDir !== 'string' || dataDir === '') {
    throw new Error('插件没拿到数据目录，存不了上一版，这次没改');
  }
  const fs = openFs([dataDir]);
  await fs.mkdir(dataDir, { recursive: true });
  const file = join(dataDir, PREVIOUS_FILE);
  const temp = `${file}.写入中`;
  await fs.writeText(temp, `${JSON.stringify(store, null, 2)}\n`);
  await fs.rename(temp, file);
}

/**
 * 风根目录「技能」下每个子目录的 SKILL.md，再接派活会交给风的额外技能文件夹（「我的」里的「技能」）：
 * 读开头的名字和描述，各文件夹里按目录名排，名字重了只留先列的；读不了的跳过。
 * 和风读技能同一个口径，路径也照风那样拼，预览里的「正文：…」才对得上。
 */
async function readSkills(openFs, home, extraSkillDirs = []) {
  const seen = new Set();
  const skills = [];
  for (const dir of [join(home, FENG_SKILLS_DIR), ...extraSkillDirs]) {
    for (const skill of await readSkillsIn(openFs, dir)) {
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      skills.push(skill);
    }
  }
  return skills;
}

async function readSkillsIn(openFs, dir) {
  const fs = openFs([dir]);
  let names;
  try {
    if (!(await fs.exists(dir))) return [];
    names = await fs.list(dir);
  } catch {
    return [];
  }
  const skills = [];
  for (const name of [...names].sort()) {
    const file = join(dir, name, FENG_SKILL_FILE);
    try {
      if (!(await fs.exists(file))) continue;
      const meta = parseSkillFrontMatter(await fs.readText(file));
      if (meta !== undefined) skills.push({ ...meta, path: file });
    } catch {
      continue;
    }
  }
  return skills;
}

/**
 * 按清单顺序读出每段，外加风新开会话实际会发的整份（各段之后接技能索引）。
 * 缺文件的段记 missing、正文记空串（风遇到会拒绝开工，界面上要看得出来）；配了默认的段带上默认正文。
 */
export async function readState(openFs, home, dataDir, extraSkillDirs = []) {
  const manifest = await readManifest(openFs, home);
  const previous = await readPrevious(openFs, dataDir);
  const sections = [];
  for (const entry of manifest) {
    const found = await readTextIfExists(openFs, entry.path);
    const text = found ?? '';
    const defaultText =
      entry.defaultPath === undefined
        ? undefined
        : await readTextIfExists(openFs, entry.defaultPath);
    const before = previous[entry.name];
    sections.push({
      name: entry.name,
      path: entry.path,
      ...(entry.note !== undefined ? { note: entry.note } : {}),
      text,
      chars: text.length,
      digest: digestOf(text),
      ...(found === undefined ? { missing: true } : {}),
      ...(defaultText !== undefined ? { defaultText, isDefault: defaultText === text } : {}),
      ...(isPrevious(before)
        ? {
            previous: {
              text: before.text,
              chars: before.text.length,
              replacedAt: before.replacedAt,
              replacedBy: before.replacedBy,
            },
          }
        : {}),
    });
  }
  const skillIndex = skillIndexText(await readSkills(openFs, home, extraSkillDirs));
  const whole = joinSystemPrompt(
    sections.map((section) => section.text),
    skillIndex,
  );
  return {
    sections,
    preview: { text: whole, chars: whole.length, digest: digestOf(whole), skillIndex },
  };
}

/**
 * 把一段换成 next：先核 baseDigest，再把现在的正文存成上一版，最后写文件。
 * 正文没变就什么都不动，免得把真正的上一版冲掉。
 */
async function replaceSection(openFs, home, dataDir, entry, next, by, baseDigest) {
  const found = await readTextIfExists(openFs, entry.path);
  const current = found ?? '';
  if (typeof baseDigest === 'string' && baseDigest !== digestOf(current)) {
    throw new Error(`「${entry.name}」在你改的这段时间被别处改过，先重新读一遍、看清差异再存`);
  }
  if (found !== undefined && current === next) {
    return readState(openFs, home, dataDir);
  }
  if (current !== '') {
    const store = await readPrevious(openFs, dataDir);
    store[entry.name] = { text: current, replacedAt: new Date().toISOString(), replacedBy: by };
    await writePrevious(openFs, dataDir, store);
  }
  await openFs([dirname(entry.path)]).writeText(entry.path, `${next}\n`);
  return readState(openFs, home, dataDir);
}

/**
 * 改一段正文：只认清单里有的段名；正文不能为空（不想要这一段，改清单把它去掉）。
 * 写进去的就是风下次新开会话读到的，换行统一成 LF，末尾留一个换行。
 */
export async function writeSection(openFs, home, dataDir, name, text, baseDigest) {
  if (typeof text !== 'string') {
    throw new Error('正文要是文字');
  }
  const next = normalizeText(text);
  if (next === '') {
    throw new Error('正文不能为空；不想要这一段，就把它从系统提示词清单里去掉');
  }
  const entry = await findEntry(openFs, home, name);
  return replaceSection(openFs, home, dataDir, entry, next, 'set', baseDigest);
}

/** 恢复默认：写回清单「默认」指的那份，现在的正文存成上一版。 */
export async function resetSection(openFs, home, dataDir, name, baseDigest) {
  const entry = await findEntry(openFs, home, name);
  if (entry.defaultPath === undefined) {
    throw new Error(`「${entry.name}」没有配默认版本，清单里这一段没写「默认」`);
  }
  const next = await readTextIfExists(openFs, entry.defaultPath);
  if (next === undefined || next === '') {
    throw new Error(`「${entry.name}」的默认版本不存在或是空的：${entry.defaultPath}`);
  }
  return replaceSection(openFs, home, dataDir, entry, next, 'reset', baseDigest);
}

/** 回到上一版：和现在的正文对调，再点一次就回来。 */
export async function restorePrevious(openFs, home, dataDir, name, baseDigest) {
  const entry = await findEntry(openFs, home, name);
  const before = (await readPrevious(openFs, dataDir))[entry.name];
  if (!isPrevious(before)) {
    throw new Error(`「${entry.name}」还没有上一版`);
  }
  return replaceSection(openFs, home, dataDir, entry, before.text, 'restore', baseDigest);
}
