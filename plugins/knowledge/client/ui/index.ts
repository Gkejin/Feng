import { definePlugin } from '@host';
import { KnowledgeDialog } from './KnowledgeDialog';
import { startKnowledge } from './session';
import './knowledge-center.css';

/** 资料库：笔记、问答和图片搜索都在一个对话框里，命令面板和左栏共用一个打开入口。 */
export default definePlugin({
  id: 'knowledge',
  title: '资料库',
  backend: 'knowledge',
  activate: startKnowledge,
  contributes: [{ slot: 'app.overlay', component: KnowledgeDialog }],
});
