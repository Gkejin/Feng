#!/usr/bin/env node
// 推送：本机只做推之前必须本机做的和跑得快的——公开闸门（防隐私和密钥上公开仓库）、类型检查、规范检查，
// 全过就推到 origin/main。全量单测和端到端交云端 full-check（推到 main 自动跑），本机不跑。
// 一轮活做完才推一次，中间合并只跑合并前检查。
import { spawnSync } from 'node:child_process';

const STEPS = [
  ['公开闸门', ['node', 'scripts/public-gate.mjs']],
  ['类型检查', ['pnpm', 'run', 'typecheck']],
  ['规范检查', ['pnpm', 'run', 'lint']],
];

function run(args) {
  return spawnSync(args[0], args.slice(1), { stdio: 'inherit', shell: true }).status ?? 1;
}

function git(args) {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', ...args], { encoding: 'utf8' });
  return { status: result.status ?? 1, out: String(result.stdout ?? '').trim() };
}

const dirty = git(['status', '--porcelain', '--untracked-files=no']).out;
if (dirty !== '') {
  console.error('有没提交的改动，先提交或放一边再推：\n' + dirty);
  process.exit(1);
}
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).out;
if (branch !== 'main') {
  console.error(`现在在 ${branch} 上；推送只从 main 推，先合进 main。`);
  process.exit(1);
}
for (const [name, args] of STEPS) {
  const started = Date.now();
  console.log(`\n== ${name}`);
  if (run(args) !== 0) {
    console.error(`${name}没过，不推。`);
    process.exit(1);
  }
  console.log(`== ${name}过（${Math.round((Date.now() - started) / 1000)} 秒）`);
}
if (git(['fetch', '-q', 'origin']).status !== 0) {
  console.error('拉不到 origin，不推。');
  process.exit(1);
}
const behind = git(['rev-list', '--count', 'HEAD..origin/main']).out;
if (behind !== '0') {
  console.error(`origin/main 有 ${behind} 个本地没有的提交，先合进来再推。`);
  process.exit(1);
}
if (run(['git', 'push', 'origin', 'HEAD:main']) !== 0) process.exit(1);
console.log('\n推好了。全量单测和端到端由云端 full-check 跑，红了下一轮修。');
