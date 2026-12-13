/**
 * 测试用的数据目录覆盖：非空时把窗口壳的 userData 指向临时目录，
 * 免得 e2e 在用户真实的 %APPDATA% 里留下缓存与设置库。
 */
export function dataDirOverride(env: NodeJS.ProcessEnv): string | null {
  const value = env['FENG_DATA_DIR'];
  if (value === undefined || value.trim() === '') {
    return null;
  }
  return value;
}

/** 挡板上「换个数据目录」选好后带着这个参数重开应用：只管这一次运行，不落盘。 */
export const DATA_ROOT_ARG_PREFIX = '--数据目录=';

export function dataRootFromArgs(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (arg.startsWith(DATA_ROOT_ARG_PREFIX)) {
      const value = arg.slice(DATA_ROOT_ARG_PREFIX.length).trim();
      return value === '' ? null : value;
    }
  }
  return null;
}
