// 提交前只检查暂存的文件：不跑类型检查、不跑测试，几秒内结束。
// 用仓库同一份 eslint / prettier 配置，参数和 `pnpm lint:eslint`、`pnpm format` 保持一致
// （prettier 的 --config / --ignore-path 与 format 脚本相同，只是加 --write）。
export default {
  '*.{ts,tsx,mjs,js}': [
    // eslint 忽略掉的文件（config/eslint.config.js 的 ignores）不算错，不报警告
    'eslint -c config/eslint.config.js --no-warn-ignored',
    'prettier --config config/.prettierrc --ignore-path config/.prettierignore --write',
  ],
};
