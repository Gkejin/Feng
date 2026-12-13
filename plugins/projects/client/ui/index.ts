import { definePlugin } from '@host';
import { ProjectsPage } from './ProjectsPage';
import './projects.css';

/** 项目工作台：左栏底部插件组一个「项目」入口，打开是一整页项目清单；关掉插件左栏不留东西。 */
export default definePlugin({
  id: 'projects',
  title: '项目',
  backend: 'projects',
  contributes: [
    {
      slot: 'app.page',
      component: ProjectsPage,
      page: {
        id: 'main',
        label: '项目',
        icon: 'branch',
        keywords: ['项目', '开源', '私人', '源码', '仓库', '公开体检', '防泄露'],
      },
    },
  ],
});
