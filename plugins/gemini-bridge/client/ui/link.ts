/** 连接状态怎么归类：纯函数，不依赖宿主，单测直接引这份。 */

/**
 * 每种状态对应设置页一句状态文字；checking 是还没收到插件回话，
 * port-busy 是风要用的本机连接被不是连接器的程序占着。
 */
export type GeminiLink =
  | 'checking'
  | 'never'
  | 'disconnected'
  | 'connected'
  | 'not-logged-in'
  | 'page-error'
  | 'port-busy';

/** 有问题先报问题（没登录、页面出错、本机连接被占），没问题再按连没连上分。 */
export function linkOf(connection: string, problem: string): GeminiLink {
  if (problem === 'not-logged-in') return 'not-logged-in';
  if (problem === 'page-error') return 'page-error';
  if (problem === 'port-busy') return 'port-busy';
  if (connection === 'connected') return 'connected';
  if (connection === 'disconnected') return 'disconnected';
  return 'never';
}
