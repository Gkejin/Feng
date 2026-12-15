/**
 * 数据存储：全部数据放在内存里，改动后按“分片”写成 JSON 文件。
 *
 * 风的基座不让插件直接用 node:fs / node:sqlite，文件读写只能走 ctx.fs() 给的受限能力，
 * 而 ctx.db 目前没有接后端。所以这里不用数据库：读写都是同步的内存操作，写盘在后台合并进行。
 *
 * 分片（一个分片一个文件，只重写改过的）：
 * - meta.json：模型配置、用量记录、键值
 * - novels/<作品>.json：作品本身、设定集、规则、卷、章节、账本、伏笔、提案
 * - chapters/<章>.json：这一章的场景（含正文）
 * - versions/<场景>.json：这一场的历史版本
 *
 * 这一层只管存取和引用完整性（删章节时修账本引用、删人物时清场景卡引用），
 * 业务规则（生成、检查、提案）在 service 层。
 */
import type {
  Arc,
  Chapter,
  Entity,
  Fact,
  GenerationRecord,
  Id,
  LlmProfile,
  Novel,
  NovelSettings,
  PlotThread,
  Proposal,
  ProposalKind,
  ProposalPayloads,
  ProposalStatus,
  Rule,
  Scene,
  SceneVersion,
  VersionOrigin,
} from '../core/types.ts';

/** 文件格式版本；以后改结构时据此迁移。 */
export const DATA_VERSION = 1;

/** 存储用到的文件能力，路径都是相对数据目录的。风里由 ctx.fs() 适配，测试里用内存实现。 */
export interface StoreFiles {
  /** 列出某个子目录里的文件名；目录不存在时返回空数组。 */
  list(dir: string): Promise<string[]>;
  /** 读文件；不存在返回 null。 */
  read(path: string): Promise<string | null>;
  /** 整份原子写入（先写临时文件再替换），需要时自动建目录。 */
  write(path: string, text: string): Promise<void>;
  /** 删文件；不存在不报错。 */
  remove(path: string): Promise<void>;
}

/** 测试和独立调试用的内存文件。 */
export class MemoryFiles implements StoreFiles {
  readonly data = new Map<string, string>();
  /** 写过几次，测试看是不是只写了改过的。 */
  writes = 0;
  get files(): Map<string, string> {
    return this.data;
  }
  list(dir: string): Promise<string[]> {
    const prefix = dir ? `${dir}/` : '';
    return Promise.resolve(
      [...this.data.keys()]
        .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map((k) => k.slice(prefix.length)),
    );
  }
  read(path: string): Promise<string | null> {
    return Promise.resolve(this.data.get(path) ?? null);
  }
  write(path: string, text: string): Promise<void> {
    this.writes += 1;
    this.data.set(path, text);
    return Promise.resolve();
  }
  remove(path: string): Promise<void> {
    this.data.delete(path);
    return Promise.resolve();
  }
}

interface Row {
  id: Id;
}
type PartOf<T> = (row: T) => string;

/** 一张内存表：按插入顺序保存，读出来的都是副本，外面改了不影响存储。 */
class MemTable<T extends Row> {
  private readonly rows = new Map<Id, T>();
  readonly name: string;
  readonly partOf: PartOf<T>;
  private readonly dirty: (part: string) => void;
  // 不用构造参数属性：风直接跑 TS 源码时只做类型擦除，不支持这种写法。
  constructor(name: string, partOf: PartOf<T>, dirty: (part: string) => void) {
    this.name = name;
    this.partOf = partOf;
    this.dirty = dirty;
  }

  /** 装载时用：不标脏、不复制。 */
  load(row: T): void {
    this.rows.set(row.id, row);
  }

  insert(obj: T): T {
    if (this.rows.has(obj.id)) throw new Error(`${this.name} 里已经有 ${obj.id}`);
    const row = structuredClone(obj);
    this.rows.set(row.id, row);
    this.dirty(this.partOf(row));
    return structuredClone(row);
  }

  update(id: Id, patch: Partial<T>): void {
    const cur = this.rows.get(id);
    if (!cur) return;
    const before = this.partOf(cur);
    const next = { ...cur };
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'id' || v === undefined) continue;
      (next as Record<string, unknown>)[k] = structuredClone(v);
      changed = true;
    }
    if (!changed) return;
    this.rows.set(id, next);
    this.dirty(before);
    const after = this.partOf(next);
    if (after !== before) this.dirty(after);
  }

  get(id: Id): T | null {
    const r = this.rows.get(id);
    return r ? structuredClone(r) : null;
  }

  has(id: Id): boolean {
    return this.rows.has(id);
  }

  /** 按条件筛选，保持插入顺序。 */
  filter(pred: (row: T) => boolean): T[] {
    const out: T[] = [];
    for (const r of this.rows.values()) if (pred(r)) out.push(structuredClone(r));
    return out;
  }

  /** 不复制地遍历（只读用）。 */
  raw(): IterableIterator<T> {
    return this.rows.values();
  }

  delete(id: Id): void {
    const cur = this.rows.get(id);
    if (!cur) return;
    this.rows.delete(id);
    this.dirty(this.partOf(cur));
  }

  deleteWhere(pred: (row: T) => boolean): number {
    let n = 0;
    for (const r of [...this.rows.values()]) {
      if (pred(r)) {
        this.delete(r.id);
        n += 1;
      }
    }
    return n;
  }

  /** 行对象从不就地修改（改动都换成新对象），所以浅拷贝 Map 就够当快照。 */
  snapshot(): Map<Id, T> {
    return new Map(this.rows);
  }

  restore(m: Map<Id, T>): void {
    this.rows.clear();
    for (const [k, v] of m) this.rows.set(k, v);
  }

  get size(): number {
    return this.rows.size;
  }
}

