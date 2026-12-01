/**
 * 「资料库」插件入口：第 1 轮只导出纯函数骨架，不注册命令、不 provide 服务。
 * 搜索、向量、MCP 答复组装的实现都在同目录的 .mjs 里；读写文件的接线
 * （经 ctx.fs）留到第 2 轮，所以 apply 现在只返回一个空 dispose。
 */
export {
    noteTitle,
    scanKnowledgeGraph,
    recommendRelatedNotes,
    knowledgePassages,
    searchPassages,
    searchImages,
    svgDimensions,
    IMAGE_INDEX_FILE_NAME,
    emptyImageIndex,
    createFileImageIndexStore,
    createKnowledgeFileValidator,
    analyzeImage,
} from './knowledge-search.mjs';
export { passageKey, embedTexts, createKnowledgeIndexer, mergeByRank } from './knowledge-embeddings.mjs';
export { handleKnowledgeMcp, READ_MAX_LINES, READ_MAX_CHARS } from './knowledge-mcp.mjs';

export default function apply() {
    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
    };
}
