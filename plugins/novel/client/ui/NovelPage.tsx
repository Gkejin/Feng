/** 风里的整页：从宿主拿到收发接口，交给写小说的根组件。 */
import { useHost } from '@host';
import { NovelApp } from './NovelApp';

export function NovelPage() {
  const host = useHost();
  return <NovelApp transport={host} />;
}