interface ProposalRow {
  id: Id;
  novelId: Id;
  chapterId: Id;
  kind: ProposalKind;
  payload: unknown;
  status: ProposalStatus;
  createdAt: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/u;

/** 分片键 → 文件路径。ID 不合规的分片不落盘（防止拼出越界路径）。 */
function fileOf(part: string): string | null {
  if (part === 'meta') return 'meta.json';
  const [kind, id] = part.split(':') as [string, string | undefined];
  if (!id || !SAFE_ID.test(id)) return null;
  if (kind === 'novel') return `novels/${id}.json`;
  if (kind === 'chapter') return `chapters/${id}.json`;
  if (kind === 'versions') return `versions/${id}.json`;
  return null;
}

/** 按“谁更晚”排序；时间相同按插入顺序倒序。 */
function newestFirst<T extends { createdAt: string }>(rows: T[]): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) =>
      a.r.createdAt < b.r.createdAt ? 1 : a.r.createdAt > b.r.createdAt ? -1 : b.i - a.i,
    )
    .map((x) => x.r);
}

function stableSort<T>(rows: T[], cmp: (a: T, b: T) => number): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => cmp(a.r, b.r) || a.i - b.i)
    .map((x) => x.r);
}

const byStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ───────────────────────── 默认值 ─────────────────────────

export const DEFAULT_SETTINGS: NovelSettings = {
  sceneTargetWords: 2000,
  contextBudget: 12000,
  extraPhrases: [],
  allowPhrases: [],
};

export interface StoreOptions {
  now?: () => string;
  newId?: () => string;
  /** 每场最多保留多少个历史版本，默认 50。 */
  maxVersions?: number;
  /** 用量记录最多留多少条，默认 2000。 */
  maxGenerations?: number;
  /** 给了就把数据存成文件；不给就只放内存（测试用）。 */
  files?: StoreFiles;
  /** 改动后多久写盘，默认 800ms。 */
  flushDelayMs?: number;
  /** 写盘出错时回调（不抛给调用方，下一次改动会再写）。 */
  onFlushError?: (error: unknown) => void;
}

export type NewNovel = Partial<Omit<Novel, 'id' | 'createdAt' | 'updatedAt' | 'settings'>> & {
  settings?: Partial<NovelSettings>;
};
export type NewEntity = Pick<Entity, 'kind' | 'name'> &
  Partial<Omit<Entity, 'id' | 'novelId' | 'createdAt' | 'updatedAt'>>;
export type NewRule = Pick<Rule, 'text'> & Partial<Omit<Rule, 'id' | 'novelId'>>;
export type NewFact = Pick<Fact, 'entityId' | 'attribute' | 'value'> &
  Partial<Omit<Fact, 'id' | 'novelId' | 'createdAt'>>;
export type NewThread = Pick<PlotThread, 'title'> &
  Partial<Omit<PlotThread, 'id' | 'novelId' | 'createdAt' | 'updatedAt'>>;
export type NewArc = Partial<Omit<Arc, 'id' | 'novelId' | 'idx'>>;
export type NewChapter = Partial<
  Omit<Chapter, 'id' | 'novelId' | 'idx' | 'updatedAt' | 'wordCount'>
>;
export type NewScene = Partial<Omit<Scene, 'id' | 'novelId' | 'chapterId' | 'idx' | 'updatedAt'>>;
export type NewProfile = Pick<LlmProfile, 'name' | 'serviceId' | 'model'> &
  Partial<Omit<LlmProfile, 'id' | 'createdAt' | 'updatedAt'>>;
export type NewProposal = {
  [K in ProposalKind]: { kind: K; payload: ProposalPayloads[K] };
}[ProposalKind];

export class NotFoundError extends Error {
  constructor(what: string, id: string) {
    super(`${what}不存在：${id}`);
    this.name = 'NotFoundError';
  }
}

type NovelPartTables =
  'novels' | 'entities' | 'rules' | 'arcs' | 'chapters' | 'facts' | 'threads' | 'proposals';
const NOVEL_TABLES: NovelPartTables[] = [
  'novels',
  'entities',
  'rules',
  'arcs',
  'chapters',
  'facts',
  'threads',
  'proposals',
];

interface PartFile {
  v: number;
  tables: Record<string, unknown>;
}

/** 删到「最近删除」的作品放多久后彻底删：7 天。 */
export const NOVEL_TRASH_MS = 7 * 24 * 60 * 60 * 1000;

export class NovelStore {
  private readonly now: () => string;
  private readonly newId: () => string;
  private readonly maxVersions: number;
  private readonly maxGenerations: number;
  private readonly files: StoreFiles | null;
  private readonly flushDelayMs: number;
  private readonly onFlushError: (error: unknown) => void;
  private depth = 0;
  /** 读文件时遇到的问题（坏文件等），给后台写日志。 */
  readonly loadProblems: string[] = [];
  private readonly dirtyParts = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private closed = false;
  private kv = new Map<string, unknown>();

  readonly novels: MemTable<Novel>;
  readonly entities: MemTable<Entity>;
  readonly rules: MemTable<Rule>;
  readonly arcs: MemTable<Arc>;
  readonly chapters: MemTable<Chapter>;
  readonly scenes: MemTable<Scene>;
  readonly versions: MemTable<SceneVersion>;
  readonly facts: MemTable<Fact>;
  readonly threads: MemTable<PlotThread>;
  private readonly proposals: MemTable<ProposalRow>;
  readonly profiles: MemTable<LlmProfile>;
  readonly generations: MemTable<GenerationRecord>;

