/**
 * 体检插件真机依赖的类型声明。运行时实现见 exec.mjs。
 */
import type { execFile } from 'node:child_process';

import type { CommandExecutor, EnvironmentView, MarvisLookup } from './check.mjs';

/** 只读安装位置用的环境变量视图，缺哪项都当没有。 */
export type InstallEnvironmentView = Readonly<Record<string, string | undefined>>;

export interface MarvisCandidatesOptions {
  readonly readDirectory?: (path: string) => readonly string[];
}

export interface MarvisFinderDependencies {
  readonly isFile?: (path: string) => boolean | Promise<boolean>;
  readonly readEnvironment?: () => InstallEnvironmentView | Promise<InstallEnvironmentView>;
  readonly readDirectory?: (path: string) => readonly string[];
}

export interface HealthExecDependencies {
  readonly executor: CommandExecutor;
  readonly readEnvironment: () => EnvironmentView;
  readonly isFile: (path: string) => boolean;
  readonly findMarvis: () => Promise<MarvisLookup>;
}

/** 一条命令改成 execFile 真正能跑的形态后的结果。 */
export interface PlannedCommand {
  readonly argv: readonly string[];
  readonly windowsVerbatimArguments: boolean;
}

export interface WindowsCommandOptions {
  readonly env?: InstallEnvironmentView;
  readonly isFile?: (path: string) => boolean;
}

export interface ProcessExecutorOptions extends WindowsCommandOptions {
  /** 默认 node:child_process 的 execFile，测试里换成假的即可。 */
  readonly spawn?: typeof execFile;
  /** 默认当前平台，测试里传 'win32' 模拟 Windows。 */
  readonly platform?: string;
}

export function readEnvironmentFromProcess(): EnvironmentView;
export function fileExists(path: string): boolean;
export function resolveWindowsExecutable(
  command: string,
  env?: InstallEnvironmentView,
  isFile?: (path: string) => boolean,
): string;
export function planWindowsCommand(
  argv: readonly string[],
  options?: WindowsCommandOptions,
): PlannedCommand;
export function createProcessExecutor(options?: ProcessExecutorOptions): CommandExecutor;
export function compareVersionNames(left: string, right: string): number;
export function readDirectoryNames(path: string): readonly string[];
export function marvisInstallCandidates(
  env: InstallEnvironmentView,
  options?: MarvisCandidatesOptions,
): readonly string[];
export function createMarvisFinder(
  dependencies?: MarvisFinderDependencies,
): () => Promise<MarvisLookup>;
export function createHealthDependencies(
  overrides?: Partial<HealthExecDependencies>,
): HealthExecDependencies;
