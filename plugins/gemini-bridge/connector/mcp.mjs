const ASK_DESCRIPTION =
  '把一道题交给用户自己订阅的网页版额度，site 选站：gemini（默认，gemini.google.com，适合长对话、深度研究、写报告）或 search（google.com 搜索页的 AI 模式，适合要实时网页的快问快答，回答带引用链接）。风经谷歌 Chrome 里的风扩展填提示词、点发送、等写完。要深度研究报告时 deepResearch 填 true（只对 gemini 有效，要十几分钟到几十分钟）。立刻返回编号，交完紧接着调 gemini_wait 等回答写完（它会盯着，写完当场回全文，别自己轮 gemini_result）；默认最多同时跑 3 件（启动连接器时用 --max-tabs 或 MAX_TABS 改），排不上的排队；提示限流时自动退回一次只跑一件。用户没登录或页面出错会在结果里说原因，别反复重交。';
const RESULT_DESCRIPTION =
  '按 gemini_ask 给的编号取结果：status 是 queued（排队）、running（在写）、done（answer 是回答全文，links 是引用链接）或 failed（error 是原因）。要看结果就调 gemini_wait 等，它写完当场回；这个工具只适合瞄一眼当前状态，不要连着刷。';
const WAIT_DESCRIPTION =
  '交完 gemini_ask 紧接着调它：连接器替你盯着这件活，回答写完（done，answer 是全文）或出错（failed，error 是原因）就立刻返回，形状和 gemini_result 一样。一次最多等 maxMinutes 分钟（默认 5，最多 9），到点还没好就返回 status 为 running（或 queued）的当前状态，再调一次接着等；深度研究要十几分钟以上，连调几次就行。';

export const TOOLS = [
  {
    name: 'gemini_ask',
    title: '交给 Gemini',
    description: ASK_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '要问的完整提示词' },
        site: {
          type: 'string',
          enum: ['gemini', 'search'],
          description:
            '选站：gemini 是 Gemini 网页版（默认，适合长对话和深度研究）；search 是谷歌搜索的 AI 模式（适合要实时网页的快问快答，回答带引用链接）。',
        },
        deepResearch: {
          type: 'boolean',
          description: '要不要开深度研究，默认不开；只对 gemini 有效',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'gemini_result',
    title: '取 Gemini 的回答',
    description: RESULT_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'gemini_ask 返回的编号' } },
      required: ['id'],
    },
  },
  {
    name: 'gemini_wait',
    title: '等 Gemini 写完',
    description: WAIT_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'gemini_ask 返回的编号' },
        maxMinutes: {
          type: 'number',
          description: '最长等几分钟，默认 5，最多 9；到点还没好就返回 running，再调一次接着等',
        },
      },
      required: ['id'],
    },
  },
];
