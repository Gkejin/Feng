/** 本机记忆与技能同步：客户端定义、镜像替换和三步结果都在这里收口。 */
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import {
  CORE_MEMORY_PATHS,
  MEMORY_LOCAL_STEP_LABELS,
  MEMORY_RULES_DIR_NAME,
  MEMORY_SYNC_CLIENTS,
} from '@feng/contracts';
import { findSecrets } from '@feng/redact';

const SYNC_FILE = '风-记忆同步.md';
const SKILL_MANIFEST = '风-技能同步.json';
const MANAGED_START = '<!-- feng:memory:start -->';
const MANAGED_END = '<!-- feng:memory:end -->';
/** 各家专属规则在记忆文件夹里的子目录，文件名取客户端定义里的 ruleFile。 */
const AI_RULES_DIR = 'AI应用专属规则';

function str(value) {
  return typeof value === 'string' ? value : '';
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function syncHint(error) {
  const message = errorText(error);
  if (message.includes('符号链接'))
    return '把同步目录或技能源换成普通目录，不要使用符号链接，然后重试';
  if (message.includes('不存在')) return '确认路径存在，或在记忆设置里重新选择目录后重试';
  if (message.includes('绝对路径')) return '在记忆设置里填写本机绝对路径，然后重试';
  if (message.includes('密钥')) return '先编辑对应记忆，移除或打码密钥，再保存一次';
  if (message.includes('退役')) return '从技能源移除该技能，或从同步清单的 retired 数组里删掉它';
  return '检查目录是否存在且可读写，必要时在记忆设置里重新选择，然后重试';
}

function localStep(id, status, message, hint) {
  return {
    id,
    label: MEMORY_LOCAL_STEP_LABELS[id],
    status,
    message,
    ...(hint === undefined ? {} : { hint }),
  };
}

export async function detectClients(ctx, settingsValues) {
  const root = str(settingsValues['memory.clientHome']) || homedir();
  const selected = Array.isArray(settingsValues['memory.syncClients'])
    ? settingsValues['memory.syncClients']
    : [];
  const clients = [];
  for (const definition of MEMORY_SYNC_CLIENTS) {
    const path = definition.directory === '' ? '' : resolve(root, definition.directory);
    let installed = definition.builtIn;
    if (!installed) {
      try {
        installed = await ctx.fs({ readonlyAllow: [path] }).exists(path);
      } catch {
        installed = false;
      }
    }
    clients.push({
      id: definition.id,
      label: definition.label,
      path,
      installed,
      selected: selected.includes(definition.id),
    });
  }
  return clients;
}

/** CRLF 归一成 LF，和记忆仓库检查门 clientSync 的口径一致。 */
function toLf(text) {
  return typeof text === 'string' ? text.replaceAll('\r\n', '\n') : '';
}

/** 去掉末尾空白（含换行），和检查门口径一致。 */
function trimTail(text) {
  return text.replace(/\s+$/u, '');
}

/** 托管段正文：core 带一个末尾换行，rule 不带；没规则时 core 去掉末尾换行。 */
function managedBody(coreText, ruleText) {
  const core = trimTail(toLf(coreText)) + '\n';
  const rule = ruleText === null ? '' : trimTail(toLf(ruleText));
  return rule === '' ? trimTail(core) : core + '\n' + rule;
}

/** 一段完整的托管段（含标记），正文独占标记之间的一行块。 */
function managedBlock(body) {
  return MANAGED_START + '\n' + body + '\n' + MANAGED_END;
}

/** 去掉文件里已有的托管段；段外内容一个字不动。 */
function stripManaged(existing) {
  const start = existing.indexOf(MANAGED_START);
  const end = existing.indexOf(MANAGED_END);
  if (start < 0 || end <= start) return existing;
  return existing.slice(0, start) + existing.slice(end + MANAGED_END.length);
}

function mergeManagedBlock(existing, block) {
  const start = existing.indexOf(MANAGED_START);
  const end = existing.indexOf(MANAGED_END);
  if (start >= 0 && end > start) {
    return existing.slice(0, start) + block + existing.slice(end + MANAGED_END.length);
  }
  return existing.trimEnd() + (existing.trim() === '' ? '' : '\n\n') + block + '\n';
}

/**
 * 读通用记忆和这家专属规则。记忆文件夹以 memory.rulesPath 为准，指向文件时取它所在目录。
 * 通用记忆按 CORE_MEMORY_PATHS 的顺序找，和 findCoreMemoryPath 一个认法。
 */
async function readClientSources(ctx, settingsValues, client) {
  const configured = str(settingsValues['memory.rulesPath']);
  const root = configured === '' ? '' : isAbsolute(configured) ? resolve(configured) : '';
  const fs = ctx.fs({ readonlyAllow: [root] });
  let baseDir = root;
  if (root !== '') {
    try {
      await fs.list(root);
    } catch (error) {
      if (error?.code === 'ENOTDIR') baseDir = dirname(root);
    }
  }
  let coreText = '';
  if (baseDir !== '') {
    for (const relative of CORE_MEMORY_PATHS) {
      const path = resolve(baseDir, ...relative.split('/'));
      try {
        coreText = await fs.readText(path);
        break;
      } catch {
        // 这个位置没有，看下一个。
      }
    }
  }
  const definition = MEMORY_SYNC_CLIENTS.find((item) => item.id === client.id);
  const ruleFile =
    definition && typeof definition['ruleFile'] === 'string' ? definition['ruleFile'] : '';
  let ruleText = null;
  if (baseDir !== '' && ruleFile !== '') {
    const path = resolve(baseDir, MEMORY_RULES_DIR_NAME, AI_RULES_DIR, ruleFile);
    try {
      ruleText = await fs.readText(path);
    } catch {
      ruleText = null;
    }
  }
  return managedBody(coreText, ruleText);
}

async function copySkillTree(sourceFs, sourceRoot, source, targetFs, target) {
  await targetFs.mkdir(target, { recursive: true });
  for (const name of await sourceFs.list(source)) {
    const sourcePath = resolve(source, name);
    const realSource = await sourceFs.realpath(sourcePath);
    const within = relative(sourceRoot, realSource);
    if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) continue;
    const targetPath = resolve(target, name);
    try {
      await sourceFs.list(realSource);
      await copySkillTree(sourceFs, sourceRoot, realSource, targetFs, targetPath);
    } catch (error) {
      if (error?.code !== 'ENOTDIR') throw error;
      await targetFs.copyFile(realSource, targetPath);
    }
  }
}

