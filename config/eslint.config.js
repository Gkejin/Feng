import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { resolve } from 'node:path';

// 配置在 config/，仓库根在它上一层：tsconfigRootDir 要指根目录
const ROOT = resolve(import.meta.dirname, '..');

// 取状态的选择器里返回新的空数组、空对象：use 开头的取状态函数每次比到的都是新值，React 一直重画，
// 报 #185 更新死循环（t1978 帮手小组时间线页脚）。React 自带的 useMemo、useState 这类不在此列。
// 拦三种写法：箭头函数直接返回「x ?? []」「x || {}」、块里 return 这样的值、三元的一支是空字面量。
// 看不到的：选择器先存进变量再传进去、useSyncExternalStore 的取值函数，这两种写时自己留意。
const STATE_HOOK_CALL =
  'CallExpression[callee.name=/^use(?!Memo$|Callback$|State$|Effect$|LayoutEffect$|Ref$|Reducer$|Id$|Transition$|DeferredValue$|Context$|ImperativeHandle$|InsertionEffect$)[A-Z]/]';
const EMPTY_LITERAL =
  ':matches(ArrayExpression[elements.length=0], ObjectExpression[properties.length=0])';
const FRESH_EMPTY_MESSAGE =
  '选择器每次返回新的空数组或空对象，React 会一直重画（#185）。在模块顶层放一个固定的空值常量（如 const NONE: readonly string[] = []）返回它，或者选择器只取原值、到组件里再补空值。';
const freshEmptySelectors = [
  `${STATE_HOOK_CALL} > ArrowFunctionExpression > LogicalExpression > ${EMPTY_LITERAL}.right`,
  `${STATE_HOOK_CALL} > ArrowFunctionExpression > BlockStatement ReturnStatement > LogicalExpression > ${EMPTY_LITERAL}.right`,
  `${STATE_HOOK_CALL} > ArrowFunctionExpression > ConditionalExpression > ${EMPTY_LITERAL}`,
].map((selector) => ({ selector, message: FRESH_EMPTY_MESSAGE }));

