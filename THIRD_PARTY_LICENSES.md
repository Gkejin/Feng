# 第三方依赖许可证清单

本文件由 `npm run licenses:gen` 自动生成，用 `npm run licenses:check` 校验是否过期；请勿手工编辑。
数据来自本地依赖闭包 `npx pnpm licenses list --prod --json`，只读本地依赖，不联网。
手动整理的主要组件说明见 `THIRD_PARTY_NOTICES.md`。

<!-- feng-third-party-licenses:v1
[{"name":"@anthropic-ai/sdk","version":"0.129.0","license":"MIT","homepage":"https://github.com/anthropics/anthropic-sdk-typescript#readme"},{"name":"@aws-sdk/client-bedrock-runtime","version":"3.1127.0","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/clients/client-bedrock-runtime"},{"name":"@aws-sdk/core","version":"3.981.0","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/core"},{"name":"@aws-sdk/credential-provider-env","version":"3.972.84","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-env"},{"name":"@aws-sdk/credential-provider-http","version":"3.972.86","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-http"},{"name":"@aws-sdk/credential-provider-ini","version":"3.973.30","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-ini"},{"name":"@aws-sdk/credential-provider-login","version":"3.972.92","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-login"},{"name":"@aws-sdk/credential-provider-node","version":"3.972.97","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-node"},{"name":"@aws-sdk/credential-provider-process","version":"3.972.84","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-process"},{"name":"@aws-sdk/credential-provider-sso","version":"3.973.28","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-sso"},{"name":"@aws-sdk/credential-provider-web-identity","version":"3.972.90","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-web-identity"},{"name":"@aws-sdk/eventstream-handler-node","version":"3.972.42","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/eventstream-handler-node"},{"name":"@aws-sdk/middleware-eventstream","version":"3.972.38","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/middleware-eventstream"},{"name":"@aws-sdk/middleware-websocket","version":"3.972.66","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/middleware-websocket"},{"name":"@aws-sdk/nested-clients","version":"3.998.3","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages/nested-clients"},{"name":"@aws-sdk/signature-v4-multi-region","version":"3.996.52","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages/signature-v4-multi-region"},{"name":"@aws-sdk/token-providers","version":"3.1127.0","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages/token-providers"},{"name":"@aws-sdk/token-providers","version":"3.1166.0","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages/token-providers"},{"name":"@aws-sdk/types","version":"3.975.1","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/types"},{"name":"@aws-sdk/xml-builder","version":"3.972.43","license":"Apache-2.0","homepage":"https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/xml-builder"},{"name":"@aws/lambda-invoke-store","version":"0.3.0","license":"Apache-2.0","homepage":"https://github.com/awslabs/aws-lambda-invoke-store"},{"name":"@babel/runtime","version":"7.29.14","license":"MIT","homepage":"https://babel.dev/docs/en/next/babel-runtime"},{"name":"@earendil-works/pi-ai","version":"1.5.2","license":"MIT","homepage":"https://github.com/earendil-works/pi#readme"},{"name":"@earendil-works/pi-schema","version":"1.5.2","license":"MIT","homepage":"https://github.com/earendil-works/pi#readme"},{"name":"@earendil-works/pi-telemetry","version":"1.5.2","license":"MIT","homepage":"https://github.com/earendil-works/pi#readme"},{"name":"@google/genai","version":"2.21.0","license":"Apache-2.0","homepage":"https://github.com/googleapis/js-genai#readme"},{"name":"@hono/node-server","version":"2.1.9","license":"MIT","homepage":"https://github.com/honojs/node-server"},{"name":"@jitl/quickjs-ffi-types","version":"0.32.0","license":"MIT","homepage":"https://github.com/justjake/quickjs-emscripten#readme"},{"name":"@jitl/quickjs-wasmfile-debug-asyncify","version":"0.32.0","license":"MIT","homepage":"https://github.com/justjake/quickjs-emscripten#readme"},{"name":"@jitl/quickjs-wasmfile-debug-sync","version":"0.32.0","license":"MIT","homepage":"https://github.com/justjake/quickjs-emscripten#readme"},{"name":"@jitl/quickjs-wasmfile-release-asyncify","version":"0.32.0","license":"MIT","homepage":"https://github.com/justjake/quickjs-emscripten#readme"},{"name":"@jitl/quickjs-wasmfile-release-sync","version":"0.32.0","license":"MIT","homepage":"https://github.com/justjake/quickjs-emscripten#readme"},{"name":"@modelcontextprotocol/sdk","version":"1.32.2","license":"MIT","homepage":"https://modelcontextprotocol.io"},{"name":"@protobufjs/aspromise","version":"1.1.2","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/base64","version":"1.1.2","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/codegen","version":"2.0.5","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/eventemitter","version":"1.1.1","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/fetch","version":"1.1.1","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/float","version":"1.0.2","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/path","version":"1.1.2","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/pool","version":"1.1.0","license":"BSD-3-Clause","homepage":"https://github.com/dcodeIO/protobuf.js#readme"},{"name":"@protobufjs/utf8","version":"1.1.2","license":"BSD-3-Clause","homepage":"https://github.com/protobufjs/protobuf.js#readme"},{"name":"@smithy/core","version":"3.41.0","license":"Apache-2.0","homepage":"https://github.com/smithy-lang/smithy-typescript/tree/main/packages/core"},{"name":"@smithy/credential-provider-imds","version":"4.5.2","license":"Apache-2.0","homepage":"https://github.com/smithy-lang/smithy-typescript/tree/main/packages/credential-provider-imds"},{"name":"@smithy/fetch-http-handler","version":"5.8.1","license":"Apache-2.0","homepage":"https://github.com/smithy-lang/smithy-typescript/tree/main/packages/fetch-http-handler"},{"name":"@smithy/node-http-handler","version":"4.12.1","license":"Apache-2.0","homepage":"https://github.com/smithy-lang/smithy-typescript/tree/main/packages/node-http-handler"},{"name":"@smithy/node-http-handler","version":"4.14.2","license":"Apache-2.0","homepage":"https://github.com/smithy-lang/smithy-typescript/tree/main/packages/node-http-handler"},{"name":"@smithy/signature-v4","version":"5.7.5","license":"Apache-2.0","homepage":"https://github.com/smithy-lang/smithy-typescript/tree/main/packages/signature-v4"},{"name":"@smithy/types","version":"4.20.0","license":"Apache-2.0","homepage":"https://github.com/smithy-lang/smithy-typescript/tree/main/packages/types"},{"name":"@stablelib/base64","version":"1.0.1","license":"MIT","homepage":"https://github.com/StableLib/stablelib/tree/master/packages/base64"},{"name":"@types/node","version":"24.19.2","license":"MIT","homepage":"https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node"},{"name":"@types/retry","version":"0.12.0","license":"MIT","homepage":"https://github.com/DefinitelyTyped/DefinitelyTyped#readme"},{"name":"accepts","version":"2.0.0","license":"MIT","homepage":"https://github.com/jshttp/accepts#readme"},{"name":"agent-base","version":"7.1.4","license":"MIT","homepage":"https://github.com/TooTallNate/proxy-agents#readme"},{"name":"agent-base","version":"9.0.0","license":"MIT","homepage":"https://github.com/TooTallNate/proxy-agents#readme"},{"name":"ajv","version":"8.20.0","license":"MIT","homepage":"https://ajv.js.org"},{"name":"ajv-formats","version":"3.0.1","license":"MIT","homepage":"https://github.com/ajv-validator/ajv-formats#readme"},{"name":"base64-js","version":"1.5.1","license":"MIT","homepage":"https://github.com/beatgammit/base64-js"},{"name":"bignumber.js","version":"9.3.1","license":"MIT","homepage":"https://github.com/MikeMcl/bignumber.js#readme"},{"name":"body-parser","version":"2.4.0","license":"MIT","homepage":"https://github.com/expressjs/body-parser#readme"},{"name":"bowser","version":"2.15.0","license":"MIT","homepage":"https://github.com/bowser-js/bowser"},{"name":"buffer-equal-constant-time","version":"1.0.1","license":"BSD-3-Clause","homepage":"https://github.com/goinstant/buffer-equal-constant-time#readme"},{"name":"bytes","version":"3.1.2","license":"MIT","homepage":"https://github.com/visionmedia/bytes.js#readme"},{"name":"call-bind-apply-helpers","version":"1.0.2","license":"MIT","homepage":"https://github.com/ljharb/call-bind-apply-helpers#readme"},{"name":"call-bound","version":"1.0.4","license":"MIT","homepage":"https://github.com/ljharb/call-bound#readme"},{"name":"chokidar","version":"4.0.3","license":"MIT","homepage":"https://github.com/paulmillr/chokidar"},{"name":"content-disposition","version":"2.0.1","license":"MIT","homepage":"https://github.com/jshttp/content-disposition#readme"},{"name":"content-type","version":"1.0.5","license":"MIT","homepage":"https://github.com/jshttp/content-type#readme"},{"name":"content-type","version":"2.1.0","license":"MIT","homepage":"https://github.com/jshttp/content-type#readme"},{"name":"cookie","version":"0.7.2","license":"MIT","homepage":"https://github.com/jshttp/cookie#readme"},{"name":"cookie-signature","version":"1.2.2","license":"MIT","homepage":"https://github.com/visionmedia/node-cookie-signature#readme"},{"name":"cors","version":"2.8.6","license":"MIT","homepage":"https://github.com/expressjs/cors#readme"},{"name":"croner","version":"11.0.1","license":"MIT","homepage":"https://croner.56k.guru"},{"name":"cross-spawn","version":"7.0.6","license":"MIT","homepage":"https://github.com/moxystudio/node-cross-spawn"},{"name":"data-uri-to-buffer","version":"4.0.1","license":"MIT","homepage":"https://github.com/TooTallNate/node-data-uri-to-buffer"},{"name":"debug","version":"4.4.3","license":"MIT","homepage":"https://github.com/debug-js/debug#readme"},{"name":"depd","version":"2.0.0","license":"MIT","homepage":"https://github.com/dougwilson/nodejs-depd#readme"},{"name":"diff","version":"8.0.4","license":"BSD-3-Clause","homepage":"https://github.com/kpdecker/jsdiff#readme"},{"name":"dunder-proto","version":"1.0.1","license":"MIT","homepage":"https://github.com/es-shims/dunder-proto#readme"},{"name":"ecdsa-sig-formatter","version":"1.0.11","license":"Apache-2.0","homepage":"https://github.com/Brightspace/node-ecdsa-sig-formatter#readme"},{"name":"ee-first","version":"1.1.1","license":"MIT","homepage":"https://github.com/jonathanong/ee-first#readme"},{"name":"encodeurl","version":"2.0.3","license":"MIT","homepage":"https://github.com/pillarjs/encodeurl#readme"},{"name":"es-define-property","version":"1.0.1","license":"MIT","homepage":"https://github.com/ljharb/es-define-property#readme"},{"name":"es-errors","version":"1.3.0","license":"MIT","homepage":"https://github.com/ljharb/es-errors#readme"},{"name":"es-object-atoms","version":"1.1.2","license":"MIT","homepage":"https://github.com/ljharb/es-object-atoms#readme"},{"name":"escape-html","version":"1.0.3","license":"MIT","homepage":"https://github.com/component/escape-html#readme"},{"name":"etag","version":"1.8.1","license":"MIT","homepage":"https://github.com/jshttp/etag#readme"},{"name":"eventsource","version":"3.0.7","license":"MIT","homepage":"https://github.com/EventSource/eventsource#readme"},{"name":"eventsource-parser","version":"3.1.1","license":"MIT","homepage":"https://github.com/rexxars/eventsource-parser#readme"},{"name":"express","version":"5.3.0","license":"MIT","homepage":"https://expressjs.com/"},{"name":"express-rate-limit","version":"8.7.5","license":"MIT","homepage":"https://github.com/express-rate-limit/express-rate-limit"},{"name":"extend","version":"3.0.2","license":"MIT","homepage":"https://github.com/justmoon/node-extend#readme"},{"name":"fast-deep-equal","version":"3.1.3","license":"MIT","homepage":"https://github.com/epoberezkin/fast-deep-equal#readme"},{"name":"fast-sha256","version":"1.3.0","license":"Unlicense","homepage":"https://github.com/dchest/fast-sha256-js#readme"},{"name":"fast-uri","version":"3.1.9","license":"BSD-3-Clause","homepage":"https://github.com/fastify/fast-uri"},{"name":"fetch-blob","version":"3.2.0","license":"MIT","homepage":"https://github.com/node-fetch/fetch-blob#readme"},{"name":"finalhandler","version":"2.1.1","license":"MIT","homepage":"https://github.com/pillarjs/finalhandler#readme"},{"name":"formdata-polyfill","version":"4.0.10","license":"MIT","homepage":"https://github.com/jimmywarting/FormData#readme"},{"name":"forwarded","version":"0.2.0","license":"MIT","homepage":"https://github.com/jshttp/forwarded#readme"},{"name":"fresh","version":"2.0.0","license":"MIT","homepage":"https://github.com/jshttp/fresh#readme"},{"name":"function-bind","version":"1.1.2","license":"MIT","homepage":"https://github.com/Raynos/function-bind"},{"name":"gaxios","version":"7.3.1","license":"Apache-2.0","homepage":"https://github.com/googleapis/google-cloud-node/tree/main/core/packages/gaxios"},{"name":"gcp-metadata","version":"8.1.2","license":"Apache-2.0","homepage":"https://github.com/googleapis/google-cloud-node-core/tree/main/packages/gcp-metadata"},{"name":"get-intrinsic","version":"1.3.0","license":"MIT","homepage":"https://github.com/ljharb/get-intrinsic#readme"},{"name":"get-proto","version":"1.0.1","license":"MIT","homepage":"https://github.com/ljharb/get-proto#readme"},{"name":"google-auth-library","version":"10.9.1","license":"Apache-2.0","homepage":"https://github.com/googleapis/google-cloud-node/tree/main/core/packages/google-auth-library-nodejs"},{"name":"google-logging-utils","version":"1.1.3","license":"Apache-2.0","homepage":"https://github.com/googleapis/google-cloud-node-core/tree/main/dev-packages/logging-utils"},{"name":"gopd","version":"1.2.0","license":"MIT","homepage":"https://github.com/ljharb/gopd#readme"},{"name":"has-symbols","version":"1.1.0","license":"MIT","homepage":"https://github.com/ljharb/has-symbols#readme"},{"name":"hasown","version":"2.0.4","license":"MIT","homepage":"https://github.com/inspect-js/hasOwn#readme"},{"name":"hono","version":"4.13.19","license":"MIT","homepage":"https://hono.dev"},{"name":"http-errors","version":"2.0.1","license":"MIT","homepage":"https://github.com/jshttp/http-errors#readme"},{"name":"http-proxy-agent","version":"9.1.0","license":"MIT","homepage":"https://github.com/TooTallNate/proxy-agents#readme"},{"name":"https-proxy-agent","version":"7.0.6","license":"MIT","homepage":"https://github.com/TooTallNate/proxy-agents#readme"},{"name":"https-proxy-agent","version":"9.1.0","license":"MIT","homepage":"https://github.com/TooTallNate/proxy-agents#readme"},{"name":"iconv-lite","version":"0.7.3","license":"MIT","homepage":"https://github.com/pillarjs/iconv-lite"},{"name":"inherits","version":"2.0.4","license":"ISC","homepage":"https://github.com/isaacs/inherits#readme"},{"name":"ip-address","version":"10.7.6","license":"MIT","homepage":"https://github.com/beaugunderson/ip-address#readme"},{"name":"ipaddr.js","version":"1.9.1","license":"MIT","homepage":"https://github.com/whitequark/ipaddr.js#readme"},{"name":"is-promise","version":"4.0.0","license":"MIT","homepage":"https://github.com/then/is-promise#readme"},{"name":"isexe","version":"2.0.0","license":"ISC","homepage":"https://github.com/isaacs/isexe#readme"},{"name":"jose","version":"6.2.18","license":"MIT","homepage":"https://github.com/panva/jose"},{"name":"json-bigint","version":"1.0.0","license":"MIT","homepage":"https://github.com/sidorares/json-bigint#readme"},{"name":"json-schema-to-ts","version":"3.1.1","license":"MIT","homepage":"https://github.com/ThomasAribart/json-schema-to-ts#readme"},{"name":"json-schema-traverse","version":"1.0.0","license":"MIT","homepage":"https://github.com/epoberezkin/json-schema-traverse#readme"},{"name":"json-schema-typed","version":"8.0.2","license":"BSD-2-Clause","homepage":"https://github.com/RemyRylan/json-schema-typed/tree/main/dist/node"},{"name":"jwa","version":"2.0.1","license":"MIT","homepage":"https://github.com/brianloveswords/node-jwa#readme"},{"name":"jws","version":"4.0.1","license":"MIT","homepage":"https://github.com/brianloveswords/node-jws#readme"},{"name":"long","version":"5.3.2","license":"Apache-2.0","homepage":"https://github.com/dcodeIO/long.js#readme"},{"name":"math-intrinsics","version":"1.1.0","license":"MIT","homepage":"https://github.com/es-shims/math-intrinsics#readme"},{"name":"media-typer","version":"1.1.1","license":"MIT","homepage":"https://github.com/jshttp/media-typer#readme"},{"name":"merge-descriptors","version":"2.0.0","license":"MIT","homepage":"https://github.com/sindresorhus/merge-descriptors#readme"},{"name":"mime-db","version":"1.54.0","license":"MIT","homepage":"https://github.com/jshttp/mime-db#readme"},{"name":"mime-types","version":"3.0.2","license":"MIT","homepage":"https://github.com/jshttp/mime-types#readme"},{"name":"ms","version":"2.1.3","license":"MIT","homepage":"https://github.com/vercel/ms#readme"},{"name":"negotiator","version":"1.1.0","license":"MIT","homepage":"https://github.com/jshttp/negotiator#readme"},{"name":"node-domexception","version":"1.0.0","license":"MIT","homepage":"https://github.com/jimmywarting/node-domexception#readme"},{"name":"node-fetch","version":"3.3.2","license":"MIT","homepage":"https://github.com/node-fetch/node-fetch"},{"name":"object-assign","version":"4.1.1","license":"MIT","homepage":"https://github.com/sindresorhus/object-assign#readme"},{"name":"object-inspect","version":"1.14.0","license":"MIT","homepage":"https://github.com/inspect-js/object-inspect"},{"name":"on-finished","version":"2.4.2","license":"MIT","homepage":"https://github.com/jshttp/on-finished#readme"},{"name":"once","version":"1.4.0","license":"ISC","homepage":"https://github.com/isaacs/once#readme"},{"name":"openai","version":"7.19.0","license":"Apache-2.0","homepage":"https://github.com/openai/openai-node#readme"},{"name":"p-retry","version":"4.6.2","license":"MIT","homepage":"https://github.com/sindresorhus/p-retry#readme"},{"name":"parseurl","version":"1.3.3","license":"MIT","homepage":"https://github.com/pillarjs/parseurl#readme"},{"name":"partial-json","version":"0.1.7","license":"MIT","homepage":"https://promplate.dev/partial-json-parser"},{"name":"path-key","version":"3.1.1","license":"MIT","homepage":"https://github.com/sindresorhus/path-key#readme"},{"name":"path-to-regexp","version":"8.4.2","license":"MIT","homepage":"https://github.com/pillarjs/path-to-regexp#readme"},{"name":"pkce-challenge","version":"5.0.1","license":"MIT","homepage":"https://github.com/crouchcd/pkce-challenge#readme"},{"name":"protobufjs","version":"7.6.6","license":"BSD-3-Clause","homepage":"https://protobufjs.github.io/protobuf.js/"},{"name":"proxy-addr","version":"2.0.8","license":"MIT","homepage":"https://github.com/jshttp/proxy-addr#readme"},{"name":"proxy-agent-negotiate","version":"1.1.0","license":"MIT","homepage":"https://github.com/TooTallNate/proxy-agents#readme"},{"name":"qs","version":"6.17.1","license":"BSD-3-Clause","homepage":"https://github.com/ljharb/qs"},{"name":"quickjs-emscripten","version":"0.32.0","license":"MIT","homepage":"https://github.com/justjake/quickjs-emscripten#readme"},{"name":"quickjs-emscripten-core","version":"0.32.0","license":"MIT","homepage":"https://github.com/justjake/quickjs-emscripten#readme"},{"name":"range-parser","version":"1.3.0","license":"MIT","homepage":"https://github.com/jshttp/range-parser#readme"},{"name":"raw-body","version":"3.0.2","license":"MIT","homepage":"https://github.com/stream-utils/raw-body#readme"},{"name":"readdirp","version":"4.1.2","license":"MIT","homepage":"https://github.com/paulmillr/readdirp"},{"name":"require-from-string","version":"2.0.2","license":"MIT","homepage":"https://github.com/floatdrop/require-from-string#readme"},{"name":"retry","version":"0.13.1","license":"MIT","homepage":"https://github.com/tim-kos/node-retry"},{"name":"router","version":"2.3.0","license":"MIT","homepage":"https://github.com/pillarjs/router#readme"},{"name":"safe-buffer","version":"5.2.1","license":"MIT","homepage":"https://github.com/feross/safe-buffer"},{"name":"safer-buffer","version":"2.1.2","license":"MIT","homepage":"https://github.com/ChALkeR/safer-buffer#readme"},{"name":"send","version":"1.2.1","license":"MIT","homepage":"https://github.com/pillarjs/send#readme"},{"name":"serve-static","version":"2.2.1","license":"MIT","homepage":"https://github.com/expressjs/serve-static#readme"},{"name":"setprototypeof","version":"1.2.0","license":"ISC","homepage":"https://github.com/wesleytodd/setprototypeof"},{"name":"shebang-command","version":"2.0.0","license":"MIT","homepage":"https://github.com/kevva/shebang-command#readme"},{"name":"shebang-regex","version":"3.0.0","license":"MIT","homepage":"https://github.com/sindresorhus/shebang-regex#readme"},{"name":"side-channel","version":"1.1.1","license":"MIT","homepage":"https://github.com/ljharb/side-channel#readme"},{"name":"side-channel-list","version":"1.0.1","license":"MIT","homepage":"https://github.com/ljharb/side-channel-list#readme"},{"name":"side-channel-map","version":"1.0.1","license":"MIT","homepage":"https://github.com/ljharb/side-channel-map#readme"},{"name":"side-channel-weakmap","version":"1.0.2","license":"MIT","homepage":"https://github.com/ljharb/side-channel-weakmap#readme"},{"name":"standardwebhooks","version":"1.3.0","license":"MIT","homepage":"https://github.com/standard-webhooks/standard-webhooks/tree/main/libraries/javascript"},{"name":"statuses","version":"2.0.2","license":"MIT","homepage":"https://github.com/jshttp/statuses#readme"},{"name":"supports-color","version":"9.4.0","license":"MIT","homepage":"https://github.com/chalk/supports-color#readme"},{"name":"toidentifier","version":"1.0.1","license":"MIT","homepage":"https://github.com/component/toidentifier#readme"},{"name":"ts-algebra","version":"2.0.0","license":"MIT","homepage":"https://github.com/ThomasAribart/ts-algebra#readme"},{"name":"tslib","version":"2.9.1","license":"0BSD","homepage":"https://www.typescriptlang.org/"},{"name":"type-is","version":"2.1.0","license":"MIT","homepage":"https://github.com/jshttp/type-is#readme"},{"name":"typebox","version":"1.3.27","license":"MIT","homepage":"https://github.com/sinclairzx81/typebox#readme"},{"name":"typescript","version":"6.0.3","license":"Apache-2.0","homepage":"https://www.typescriptlang.org/"},{"name":"undici","version":"7.30.2","license":"MIT","homepage":"https://undici.nodejs.org"},{"name":"undici-types","version":"7.24.6","license":"MIT","homepage":"https://undici.nodejs.org"},{"name":"unpipe","version":"1.0.0","license":"MIT","homepage":"https://github.com/stream-utils/unpipe#readme"},{"name":"vary","version":"1.1.2","license":"MIT","homepage":"https://github.com/jshttp/vary#readme"},{"name":"web-streams-polyfill","version":"3.3.3","license":"MIT","homepage":"https://github.com/MattiasBuelens/web-streams-polyfill#readme"},{"name":"which","version":"2.0.2","license":"ISC","homepage":"https://github.com/isaacs/node-which#readme"},{"name":"wrappy","version":"1.0.2","license":"ISC","homepage":"https://github.com/npm/wrappy"},{"name":"ws","version":"8.23.0","license":"MIT","homepage":"https://github.com/websockets/ws"},{"name":"zod","version":"4.6.7","license":"MIT","homepage":"https://zod.dev"},{"name":"zod-to-json-schema","version":"3.25.2","license":"ISC","homepage":"https://github.com/StefanTerdell/zod-to-json-schema#readme"}]
-->

