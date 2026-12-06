// 提交前只检查暂存的文件：不跑类型检查；只查格式、私人路径和密钥，几秒内结束。
// 不跑单测：单测由各张卡的验收命令在提交前跑。原因：钩子跑单测要占好几分钟，全程握着
// 提交锁（.git/index.lock），别的成员等锁超过 10 分钟会被判定没做完。
// 钩子只检查、不写回工作区（原因见 docs/诊断/按路径提交时钩子写回旧版.md）：带 --no-stash 和
// --no-hide-partially-staged，lint-staged 不备份、不还原、不 git add，工作区在提交开始后又变也不会
// 被写回旧版或留下冲突标记。格式不合规时钩子报错拦下，先跑 `npx pnpm format <文件>` 再交。
// 用仓库同一份 eslint / prettier 配置，参数和 `pnpm lint:eslint`、`pnpm format` 保持一致
// （prettier 的 --config / --ignore-path 与 format 脚本相同，只是只检查、不写盘）。
// 私人路径检查和密钥检查按同一批暂存文件跑：check-private-paths --files、
// scan-secrets --files 都只查传进来的文件，规则和全仓扫描一致，几秒内结束。
export default {
  '*.{ts,tsx,mjs,cjs,js}': [
    // eslint 忽略掉的文件（config/eslint.config.js 的 ignores）不算错，不报警告
    'eslint -c config/eslint.config.js --no-warn-ignored',
    'prettier --config config/.prettierrc --ignore-path config/.prettierignore --check',
  ],
  '*.{ts,tsx,mjs,js,md,json,css,html,yml,yaml}': [
    'node scripts/check-private-paths.mjs --files',
    'node scripts/scan-secrets.mjs --files',
  ],
};
