import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const vendorRoot = fileURLToPath(new URL('../', import.meta.url));

const VENDORED_PACKAGES = [
  'cordis',
  'cosmokit',
  'schemastery',
  'loader',
  'include',
  'group',
  'timer',
  'hmr',
  'logger-console',
];

const missing = [];
for (const name of VENDORED_PACKAGES) {
  for (const file of ['lib/types/index.js', 'lib/types/index.d.ts']) {
    if (!existsSync(join(vendorRoot, name, file))) {
      missing.push(`${name}/${file}`);
    }
  }
}

if (missing.length > 0) {
  console.error(`快照编译产物缺失 ${missing.length} 项：\n${missing.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`快照编译产物齐全：${VENDORED_PACKAGES.length} 个包的 lib/types 都在。`);
}
