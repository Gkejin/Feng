import { useCallback, useEffect, useState } from 'react';
import type {
  Arc,
  Chapter,
  Entity,
  Fact,
  Id,
  Novel,
  PlotThread,
  Rule,
  Scene,
} from '../../src/core/types';
import { useClient } from './kit';

export type SceneSummary = Omit<Scene, 'text'> & { words: number };

export interface LoadedNovel {
  novel: Novel;
  entities: Entity[];
  rules: Rule[];
  facts: Fact[];
  threads: PlotThread[];
  arcs: Arc[];
  chapters: Chapter[];
  scenes: SceneSummary[];
}

/** 当前作品的设定、大纲（不含正文）。任何修改后调用 reload。 */
export function useNovel(novelId: Id | null) {
  const client = useClient();
  const [data, setData] = useState<LoadedNovel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!novelId) {
      setData(null);
      return;
    }
    try {
      setData(await client.call<LoadedNovel>('loadNovel', { id: novelId }));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [client, novelId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload };
}

export function scenesOf(data: LoadedNovel, chapterId: Id): SceneSummary[] {
  return data.scenes.filter((s) => s.chapterId === chapterId).sort((a, b) => a.idx - b.idx);
}

export function entityName(data: LoadedNovel, id: Id | null): string {
  return id ? (data.entities.find((e) => e.id === id)?.name ?? '（已删除）') : '';
}
