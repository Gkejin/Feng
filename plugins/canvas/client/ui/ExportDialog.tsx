/**
 * 导出台：选导哪些图（选中的或全部）、格式、倍率、文件名，一次导进一个文件夹。
 * 图在界面里按裁剪框和倍率画好，后端请外壳弹选文件夹并写盘；文字块这一版不导出。
 */
import { Dialog, type PluginHost } from '@host';
import { useState } from 'react';
import { ask } from './api';
import { FORMATS, SCALES, fileNameFor, renderImage, safeStem, type ExportFormat } from './export';
import type { ImageFlowNode } from './ImageNode';

type Scope = 'selected' | 'all';

export interface ExportOutcome {
  readonly text: string;
  readonly tone: 'ok' | 'warn';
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

  const picked = scope === 'selected' ? selected : images;
  const ext = FORMATS.find((item) => item.id === format)?.ext ?? 'png';
  const first = picked.length === 0 ? '' : fileNameFor(stem, 0, picked.length, ext);
  const last = picked.length < 2 ? '' : fileNameFor(stem, picked.length - 1, picked.length, ext);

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
      onClose({
        text: `已导出 ${files.length - failed} 张到 ${folder}${notes.length > 0 ? `；${notes.join('，')}` : ''}`,
        tone: notes.length > 0 ? 'warn' : 'ok',
      });
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : String(caught));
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
                没导出：{error}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => onClose(null)}>
                取消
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
