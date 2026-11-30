/** 派活侧交付收集：git 给改动和差异，受控 fs 只补读本次新文件。 */
import {
  buildArtifacts,
  diffText,
  MAX_NEW_FILE_BYTES,
  MAX_TOTAL_DIFF_CHARS,
} from '@feng/contracts';

function isBinary(text) {
  return String(text).includes('\0');
}

/**
 * changedFiles：程序从 git 状态／起点差异收来的相对路径。
 * addedFiles：其中本次新生成的文件；root：这件实际工作目录。
 */
export async function collectDelivery({
  changedFiles,
  addedFiles,
  root,
  base,
  git,
  size,
  readText,
}) {
  const files = [...new Set(changedFiles)];
  const artifacts = buildArtifacts(root, addedFiles);
  const diffs = {};
  let remaining = MAX_TOTAL_DIFF_CHARS;
  for (const path of files) {
    let text = await git([
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '-U3',
      ...(base === '' ? [] : [base]),
      '--',
      path,
    ]);
    // 未跟踪的新文件不在 git diff 里；只通过注入的受控读接口取内容。
    if (text === '' && addedFiles.includes(path)) {
      // 先看大小再读：超限的新文件不进内存，交付里只记一句说明。
      const bytes = await size(path);
      if (bytes > MAX_NEW_FILE_BYTES) {
        text = `（新文件 ${Math.ceil(bytes / 1024)} KB，太大不展开）\n`;
      } else {
        const content = await readText(path);
        text = isBinary(content)
          ? '（二进制新文件，不展开内容）\n'
          : content
              .split(/\r?\n/u)
              .map((line) => `+${line}`)
              .join('\n');
      }
    }
    if (isBinary(text)) text = '（二进制文件，不展开内容）\n';
    const limited = diffText(text, remaining);
    if (limited.text !== '' || addedFiles.includes(path)) diffs[path] = limited.text;
    remaining -= limited.text.length;
  }
  return { changedFiles: files, artifacts, diffs };
}
