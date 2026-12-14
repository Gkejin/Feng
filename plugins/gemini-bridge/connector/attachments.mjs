/*
 * gemini_ask 的附件：限制、类型、读文件、分段。
 * 连接器读本机文件，按段发给扩展；扩展在 Gemini 网页版或谷歌搜索 AI 模式里当附件上传，传完再点发送。
 * 限制只在这里定一处：工具说明、校验报错、发给扩展的上传时限都从这里取。
 */
import { Buffer } from 'node:buffer';
import { readFileSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute } from 'node:path';

/** 一次最多带几个附件：Gemini 网页版官方写的是一条提示最多 10 个文件。 */
export const MAX_FILES = 10;
/** 单个附件上限。Gemini 官方单文件 100 MB（视频 2 GB），这里收紧：文件要整份过本机 WebSocket 和扩展再进页面。 */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** 一次所有附件加起来的上限。 */
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
/** 连接器和扩展之间单条消息的上限：大文件按段发，每段一条，任何一条都不超过它。 */
export const FRAME_MAX_BYTES = 1024 * 1024;
/** 每段带多少原始字节：转成 base64 约 683 KB，加上帧头也远低于 FRAME_MAX_BYTES。 */
export const CHUNK_BYTES = 512 * 1024;
/**
 * 发附件分段的帧类型。扩展的 service-worker.js 是普通脚本、引不了这里，那边同名常量照这个值写。
 */
export const ASK_FILE_TYPE = 'ask-file';
/**
 * 扩展握手时报的能力：带了它才认 ask 里的附件。不认的老扩展收到附件题会只发提示词、把附件丢掉，
 * 所以没报这个能力的扩展，带附件的题当场判失败。扩展那边同名常量照这个值写。
 */
export const FILES_FEATURE = 'files';

// 上传时限：基础 60 秒，每 MB 再加 6 秒，最多 10 分钟。题的总时限在原有时限上加这一段。
const UPLOAD_BASE_MS = 60 * 1000;
const UPLOAD_PER_MB_MS = 6 * 1000;
const UPLOAD_MAX_MS = 10 * 60 * 1000;

const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
};

const DOC_TYPES = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  html: 'text/html',
  htm: 'text/html',
  rtf: 'application/rtf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  log: 'text/plain',
  zip: 'application/zip',
};

// 代码一律按纯文本传：网页按文件名认语言，类型写 text/plain 最不容易被拒。
const CODE_EXTENSIONS = [
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'java',
  'c',
  'h',
  'cpp',
  'hpp',
  'cc',
  'cs',
  'go',
  'rs',
  'rb',
  'php',
  'swift',
  'kt',
  'sql',
  'sh',
  'ps1',
  'bat',
  'css',
  'scss',
  'vue',
  'toml',
  'ini',
];

const AUDIO_TYPES = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

const VIDEO_TYPES = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  wmv: 'video/x-ms-wmv',
  '3gp': 'video/3gpp',
};

/**
 * 每个站认哪些扩展名、各按什么类型传。
 * gemini：文档、表格、演示、代码、图片、音频、视频、zip（官方写「支持大多数文件类型」，这里只放常用的）。
 * search：谷歌搜索 AI 模式在电脑上只说支持图片和 PDF。
 */
export const SITE_TYPES = {
  gemini: {
    ...DOC_TYPES,
    ...Object.fromEntries(CODE_EXTENSIONS.map((ext) => [ext, 'text/plain'])),
    ...IMAGE_TYPES,
    ...AUDIO_TYPES,
    ...VIDEO_TYPES,
  },
  search: {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    pdf: 'application/pdf',
  },
};

function mb(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10 + ' MB';
}

/** 给工具说明用的一段话：限制和类型都从上面的常量来，改一处说明跟着变。 */
export function describeLimits() {
  return (
    'files 填本机文件的绝对路径，一次最多 ' +
    MAX_FILES +
    ' 个，单个不超过 ' +
    mb(MAX_FILE_BYTES) +
    '，加起来不超过 ' +
    mb(MAX_TOTAL_BYTES) +
    '。gemini 站认：' +
    Object.keys(SITE_TYPES.gemini).join('、') +
    '；search 站只认：' +
    Object.keys(SITE_TYPES.search).join('、') +
    '。超出限制当场报错不交题；附件上传完才发提示词，上传失败或页面不认附件会判失败并写明原因。'
  );
}

/** 带附件的题多给的时限：按总大小算，扩展和页面那边用同一个数。 */
export function uploadAllowanceMs(totalBytes) {
  const bytes = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;
  return Math.min(
    UPLOAD_BASE_MS + Math.ceil(bytes / (1024 * 1024)) * UPLOAD_PER_MB_MS,
    UPLOAD_MAX_MS,
  );
}

function extOf(path) {
  return extname(path).slice(1).toLowerCase();
}

