/**
 * 导出台：选导哪些图（选中的或全部）、格式、倍率、文件名，一次导进一个文件夹。
 * 图在界面里按裁剪框和倍率画好，后端请外壳弹选文件夹并写盘；文字块这一版不导出。
 */
import { Dialog, messageOf, type PluginHost } from '@host';
import { useEffect, useState } from 'react';
import { ask } from './api';
import { FORMATS, SCALES, fileNameFor, renderImage, safeStem, type ExportFormat } from './export';
import type { ImageFlowNode } from './ImageNode';

type Scope = 'selected' | 'all';

export interface ExportOutcome {
  readonly text: string;
  readonly tone: 'ok' | 'warn';
  /** 导出成了几张时带上：结果行把文件夹画成能点的路径，后面跟「在文件夹中显示」「发回群聊」。 */
  readonly exported?: ExportedFiles;
}

/** 导出写好的那一批：几张、哪个文件夹、每张的完整路径，和后面要补的说明（没有是空串）。 */
export interface ExportedFiles {
  readonly count: number;
  readonly folder: string;
  readonly written: readonly string[];
  readonly rest: string;
}

const HAN = /[一-鿿]/u;
const PATHS = /'[^']*'|"[^"]*"|[A-Za-z]:\\\S*/gu;

/**
 * 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「没能写入：英文报错」这种只换冒号
 * 后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。
 */
function plainReason(raw: unknown, empty = '原因不明'): string {
  const text = messageOf(raw)
    .trim()
    .replace(/[。.！!？?；;，,]+$/u, '');
  if (text === '') return empty;
  const cut = text.indexOf('：');
  if (cut > 0 && HAN.test(text.slice(0, cut).replace(PATHS, ''))) {
    // 冒号前的人话留着，只换后面那段；「（原因：…）」收尾的右括号也留着。
    const tail = text.slice(cut + 1);
    const close = /[）)」]*$/u.exec(tail)?.[0] ?? '';
    return text.slice(0, cut + 1) + plainReason(tail.slice(0, tail.length - close.length)) + close;
  }
  const bare = text.replace(PATHS, '').trim();
  if (HAN.test(bare)) return text;
  const plain = messageOf(bare);
  return HAN.test(plain) ? plain : '出了没认出来的错';
}

/** 导出没成的那句：原因里已经说了怎么办（再试、稍后、重启、换个…）就不再补，没说就请人再点一次。 */
export function exportFailureText(raw: unknown): string {
  const reason = plainReason(raw);
  return /再试|稍后|重启|再点|重新|换个|换一个/u.test(reason)
    ? `没导出：${reason}`
    : `没导出：${reason}。再点一次「选文件夹并导出」试试`;
}

/**
 * 外壳回的 written 只有文件名（canvas-export.ts 写进 folder 下的那个名字）：拼回完整路径，
 * 「在文件夹中显示」「发回群聊」都要完整路径。分隔符跟着文件夹路径走。
 */
export function exportedPath(folder: string, name: string): string {
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/u.test(name)) return name;
  const sep = folder.includes('\\') ? '\\' : '/';
  return folder.endsWith(sep) ? `${folder}${name}` : `${folder}${sep}${name}`;
}

/** 复制到剪贴板只收一张：多张时按钮灰着，悬停说这一句。 */
export const COPY_ONE_ONLY = '一次只能复制一张，多张请导出到文件夹';

/** 复制按钮能不能点、悬停写什么：只导一张时能点。 */
export function copyState(count: number): { readonly enabled: boolean; readonly title?: string } {
  if (count === 1) return { enabled: true };
  return count === 0 ? { enabled: false } : { enabled: false, title: COPY_ONE_ONLY };
}

