/** 对话插件拿群工作区：定义里 requires 写了它，装上时一定有。 */
import {
  useRequiredService,
  useStore,
  WORKSPACE,
  type WorkspaceData,
  type WorkspaceService,
} from '@host';

export function useWorkspaceService(): WorkspaceService {
  return useRequiredService(WORKSPACE);
}

export function useWorkspace<T>(selector: (data: WorkspaceData) => T): T {
  return useStore(useWorkspaceService().store, selector);
}
