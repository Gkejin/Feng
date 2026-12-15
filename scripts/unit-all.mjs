#!/usr/bin/env node
// `pnpm test:unit` 跑全部单测（两千多份、十几分钟）。云端 full-check 每次推到 main 都会跑一遍，
// 本机平时不用跑：合并只跑 `npx pnpm 合并前检查 <分支>`（受影响的单测），推送用 `npx pnpm 推送`
// （公开闸门、类型检查、规范检查）。2026-12-15 一天在本机跑了 4 遍全量、每遍十几分钟，所以这里拦一手：
// 云端（CI 变量）或设了 FENG_ALL_UNITS=1 才跑，其余时候说明该用什么，退出 1。
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ALL_UNITS_ENV } from './vitest-all-guard.mjs';

export const LOCAL_FULL_HINT = [
  '本机不跑全量单测：云端 full-check 每次推到 main 都会跑全量单测和端到端。',
  '合并前：npx pnpm 合并前检查 <分支>（只跑受影响的单测）',
  '推送：npx pnpm 推送（公开闸门、类型检查、规范检查，过了就推）',
  `真要在本机全跑：设 ${ALL_UNITS_ENV}=1 再跑 npx pnpm test:unit`,
].join('\n');

/** 明着要本机全跑的参数（pnpm verify 用）。 */
export const EXPLICIT_FLAG = '--明着全跑';

/** 云端、设了 FENG_ALL_UNITS=1 或带了明着全跑的参数才放行。 */
export function fullRunAllowed(env = process.env, args = process.argv.slice(2)) {
  return (
    (env['CI'] !== undefined && env['CI'] !== '') ||
    env[ALL_UNITS_ENV] === '1' ||
    args.includes(EXPLICIT_FLAG)
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!fullRunAllowed()) {
    console.error(LOCAL_FULL_HINT);
    process.exit(1);
  }
  const result = spawnSync(
    'npx',
    [
      'vitest',
      'run',
      '--config',
      'config/vitest.config.ts',
      '--coverage',
      ...process.argv.slice(2).filter((arg) => arg !== EXPLICIT_FLAG),
    ],
    { stdio: 'inherit', shell: true, env: { ...process.env, [ALL_UNITS_ENV]: '1' } },
  );
  process.exit(result.status ?? 1);
}
