import { useEffect, useState } from 'react';
import {
  MEMORY_STATE_EVENT,
  parseMemoryStateEvent,
  type MemoryClientStatus,
  type MemorySyncResult,
} from '@feng/contracts';
import { messageOf, patchSettings, useHost } from '@host';
import { MemorySyncClients } from './MemorySyncClients';

/**
 * 设置页「成员」末尾那块：同步到哪些 AI 客户端、上次同步的结果。
 * 数据照旧问记忆插件自己的后端；ready 可能在本块挂载前就发过，所以用 clients 命令补一次当前快照。
 */
export function MemorySyncBlock() {
  const host = useHost();
  const [clients, setClients] = useState<readonly MemoryClientStatus[]>([]);
  const [sync, setSync] = useState<MemorySyncResult | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [toggleError, setToggleError] = useState('');
  useEffect(() => {
    let active = true;
    const off = host.events.on(MEMORY_STATE_EVENT, (event) => {
      const parsed = parseMemoryStateEvent(event);
      if (parsed?.pluginId !== 'memory' || !active) return;
      const state = parsed.state;
      if (state.clients !== undefined) setClients(state.clients);
      else if (state.sync?.clients !== undefined) setClients(state.sync.clients);
      if (state.sync !== undefined) setSync(state.sync);
    });
    void host.backend.command({ op: 'clients' }).catch((cause: unknown) => {
      if (active) setError(messageOf(cause));
    });
    return () => {
      active = false;
      off();
    };
  }, [host]);
  // 勾选写的是设置 memory.syncClients，和记忆页「同步」里那排勾选同一个键；写完问一次后端拿新状态。
  const toggle = (id: MemoryClientStatus['id']): void => {
    const selected = clients.filter((client) => client.selected).map((client) => client.id);
    const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
    setBusyId(id);
    setToggleError('');
    void patchSettings({ 'memory.syncClients': next })
      .then(() => host.backend.command({ op: 'clients' }))
      .catch((cause: unknown) => {
        setToggleError(`没能改要同步的 AI 应用：${messageOf(cause)}。再勾一次试试`);
      })
      .finally(() => setBusyId(''));
  };
  return (
    <MemorySyncClients
      clients={clients}
      sync={sync}
      error={error}
      onToggle={toggle}
      busyId={busyId}
      toggleError={toggleError}
    />
  );
}