/**
 * 交题时就查附件：路径是不是绝对路径、文件在不在、是不是普通文件、类型和大小在不在限制里。
 * 合格回 { ok: true, files: [{ path, name, size, mime }] }，不合格回 { ok: false, error }（中文原因）。
 * 不读文件内容：内容等派题时再读，排队的题不占内存。
 */
export function checkFiles(input, site) {
  if (input === undefined || input === null) return { ok: true, files: [] };
  if (!Array.isArray(input)) return { ok: false, error: 'files 要是文件路径的数组' };
  if (input.length === 0) return { ok: true, files: [] };
  if (input.length > MAX_FILES) {
    return {
      ok: false,
      error: '附件太多：这次带了 ' + input.length + ' 个，一次最多 ' + MAX_FILES + ' 个',
    };
  }
  const types = SITE_TYPES[site] ?? SITE_TYPES.gemini;
  const siteName = site === 'search' ? '谷歌搜索 AI 模式' : 'Gemini 网页版';
  const files = [];
  let total = 0;
  for (const raw of input) {
    if (typeof raw !== 'string' || raw.trim() === '') {
      return { ok: false, error: 'files 里每一项都要是非空的文件路径' };
    }
    const path = raw.trim();
    const name = basename(path);
    if (!isAbsolute(path)) {
      return { ok: false, error: '附件「' + name + '」要写绝对路径（从盘符或根目录写起）' };
    }
    const ext = extOf(path);
    const mime = ext === '' ? undefined : types[ext];
    if (mime === undefined) {
      return {
        ok: false,
        error:
          '附件「' +
          name +
          '」的类型' +
          (ext === '' ? '（没有扩展名）' : ' .' + ext) +
          ' 传不了：' +
          siteName +
          '这里只认 ' +
          Object.keys(types).join('、'),
      };
    }
    let stat;
    try {
      stat = statSync(path);
    } catch {
      return { ok: false, error: '附件「' + name + '」找不到或读不了：确认路径写对、文件还在' };
    }
    if (!stat.isFile()) return { ok: false, error: '附件「' + name + '」不是文件（文件夹传不了）' };
    if (stat.size === 0) return { ok: false, error: '附件「' + name + '」是空文件' };
    if (stat.size > MAX_FILE_BYTES) {
      return {
        ok: false,
        error: '附件「' + name + '」有 ' + mb(stat.size) + '，单个附件最多 ' + mb(MAX_FILE_BYTES),
      };
    }
    total += stat.size;
    if (total > MAX_TOTAL_BYTES) {
      return {
        ok: false,
        error: '附件加起来超过 ' + mb(MAX_TOTAL_BYTES) + '：少带几个或换小一点的文件',
      };
    }
    files.push({ path, name, size: stat.size, mime });
  }
  return { ok: true, files };
}

/**
 * 派题时读一个附件：交题后文件被改大、删掉或读不了都当场报错，不把半截文件传上去。
 * 回 Buffer；出错抛带中文原因的 Error。
 */
export function readAttachment(file) {
  let data;
  try {
    data = readFileSync(file.path);
  } catch {
    throw new Error('附件「' + file.name + '」读不出来：交题后文件被删了或被占用');
  }
  if (data.length === 0 || data.length > MAX_FILE_BYTES) {
    throw new Error(
      '附件「' + file.name + '」交题后变了（现在 ' + mb(data.length) + '），超出限制或成了空文件',
    );
  }
  return data;
}

/** 一个文件要分几段。 */
export function chunkCount(size) {
  return Math.max(1, Math.ceil(size / CHUNK_BYTES));
}

/**
 * 把一个附件切成发给扩展的帧：{ type: 'ask-file', id, file, seq, data }，data 是这一段的 base64。
 * 每帧序列化后都不超过 FRAME_MAX_BYTES，超了说明常量配错了，直接抛错，不发半截。
 */
export function fileFrames(jobId, index, data) {
  const frames = [];
  const count = chunkCount(data.length);
  for (let seq = 0; seq < count; seq += 1) {
    const part = data.subarray(seq * CHUNK_BYTES, (seq + 1) * CHUNK_BYTES);
    const frame = JSON.stringify({
      type: ASK_FILE_TYPE,
      id: jobId,
      file: index,
      seq,
      data: Buffer.from(part).toString('base64'),
    });
    if (Buffer.byteLength(frame, 'utf8') > FRAME_MAX_BYTES) {
      throw new Error('附件分段超出单条消息上限 ' + mb(FRAME_MAX_BYTES));
    }
    frames.push(frame);
  }
  return frames;
}

/** 发给扩展的 ask 帧里附件那一段：只带名字、类型、大小、段数，内容另按段发。 */
export function fileMeta(file) {
  return { name: file.name, mime: file.mime, size: file.size, chunks: chunkCount(file.size) };
}
