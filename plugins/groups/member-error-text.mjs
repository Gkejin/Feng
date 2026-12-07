/**
 * 成员回话出错的话术：把驱动发来的原始报错换成日常话，说清原因和下一步。
 *
 * 连不上、密钥不对指设置里的模型服务；额度用完或被限流等重置，去底栏「用量」看几点重置，不叫人去模型服务。
 * 成员程序退出另说；认不出的照原话第一行写出来，不替用户猜。
 * 纯函数：不碰状态、不发事件。
 */

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** 原话里第一行有字的：多行报错只取第一行，后面的栈不往界面搬。 */
function firstLine(value) {
  for (const line of str(value).split(/\r?\n/u)) {
    const text = line.trim();
    if (text !== '') {
      return text;
    }
  }
  return '';
}

/** 连不上模型服务：连接被拒、域名解析不了、请求超时、fetch 失败都算。 */
const CONNECT_PATTERN =
  /\bECONNREFUSED\b|\bENOTFOUND\b|\bECONNRESET\b|\bETIMEDOUT\b|\bEAI_AGAIN\b|fetch failed|\btimeout\b|timed out|超时|连接(不上|失败)|连不上/iu;
/** 密钥不对或过期。 */
const AUTH_PATTERN =
  /\b401\b|\b403\b|unauthorized|forbidden|invalid[ _-]?api[ _-]?key|api[ _-]?key.{0,20}(invalid|expired)|密钥(不对|过期|失效)|(token|令牌).{0,20}(无效|过期)/iu;
/** 额度用完或限流。 */
const QUOTA_PATTERN = /\b429\b|额度|quota|insufficient|余额|balance|rate[ _-]?limit/iu;
/** 能由模型服务解决的错，下一步统一这么说。 */
const MODEL_NEXT = '看看设置里的模型服务，连上后再发一次。';

export function memberErrorText(input) {
  const record = isRecord(input) ? input : {};
  const label = str(record['memberLabel'], str(record['memberId'], '成员'));
  const title = str(record['title']);
  const body = str(record['body']);
  const first = firstLine(body === '' ? title : body);
  const prefix = `${label}没回话：`;
  // 进程退出不是模型的问题：再发一次会重新拉起成员。
  if (title.includes('成员已退出') || /进程.{0,10}退出|已退出/u.test(body)) {
    return { text: `${prefix}成员程序退出了，再发一次会重新拉起。`, model: false, quota: false };
  }
  if (CONNECT_PATTERN.test(body)) {
    return { text: `${prefix}模型没连上，${MODEL_NEXT}`, model: true, quota: false };
  }
  if (AUTH_PATTERN.test(body)) {
    return { text: `${prefix}模型密钥不对或过期，${MODEL_NEXT}`, model: true, quota: false };
  }
  if (QUOTA_PATTERN.test(body)) {
    return {
      text: `${prefix}额度用完或被限流了，等重置后再发一次；几点重置在底栏「用量」里看，急的话把这句发给别的成员。`,
      model: false,
      quota: true,
    };
  }
  return {
    text: `${prefix}出错了：${first === '' ? '没有更多说明' : first}`,
    model: false,
    quota: false,
  };
}
