/**
 * 画布清单读不出来时给人看的话（t2008）。目录不存在是第一次用的正常情况，当成还没有画布；
 * 别的错换成人话，后台原文和路径只放进可展开的详情，不直接贴在左栏。
 */
export interface ListError {
  /** 左栏那句人话。 */
  readonly text: string;
  /** 后台原文，收在「详情」里。 */
  readonly detail: string;
}

const NOT_FOUND = /ENOENT|no such file or directory|找不到|不存在/iu;

const REASONS: readonly (readonly [RegExp, string])[] = [
  [/EACCES|EPERM|permission denied|operation not permitted/iu, '没有权限读这个文件夹'],
  [/EBUSY|resource busy|locked/iu, '文件夹被别的程序占着'],
  [/ENOTDIR|not a directory/iu, '放画布的地方是个文件，不是文件夹'],
  [/EMFILE|ENFILE|too many open files/iu, '同时打开的文件太多'],
];

const HAN = /[一-鿿]/u;

const PATH = /[A-Za-z]:\\|\/[^\s/]+\//u;

/** 后台原文换成人话：认得的英文报错换说法；纯中文、不带路径的照写；别的不贴原文。 */
export function reasonOf(raw: string): string {
  const detail = raw.trim();
  const known = REASONS.find(([pattern]) => pattern.test(detail))?.[1];
  if (known !== undefined) return known;
  if (HAN.test(detail) && !PATH.test(detail) && !/[A-Za-z]{4,}/u.test(detail)) {
    return detail.replace(/[。.]$/u, '');
  }
  return '出了没认出来的错';
}

/** 目录不存在返回 null，按还没有画布处理；别的错给人话加原文。 */
export function listErrorOf(raw: string): ListError | null {
  const detail = raw.trim();
  if (NOT_FOUND.test(detail)) return null;
  return { text: `没能读到画布清单：${reasonOf(detail)}。重启风再试`, detail };
}