## 要注意的

以下依赖的许可证限制分发或未声明许可证，公开发布前需人工核对；它们不再列入后面的按许可证分组。

（无）

## 0BSD

| 包名 | 版本 | 许可证 | 主页 |
| --- | --- | --- | --- |
| tslib | 2.9.1 | 0BSD | https://www.typescriptlang.org/ |

## Apache-2.0

| 包名 | 版本 | 许可证 | 主页 |
| --- | --- | --- | --- |
| @aws-sdk/client-bedrock-runtime | 3.1127.0 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/clients/client-bedrock-runtime |
| @aws-sdk/core | 3.981.0 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/core |
| @aws-sdk/credential-provider-env | 3.972.84 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-env |
| @aws-sdk/credential-provider-http | 3.972.86 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-http |
| @aws-sdk/credential-provider-ini | 3.973.30 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-ini |
| @aws-sdk/credential-provider-login | 3.972.92 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-login |
| @aws-sdk/credential-provider-node | 3.972.97 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-node |
| @aws-sdk/credential-provider-process | 3.972.84 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-process |
| @aws-sdk/credential-provider-sso | 3.973.28 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-sso |
| @aws-sdk/credential-provider-web-identity | 3.972.90 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-web-identity |
| @aws-sdk/eventstream-handler-node | 3.972.42 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/eventstream-handler-node |
| @aws-sdk/middleware-eventstream | 3.972.38 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/middleware-eventstream |
| @aws-sdk/middleware-websocket | 3.972.66 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/middleware-websocket |
| @aws-sdk/nested-clients | 3.998.3 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages/nested-clients |
| @aws-sdk/signature-v4-multi-region | 3.996.52 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages/signature-v4-multi-region |
| @aws-sdk/token-providers | 3.1127.0 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages/token-providers |
| @aws-sdk/token-providers | 3.1166.0 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages/token-providers |
| @aws-sdk/types | 3.975.1 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/types |
| @aws-sdk/xml-builder | 3.972.43 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/xml-builder |
| @aws/lambda-invoke-store | 0.3.0 | Apache-2.0 | https://github.com/awslabs/aws-lambda-invoke-store |
| @google/genai | 2.21.0 | Apache-2.0 | https://github.com/googleapis/js-genai#readme |
| @smithy/core | 3.41.0 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/core |
| @smithy/credential-provider-imds | 4.5.2 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/credential-provider-imds |
| @smithy/fetch-http-handler | 5.8.1 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/fetch-http-handler |
| @smithy/node-http-handler | 4.12.1 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/node-http-handler |
| @smithy/node-http-handler | 4.14.2 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/node-http-handler |
| @smithy/signature-v4 | 5.7.5 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/signature-v4 |
| @smithy/types | 4.20.0 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript/tree/main/packages/types |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 | https://github.com/Brightspace/node-ecdsa-sig-formatter#readme |
| gaxios | 7.3.1 | Apache-2.0 | https://github.com/googleapis/google-cloud-node/tree/main/core/packages/gaxios |
| gcp-metadata | 8.1.2 | Apache-2.0 | https://github.com/googleapis/google-cloud-node-core/tree/main/packages/gcp-metadata |
| google-auth-library | 10.9.1 | Apache-2.0 | https://github.com/googleapis/google-cloud-node/tree/main/core/packages/google-auth-library-nodejs |
| google-logging-utils | 1.1.3 | Apache-2.0 | https://github.com/googleapis/google-cloud-node-core/tree/main/dev-packages/logging-utils |
| long | 5.3.2 | Apache-2.0 | https://github.com/dcodeIO/long.js#readme |
| openai | 7.19.0 | Apache-2.0 | https://github.com/openai/openai-node#readme |
| typescript | 6.0.3 | Apache-2.0 | https://www.typescriptlang.org/ |

