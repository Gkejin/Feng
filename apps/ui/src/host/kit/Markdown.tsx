import type { ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isLocalAppUrl, openPreviewUrl } from '../../components/preview/store';
import { remarkLocalPaths } from './markdown-paths';
import { PathLink } from './path-link';
import './markdown.css';

/** 正文里认出的本机路径（markdown-paths.ts 换出来的 feng-path 节点）：交给 PathLink，单击和右键菜单跟执行条一样。 */
function FengPath({
  node,
  children,
}: {
  readonly node?: { readonly properties?: Readonly<Record<string, unknown>> };
  readonly children?: ReactNode;
}) {
  const path = node?.properties?.['dataPath'];
  if (typeof path !== 'string' || path === '') return <>{children}</>;
  return (
    <PathLink path={path} className="md-path">
      {children}
    </PathLink>
  );
}

/**
 * 本机应用链接进预览，别的链接一律另开；不渲染原始 HTML，也不让应用窗口自己跳走。
 * 正文和行内代码里的本机路径能点（feng-path），代码块里的不动。
 */
const COMPONENTS = {
  'feng-path': FengPath,
  a: ({ href, children }) => {
    if (href !== undefined && isLocalAppUrl(href)) {
      return (
        <a
          href={href}
          data-kind="local-app-link"
          onClick={(event) => {
            event.preventDefault();
            openPreviewUrl(href);
          }}
        >
          {children}
        </a>
      );
    }
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  },
} as Components;

const PLUGINS = [remarkGfm, remarkLocalPaths];

/** 成员回复按 Markdown 排：段落、列表、代码块、表格；边生成边重排。 */
export function Markdown({ source }: { source: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
