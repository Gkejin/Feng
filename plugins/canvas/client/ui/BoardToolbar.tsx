/**
 * 画板左上角的工具条：加块（文字、图片、视频、模板）、选中块的事（接成一段视频、添加到会话）、
 * 清理没标星的方案、导出。按钮灰着时悬停说清为什么。
 */
import { Icon, Popover } from '@host';
import { useRef, useState } from 'react';
import { TEMPLATES, type Template } from './layout';

export interface ToolbarState {
  readonly loaded: boolean;
  readonly importing: boolean;
  readonly blocks: number;
  readonly selected: number;
  readonly selectedVideos: number;
  readonly unstarred: number;
  readonly stitching: boolean;
}

export function BoardToolbar({
  state,
  onText,
  onImages,
  onVideos,
  onTemplate,
  onStitch,
  onQuote,
  onClean,
  onExport,
}: {
  readonly state: ToolbarState;
  readonly onText: () => void;
  readonly onImages: () => void;
  readonly onVideos: (files: File[]) => void;
  readonly onTemplate: (template: Template) => void;
  readonly onStitch: () => void;
  readonly onQuote: () => void;
  readonly onClean: () => void;
  readonly onExport: () => void;
}) {
  const videoInput = useRef<HTMLInputElement>(null);
  const [templates, setTemplates] = useState(false);
  const { loaded, importing } = state;

  return (
    <div className="cv-toolbar" role="toolbar" aria-label="添加到画布">
      <button type="button" className="btn" onClick={onText} disabled={!loaded}>
        <Icon name="pencil" />
        文字
      </button>
      <button type="button" className="btn" onClick={onImages} disabled={!loaded || importing}>
        <Icon name="photo" />
        {importing ? '正在放入…' : '图片'}
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => videoInput.current?.click()}
        disabled={!loaded || importing}
      >
        <Icon name="play" />
        视频
      </button>
      <input
        ref={videoInput}
        type="file"
        accept="video/mp4,video/webm"
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length > 0) onVideos(files);
        }}
      />
      <Popover.Root open={templates} onOpenChange={setTemplates}>
        <Popover.Trigger asChild>
          <button type="button" className="btn" disabled={!loaded} aria-haspopup="menu">
            <Icon name="board" />
            模板
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="popover path-menu"
            role="menu"
            aria-label="模板"
            side="bottom"
            align="start"
            sideOffset={4}
            collisionPadding={16}
          >
            {TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                role="menuitem"
                className="path-menu-item"
                onClick={() => {
                  setTemplates(false);
                  onTemplate(template);
                }}
              >
                {template.label}
              </button>
            ))}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <span className="cv-toolbar-sep" aria-hidden="true" />
      <button
        type="button"
        className="btn"
        onClick={onQuote}
        disabled={!loaded || state.selected === 0}
        title={state.selected === 0 ? '先在画布上选中要加的块' : undefined}
      >
        <Icon name="send" />
        添加到会话
      </button>
      {state.selectedVideos > 0 ? (
        <button type="button" className="btn" onClick={onStitch} disabled={state.stitching}>
          <Icon name="play" />
          {state.stitching ? '正在接…' : state.selectedVideos === 1 ? '剪出这一段' : '接成一段视频'}
        </button>
      ) : null}
      {state.unstarred > 0 ? (
        <button type="button" className="btn" onClick={onClean}>
          <Icon name="trash" />
          清理没标星的方案
        </button>
      ) : null}
      <span className="cv-toolbar-sep" aria-hidden="true" />
      <button
        type="button"
        className="btn"
        onClick={onExport}
        disabled={!loaded || state.blocks === 0}
        title={state.blocks === 0 ? '画布上还没有东西' : undefined}
      >
        <Icon name="export" />
        导出
      </button>
    </div>
  );
}