## BSD-2-Clause

| 包名 | 版本 | 许可证 | 主页 |
| --- | --- | --- | --- |
| json-schema-typed | 8.0.2 | BSD-2-Clause | https://github.com/RemyRylan/json-schema-typed/tree/main/dist/node |

## BSD-3-Clause

| 包名 | 版本 | 许可证 | 主页 |
| --- | --- | --- | --- |
| @protobufjs/aspromise | 1.1.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/base64 | 1.1.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/codegen | 2.0.5 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/eventemitter | 1.1.1 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/fetch | 1.1.1 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/float | 1.0.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/path | 1.1.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/pool | 1.1.0 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/utf8 | 1.1.2 | BSD-3-Clause | https://github.com/protobufjs/protobuf.js#readme |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause | https://github.com/goinstant/buffer-equal-constant-time#readme |
| diff | 8.0.4 | BSD-3-Clause | https://github.com/kpdecker/jsdiff#readme |
| fast-uri | 3.1.9 | BSD-3-Clause | https://github.com/fastify/fast-uri |
| protobufjs | 7.6.6 | BSD-3-Clause | https://protobufjs.github.io/protobuf.js/ |
| qs | 6.17.1 | BSD-3-Clause | https://github.com/ljharb/qs |

## ISC

| 包名 | 版本 | 许可证 | 主页 |
| --- | --- | --- | --- |
| inherits | 2.0.4 | ISC | https://github.com/isaacs/inherits#readme |
| isexe | 2.0.0 | ISC | https://github.com/isaacs/isexe#readme |
| once | 1.4.0 | ISC | https://github.com/isaacs/once#readme |
| setprototypeof | 1.2.0 | ISC | https://github.com/wesleytodd/setprototypeof |
| which | 2.0.2 | ISC | https://github.com/isaacs/node-which#readme |
| wrappy | 1.0.2 | ISC | https://github.com/npm/wrappy |
| zod-to-json-schema | 3.25.2 | ISC | https://github.com/StefanTerdell/zod-to-json-schema#readme |

