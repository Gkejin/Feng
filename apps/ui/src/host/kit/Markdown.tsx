import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isLocalAppUrl, openPreviewUrl } from '../../components/preview/store';

/** 本机应用链接进预览，别的链接一律另开；不渲染原始 HTML，也不让应用窗口自己跳走。 */
const COMPONENTS: Components = {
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
};

const PLUGINS = [remarkGfm];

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
