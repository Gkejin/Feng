# redact

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`packages/redact`（包名 `@feng/redact`）

日志和界面文字里的密钥打码，规则照 gitleaks

## 文件

### `index.mjs`

密钥打码模块：正则命中 + 关键字预筛 + 香农熵过滤，零第三方依赖。规则写法照 gitleaks（id / keywords / regex / entropy），出处： https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `shannonEntropy(value)` | 函数 | 12 | 香农熵，单位比特/字符。 |
| `RULES` | 常量 | 36 | 规则表。regex 带 d 标志以便取命中区间；原生 JS 不支持 gitleaks 的 (?i) 内联标志，私钥块改用 i 标志表达同一语义。 |
| `findSecrets(text)` | 函数 | 129 | 找出全部命中，区间不重叠：起点靠前者优先，同起点时规则表里靠前的优先。 |
| `redact(text)` | 函数 | 153 | 把每处命中换成 «redacted N chars»，N 是被换掉的字符数。 |
