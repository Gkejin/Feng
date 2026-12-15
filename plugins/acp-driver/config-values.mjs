/**
 * 会话配置项下发前对一下成员报上来的可选值：思考档不在可选值里就挑最接近的那档，挑不出来就跳过。
 * 别的项（如模型）照原样发：成员常认可选值以外的别名，由成员自己判。
 * 成员登记的思考档写法（plugins/member-registry/registry.mjs）和成员实际报的可能对不上（版本更新、套餐不同），
 * 照登记直接发，成员不认会让起会话整个失败；这里按成员当场报的再挑一次。
 */
import { MODEL_THINKING_LEVELS, closestThinkingLevel } from '@feng/contracts';

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

/** 下拉项的全部可选值：平铺的 { value } 和分组的 { options: [{ value }] } 都认；不是下拉或没报可选值回 null。 */
export function selectValuesOf(option) {
  const items = asRecord(option)['options'];
  if (!Array.isArray(items)) return null;
  const values = [];
  for (const item of items) {
    const record = asRecord(item);
    if (typeof record['value'] === 'string') values.push(record['value']);
    const group = record['options'];
    if (Array.isArray(group)) {
      for (const inner of group) {
        const value = asRecord(inner)['value'];
        if (typeof value === 'string') values.push(value);
      }
    }
  }
  return values.length > 0 ? values : null;
}

/** 这一项是不是思考档：ACP 把它归在 thought_level 类，或编号就叫 effort、thought_level。 */
function isThinkingOption(configId, option) {
  return (
    asRecord(option)['category'] === 'thought_level' ||
    configId === 'effort' ||
    configId === 'thought_level'
  );
}

/**
 * 要下发的值成员认不认：不是思考档、没报可选值或认得的都原样回；思考档不认就在成员报的档里挑最接近的
 * （一样近取低一档）；挑不出来回 null，由调用方跳过这一项并提醒。
 */
export function fitConfigValue(configId, option, value) {
  if (!isThinkingOption(configId, option)) return value;
  const values = selectValuesOf(option);
  if (values === null || values.includes(value)) return value;
  if (!MODEL_THINKING_LEVELS.includes(value)) return null;
  const supported = MODEL_THINKING_LEVELS.filter((level) => values.includes(level));
  const fitted = closestThinkingLevel(value, supported, { canDisableThinking: false });
  return typeof fitted === 'string' && fitted !== 'off' ? fitted : null;
}
