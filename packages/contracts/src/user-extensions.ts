/**
 * 风改自己：没有源码的人改数据文件夹里的插件和主题，马上生效。
 * 插件放「数据\设置\插件\<编号>\」，写法和内置插件一样；第一次见到的先不装，用户在设置里点了才装。
 * 主题放「数据\设置\主题\<名字>.css」，在内置主题上面盖一层颜色变量，外观里能选。
 */

/** 数据文件夹「设置」里放用户自己插件的那一格。 */
export const USER_PLUGINS_DIR_NAME = '插件';
/** 数据文件夹「设置」里放用户自己主题的那一格。 */
export const USER_THEMES_DIR_NAME = '主题';
/** 用户点过「装上」的数据文件夹插件编号；不在这里的先不装。 */
export const USER_PLUGINS_APPROVED_SETTING_KEY = 'plugins.userApproved';
/** 外观里选的自己的主题：主题文件夹里那份 .css 的名字（不带 .css）；空是不用。 */
export const THEME_CUSTOM_SETTING_KEY = 'theme.custom';
/** 主题文件最大多少：只放颜色变量，几 KB 就够，太大多半是放错了文件。 */
export const USER_THEME_MAX_BYTES = 64 * 1024;

/**
 * pending：第一次见到，等用户点「装上」；loaded：装上在跑；disabled：装过，用户在停用清单里关了；
 * failed：点了装上但没起来；invalid：清单不对、编号和内置撞了这类，装不了。
 */
export type UserPluginState = 'pending' | 'loaded' | 'disabled' | 'failed' | 'invalid';

export interface UserPluginView {
  readonly id: string;
  readonly title: string;
  /** 插件所在的文件夹。 */
  readonly dir: string;
  readonly state: UserPluginState;
  /** 没装上、装不了的原因。 */
  readonly reason?: string;
}

export interface UserThemeView {
  readonly name: string;
  readonly file: string;
  /** 能用时带上整份样式，界面直接套。 */
  readonly css?: string;
  /** 用不了的原因：读不了、太大、没写对选择器这类。 */
  readonly problem?: string;
}

const THEME_NAME = /^[^\\/:*?"<>|\s][^\\/:*?"<>|]{0,39}$/u;

/** 主题文件能不能用；null 是能用。只放颜色变量：不许 @import、不许从网上拿东西，选择器要带上自己的名字。 */
export function userThemeProblem(name: string, css: string): string | null {
  if (!THEME_NAME.test(name)) {
    return '文件名不能带空格开头和 \\ / : * ? " < > | 这些字，最长 40 个字';
  }
  if (/@import/iu.test(css)) return '不能用 @import：主题只放颜色变量';
  if (/url\(\s*['"]?\s*(?:https?:|\/\/)/iu.test(css)) {
    return '不能从网上加载图片或字体：主题只放颜色变量';
  }
  if (
    !css.includes(`data-theme-custom='${name}'`) &&
    !css.includes(`data-theme-custom="${name}"`)
  ) {
    return `没写 [data-theme-custom='${name}'] 这个选择器，套不上去`;
  }
  return null;
}

export function isUserPluginViews(value: unknown): value is readonly UserPluginView[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>)['id'] === 'string' &&
        typeof (item as Record<string, unknown>)['title'] === 'string' &&
        typeof (item as Record<string, unknown>)['state'] === 'string',
    )
  );
}
