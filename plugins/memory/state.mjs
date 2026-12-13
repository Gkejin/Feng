import { Buffer } from 'node:buffer';

/**
 * M11 记忆三层纯逻辑：成员设置、便签键、首句拼装与容量阈值。
 * 这里不读盘、不执行命令；调用方把规则文本和设置值作为纯数据传进来。
 */

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function bool(value) {
  return value === true;
}

export function shareAcrossGroups(settings) {
  return bool(isRecord(settings) ? settings['memory.shareAcrossGroups'] : undefined);
}

export function loadRules(settings) {
  return bool(isRecord(settings) ? settings['memory.loadRules'] : undefined);
}

/** group 记忆按群存；member 记忆按设置决定是「成员编号」还是「成员编号+群编号」。 */
export function memoryStorageGroupId(scope, groupId, settings) {
  if (scope === 'group') {
    return str(groupId);
  }
  return shareAcrossGroups(settings) ? '' : str(groupId);
}

const SECTION_LABELS = Object.freeze({
  rules: '记忆仓库规则文本',
  group: '群记忆',
  member: '成员私有记忆',
  task: '任务正文',
});

/** M19 引用说明原文：首条消息末尾固定追加，前端只渲染、不改字。 */
export const CITATION_NOTE =
  '引用说明：带 [记忆:编号] 的段落来自记忆；编号后可加 #L行号 或 #L起-止，点引用可回到原文。';

/** 分隔行独占一行；每段只拼一次，空段跳过。 */
function section(label, content) {
  const body = str(content).trim();
  if (body === '') {
    return '';
  }
  return `—— 以下是${label} ——\n${body}`;
}

export function composeFirstMessage(input) {
  const parts = [];
  if (loadRules(input.settings)) {
    const problem = str(input.rulesProblem);
    if (problem !== '') parts.push('规则没读到：' + problem);
    parts.push(section(SECTION_LABELS.rules, str(input.rulesText)));
  }
  for (const [index, block] of (input.groupBlocks ?? []).entries()) {
    parts.push(memorySection(SECTION_LABELS.group, block, blockNumber(block, index, 'group')));
  }
  for (const [index, block] of (input.memberBlocks ?? []).entries()) {
    parts.push(memorySection(SECTION_LABELS.member, block, blockNumber(block, index, 'member')));
  }
  parts.push(section(SECTION_LABELS.task, str(input.taskText)));
  parts.push(CITATION_NOTE);
  return parts.filter((part) => part !== '').join('\n\n');
}

function blockNumber(block, index, scope) {
  const id = str(block?.id);
  return id === '' ? `${scope === 'group' ? 'g' : 'm'}${index + 1}` : id;
}

/** 便签原样保留每一行；标号放在块首，正文一个字不 trim。 */
function memorySection(label, block, blockId) {
  const content = typeof block?.content === 'string' ? block.content : '';
  return `[记忆:${blockId}]\n—— 以下是${label} ——\n${content}`;
}

function splitLines(text) {
  return text === '' ? [] : text.split(/\r\n|\n|\r/);
}

function scopeOf(block) {
  if (!isRecord(block)) {
    return '';
  }
  if (block['scope'] === 'group') {
    return 'group';
  }
  if (block['scope'] === 'member') {
    return block['groupId'] === '' ? 'shared' : 'member';
  }
  return '';
}

function sliceContent(content, from, to) {
  if (from === null) {
    return content;
  }
  if (from < 1 || (to !== null && to < from)) {
    return null;
  }
  const lines = splitLines(content);
  const end = to === null ? from : to;
  if (from > lines.length || end > lines.length) {
    return null;
  }
  return lines.slice(from - 1, end).join('\n');
}

function safeRead(store, id) {
  if (!isRecord(store) || typeof store['get'] !== 'function') {
    return null;
  }
  try {
    const block = store['get'](id);
    return isRecord(block) ? block : null;
  } catch {
    return null;
  }
}

function closestBlock(store, record) {
  if (!isRecord(store) || typeof store['read'] !== 'function') {
    return null;
  }
  const scope = record['scope'] === 'group' || record['scope'] === 'member' ? record['scope'] : '';
  if (scope === '') {
    return null;
  }
  try {
    const block = store['read'](
      scope,
      str(record['groupId']),
      str(record['memberId']),
      str(record['label']),
    );
    return isRecord(block) ? block : null;
  } catch {
    return null;
  }
}

/**
 * M19 引用回链服务：只读便签，不删不改。
 * 块没了、行号超了、版本变了都不抛错，回包里带能回到的最近版本。
 */
export function createCitationService(memoryStore) {
  function resolve(blockId) {
    const block = safeRead(memoryStore, blockId);
    if (block === null) {
      return null;
    }
    return {
      blockId,
      version: block['version'],
      content: block['content'],
      title: block['label'],
      scope: scopeOf(block),
      groupId: block['groupId'],
      memberId: block['memberId'],
    };
  }

  function openCitation(blockId, options = {}) {
    const record = isRecord(options) ? options : {};
    const from = typeof record['from'] === 'number' ? Math.floor(record['from']) : null;
    const to = typeof record['to'] === 'number' ? Math.floor(record['to']) : null;
    const expectedVersion =
      typeof record['version'] === 'number' || typeof record['version'] === 'string'
        ? record['version']
        : null;
    const block = safeRead(memoryStore, blockId);

    if (block === null) {
      const nearest = closestBlock(memoryStore, record);
      return {
        ok: false,
        status: 'missing',
        message: '原文已经不在了',
        blockId,
        text: typeof nearest?.['content'] === 'string' ? nearest['content'] : '',
        title: typeof nearest?.['label'] === 'string' ? nearest['label'] : str(record['label']),
        scope: nearest === null ? str(record['scope']) : scopeOf(nearest),
        version: nearest === null ? null : nearest['version'],
        closestBlockId: nearest === null ? null : nearest['id'],
        expectedVersion,
        from,
        to,
      };
    }

    const text = sliceContent(block['content'], from, to);
    if (text === null) {
      return {
        ok: false,
        status: 'out-of-range',
        message: '原文已经不在了',
        blockId,
        text: block['content'],
        title: block['label'],
        scope: scopeOf(block),
        version: block['version'],
        closestBlockId: block['id'],
        expectedVersion,
        from,
        to,
      };
    }

    if (expectedVersion !== null && String(expectedVersion) !== String(block['version'])) {
      return {
        ok: false,
        status: 'version-conflict',
        message: '原文已改过',
        blockId,
        text,
        title: block['label'],
        scope: scopeOf(block),
        version: block['version'],
        closestBlockId: block['id'],
        expectedVersion,
        currentVersion: block['version'],
        from,
        to,
      };
    }

    return {
      ok: true,
      status: 'ok',
      message: '',
      blockId,
      text,
      title: block['label'],
      scope: scopeOf(block),
      version: block['version'],
      closestBlockId: block['id'],
      expectedVersion,
      from,
      to,
    };
  }

  return { resolve, openCitation };
}

/** 写前容量检查：超任一上限直接拒，报错里带超了多少。 */
export function checkCapacity(text, limitBytes, limitLines) {
  const bytes = Buffer.byteLength(text, 'utf8');
  const lines = text === '' ? 0 : text.split(/\r\n|\n|\r/).length;
  const exceededBytes = Math.max(0, bytes - limitBytes);
  const exceededLines = Math.max(0, lines - limitLines);
  return {
    ok: exceededBytes === 0 && exceededLines === 0,
    exceededBytes,
    exceededLines,
    warn: bytes > limitBytes * 0.8 || lines > limitLines * 0.8,
  };
}