  constructor(opts: StoreOptions = {}) {
    this.now = opts.now ?? (() => new Date().toISOString());
    this.newId = opts.newId ?? (() => crypto.randomUUID());
    this.maxVersions = opts.maxVersions ?? 50;
    this.maxGenerations = opts.maxGenerations ?? 2000;
    this.files = opts.files ?? null;
    this.flushDelayMs = opts.flushDelayMs ?? 800;
    this.onFlushError = opts.onFlushError ?? (() => undefined);
    const mark = (part: string) => this.markDirty(part);
    const byNovel = (r: { novelId: Id }) => `novel:${r.novelId}`;
    this.novels = new MemTable<Novel>('novels', (n) => `novel:${n.id}`, mark);
    this.entities = new MemTable<Entity>('entities', byNovel, mark);
    this.rules = new MemTable<Rule>('rules', byNovel, mark);
    this.arcs = new MemTable<Arc>('arcs', byNovel, mark);
    this.chapters = new MemTable<Chapter>('chapters', byNovel, mark);
    this.scenes = new MemTable<Scene>('scenes', (s) => `chapter:${s.chapterId}`, mark);
    this.versions = new MemTable<SceneVersion>('versions', (v) => `versions:${v.sceneId}`, mark);
    this.facts = new MemTable<Fact>('facts', byNovel, mark);
    this.threads = new MemTable<PlotThread>('threads', byNovel, mark);
    this.proposals = new MemTable<ProposalRow>('proposals', byNovel, mark);
    this.profiles = new MemTable<LlmProfile>('profiles', () => 'meta', mark);
    this.generations = new MemTable<GenerationRecord>('generations', () => 'meta', mark);
  }

  /** 只放内存的存储（测试、预览用）。 */
  static memory(opts: Omit<StoreOptions, 'files'> = {}): NovelStore {
    return new NovelStore(opts);
  }

  /** 从文件装载；文件不存在就是空库。 */
  static async load(
    files: StoreFiles,
    opts: Omit<StoreOptions, 'files'> = {},
  ): Promise<NovelStore> {
    const st = new NovelStore({ ...opts, files });
    await st.loadFrom(files);
    return st;
  }

