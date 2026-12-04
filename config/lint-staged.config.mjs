// 提交前只检查暂存的文件：不跑类型检查、不跑测试，几秒内结束。
// 钩子带 --no-stash：不备份、不还原暂存区和工作区。成员都按路径整文件提交，
// 几件活同时提交时不会把别人的暂存区盖回旧版；钩子失败后 prettier 写过的格式留在工作区，得人工收。
// 用仓库同一份 eslint / prettier 配置，参数和 `pnpm lint:eslint`、`pnpm format` 保持一致
// （prettier 的 --config / --ignore-path 与 format 脚本相同，只是加 --write）。
// 私人路径检查按同一批暂存文件跑：check-private-paths --files 只查传进来的文件，几秒内结束。
// 密钥检查暂不接入：scan-secrets 目前只认 --target 目录，lint-staged 追加文件会报
// 「不认识的参数」退 2，把整条提交卡死；等它支持按文件扫再接进来。
export default {
  '*.{ts,tsx,mjs,js}': [
    // eslint 忽略掉的文件（config/eslint.config.js 的 ignores）不算错，不报警告
    'eslint -c config/eslint.config.js --no-warn-ignored',
    'prettier --config config/.prettierrc --ignore-path config/.prettierignore --write',
  ],
  '*.{ts,tsx,mjs,js,md,json,css,html,yml,yaml}': ['node scripts/check-private-paths.mjs --files'],
};
