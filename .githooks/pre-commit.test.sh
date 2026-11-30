#!/bin/sh
# 提交钩子类型检查分流测试：
# 1. 报错文件未暂存且有未暂存改动 -> 放行
# 2. 报错文件在暂存里 -> 拦下
# 3. 报错文件在工作区干净 -> 拦下

set -u
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

hook_src=$(cd "$(dirname "$0")" && pwd)/pre-commit
[ -f "$hook_src" ] || fail "找不到被测试的钩子：$hook_src"

tmp=$(mktemp -d) || fail "建临时目录失败"
cleanup() {
  # 测试自己建的临时仓库，跑完永久删，不进回收站
  wintmp=$(cygpath -w "$tmp" 2>/dev/null || printf '%s' "$tmp")
  powershell -NoProfile -NonInteractive -Command "Remove-Item -LiteralPath '$wintmp' -Recurse -Force -ErrorAction SilentlyContinue" >/dev/null 2>&1 || true
}
trap cleanup EXIT

mkdir -p "$tmp/repo/.githooks" "$tmp/repo/node_modules/typescript/bin" "$tmp/repo/node_modules/.bin" || fail
cd "$tmp/repo" || fail
git init -q || fail
git config user.email hook-test@example.com || fail
git config user.name hook-test || fail

for f in staged.ts half-edited.ts clean.ts; do
  printf 'export const initial = 1;\n' > "$f" || fail
done
git add staged.ts half-edited.ts clean.ts || fail
git commit -qm init || fail
cp "$hook_src" .githooks/pre-commit || fail
# 钩子读工程清单（package.json 的 typecheck），临时仓库里要放一份真的
cp "$(dirname "$hook_src")/../package.json" package.json || fail

cat > node_modules/typescript/bin/tsc <<'JS'
const f = process.env.FAKE_TSC_FILE;
if (f) {
  console.error(f + '(1,1): error TS2322: fake error');
  process.exit(1);
}
process.exit(0);
JS

for b in prettier eslint stylelint; do
  printf '#!/bin/sh\nexit 0\n' > "node_modules/.bin/$b" || fail
  chmod +x "node_modules/.bin/$b" || fail
done

reset_files() {
  for f in staged.ts half-edited.ts clean.ts; do
    git show "HEAD:$f" > "$f" || fail
  done
}

run_case() {
  name=$1
  target=$2
  expect_status=$3
  expect_text=$4
  reset_files
  idx="$tmp/index-$name"
  GIT_INDEX_FILE="$idx" git read-tree HEAD || fail
  printf '\nexport const stagedChange = 1;\n' >> staged.ts || fail
  GIT_INDEX_FILE="$idx" git add -- staged.ts || fail
  if [ "$name" = "half-edited" ]; then
    printf '\nexport const halfChange = 1;\n' >> half-edited.ts || fail
  fi
  FAKE_TSC_FILE="$target" GIT_INDEX_FILE="$idx" sh .githooks/pre-commit >"$tmp/out-$name" 2>&1
  status=$?
  cat "$tmp/out-$name"
  [ "$status" -eq "$expect_status" ] || fail "$name: 退出码 $status，期望 $expect_status"
  grep -q "$expect_text" "$tmp/out-$name" || fail "$name: 输出里没有「$expect_text」"
  ok "$name"
}

run_case half-edited half-edited.ts 0 "警告：类型检查有错"
run_case staged staged.ts 1 "类型检查没过，提交已拦下"
run_case clean clean.ts 1 "类型检查没过，提交已拦下"
echo "钩子分流测试通过"
