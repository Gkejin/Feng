import { readFileSync } from 'node:fs';

// 沙箱化 preload 只允许 require electron：读一个 preload 产物，找出其中所有
// require 的模块名，除 electron 外还出现别的就失败退出并报清是哪个模块。
const preloadPath = process.argv[2];
if (!preloadPath) {
  console.error('用法：node scripts/check-preload-requires.mjs <preload.js 路径>');
  process.exit(2);
}

const source = readFileSync(preloadPath, 'utf8');
const requirePattern = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
const requiredModules = new Set();
let match = requirePattern.exec(source);
while (match !== null) {
  requiredModules.add(match[1]);
  match = requirePattern.exec(source);
}

const nonElectronModules = [...requiredModules].filter((name) => name !== 'electron');
if (nonElectronModules.length > 0) {
  console.error(
    `preload 产物 ${preloadPath} 除 electron 外还 require 了：${nonElectronModules.join('、')}；` +
      '沙箱化 preload 只能 require electron，请用 esbuild 把这些模块在构建时内联。',
  );
  process.exit(1);
}

console.log(`preload 产物 ${preloadPath} 只 require electron，检查通过。`);
