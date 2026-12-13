/**
 * 挑成员之前先按活的类型和本机名单划一道人选：代码、脚本、测试类的活只派给风；
 * 本机没登记（或只给测试用的假成员）的不进候选。点了名的照旧，照点名派。
 * 只算内存里的表，不碰插件、不读盘。
 */

/** 代码、脚本、测试归风：Marvis 只接系统环境、真实浏览器、看图。 */
export const CODE_TASK_MEMBER_ID = 'feng';
/** 算代码活的类型：写代码、写脚本、跑测试。 */
export const CODE_TASK_TYPES = Object.freeze(['代码', '脚本', '测试']);

function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 成员编号表：数组、Set 都收，空的、不是字符串的丢掉，重复的只留一个。 */
function idList(value) {
  if (!Array.isArray(value) && !(value instanceof Set)) return [];
  const ids = [];
  for (const item of value) {
    const id = str(item);
    if (id !== '' && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** 代码、脚本、测试类的活：类型对得上，或者要往仓库里写文件（只读的活不算）。 */
export function isCodeTask(task) {
  const type = str(task?.taskType);
  if (type !== '' && CODE_TASK_TYPES.some((keyword) => type.includes(keyword))) return true;
  return task?.readOnly !== true && idList(task?.writeScope).length > 0;
}

/**
 * 候选里要划掉谁：返回 { 成员编号: false }，交给派活规则当在岗表用（点名的成员一律照旧）。
 * available 给 null 表示本机名单读不到，这时只按活的类型划，不因为读不到就把人全划掉。
 */
export function memberFitDuty(task, options = {}) {
  const record = options === null || typeof options !== 'object' ? {} : options;
  if (str(record.memberId) !== '') return {};
  const availableIds = record.available == null ? null : idList(record.available);
  const code = isCodeTask(task);
  const duty = {};
  for (const id of idList(record.memberIds)) {
    if (code) {
      if (id !== CODE_TASK_MEMBER_ID) duty[id] = false;
      continue;
    }
    if (availableIds !== null && !availableIds.includes(id)) duty[id] = false;
  }
  return duty;
}
