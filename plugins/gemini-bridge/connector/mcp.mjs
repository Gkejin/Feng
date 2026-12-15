import { describeLimits } from './attachments.mjs';

const ASK_DESCRIPTION =
  '把一道题交给用户自己订阅的网页版额度，site 选站：gemini（默认，gemini.google.com，适合长对话、深度研究、写报告）或 search（google.com 搜索页的 AI 模式，适合要实时网页的快问快答，回答带引用链接）。风经谷歌 Chrome 里的风扩展填提示词、点发送、等写完。要深度研究报告时 deepResearch 填 true（只对 gemini 有效，要十几分钟到几十分钟）。立刻返回编号，交完紧接着调 gemini_wait 等回答写完（它会盯着，写完当场回全文，别自己轮 gemini_result）；默认最多同时跑 3 件（启动连接器时用 --max-tabs 或 MAX_TABS 改），排不上的排队；提示限流时自动退回一次只跑一件。用户没登录或页面出错会在结果里说原因，别反复重交。要给 Gemini 看规范、代码、截图、视频时填 files 当附件传，提示词只写要它做什么，不用把文件内容抄进提示词。' +
  describeLimits();
const RESULT_DESCRIPTION =
  '按 gemini_ask 给的编号取结果：status 是 queued（排队）、running（在写）、done（answer 是回答全文，links 是引用链接）或 failed（error 是原因）。要看结果就调 gemini_wait 等，它写完当场回；这个工具只适合瞄一眼当前状态，不要连着刷。';
const PLAN_ACTION_DESCRIPTION =
  '深度研究出了拟定方案时用它定去向：先调 gemini_wait，返回 status 为 awaiting_plan、plan 是方案正文，看完方案再调这个工具。action 填 revise 并带 feedback 提修改意见，Gemini 会出新的拟定方案（仍停在 awaiting_plan，再调 gemini_wait 拿新方案，可以来回改多次）；认可方案就填 start 点「开始研究」，返回 status 为 running，接着调 gemini_wait 等最终报告写完（要十几分钟以上，连调几次）。只对停在等审核的编号有效，别的编号回 status 为 failed 和原因；action 只能是 start 或 revise。';
const WAIT_DESCRIPTION =
  '交完 gemini_ask 紧接着调它：连接器替你盯着这件活，回答写完（done，answer 是全文）或出错（failed，error 是原因）就立刻返回，形状和 gemini_result 一样。一次最多等 maxMinutes 分钟（默认 5，最多 9），到点还没好就返回 status 为 running（或 queued）的当前状态，再调一次接着等；深度研究要十几分钟以上，连调几次就行。';

/** 给模型用的工具表：交题、取编号瞄一眼、盯写完、审深度研究的拟定方案。 */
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
        files: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，本机文件的绝对路径，当附件上传。' + describeLimits(),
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
  {
    name: 'gemini_plan_action',
    title: '审 Gemini 拟的深度研究方案',
    description: PLAN_ACTION_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'gemini_ask 返回的编号' },
        action: {
          type: 'string',
          enum: ['start', 'revise'],
          description:
            'start 是认可方案、点「开始研究」等最终报告；revise 是带意见让 Gemini 改方案、等新方案',
        },
        feedback: {
          type: 'string',
          description: 'action 为 revise 时的修改意见，写清要改哪里；start 不用填',
        },
      },
      required: ['id', 'action'],
    },
  },
];