  private async loadFrom(files: StoreFiles): Promise<void> {
    const readPart = async (path: string): Promise<PartFile | null> => {
      const text = await files.read(path);
      if (text === null) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof (parsed as PartFile).tables !== 'object' ||
        (parsed as PartFile).tables === null
      ) {
        // 坏文件先原样另存一份，再跳过；其余照常读，不让一个文件拖垮整部稿子。
        const backup = `broken/${path.replace(/\//gu, '_')}.${this.now().replace(/[^0-9]/gu, '')}`;
        try {
          await files.write(backup, text);
        } catch {
          // 另存失败也不影响读别的
        }
        this.loadProblems.push(`数据文件 ${path} 损坏，没读进来；原文另存为 ${backup}。`);
        return null;
      }
      const pf = parsed as PartFile;
      if (pf.v > DATA_VERSION)
        throw new Error(`数据文件 ${path} 是更新版本的插件写的，请先升级插件。`);
      return pf;
    };
    const rowsOf = <T>(pf: PartFile, name: string): T[] => {
      const v = pf.tables[name];
      return Array.isArray(v) ? (v as T[]) : [];
    };
    const meta = await readPart('meta.json');
    if (meta) {
      for (const r of rowsOf<LlmProfile>(meta, 'profiles')) this.profiles.load(r);
      for (const r of rowsOf<GenerationRecord>(meta, 'generations')) this.generations.load(r);
      const kv = meta.tables['kv'];
      if (kv && typeof kv === 'object' && !Array.isArray(kv))
        this.kv = new Map(Object.entries(kv as Record<string, unknown>));
    }
    for (const name of await files.list('novels')) {
      if (!name.endsWith('.json')) continue;
      const pf = await readPart(`novels/${name}`);
      if (!pf) continue;
      for (const t of NOVEL_TABLES) {
        const table = this[t] as unknown as MemTable<Row>;
        for (const r of rowsOf<Row>(pf, t)) table.load(r);
      }
    }
    for (const name of await files.list('chapters')) {
      if (!name.endsWith('.json')) continue;
      const pf = await readPart(`chapters/${name}`);
      if (pf) for (const r of rowsOf<Scene>(pf, 'scenes')) this.scenes.load(r);
    }
    for (const name of await files.list('versions')) {
      if (!name.endsWith('.json')) continue;
      const pf = await readPart(`versions/${name}`);
      if (pf) for (const r of rowsOf<SceneVersion>(pf, 'versions')) this.versions.load(r);
    }
    // 有坏文件时不清孤儿：坏的可能正是它们的上级，清了就把好文件也删了。
    if (this.loadProblems.length) return;
    // 清掉孤儿（例如上次写到一半断电）：作品没了的章节、章没了的场景、场景没了的版本。
    for (const t of NOVEL_TABLES) {
      if (t === 'novels') continue;
      (this[t] as unknown as MemTable<Row & { novelId: Id }>).deleteWhere(
        (r) => !this.novels.has(r.novelId),
      );
    }
    this.scenes.deleteWhere((s) => !this.chapters.has(s.chapterId));
    this.versions.deleteWhere((v) => !this.scenes.has(v.sceneId));
  }

  // ───────── 写盘 ─────────

  private markDirty(part: string): void {
    this.dirtyParts.add(part);
    if (!this.files || this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch((e) => this.onFlushError(e));
    }, this.flushDelayMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** 有没有还没写盘的改动。 */
  get pending(): boolean {
    return this.dirtyParts.size > 0 || this.flushing !== null;
  }

  private serialize(part: string): string | null {
    const kind = part.split(':')[0];
    const tables: Record<string, unknown> = {};
    let empty = true;
    const put = (name: string, rows: unknown[]) => {
      tables[name] = rows;
      if (rows.length) empty = false;
    };
    if (kind === 'meta') {
      put('profiles', [...this.profiles.raw()]);
      put('generations', [...this.generations.raw()]);
      tables['kv'] = Object.fromEntries(this.kv);
      empty = false;
    } else if (kind === 'novel') {
      const id = part.slice('novel:'.length);
      if (!this.novels.has(id)) return null;
      for (const t of NOVEL_TABLES) {
        const table = this[t] as unknown as MemTable<Row>;
        put(
          t,
          [...table.raw()].filter((r) => table.partOf(r) === part),
        );
      }
    } else if (kind === 'chapter') {
      put(
        'scenes',
        [...this.scenes.raw()].filter((s) => `chapter:${s.chapterId}` === part),
      );
    } else if (kind === 'versions') {
      put(
        'versions',
        [...this.versions.raw()].filter((v) => `versions:${v.sceneId}` === part),
      );
    }
    return empty ? null : JSON.stringify({ v: DATA_VERSION, tables } satisfies PartFile);
  }

  /** 把所有改动写盘。写的时候又有新改动，会接着再写。 */
  async flush(): Promise<void> {
    const files = this.files;
    if (!files) {
      this.dirtyParts.clear();
      return;
    }
    while (this.flushing) await this.flushing.catch(() => undefined);
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirtyParts.size) return;
    const parts = [...this.dirtyParts];
    this.dirtyParts.clear();
    // 在同一个同步片段里把要写的内容定下来，写盘过程中的新改动留给下一轮。
    const jobs = parts.map((p) => ({ part: p, path: fileOf(p), text: this.serialize(p) }));
    const run = (async () => {
      const failed: string[] = [];
      let firstError: unknown = null;
      for (const j of jobs) {
        if (!j.path) continue;
        try {
          if (j.text === null) await files.remove(j.path);
          else await files.write(j.path, j.text);
        } catch (e) {
          failed.push(j.part);
          firstError ??= e;
        }
      }
      if (failed.length) {
        for (const p of failed) this.dirtyParts.add(p);
        throw firstError;
      }
    })();
    this.flushing = run;
    try {
      await run;
    } finally {
      this.flushing = null;
    }
    if (this.dirtyParts.size) await this.flush();
  }

  /** 停止定时写盘，并把剩下的改动写完。 */
  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
  }

  // ───────── 事务 ─────────

  /** 事务：中途出错就把内存数据恢复到进事务前。可嵌套，内层出错只撤内层。 */
  transaction<R>(fn: () => R): R {
    const tables = [
      this.novels,
      this.entities,
      this.rules,
      this.arcs,
      this.chapters,
      this.scenes,
      this.versions,
      this.facts,
      this.threads,
      this.proposals,
      this.profiles,
      this.generations,
    ] as unknown as MemTable<Row>[];
    const snap = tables.map((t) => t.snapshot());
    const kv = new Map(this.kv);
    this.depth += 1;
    try {
      return fn();
    } catch (e) {
      tables.forEach((t, i) => t.restore(snap[i]!));
      this.kv = kv;
      throw e;
    } finally {
      this.depth -= 1;
    }
  }

  private must<T>(v: T | null, what: string, id: string): T {
    if (!v) throw new NotFoundError(what, id);
    return v;
  }

  // ───────── 作品 ─────────

  createNovel(data: NewNovel = {}): Novel {
    const t = this.now();
    return this.novels.insert({
      id: this.newId(),
      title: data.title ?? '',
      logline: data.logline ?? '',
      genre: data.genre ?? '',
      targetWords: data.targetWords ?? 0,
      audience: data.audience ?? '',
      tone: data.tone ?? '',
      pov: data.pov ?? 'third_limited',
      tense: data.tense ?? '',
      comps: data.comps ?? [],
      styleGuide: data.styleGuide ?? '',
      styleSamples: data.styleSamples ?? [],
      settings: { ...DEFAULT_SETTINGS, ...data.settings },
      createdAt: t,
      updatedAt: t,
    });
  }

  getNovel(id: Id): Novel {
    const n = this.must(this.novels.get(id), '作品', id);
    n.settings = { ...DEFAULT_SETTINGS, ...n.settings };
    return n;
  }

  /** 作品列表：删到「最近删除」的不列。 */
  listNovels(): Novel[] {
    return stableSort(
      this.novels.filter((n) => !n.trashedAt),
      (a, b) => byStr(b.updatedAt, a.updatedAt),
    );
  }

  /**
   * 「最近删除」里的作品，删得晚的在前；每部带 purgeAt（到这个时刻彻底删），界面写「还剩几天」，
   * 7 天这个数只在 NOVEL_TRASH_MS 一处（复审 R13：以前只有提示条能撤销，关掉就找不回）。
   */
  listTrashedNovels(): (Novel & { readonly purgeAt: string })[] {
    return stableSort(
      this.novels.filter((n) => typeof n.trashedAt === 'string'),
      (a, b) => byStr(b.trashedAt ?? '', a.trashedAt ?? ''),
    ).map((n) => ({
      ...n,
      purgeAt: new Date(Date.parse(n.trashedAt ?? '') + NOVEL_TRASH_MS).toISOString(),
    }));
  }

  updateNovel(id: Id, patch: NewNovel): Novel {
    const cur = this.getNovel(id);
    const { settings, ...rest } = patch;
    this.novels.update(id, {
      ...rest,
      ...(settings ? { settings: { ...cur.settings, ...settings } } : {}),
      updatedAt: this.now(),
    });
    return this.getNovel(id);
  }

  /**
   * 界面上删作品：先进「最近删除」，作品列表里不再出，什么都不丢，撤销（restoreNovel）原样拿回来；
   * 放满 NOVEL_TRASH_MS 后由 purgeTrashedNovels 彻底删。顺手把已经放满的清掉。
   */
  trashNovel(id: Id): void {
    this.getNovel(id);
    this.novels.update(id, { trashedAt: this.now() });
    this.purgeTrashedNovels();
  }

  /** 从「最近删除」拿回来。 */
  restoreNovel(id: Id): Novel {
    this.getNovel(id);
    this.novels.update(id, { trashedAt: null });
    return this.getNovel(id);
  }

  /** 在「最近删除」里放满 NOVEL_TRASH_MS 的作品彻底删掉，回删了几部。 */
  purgeTrashedNovels(): number {
    const cutoff = Date.parse(this.now()) - NOVEL_TRASH_MS;
    const expired = this.novels.filter(
      (n) => typeof n.trashedAt === 'string' && Date.parse(n.trashedAt) <= cutoff,
    );
    for (const n of expired) this.deleteNovel(n.id);
    return expired.length;
  }

  /** 彻底删作品：它的设定、章节、场景、版本、提案一并删掉。 */
  deleteNovel(id: Id): void {
    if (!this.novels.has(id)) return;
    this.transaction(() => {
      const sceneIds = new Set(this.scenes.filter((s) => s.novelId === id).map((s) => s.id));
      this.versions.deleteWhere((v) => sceneIds.has(v.sceneId));
      this.scenes.deleteWhere((s) => s.novelId === id);
      for (const t of NOVEL_TABLES) {
        if (t === 'novels') continue;
        (this[t] as unknown as MemTable<Row & { novelId: Id }>).deleteWhere(
          (r) => r.novelId === id,
        );
      }
      this.novels.delete(id);
      for (const g of this.generations.filter(
        (g) => g.novelId === id || (g.sceneId !== null && sceneIds.has(g.sceneId)),
      )) {
        this.generations.update(g.id, { novelId: null, sceneId: null });
      }
    });
  }

  private touchNovel(id: Id): void {
    this.novels.update(id, { updatedAt: this.now() });
  }

  // ───────── 设定集 ─────────

  createEntity(novelId: Id, data: NewEntity): Entity {
    this.getNovel(novelId);
    const t = this.now();
    const e = this.entities.insert({
      id: this.newId(),
      novelId,
      kind: data.kind,
      name: data.name.trim(),
      aliases: data.aliases ?? [],
      summary: data.summary ?? '',
      detail: data.detail ?? '',
      voice: data.voice ?? '',
      importance: data.importance ?? 'minor',
      createdAt: t,
      updatedAt: t,
    });
    this.touchNovel(novelId);
    return e;
  }

  getEntity(id: Id): Entity {
    return this.must(this.entities.get(id), '条目', id);
  }

  listEntities(novelId: Id): Entity[] {
    return stableSort(
      this.entities.filter((e) => e.novelId === novelId),
      (a, b) => byStr(a.kind, b.kind) || byStr(a.name, b.name),
    );
  }

  updateEntity(id: Id, patch: Partial<NewEntity>): Entity {
    this.getEntity(id);
    this.entities.update(id, { ...patch, updatedAt: this.now() });
    return this.getEntity(id);
  }

  /** 删除条目：账本随之删除，场景卡里的引用一并清掉。 */
  deleteEntity(id: Id): void {
    const e = this.getEntity(id);
    this.transaction(() => {
      for (const s of this.scenes.filter((x) => x.novelId === e.novelId)) {
        const patch: Partial<Scene> = {};
        if (s.povId === id) patch.povId = null;
        if (s.locationId === id) patch.locationId = null;
        if (s.castIds.includes(id)) patch.castIds = s.castIds.filter((x) => x !== id);
        if (Object.keys(patch).length) this.scenes.update(s.id, patch);
      }
      this.facts.deleteWhere((f) => f.entityId === id);
      this.entities.delete(id);
    });
  }

  /** 按名字或别名找条目（完全匹配，忽略首尾空白）。 */
  findEntityByName(novelId: Id, name: string): Entity | null {
    const n = name.trim();
    if (!n) return null;
    return this.listEntities(novelId).find((e) => e.name === n || e.aliases.includes(n)) ?? null;
  }

  createRule(novelId: Id, data: NewRule): Rule {
    this.getNovel(novelId);
    const max = this.listRules(novelId).reduce((m, r) => Math.max(m, r.sortOrder), 0);
    return this.rules.insert({
      id: this.newId(),
      novelId,
      text: data.text,
      hard: data.hard ?? true,
      sortOrder: data.sortOrder ?? max + 1,
    });
  }

  listRules(novelId: Id): Rule[] {
    return stableSort(
      this.rules.filter((r) => r.novelId === novelId),
      (a, b) => a.sortOrder - b.sortOrder,
    );
  }

  updateRule(id: Id, patch: Partial<NewRule>): Rule {
    this.must(this.rules.get(id), '规则', id);
    this.rules.update(id, patch);
    return this.rules.get(id)!;
  }

  deleteRule(id: Id): void {
    this.rules.delete(id);
  }

  // ───────── 账本 ─────────

  createFact(novelId: Id, data: NewFact): Fact {
    const e = this.getEntity(data.entityId);
    if (e.novelId !== novelId) throw new Error('条目不属于这部作品');
    return this.facts.insert({
      id: this.newId(),
      novelId,
      entityId: data.entityId,
      attribute: data.attribute.trim(),
      value: data.value,
      afterChapterId: data.afterChapterId ?? null,
      untilChapterId: data.untilChapterId ?? null,
      secret: data.secret ?? false,
      revealAfterChapterId: data.revealAfterChapterId ?? null,
      source: data.source ?? 'user',
      note: data.note ?? '',
      createdAt: this.now(),
    });
  }

  getFact(id: Id): Fact {
    return this.must(this.facts.get(id), '事实', id);
  }

  listFacts(novelId: Id, entityId?: Id): Fact[] {
    return stableSort(
      this.facts.filter(
        (f) => f.novelId === novelId && (entityId === undefined || f.entityId === entityId),
      ),
      (a, b) => byStr(a.createdAt, b.createdAt),
    );
  }

  updateFact(id: Id, patch: Partial<NewFact>): Fact {
    this.getFact(id);
    this.facts.update(id, patch);
    return this.getFact(id);
  }

  deleteFact(id: Id): void {
    this.facts.delete(id);
  }

  // ───────── 伏笔 ─────────

  createThread(novelId: Id, data: NewThread): PlotThread {
    this.getNovel(novelId);
    const t = this.now();
    return this.threads.insert({
      id: this.newId(),
      novelId,
      title: data.title,
      description: data.description ?? '',
      kind: data.kind ?? 'foreshadow',
      plantChapterId: data.plantChapterId ?? null,
      payoffChapterId: data.payoffChapterId ?? null,
      resolvedChapterId: data.resolvedChapterId ?? null,
      status: data.status ?? 'planned',
      notes: data.notes ?? '',
      createdAt: t,
      updatedAt: t,
    });
  }

  getThread(id: Id): PlotThread {
    return this.must(this.threads.get(id), '伏笔', id);
  }

  listThreads(novelId: Id): PlotThread[] {
    return stableSort(
      this.threads.filter((t) => t.novelId === novelId),
      (a, b) => byStr(a.createdAt, b.createdAt),
    );
  }

  updateThread(id: Id, patch: Partial<NewThread>): PlotThread {
    this.getThread(id);
    this.threads.update(id, { ...patch, updatedAt: this.now() });
    return this.getThread(id);
  }

  deleteThread(id: Id): void {
    const th = this.getThread(id);
    this.transaction(() => {
      for (const s of this.scenes.filter((x) => x.novelId === th.novelId)) {
        if (s.threadIds.includes(id))
          this.scenes.update(s.id, { threadIds: s.threadIds.filter((x) => x !== id) });
      }
      this.threads.delete(id);
    });
  }

  // ───────── 卷 ─────────

  createArc(novelId: Id, data: NewArc = {}): Arc {
    this.getNovel(novelId);
    const idx = this.listArcs(novelId).length + 1;
    return this.arcs.insert({
      id: this.newId(),
      novelId,
      idx,
      title: data.title ?? '',
      goal: data.goal ?? '',
      summary: data.summary ?? '',
    });
  }

  listArcs(novelId: Id): Arc[] {
    return stableSort(
      this.arcs.filter((a) => a.novelId === novelId),
      (a, b) => a.idx - b.idx,
    );
  }

  updateArc(id: Id, patch: NewArc): Arc {
    this.must(this.arcs.get(id), '卷', id);
    this.arcs.update(id, patch);
    return this.arcs.get(id)!;
  }

  /** 删卷：章节不删，只是不再归到这一卷。 */
  deleteArc(id: Id): void {
    const a = this.must(this.arcs.get(id), '卷', id);
    this.transaction(() => {
      for (const c of this.chapters.filter((x) => x.arcId === id))
        this.chapters.update(c.id, { arcId: null });
      this.arcs.delete(id);
      this.listArcs(a.novelId).forEach((x, i) => this.arcs.update(x.id, { idx: i + 1 }));
    });
  }

  // ───────── 章节 ─────────

  createChapter(novelId: Id, data: NewChapter = {}, position?: number): Chapter {
    this.getNovel(novelId);
    return this.transaction(() => {
      const list = this.listChapters(novelId);
      const idx =
        position === undefined ? list.length + 1 : Math.min(Math.max(1, position), list.length + 1);
      for (const c of list) if (c.idx >= idx) this.chapters.update(c.id, { idx: c.idx + 1 });
      const ch = this.chapters.insert({
        id: this.newId(),
        novelId,
        arcId: data.arcId ?? null,
        idx,
        title: data.title ?? '',
        goal: data.goal ?? '',
        beats: data.beats ?? '',
        status: data.status ?? 'planned',
        summary: data.summary ?? '',
        wordCount: 0,
        updatedAt: this.now(),
      });
      this.touchNovel(novelId);
      return ch;
    });
  }

  getChapter(id: Id): Chapter {
    return this.must(this.chapters.get(id), '章节', id);
  }

  listChapters(novelId: Id): Chapter[] {
    return stableSort(
      this.chapters.filter((c) => c.novelId === novelId),
      (a, b) => a.idx - b.idx,
    );
  }

  updateChapter(id: Id, patch: NewChapter): Chapter {
    this.getChapter(id);
    this.chapters.update(id, { ...patch, updatedAt: this.now() });
    return this.getChapter(id);
  }

  /** 把章节移到第 toIdx 位。账本引用的是章节 ID，顺序变了也不用改账本。 */
  moveChapter(id: Id, toIdx: number): Chapter[] {
    const ch = this.getChapter(id);
    return this.transaction(() => {
      const list = this.listChapters(ch.novelId).filter((c) => c.id !== id);
      const pos = Math.min(Math.max(1, toIdx), list.length + 1);
      list.splice(pos - 1, 0, ch);
      list.forEach((c, i) => {
        if (c.idx !== i + 1) this.chapters.update(c.id, { idx: i + 1 });
      });
      return this.listChapters(ch.novelId);
    });
  }

  /**
   * 删除章节（连同它的场景和场景的版本、这一章的提案）。账本里指向这一章的边界改指前一章：
   * - “在本章之后成立”→“在前一章之后成立”；没有前一章就改为开书即成立。
   * - “在本章之后不再成立”→“在前一章之后不再成立”；没有前一章，说明这条事实再也不会成立，删除。
   * - “在本章之后揭示”→前一章；没有前一章就视为已揭示。
   * 伏笔的章节引用同样改指前一章，没有就清空。
   */
  deleteChapter(id: Id): void {
    const ch = this.getChapter(id);
    this.transaction(() => {
      const list = this.listChapters(ch.novelId);
      const prev = list.filter((c) => c.idx < ch.idx).pop() ?? null;
      const p = prev?.id ?? null;
      for (const f of this.facts.filter((x) => x.novelId === ch.novelId)) {
        if (f.untilChapterId === id && !p) {
          this.facts.delete(f.id);
          continue;
        }
        const patch: Partial<Fact> = {};
        if (f.afterChapterId === id) patch.afterChapterId = p;
        if (f.untilChapterId === id) patch.untilChapterId = p;
        if (f.revealAfterChapterId === id) {
          patch.revealAfterChapterId = p;
          if (!p) patch.secret = false;
        }
        if (Object.keys(patch).length) this.facts.update(f.id, patch);
      }
      for (const th of this.threads.filter((x) => x.novelId === ch.novelId)) {
        const patch: Partial<PlotThread> = {};
        if (th.plantChapterId === id) patch.plantChapterId = p;
        if (th.payoffChapterId === id) patch.payoffChapterId = p;
        if (th.resolvedChapterId === id) patch.resolvedChapterId = p;
        if (Object.keys(patch).length) this.threads.update(th.id, patch);
      }
      const sceneIds = new Set(this.scenes.filter((s) => s.chapterId === id).map((s) => s.id));
      this.versions.deleteWhere((v) => sceneIds.has(v.sceneId));
      this.scenes.deleteWhere((s) => s.chapterId === id);
      this.proposals.deleteWhere((x) => x.chapterId === id);
      this.chapters.delete(id);
      list
        .filter((c) => c.id !== id)
        .forEach((c, i) => {
          if (c.idx !== i + 1) this.chapters.update(c.id, { idx: i + 1 });
        });
      this.touchNovel(ch.novelId);
    });
  }

  /** 重新统计章字数（各场正文非空白字符数之和）。 */
  refreshChapterWordCount(chapterId: Id): number {
    const total = this.listScenes(chapterId).reduce(
      (n, s) => n + s.text.replace(/\s/gu, '').length,
      0,
    );
    const ch = this.chapters.get(chapterId);
    if (ch && ch.wordCount !== total) this.chapters.update(chapterId, { wordCount: total });
    return total;
  }

  // ───────── 场景 ─────────

  createScene(chapterId: Id, data: NewScene = {}, position?: number): Scene {
    const ch = this.getChapter(chapterId);
    const novel = this.getNovel(ch.novelId);
    return this.transaction(() => {
      const list = this.listScenes(chapterId);
      const idx =
        position === undefined ? list.length + 1 : Math.min(Math.max(1, position), list.length + 1);
      for (const s of list) if (s.idx >= idx) this.scenes.update(s.id, { idx: s.idx + 1 });
      const scene = this.scenes.insert({
        id: this.newId(),
        novelId: ch.novelId,
        chapterId,
        idx,
        title: data.title ?? '',
        povId: data.povId ?? null,
        locationId: data.locationId ?? null,
        timeNote: data.timeNote ?? '',
        goal: data.goal ?? '',
        conflict: data.conflict ?? '',
        outcome: data.outcome ?? '',
        mustInclude: data.mustInclude ?? [],
        mustAvoid: data.mustAvoid ?? [],
        castIds: data.castIds ?? [],
        threadIds: data.threadIds ?? [],
        targetWords: data.targetWords ?? novel.settings.sceneTargetWords,
        text: data.text ?? '',
        status: data.status ?? 'card',
        updatedAt: this.now(),
      });
      if (scene.text) this.refreshChapterWordCount(chapterId);
      return scene;
    });
  }

  getScene(id: Id): Scene {
    return this.must(this.scenes.get(id), '场景', id);
  }

  listScenes(chapterId: Id): Scene[] {
    return stableSort(
      this.scenes.filter((s) => s.chapterId === chapterId),
      (a, b) => a.idx - b.idx,
    );
  }

  listScenesOfNovel(novelId: Id): Scene[] {
    return this.scenes.filter((s) => s.novelId === novelId);
  }

  updateScene(id: Id, patch: NewScene): Scene {
    const s = this.getScene(id);
    this.scenes.update(id, { ...patch, updatedAt: this.now() });
    if (patch.text !== undefined) this.refreshChapterWordCount(s.chapterId);
    return this.getScene(id);
  }

  /** 移动场景：可跨章。 */
  moveScene(id: Id, toChapterId: Id, toIdx: number): void {
    const s = this.getScene(id);
    const target = this.getChapter(toChapterId);
    if (target.novelId !== s.novelId) throw new Error('不能把场景移到别的作品');
    this.transaction(() => {
      const src = this.listScenes(s.chapterId).filter((x) => x.id !== id);
      src.forEach((x, i) => this.scenes.update(x.id, { idx: i + 1 }));
      const dst = toChapterId === s.chapterId ? src : this.listScenes(toChapterId);
      const pos = Math.min(Math.max(1, toIdx), dst.length + 1);
      dst.splice(pos - 1, 0, s);
      dst.forEach((x, i) =>
        this.scenes.update(x.id, {
          idx: i + 1,
          ...(x.id === id ? { chapterId: toChapterId } : {}),
        }),
      );
      this.refreshChapterWordCount(s.chapterId);
      if (toChapterId !== s.chapterId) this.refreshChapterWordCount(toChapterId);
    });
  }

  deleteScene(id: Id): void {
    const s = this.getScene(id);
    this.transaction(() => {
      this.versions.deleteWhere((v) => v.sceneId === id);
      this.scenes.delete(id);
      this.listScenes(s.chapterId).forEach((x, i) => this.scenes.update(x.id, { idx: i + 1 }));
      this.refreshChapterWordCount(s.chapterId);
    });
  }

  // ───────── 版本 ─────────

  addVersion(sceneId: Id, text: string, origin: VersionOrigin): SceneVersion | null {
    if (!text.trim()) return null;
    this.getScene(sceneId);
    const last = this.listVersions(sceneId, 1)[0];
    if (last?.text === text) return last;
    const v = this.versions.insert({
      id: this.newId(),
      sceneId,
      text,
      origin,
      createdAt: this.now(),
    });
    const extra = newestFirst(this.versions.filter((x) => x.sceneId === sceneId)).slice(
      this.maxVersions,
    );
    for (const e of extra) this.versions.delete(e.id);
    return v;
  }

  listVersions(sceneId: Id, limit = 50): SceneVersion[] {
    return newestFirst(this.versions.filter((v) => v.sceneId === sceneId)).slice(0, limit);
  }

  getVersion(id: Id): SceneVersion {
    return this.must(this.versions.get(id), '版本', id);
  }

  // ───────── 提案 ─────────

  addProposals(novelId: Id, chapterId: Id, items: NewProposal[]): Proposal[] {
    return this.transaction(() =>
      items.map(
        (it) =>
          this.proposals.insert({
            id: this.newId(),
            novelId,
            chapterId,
            kind: it.kind,
            payload: it.payload,
            status: 'pending',
            createdAt: this.now(),
          }) as Proposal,
      ),
    );
  }

  getProposal(id: Id): Proposal {
    return this.must(this.proposals.get(id), '提案', id) as Proposal;
  }

  listProposals(novelId: Id, status?: ProposalStatus, chapterId?: Id): Proposal[] {
    return stableSort(
      this.proposals.filter(
        (p) =>
          p.novelId === novelId &&
          (!status || p.status === status) &&
          (!chapterId || p.chapterId === chapterId),
      ),
      (a, b) => byStr(a.createdAt, b.createdAt),
    ) as Proposal[];
  }

  setProposal(id: Id, patch: { status?: ProposalStatus; payload?: unknown }): Proposal {
    this.getProposal(id);
    this.proposals.update(id, patch);
    return this.getProposal(id);
  }

  /** 同一章重新抽取前，丢掉这一章还没处理的旧提案。 */
  clearPendingProposals(chapterId: Id): number {
    return this.proposals.deleteWhere((p) => p.chapterId === chapterId && p.status === 'pending');
  }

  // ───────── 模型配置 ─────────

  createProfile(data: NewProfile): LlmProfile {
    const t = this.now();
    return this.profiles.insert({
      id: this.newId(),
      name: data.name,
      serviceId: data.serviceId.trim(),
      model: data.model.trim(),
      temperature: data.temperature ?? 0.8,
      topP: data.topP ?? null,
      maxTokens: data.maxTokens ?? 4096,
      jsonMode: data.jsonMode ?? true,
      segmentWords: data.segmentWords ?? 800,
      pricing: data.pricing ?? null,
      tokenRatio: data.tokenRatio ?? 1,
      extraBody: data.extraBody ?? {},
      createdAt: t,
      updatedAt: t,
    });
  }

  getProfile(id: Id): LlmProfile {
    return this.must(this.profiles.get(id), '模型配置', id);
  }

  listProfiles(): LlmProfile[] {
    return stableSort(
      this.profiles.filter(() => true),
      (a, b) => byStr(a.createdAt, b.createdAt),
    );
  }

  updateProfile(id: Id, patch: Partial<NewProfile>): LlmProfile {
    this.getProfile(id);
    this.profiles.update(id, { ...patch, updatedAt: this.now() });
    return this.getProfile(id);
  }

  deleteProfile(id: Id): void {
    this.profiles.delete(id);
  }

  // ───────── 用量 ─────────

  addGeneration(rec: Omit<GenerationRecord, 'id' | 'createdAt'>): GenerationRecord {
    const g = this.generations.insert({ ...rec, id: this.newId(), createdAt: this.now() });
    if (this.generations.size > this.maxGenerations) {
      const old = newestFirst(this.generations.filter(() => true)).slice(this.maxGenerations);
      for (const o of old) this.generations.delete(o.id);
    }
    return g;
  }

  listGenerations(limit = 100): GenerationRecord[] {
    return newestFirst(this.generations.filter(() => true)).slice(0, limit);
  }

  /** 某时刻之后的花费，按币种汇总。 */
  spendSince(sinceIso: string): {
    currency: string;
    cost: number;
    inputTokens: number;
    outputTokens: number;
    calls: number;
  }[] {
    const by = new Map<
      string,
      { currency: string; cost: number; inputTokens: number; outputTokens: number; calls: number }
    >();
    for (const g of this.generations.raw()) {
      if (g.createdAt < sinceIso) continue;
      const c = g.currency ?? '';
      const cur = by.get(c) ?? { currency: c, cost: 0, inputTokens: 0, outputTokens: 0, calls: 0 };
      cur.cost += g.cost ?? 0;
      cur.inputTokens += g.inputTokens;
      cur.outputTokens += g.outputTokens;
      cur.calls += 1;
      by.set(c, cur);
    }
    return [...by.values()];
  }

  // ───────── 键值 ─────────

  getKv<T>(key: string, fallback: T): T {
    return this.kv.has(key) ? (structuredClone(this.kv.get(key)) as T) : fallback;
  }

  setKv(key: string, value: unknown): void {
    this.kv.set(key, structuredClone(value));
    this.markDirty('meta');
  }
}
