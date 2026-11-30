import { copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// 迁移脚本留在 packages/store/migrations 供人读，构建时复制进 dist/migrations，
// 复制完逐个核对产物在不在：少一个就让构建失败，不留半份迁移到运行时才炸。
const [from, to] = process.argv.slice(2);

if (from === undefined || to === undefined) {
  console.error('用法：node copy-migrations.mjs <源目录> <目标目录>');
  process.exit(1);
}

let names;
try {
  names = readdirSync(from).filter((name) => name.endsWith('.sql'));
} catch (error) {
  console.error(
    `读不到迁移源目录 ${from}：${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

mkdirSync(to, { recursive: true });
for (const name of names) {
  copyFileSync(join(from, name), join(to, name));
}

for (const name of names) {
  const target = join(to, name);
  const copied = statSync(target).size;
  const original = statSync(join(from, name)).size;
  if (copied !== original) {
    console.error(`迁移产物不对：${target}`);
    process.exit(1);
  }
}

console.log(`迁移脚本已复制 ${names.length} 个到 ${to}`);