async function skillSnapshot(fs, root, current, prefix = '', entries = new Map()) {
  for (const name of await fs.list(current)) {
    const path = resolve(current, name);
    const realPath = await fs.realpath(path);
    const within = relative(root, realPath);
    if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) continue;
    const key = prefix === '' ? name : prefix + '/' + name;
    try {
      await fs.list(realPath);
      entries.set(key, null);
      await skillSnapshot(fs, root, realPath, key, entries);
    } catch (error) {
      if (error?.code !== 'ENOTDIR') throw error;
      entries.set(key, await fs.readText(realPath));
    }
  }
  return entries;
}

async function sameSkillTree(sourceFs, sourceRoot, source, targetFs, target) {
  if (!(await targetFs.exists(target))) return false;
  try {
    const before = await skillSnapshot(sourceFs, sourceRoot, source);
    const after = await skillSnapshot(targetFs, target, target);
    if (before.size !== after.size) return false;
    for (const [key, value] of before) {
      if (!after.has(key) || after.get(key) !== value) return false;
    }
    return true;
  } catch (error) {
    if (error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

/** 先完整写到同侧临时目录，再用改名替换；失败时把旧目录改回，不先删旧技能。 */
async function replaceSkillTree(sourceFs, sourceRoot, source, targetFs, target) {
  const parent = dirname(target);
  const token = randomUUID();
  const temporary = resolve(parent, '.feng-sync-' + token);
  const backup = resolve(parent, '.feng-backup-' + token);
  let backedUp = false;
  try {
    await copySkillTree(sourceFs, sourceRoot, source, targetFs, temporary);
    if (await targetFs.exists(target)) {
      await targetFs.rename(target, backup);
      backedUp = true;
    }
    try {
      await targetFs.rename(temporary, target);
    } catch (error) {
      if (backedUp) {
        await targetFs.rename(backup, target);
        backedUp = false;
      }
      throw error;
    }
    if (backedUp) {
      await targetFs.remove(backup, { recursive: true, force: true });
      backedUp = false;
    }
  } finally {
    await targetFs.remove(temporary, { recursive: true, force: true }).catch(() => undefined);
  }
}

function safeSkillName(value) {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value !== '.' &&
    value !== '..' &&
    !isAbsolute(value) &&
    !value.includes(':') &&
    !/[\\/]/.test(value)
  );
}

async function prepareSkillSource(ctx, settingsValues) {
  const source = str(settingsValues['memory.skillsDirectory']);
  if (!isAbsolute(source)) throw new Error('技能源目录必须是本机绝对路径');
  const sourceRoot = resolve(source);
  const sourceFs = ctx.fs({ readonlyAllow: [sourceRoot] });
  if (!(await sourceFs.exists(sourceRoot))) throw new Error('技能源目录不存在');
  const realSource = await sourceFs.realpath(sourceRoot);
  if (realSource.toLocaleLowerCase() !== sourceRoot.toLocaleLowerCase()) {
    throw new Error('技能源目录不能是符号链接');
  }
  const manifest = resolve(realSource, SKILL_MANIFEST);
  let retired = [];
  if (await sourceFs.exists(manifest)) {
    let parsed;
    try {
      parsed = JSON.parse(await sourceFs.readText(manifest));
    } catch {
      throw new Error('技能同步清单不是合法 JSON');
    }
    if (
      !isRecord(parsed) ||
      !Array.isArray(parsed['retired']) ||
      !parsed['retired'].every(safeSkillName)
    ) {
      throw new Error('技能同步清单必须写成 {"retired":["技能目录名"]}');
    }
    retired = [...new Set(parsed['retired'])];
  }
  const names = [];
  for (const name of await sourceFs.list(realSource)) {
    if (!safeSkillName(name)) throw new Error('技能源目录名不合法');
    try {
      await sourceFs.list(resolve(realSource, name));
      names.push(name);
    } catch (error) {
      if (error?.code !== 'ENOTDIR') throw error;
    }
  }
  const conflict = retired.find((name) => names.includes(name));
  if (conflict !== undefined) throw new Error('技能 ' + conflict + ' 同时出现在源目录和退役清单里');
  return { sourceFs, sourceRoot: realSource, names, retired };
}

async function mirrorClientSkills(ctx, prepared, client) {
  const { sourceFs, sourceRoot, names, retired } = prepared;
  const skillsDir = resolve(client.path, 'skills');
  const skillFs = ctx.fs({ allow: [skillsDir], readonlyAllow: [sourceRoot] });
  await skillFs.mkdir(skillsDir, { recursive: true });
  for (const name of names) {
    const source = resolve(sourceRoot, name);
    const target = resolve(skillsDir, name);
    if (!(await sameSkillTree(sourceFs, sourceRoot, source, skillFs, target))) {
      await replaceSkillTree(sourceFs, sourceRoot, source, skillFs, target);
    }
  }
  for (const name of retired) {
    const target = resolve(skillsDir, name);
    if (dirname(target) !== skillsDir) throw new Error('退役技能目录名不合法');
    if (await skillFs.exists(target))
      await skillFs.remove(target, { recursive: true, force: true });
  }
}

function markClientFailure(client, error) {
  const reason = errorText(error);
  client.error = client.error === undefined ? reason : client.error + '；' + reason;
  const hint = syncHint(error);
  client.hint =
    client.hint === undefined ? hint : client.hint + (client.hint === hint ? '' : '；' + hint);
}

async function syncClientFiles(ctx, settingsValues, clients) {
  const targets = clients.filter(
    (client) => client.selected && client.installed && client.id !== 'feng',
  );
  const problems = [];
  const memoryProblems = [];
  const memoryHints = [];
  let written = 0;
  const removedLabels = [];
  for (const client of targets) {
    const definition = MEMORY_SYNC_CLIENTS.find((item) => item.id === client.id);
    const memoryFile = resolve(client.path, definition.memoryFile);
    try {
      const body = await readClientSources(ctx, settingsValues, client);
      const block = managedBlock(body);
      const fs = ctx.fs({ allow: [client.path] });
      const existing = (await fs.exists(memoryFile)) ? await fs.readText(memoryFile) : '';
      // 整份正好等于正文且没有标记：记忆仓库脚本写的旧副本，整份替换，不再追加一份。
      if (
        !existing.includes(MANAGED_START) &&
        !existing.includes(MANAGED_END) &&
        toLf(existing).trim() === body
      ) {
        await fs.writeTextAtomic(memoryFile, block);
      } else {
        await fs.writeTextAtomic(memoryFile, mergeManagedBlock(existing, block));
      }
      written += 1;
    } catch (error) {
      markClientFailure(client, error);
      const problem = client.label + ' 记忆文件没写成：' + errorText(error);
      problems.push(problem);
      memoryProblems.push(problem);
      memoryHints.push(syncHint(error));
    }
  }
  // 取消勾选的已装客户端：删掉风写的托管段，段外一个字不动；只剩空白写空文件，不删文件。
  for (const client of clients) {
    if (client.id === 'feng' || client.selected || !client.installed) continue;
    const definition = MEMORY_SYNC_CLIENTS.find((item) => item.id === client.id);
    const memoryFile = resolve(client.path, definition.memoryFile);
    try {
      const fs = ctx.fs({ allow: [client.path] });
      if (!(await fs.exists(memoryFile))) continue;
      const existing = await fs.readText(memoryFile);
      if (!existing.includes(MANAGED_START) || !existing.includes(MANAGED_END)) continue;
      const rest = stripManaged(existing);
      await fs.writeTextAtomic(memoryFile, rest.trim() === '' ? '' : rest);
      removedLabels.push(client.label);
    } catch (error) {
      markClientFailure(client, error);
      const problem = client.label + ' 托管段没删掉：' + errorText(error);
      problems.push(problem);
      memoryProblems.push(problem);
      memoryHints.push(syncHint(error));
    }
  }
  for (const client of clients) {
    if (client.selected && !client.installed) {
      const problem = client.label + ' 没装，已跳过';
      const hint = '安装这个客户端，或在记忆面板里取消勾选';
      problems.push(problem);
      memoryProblems.push(problem);
      memoryHints.push(hint);
    }
  }
  const memoryStep = localStep(
    'client-memory',
    memoryProblems.length > 0
      ? 'failed'
      : written > 0 || removedLabels.length > 0
        ? 'ok'
        : 'skipped',
    memoryProblems.length > 0
      ? memoryProblems.join('；')
      : [
          written > 0 ? '已写 ' + written + ' 个客户端的记忆文件' : '',
          removedLabels.length > 0 ? '已从 ' + removedLabels.join('、') + ' 移除风的托管段' : '',
          written === 0 && removedLabels.length === 0 ? '没有需要同步或清理的客户端' : '',
        ]
          .filter(Boolean)
          .join('；'),
    memoryProblems.length > 0 ? [...new Set(memoryHints)].join('；') : undefined,
  );
  if (settingsValues['memory.syncSkills'] !== true) {
    return {
      clients,
      problems,
      steps: [memoryStep, localStep('client-skills', 'skipped', '设置里没有开启技能同步')],
    };
  }
  if (targets.length === 0) {
    return {
      clients,
      problems,
      steps: [memoryStep, localStep('client-skills', 'skipped', '没有勾选已安装的外部客户端')],
    };
  }
  let prepared;
  try {
    prepared = await prepareSkillSource(ctx, settingsValues);
  } catch (error) {
    for (const client of targets) markClientFailure(client, error);
    const problem = '没能同步技能：' + errorText(error);
    problems.push(problem);
    return {
      clients,
      problems,
      steps: [memoryStep, localStep('client-skills', 'failed', problem, syncHint(error))],
    };
  }
  const skillProblems = [];
  const skillHints = [];
  let mirrored = 0;
  for (const client of targets) {
    try {
      await mirrorClientSkills(ctx, prepared, client);
      mirrored += 1;
    } catch (error) {
      markClientFailure(client, error);
      const problem = client.label + ' 技能没同步成：' + errorText(error);
      problems.push(problem);
      skillProblems.push(problem);
      skillHints.push(syncHint(error));
    }
  }
  return {
    clients,
    problems,
    steps: [
      memoryStep,
      localStep(
        'client-skills',
        skillProblems.length > 0 ? 'failed' : 'ok',
        skillProblems.length > 0
          ? skillProblems.join('；')
          : '已镜像 ' +
              mirrored +
              ' 个客户端，' +
              prepared.names.length +
              ' 个技能；只删清单标退役的',
        skillProblems.length > 0 ? [...new Set(skillHints)].join('；') : undefined,
      ),
    ],
  };
}

export function disabledSync(directory = '') {
  return { enabled: false, status: 'disabled', path: directory };
}

/** 本机同步文件和远程仓库共用同一份正文，避免两边格式走散。 */
export function buildSyncContent(blocks) {
  const lines = [
    '# 风记忆同步',
    '',
    '由风自动生成。保存和撤销记忆后会更新此文件；不要手工编辑。',
    '',
  ];
  for (const block of blocks) {
    lines.push('## ' + (block.label || '未命名记忆'), '');
    lines.push('- 编号：' + block.id);
    lines.push('- 范围：' + (block.scope === 'member' ? '成员记忆' : '群记忆'));
    lines.push('- 版本：v' + block.version);
    if (block.groupId !== '') lines.push('- 群：' + block.groupId);
    if (block.memberId !== '') lines.push('- 成员：' + block.memberId);
    lines.push('', block.content === '' ? '（空）' : block.content, '');
  }
  return lines.join('\n') + '\n';
}

export async function syncMemory(ctx, memoryStore, settingsValues) {
  const directory = str(settingsValues['memory.syncDirectory']);
  const enabled = settingsValues['memory.syncEnabled'] === true;
  const clients = await detectClients(ctx, settingsValues);
  // 客户端同步与「同步文件」彻底解耦：勾了谁就同步谁，同步文件那步关了或没设目录都不挡这里。
  const clientResult = await syncClientFiles(ctx, settingsValues, clients);
  const fileSteps = [];
  if (!enabled) {
    fileSteps.push(localStep('file', 'skipped', '没开记忆同步，跳过写同步文件'));
  } else if (!isAbsolute(directory)) {
    const error = new Error('记忆同步目录必须是本机绝对路径；请在记忆设置中重新选择');
    fileSteps.push(localStep('file', 'failed', errorText(error), syncHint(error)));
  } else {
    const root = resolve(directory);
    const target = resolve(root, SYNC_FILE);
    try {
      const fs = ctx.fs({ allow: [root] });
      await fs.mkdir(root, { recursive: true });
      const realRoot = await fs.realpath(root);
      if (realRoot.toLocaleLowerCase() !== root.toLocaleLowerCase()) {
        throw new Error('记忆同步目录不能是符号链接');
      }
      const blocks = memoryStore.list();
      if (blocks.some((block) => findSecrets(block.content).length > 0)) {
        throw new Error('记忆里还有未打码的密钥，已停止同步；请先编辑对应记忆');
      }
      await fs.writeTextAtomic(target, buildSyncContent(blocks));
      fileSteps.push(localStep('file', 'ok', '已写 ' + target));
    } catch (error) {
      fileSteps.push(localStep('file', 'failed', errorText(error), syncHint(error)));
    }
  }
  const steps = [...fileSteps, ...clientResult.steps];
  const failed = steps.find((step) => step.status === 'failed');
  return {
    enabled,
    status: failed === undefined ? 'synced' : 'error',
    path: isAbsolute(directory) ? resolve(directory, SYNC_FILE) : directory,
    clients: clientResult.clients,
    steps,
    ...(failed === undefined
      ? {}
      : {
          error: clientResult.problems.join('；') || failed.message,
          ...(failed.hint === undefined ? {} : { hint: failed.hint }),
        }),
  };
}
