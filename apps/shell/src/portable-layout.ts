import { basename, dirname } from 'node:path';

/**
 * 便携版的摆法：根目录一个几十 KB 的启动器「风.exe」，「程序」文件夹放真正的程序，「数据」放用户的东西；
 * 换版本时短暂多出「程序.新」「程序.旧」。启动器（apps/启动器/启动器.cs）、打包脚本（scripts/build-release.mjs）
 * 和这里认的是同一套名字，单测逐个对。
 */
export const PORTABLE_LAYOUT = {
  /** 真正的程序：electron-builder 出的整个文件夹。 */
  programDir: '程序',
  /** 风备好的新版，启动器换进「程序」。 */
  stagedDir: '程序.新',
  /** 换下来的旧版，新版起来后删掉；新版起不来就换回去。 */
  previousDir: '程序.旧',
  /** 退回时先把起不来的新版挪到这里再删。 */
  brokenDir: '程序.坏',
  /** 用户的东西，程序和更新都不改它的位置。 */
  dataDir: '数据',
  /** 根目录的启动器。 */
  launcher: '风.exe',
  /** 「程序」里的主程序。 */
  mainExe: '风.exe',
  /** 「程序」里记版本、打包时间和提交的文件。 */
  versionFile: '版本.json',
  /** 「程序.新」拼好、逐个核过后写的标记，启动器见到它才换。 */
  readyMarker: '.更新就绪.json',
  /** 新版连上基座后写的标记，启动器等它判新版起没起来。 */
  healthyMarker: '.启动成功',
  /** 启动器没换成、换回旧版时写，旧版起来读了在界面上说清原因。 */
  resultFile: '.更新结果.json',
  /** 「程序」里带的一份启动器，新版起来后拿它换掉根目录那份。 */
  bundledLauncher: '启动器/风.exe',
  /** 风叫启动器去换版本时带的参数。 */
  finishArg: '--完成更新',
  /** 启动器起新版时带的参数：新版见到它，连上基座后写「启动成功」。 */
  verifyArg: '--更新完成',
} as const;

/** 程序文件夹叫「程序」时，上一级就是便携根目录；平铺的旧结构和开发时给 null。 */
export function portableRootOf(programRoot: string): string | null {
  return basename(programRoot) === PORTABLE_LAYOUT.programDir ? dirname(programRoot) : null;
}