## MIT

| 包名 | 版本 | 许可证 | 主页 |
| --- | --- | --- | --- |
| @anthropic-ai/sdk | 0.129.0 | MIT | https://github.com/anthropics/anthropic-sdk-typescript#readme |
| @babel/runtime | 7.29.14 | MIT | https://babel.dev/docs/en/next/babel-runtime |
| @earendil-works/pi-ai | 1.5.2 | MIT | https://github.com/earendil-works/pi#readme |
| @earendil-works/pi-schema | 1.5.2 | MIT | https://github.com/earendil-works/pi#readme |
| @earendil-works/pi-telemetry | 1.5.2 | MIT | https://github.com/earendil-works/pi#readme |
| @hono/node-server | 2.1.9 | MIT | https://github.com/honojs/node-server |
| @jitl/quickjs-ffi-types | 0.32.0 | MIT | https://github.com/justjake/quickjs-emscripten#readme |
| @jitl/quickjs-wasmfile-debug-asyncify | 0.32.0 | MIT | https://github.com/justjake/quickjs-emscripten#readme |
| @jitl/quickjs-wasmfile-debug-sync | 0.32.0 | MIT | https://github.com/justjake/quickjs-emscripten#readme |
| @jitl/quickjs-wasmfile-release-asyncify | 0.32.0 | MIT | https://github.com/justjake/quickjs-emscripten#readme |
| @jitl/quickjs-wasmfile-release-sync | 0.32.0 | MIT | https://github.com/justjake/quickjs-emscripten#readme |
| @modelcontextprotocol/sdk | 1.32.2 | MIT | https://modelcontextprotocol.io |
| @stablelib/base64 | 1.0.1 | MIT | https://github.com/StableLib/stablelib/tree/master/packages/base64 |
| @types/node | 24.19.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node |
| @types/retry | 0.12.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped#readme |
| accepts | 2.0.0 | MIT | https://github.com/jshttp/accepts#readme |
| agent-base | 7.1.4 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| agent-base | 9.0.0 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| ajv | 8.20.0 | MIT | https://ajv.js.org |
| ajv-formats | 3.0.1 | MIT | https://github.com/ajv-validator/ajv-formats#readme |
| base64-js | 1.5.1 | MIT | https://github.com/beatgammit/base64-js |
| bignumber.js | 9.3.1 | MIT | https://github.com/MikeMcl/bignumber.js#readme |
| body-parser | 2.4.0 | MIT | https://github.com/expressjs/body-parser#readme |
| bowser | 2.15.0 | MIT | https://github.com/bowser-js/bowser |
| bytes | 3.1.2 | MIT | https://github.com/visionmedia/bytes.js#readme |
| call-bind-apply-helpers | 1.0.2 | MIT | https://github.com/ljharb/call-bind-apply-helpers#readme |
| call-bound | 1.0.4 | MIT | https://github.com/ljharb/call-bound#readme |
| chokidar | 4.0.3 | MIT | https://github.com/paulmillr/chokidar |
| content-disposition | 2.0.1 | MIT | https://github.com/jshttp/content-disposition#readme |
| content-type | 1.0.5 | MIT | https://github.com/jshttp/content-type#readme |
| content-type | 2.1.0 | MIT | https://github.com/jshttp/content-type#readme |
| cookie | 0.7.2 | MIT | https://github.com/jshttp/cookie#readme |
| cookie-signature | 1.2.2 | MIT | https://github.com/visionmedia/node-cookie-signature#readme |
| cors | 2.8.6 | MIT | https://github.com/expressjs/cors#readme |
| croner | 11.0.1 | MIT | https://croner.56k.guru |
| cross-spawn | 7.0.6 | MIT | https://github.com/moxystudio/node-cross-spawn |
| data-uri-to-buffer | 4.0.1 | MIT | https://github.com/TooTallNate/node-data-uri-to-buffer |
| debug | 4.4.3 | MIT | https://github.com/debug-js/debug#readme |
| depd | 2.0.0 | MIT | https://github.com/dougwilson/nodejs-depd#readme |
| dunder-proto | 1.0.1 | MIT | https://github.com/es-shims/dunder-proto#readme |
| ee-first | 1.1.1 | MIT | https://github.com/jonathanong/ee-first#readme |
| encodeurl | 2.0.3 | MIT | https://github.com/pillarjs/encodeurl#readme |
| es-define-property | 1.0.1 | MIT | https://github.com/ljharb/es-define-property#readme |
| es-errors | 1.3.0 | MIT | https://github.com/ljharb/es-errors#readme |
| es-object-atoms | 1.1.2 | MIT | https://github.com/ljharb/es-object-atoms#readme |
| escape-html | 1.0.3 | MIT | https://github.com/component/escape-html#readme |
| etag | 1.8.1 | MIT | https://github.com/jshttp/etag#readme |
| eventsource | 3.0.7 | MIT | https://github.com/EventSource/eventsource#readme |
| eventsource-parser | 3.1.1 | MIT | https://github.com/rexxars/eventsource-parser#readme |
| express | 5.3.0 | MIT | https://expressjs.com/ |
| express-rate-limit | 8.7.5 | MIT | https://github.com/express-rate-limit/express-rate-limit |
| extend | 3.0.2 | MIT | https://github.com/justmoon/node-extend#readme |
| fast-deep-equal | 3.1.3 | MIT | https://github.com/epoberezkin/fast-deep-equal#readme |
| fetch-blob | 3.2.0 | MIT | https://github.com/node-fetch/fetch-blob#readme |
| finalhandler | 2.1.1 | MIT | https://github.com/pillarjs/finalhandler#readme |
| formdata-polyfill | 4.0.10 | MIT | https://github.com/jimmywarting/FormData#readme |
| forwarded | 0.2.0 | MIT | https://github.com/jshttp/forwarded#readme |
| fresh | 2.0.0 | MIT | https://github.com/jshttp/fresh#readme |
| function-bind | 1.1.2 | MIT | https://github.com/Raynos/function-bind |
| get-intrinsic | 1.3.0 | MIT | https://github.com/ljharb/get-intrinsic#readme |
| get-proto | 1.0.1 | MIT | https://github.com/ljharb/get-proto#readme |
| gopd | 1.2.0 | MIT | https://github.com/ljharb/gopd#readme |
| has-symbols | 1.1.0 | MIT | https://github.com/ljharb/has-symbols#readme |
| hasown | 2.0.4 | MIT | https://github.com/inspect-js/hasOwn#readme |
| hono | 4.13.19 | MIT | https://hono.dev |
| http-errors | 2.0.1 | MIT | https://github.com/jshttp/http-errors#readme |
| http-proxy-agent | 9.1.0 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| https-proxy-agent | 7.0.6 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| https-proxy-agent | 9.1.0 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| iconv-lite | 0.7.3 | MIT | https://github.com/pillarjs/iconv-lite |
| ip-address | 10.7.6 | MIT | https://github.com/beaugunderson/ip-address#readme |
| ipaddr.js | 1.9.1 | MIT | https://github.com/whitequark/ipaddr.js#readme |
| is-promise | 4.0.0 | MIT | https://github.com/then/is-promise#readme |
| jose | 6.2.18 | MIT | https://github.com/panva/jose |
| json-bigint | 1.0.0 | MIT | https://github.com/sidorares/json-bigint#readme |
| json-schema-to-ts | 3.1.1 | MIT | https://github.com/ThomasAribart/json-schema-to-ts#readme |
| json-schema-traverse | 1.0.0 | MIT | https://github.com/epoberezkin/json-schema-traverse#readme |
| jwa | 2.0.1 | MIT | https://github.com/brianloveswords/node-jwa#readme |
| jws | 4.0.1 | MIT | https://github.com/brianloveswords/node-jws#readme |
| math-intrinsics | 1.1.0 | MIT | https://github.com/es-shims/math-intrinsics#readme |
| media-typer | 1.1.1 | MIT | https://github.com/jshttp/media-typer#readme |
| merge-descriptors | 2.0.0 | MIT | https://github.com/sindresorhus/merge-descriptors#readme |
| mime-db | 1.54.0 | MIT | https://github.com/jshttp/mime-db#readme |
| mime-types | 3.0.2 | MIT | https://github.com/jshttp/mime-types#readme |
| ms | 2.1.3 | MIT | https://github.com/vercel/ms#readme |
| negotiator | 1.1.0 | MIT | https://github.com/jshttp/negotiator#readme |
| node-domexception | 1.0.0 | MIT | https://github.com/jimmywarting/node-domexception#readme |
| node-fetch | 3.3.2 | MIT | https://github.com/node-fetch/node-fetch |
| object-assign | 4.1.1 | MIT | https://github.com/sindresorhus/object-assign#readme |
| object-inspect | 1.14.0 | MIT | https://github.com/inspect-js/object-inspect |
| on-finished | 2.4.2 | MIT | https://github.com/jshttp/on-finished#readme |
| p-retry | 4.6.2 | MIT | https://github.com/sindresorhus/p-retry#readme |
| parseurl | 1.3.3 | MIT | https://github.com/pillarjs/parseurl#readme |
| partial-json | 0.1.7 | MIT | https://promplate.dev/partial-json-parser |
| path-key | 3.1.1 | MIT | https://github.com/sindresorhus/path-key#readme |
| path-to-regexp | 8.4.2 | MIT | https://github.com/pillarjs/path-to-regexp#readme |
| pkce-challenge | 5.0.1 | MIT | https://github.com/crouchcd/pkce-challenge#readme |
| proxy-addr | 2.0.8 | MIT | https://github.com/jshttp/proxy-addr#readme |
| proxy-agent-negotiate | 1.1.0 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| quickjs-emscripten | 0.32.0 | MIT | https://github.com/justjake/quickjs-emscripten#readme |
| quickjs-emscripten-core | 0.32.0 | MIT | https://github.com/justjake/quickjs-emscripten#readme |
| range-parser | 1.3.0 | MIT | https://github.com/jshttp/range-parser#readme |
| raw-body | 3.0.2 | MIT | https://github.com/stream-utils/raw-body#readme |
| readdirp | 4.1.2 | MIT | https://github.com/paulmillr/readdirp |
| require-from-string | 2.0.2 | MIT | https://github.com/floatdrop/require-from-string#readme |
| retry | 0.13.1 | MIT | https://github.com/tim-kos/node-retry |
| router | 2.3.0 | MIT | https://github.com/pillarjs/router#readme |
| safe-buffer | 5.2.1 | MIT | https://github.com/feross/safe-buffer |
| safer-buffer | 2.1.2 | MIT | https://github.com/ChALkeR/safer-buffer#readme |
| send | 1.2.1 | MIT | https://github.com/pillarjs/send#readme |
| serve-static | 2.2.1 | MIT | https://github.com/expressjs/serve-static#readme |
| shebang-command | 2.0.0 | MIT | https://github.com/kevva/shebang-command#readme |
| shebang-regex | 3.0.0 | MIT | https://github.com/sindresorhus/shebang-regex#readme |
| side-channel | 1.1.1 | MIT | https://github.com/ljharb/side-channel#readme |
| side-channel-list | 1.0.1 | MIT | https://github.com/ljharb/side-channel-list#readme |
| side-channel-map | 1.0.1 | MIT | https://github.com/ljharb/side-channel-map#readme |
| side-channel-weakmap | 1.0.2 | MIT | https://github.com/ljharb/side-channel-weakmap#readme |
| standardwebhooks | 1.3.0 | MIT | https://github.com/standard-webhooks/standard-webhooks/tree/main/libraries/javascript |
| statuses | 2.0.2 | MIT | https://github.com/jshttp/statuses#readme |
| supports-color | 9.4.0 | MIT | https://github.com/chalk/supports-color#readme |
| toidentifier | 1.0.1 | MIT | https://github.com/component/toidentifier#readme |
| ts-algebra | 2.0.0 | MIT | https://github.com/ThomasAribart/ts-algebra#readme |
| type-is | 2.1.0 | MIT | https://github.com/jshttp/type-is#readme |
| typebox | 1.3.27 | MIT | https://github.com/sinclairzx81/typebox#readme |
| undici | 7.30.2 | MIT | https://undici.nodejs.org |
| undici-types | 7.24.6 | MIT | https://undici.nodejs.org |
| unpipe | 1.0.0 | MIT | https://github.com/stream-utils/unpipe#readme |
| vary | 1.1.2 | MIT | https://github.com/jshttp/vary#readme |
| web-streams-polyfill | 3.3.3 | MIT | https://github.com/MattiasBuelens/web-streams-polyfill#readme |
| ws | 8.23.0 | MIT | https://github.com/websockets/ws |
| zod | 4.6.7 | MIT | https://zod.dev |

## Unlicense

| 包名 | 版本 | 许可证 | 主页 |
| --- | --- | --- | --- |
| fast-sha256 | 1.3.0 | Unlicense | https://github.com/dchest/fast-sha256-js#readme |