export default tseslint.config(
  {
    ignores: [
      'vendor/**',
      'node_modules/**',
      '**/dist/**',
      // Chrome 扩展脚本改写自 Gemini Web Bridge CLI（MIT），原样保留，不套本项目 lint 规则。
      'plugins/gemini-bridge/extension/**',
      // 打成单文件由 build-servers.mjs 生成的产物，和 dist 一样不套本项目 lint 规则。
      'build/**',
      '.cache/**',
      // 「Magpie 智能体」插件按本机路径现写的文件，不进仓库（.gitignore 也忽略了）。
      'apps/风/Magpie插件/**',
      'pnpm-lock.yaml',
      // shadcn 生成的工具函数，原样保留，不套本项目 lint 规则。
      'apps/ui/src/lib/utils.ts',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [...tseslint.configs.recommendedTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: ROOT,
      },
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      // tsconfig 开了 noPropertyAccessFromIndexSignature，索引签名只能下标访问；
      // eslint 自带的 dot-notation 不认这个选项，ts 文件改用 TS 版并放行索引签名。
      'dot-notation': 'off',
      '@typescript-eslint/dot-notation': ['error', { allowIndexSignaturePropertyAccess: true }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/require-await': 'error',
    },
  },
  {
    // 壳的 tsconfig 不收 preload（单跑 tsc 会盖掉 esbuild 产的那份），类型服务找不到它，按它自己那份 tsconfig 查
    files: ['apps/shell/preload.ts', 'apps/shell/quick-memo-preload.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: ['./apps/shell/tsconfig.preload.json'],
        tsconfigRootDir: ROOT,
      },
    },
  },
  {
    files: ['apps/base/**/*.ts', 'plugins/**/*.ts', 'plugins/**/*.tsx', 'plugins/**/*.mjs'],
    rules: { 'no-console': 'error' },
  },
  {
    // M4-安1：插件服务端只能拿 scope 能力，不能直接 import 全局 fs / 进程 / sqlite。
    files: ['plugins/*/server/**/*.{ts,mjs}'],
    // 和界面插件一样：代码里写的 eslint-disable 不算数，缺能力就补内核接口。
    // 行内的 /* global */ 也跟着失效，插件服务端用得到的全局量统一在这里声明。
    linterOptions: { noInlineConfig: true },
    languageOptions: { globals: { process: 'readonly', URL: 'readonly' } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:fs', 'node:fs/*', 'fs', 'fs/*'],
              message: '插件服务端不能直接导入 fs，请走 ctx.fs(scope)。',
            },
            {
              group: ['node:child_process', 'child_process'],
              message: '插件服务端不能直接拉进程，请走内核下发的能力。',
            },
            {
              group: ['node:sqlite', 'sqlite'],
              message: '插件服务端不能直接开数据库，请走 ctx.db(scope)。',
            },
          ],
        },
      ],
    },
  },
  {
    // 契约包也打进界面和沙箱 preload，那两处没有 Node 内置模块：源码一律不引，路径运算写纯字符串版本。
    files: ['packages/contracts/src/**/*.ts'],
    ignores: ['packages/contracts/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:*',
                'fs',
                'path',
                'os',
                'url',
                'util',
                'crypto',
                'child_process',
                'stream',
                'events',
                'buffer',
              ],
              message: '契约包也给界面和沙箱 preload 用，不能引 Node 内置模块。',
            },
          ],
        },
      ],
    },
  },
  {
    // 界面插件只能从 @host 或第三方包取外部能力；相对路径不许越过本插件目录。
    files: ['plugins/*/client/**/*.{ts,tsx,mjs,js}'],
    // 插件代码里写的 eslint-disable 一律不算数：缺能力就补 @host 接口，不靠注释关掉沙箱检查。
    linterOptions: { noInlineConfig: true },
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'document',
          property: 'defaultView',
          message: '插件不能经 document.defaultView 拿窗口；需要的能力经 @host 插件接口取。',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='fengApp']",
          message: '插件不能读 fengApp 桥；需要的能力经 @host 插件接口取。',
        },
        {
          selector: "MemberExpression[computed=true][property.value='fengApp']",
          message: '插件不能读 fengApp 桥；需要的能力经 @host 插件接口取。',
        },
        {
          selector: "Property[key.name='fengApp']",
          message: '插件不能读 fengApp 桥；需要的能力经 @host 插件接口取。',
        },
        {
          selector: "Property[computed=true][key.value='fengApp']",
          message: '插件不能读 fengApp 桥；需要的能力经 @host 插件接口取。',
        },
        ...['window', 'globalThis', 'self'].map((object) => ({
          selector: `MemberExpression[computed=true][object.name='${object}']`,
          message: `插件不能对 ${object} 用方括号取属性；需要的能力经 @host 插件接口取。`,
        })),
        ...['window', 'globalThis', 'self'].map((object) => ({
          selector: `VariableDeclarator[init.name='${object}']`,
          message: `插件不能把 ${object} 起别名；需要的能力经 @host 插件接口取。`,
        })),
        {
          selector: "CallExpression[callee.name='eval']",
          message: '插件不能动态执行代码；需要的能力经 @host 插件接口取。',
        },
        {
          selector: "CallExpression[callee.name='Function']",
          message: '插件不能动态执行代码；需要的能力经 @host 插件接口取。',
        },
        {
          selector: "NewExpression[callee.name='Function']",
          message: '插件不能动态执行代码；需要的能力经 @host 插件接口取。',
        },
        ...['Reflect.get', 'Object.getOwnPropertyDescriptor'].flatMap((method) =>
          ['window', 'globalThis', 'self'].map((object) => {
            const [owner, property] = method.split('.');
            return {
              selector: `CallExpression[callee.object.name='${owner}'][callee.property.name='${property}'][arguments.0.name='${object}']`,
              message: `插件不能经 ${method} 从 ${object} 取属性；需要的能力经 @host 插件接口取。`,
            };
          }),
        ),
        // 同一个文件只认最后一份 no-restricted-syntax，取状态选择器那几条并进这里。
        ...freshEmptySelectors,
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/apps/ui/src/**',
                '../**/apps/ui/**',
                '**/host/kit/**',
                '**/components/**',
                '../../**/client/**',
                '../../../*',
                '../../../**',
                '@host/*',
                'plugins/**',
                '*/client/**',
              ],
              message:
                '插件只能从 @host 取宿主能力，不能直引 apps/ui/src、@host 内部路径或别的插件文件。',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['plugins/*/client/**/*.{mjs,js}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['scripts/**/*.mjs', 'packages/*/scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // M13 安全补项 1：审计哈希链的唯一算法实现。写入路径与 store 都是 CommonJS，
    // 迁移补算和两条命令行脚本（ESM）也要用同一份，所以只能用 .cjs 让两边都能加载。
    files: ['packages/store/*.cjs'],
    languageOptions: { globals: { ...globals.node, ...globals.commonjs } },
  },
  {
    // 插件宿主入口里的 Set.delete / server.close 都在明确对象上直接调用，
    // unbound-method 对闭包捕获对象的这类调用是误报。
    files: ['plugins/plugin-host/main.ts'],
    rules: { '@typescript-eslint/unbound-method': 'off' },
  },
  {
    files: ['apps/风/**/*.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // 插件的 client 已在上面那份里并进去了；外壳这边单独一份。
    files: ['apps/ui/src/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...freshEmptySelectors] },
  },
  {
    files: ['apps/ui/src/**/*.{ts,tsx}', 'plugins/*/client/ui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
);
