// 提交时只留做错收不回的两样：私人路径和密钥。它们一旦进了提交历史（尤其推上去以后）就收不回，
// 只能当场挡；别的检查（类型、eslint、格式、文案、插件边界单测、文档）都改到合并前一次查齐：
// `npx pnpm 合并前检查 <分支>`（scripts/merge-check.mjs）。用户不要提交时跑一堆检查。
// 钩子只检查、不写回工作区（原因见 docs/诊断/按路径提交时钩子写回旧版.md）：带 --no-stash 和
// --no-hide-partially-staged，lint-staged 不备份、不还原、不 git add。
// check-private-paths --files、scan-secrets --files 都只查传进来的暂存文件，规则和全仓扫描一致，几秒内结束。

export default {
  '*.{ts,tsx,mjs,cjs,js,md,json,css,html,yml,yaml}': [
    'node scripts/check-private-paths.mjs --files',
    'node scripts/scan-secrets.mjs --files',
  ],
  '*.{png,jpg,jpeg,webp,gif,bmp,avif,ico}': ['node scripts/check-private-paths.mjs --files'],
};