/** base64 的 PNG 放进系统剪贴板。 */
async function copyPng(base64: string): Promise<void> {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const blob = new Blob([bytes], { type: 'image/png' });
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

export function ExportDialog({
  host,
  name,
  images,
  readUrl,
  onClose,
}: {
  readonly host: PluginHost;
  readonly name: string;
  readonly images: readonly ImageFlowNode[];
  /** 取一张素材的 data URL；读不到抛错。 */
  readonly readUrl: (src: string) => Promise<string>;
  readonly onClose: (outcome: ExportOutcome | null) => void;
}) {
  const selected = images.filter((node) => node.selected === true);
  const [scope, setScope] = useState<Scope>(selected.length > 0 ? 'selected' : 'all');
  const [format, setFormat] = useState<ExportFormat>('png');
  const [scale, setScale] = useState(2);
  const [stem, setStem] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  // 「已复制」停 1.5 秒再变回来。
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const picked = scope === 'selected' ? selected : images;
  const ext = FORMATS.find((item) => item.id === format)?.ext ?? 'png';
  const first = picked.length === 0 ? '' : fileNameFor(stem, 0, picked.length, ext);
  const last = picked.length < 2 ? '' : fileNameFor(stem, picked.length - 1, picked.length, ext);

  // 只导一张时：照当前倍率画好，以 PNG 放进剪贴板（剪贴板只认 PNG，选了 JPG、WebP 也按 PNG 放）。
  const copy = async (): Promise<void> => {
    const node = picked[0];
    if (picked.length !== 1 || node === undefined || busy) return;
    setBusy(true);
    setError('');
    try {
      const url = await readUrl(node.data.src);
      const drawn = await renderImage(url, node.data.crop, scale, 'png');
      await copyPng(drawn.base64);
      setCopied(true);
    } catch (caught: unknown) {
      host.log.error('复制图片没成', caught);
      setError('复制到剪贴板没成，再试一次；还是不行就导出到文件夹');
    } finally {
      setBusy(false);
    }
  };
  const copyable = copyState(picked.length);

  const run = async (): Promise<void> => {
    if (picked.length === 0 || busy) return;
    setBusy(true);
    setError('');
    try {
      let clamped = 0;
      const files: { fileName: string; base64: string }[] = [];
      for (const [index, node] of picked.entries()) {
        const url = await readUrl(node.data.src);
        const drawn = await renderImage(url, node.data.crop, scale, format);
        if (drawn.clamped) clamped += 1;
        files.push({
          fileName: fileNameFor(stem, index, picked.length, ext),
          base64: drawn.base64,
        });
      }
      const reply = await ask(host, 'canvas.export', { name, files });
      if (!reply.ok) {
        setError(reply.error);
        return;
      }
      if (reply.fields['canceled'] === true) return;
      const folder = typeof reply.fields['folder'] === 'string' ? reply.fields['folder'] : '';
      const failed = Array.isArray(reply.fields['failed']) ? reply.fields['failed'].length : 0;
      const notes = [
        failed > 0
          ? `没能导出其中 ${failed} 张：可能是文件夹不让保存，或者磁盘空间不够。换个文件夹或腾出空间再导出`
          : '',
        clamped > 0 ? `${clamped} 张太大，导出时自动缩小了，原图没动` : '',
      ].filter((item) => item !== '');
      const written = Array.isArray(reply.fields['written'])
        ? reply.fields['written']
            .filter((item): item is string => typeof item === 'string')
            .map((item) => exportedPath(folder, item))
        : [];
      const count = files.length - failed;
      const rest = notes.join('，');
      onClose({
        text: `已导出 ${count} 张到 ${folder}${rest === '' ? '' : `；${rest}`}`,
        tone: notes.length > 0 ? 'warn' : 'ok',
        ...(count > 0 && folder !== '' ? { exported: { count, folder, written, rest } } : {}),
      });
    } catch (caught: unknown) {
      host.log.error('导出图片没成', caught);
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(next) => (next || busy ? undefined : onClose(null))}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog cv-export" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">导出图片</Dialog.Title>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run();
            }}
          >
            <fieldset className="field">
              <legend className="field-label">导出范围</legend>
              <div className="cv-choices">
                <label className="check">
                  <input
                    type="radio"
                    name="cv-export-scope"
                    checked={scope === 'selected'}
                    disabled={selected.length === 0}
                    onChange={() => setScope('selected')}
                  />
                  选中的图片（{selected.length} 张）
                </label>
                <label className="check">
                  <input
                    type="radio"
                    name="cv-export-scope"
                    checked={scope === 'all'}
                    onChange={() => setScope('all')}
                  />
                  画布上全部图片（{images.length} 张）
                </label>
              </div>
            </fieldset>
            <fieldset className="field">
              <legend className="field-label">格式</legend>
              <div className="cv-choices">
                {FORMATS.map((item) => (
                  <label key={item.id} className="check">
                    <input
                      type="radio"
                      name="cv-export-format"
                      checked={format === item.id}
                      onChange={() => setFormat(item.id)}
                    />
                    {item.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="field">
              <legend className="field-label">倍率</legend>
              <div className="cv-segment" role="radiogroup" aria-label="倍率">
                {SCALES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={scale === value}
                    className="cv-segment-item"
                    onClick={() => setScale(value)}
                  >
                    {value}x
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="field">
              <span className="field-label">文件名</span>
              <input
                className="field-input"
                value={stem}
                onChange={(event) => setStem(event.target.value)}
                onBlur={() => setStem((value) => safeStem(value))}
              />
              {first === '' ? null : (
                <span className="field-hint">
                  {last === '' ? `存成 ${first}` : `存成 ${first} 到 ${last}`}
                </span>
              )}
            </label>
            {error === '' ? null : (
              <p className="field-error" role="alert">
                {exportFailureText(error)}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => onClose(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || !copyable.enabled}
                title={copyable.title}
                onClick={() => void copy()}
              >
                {copied ? '已复制' : '复制到剪贴板'}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || picked.length === 0}
              >
                {busy ? '正在导出…' : '选文件夹并导出'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
