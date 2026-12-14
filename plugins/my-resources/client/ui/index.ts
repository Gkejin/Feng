import { definePlugin } from '@host';
import { MyResourcesPage } from './MyResourcesPage';
import './my-resources.css';

/** 我的资源：左栏插件组一个「我的资源」入口，打开是一整页资源卡；关掉插件左栏不留东西。 */
export default definePlugin({
  id: 'my-resources',
  title: '我的资源',
  backend: 'my-resources',
  contributes: [
    {
      slot: 'app.page',
      component: MyResourcesPage,
      page: {
        id: 'main',
        label: '我的资源',
        icon: 'shieldCheck',
        keywords: ['我的资源', '订阅', '权益', '会员', '额度', '续费', '到期', '套餐'],
      },
    },
  ],
});
