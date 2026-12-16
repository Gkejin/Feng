import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import {
  MODEL_SERVICE_TYPE_INFO,
  MODEL_SERVICE_TYPES,
  modelChoice,
  parseModelServices,
  type ModelService,
  type ModelServiceType,
} from '@feng/contracts';
import { Dialog, messageOf } from '@host';
import { modelChoicesOf } from './useModelChoices';
import './model-services.css';

/**
 * 设置页「模型服务」一节：像同类桌面 AI 产品一样，用户自己接入 Anthropic、OpenAI 兼容的服务，
 * 云端的填密钥，本机或局域网的免密服务勾「不用密钥」；测连通、勾模型，再给风、主会话和资料库选用。
 * 密钥只经壳的主进程加密保存，界面拿不到明文。
 */

/** optional 是免密服务：本来就没有密钥可存。 */
type KeyState = 'available' | 'undecryptable' | 'unconfigured' | 'optional';

interface KeyView {
  readonly state: KeyState;
  readonly maskedTail: string;
}

interface ListView {
  readonly services: readonly ModelService[];
  readonly problems: readonly string[];
  readonly keys: Readonly<Record<string, KeyView>>;
  readonly butlerModel: string;
  readonly fengModel: string;
  /** 资料库主力模型：feng 是跟着风用的那个，空串是不用对话模型、只查索引，其余是「服务编号/模型名」。 */
  readonly knowledgeChatModel: string;
  readonly knowledgeModel: string;
}

/** 资料库主力模型「跟着风用的那个」存的值，跟后端的 KNOWLEDGE_CHAT_REUSE_FENG 一致，也是设置的默认值。 */
const CHAT_REUSE_FENG = 'feng';

const EMPTY: ListView = {
  services: [],
  problems: [],
  keys: {},
  butlerModel: '',
  fengModel: '',
  // 还没读到时先摆默认值，不闪一下「不用」。
  knowledgeChatModel: CHAT_REUSE_FENG,
  knowledgeModel: '',
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 壳回来的清单按契约再过一遍，坏数据不进界面。 */
export function listViewFrom(value: unknown): ListView {
  const raw = record(value);
  const { services, problems } = parseModelServices(raw['services'] ?? []);
  const keys: Record<string, KeyView> = {};
  for (const [id, item] of Object.entries(record(raw['keys']))) {
    const key = record(item);
    const state = key['state'];
    keys[id] = {
      state:
        state === 'available' || state === 'undecryptable' || state === 'optional'
          ? state
          : 'unconfigured',
      // 壳给的末四位前面已经带着遮挡点（「••••1234」），界面显示时自己加一层，这里只留末四位。
      maskedTail: text(key['maskedTail']).replace(/^[•·*]+/u, ''),
    };
  }
  return {
    services,
    problems: [
      ...problems,
      ...(Array.isArray(raw['problems'])
        ? raw['problems'].filter((item): item is string => typeof item === 'string')
        : []),
    ],
    keys,
    butlerModel: text(raw['butlerModel']),
    fengModel: text(raw['fengModel']),
    knowledgeChatModel: text(raw['knowledgeChatModel']),
    knowledgeModel: text(raw['knowledgeModel']),
  };
}

/** 「风用的模型」没选时实际走的是风配置文件里写的那个；界面读不到它的名字，就照实这么写。 */
export const FENG_CONFIG_MODEL_LABEL = '风配置文件里的模型';

/**
 * 风现在实际用的那个模型在下拉里叫什么：选了服务里的模型就写「服务名 · 模型」，没选写配置文件里的那个。
 * 设计约束第 4 条：下拉直接显示实际在用的模型，不写「和风一样」这类口头说法。
 */
export function fengModelLabel(
  fengModel: string,
  choices: readonly { readonly value: string; readonly label: string }[],
): string {
  return choices.find((choice) => choice.value === fengModel)?.label ?? FENG_CONFIG_MODEL_LABEL;
}

export function keyStateText(key: KeyView | undefined): string {
  if (key?.state === 'optional') return '不用密钥';
  if (key === undefined || key.state === 'unconfigured') return '还没保存密钥';
  if (key.state === 'undecryptable')
    return '没能读出存着的密钥：多半是换了电脑或系统账户。重新填一次';
  return key.maskedTail === '' ? '密钥已存' : `密钥已存 ····${key.maskedTail}`;
}

const HAN = /[一-鿿]/u;
const PATHS = /'[^']*'|"[^"]*"|[A-Za-z]:\\\S*/gu;

/**
 * 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「没能读到：英文报错」这种只换冒号
 * 后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。
 */
export function plainReason(raw: unknown, empty = '原因不明'): string {
  const text = messageOf(raw)
    .trim()
    .replace(/[。.！!？?；;，,]+$/u, '');
  if (text === '') return empty;
  const cut = text.indexOf('：');
  if (cut > 0 && HAN.test(text.slice(0, cut).replace(PATHS, ''))) {
    // 冒号前的人话留着，只换后面那段；「（原因：…）」收尾的右括号也留着。
    const tail = text.slice(cut + 1);
    const close = /[）)」]*$/u.exec(tail)?.[0] ?? '';
    return text.slice(0, cut + 1) + plainReason(tail.slice(0, tail.length - close.length)) + close;
  }
  const bare = text.replace(PATHS, '').trim();
  if (HAN.test(bare)) return text;
  const plain = messageOf(bare);
  return HAN.test(plain) ? plain : '出了没认出来的错';
}

/** 报错一句话：没做成的事、原因、下一步；原因里已经说了再试、稍后、重启这类下一步，就不再补一遍。 */
export function failureLine(what: string, error: unknown, next: string): string {
  const reason = plainReason(error);
  return /再试|稍后|重启|再点|重新|再打开/u.test(reason)
    ? `${what}：${reason}`
    : `${what}：${reason}。${next}`;
}

/** 桥的类型按 op 分了几个重载；这里统一收成一个入口，返回值都按 unknown 再逐项读。 */
async function command(payload: Record<string, unknown>): Promise<unknown> {
  return await window.fengApp.modelServicesCommand(payload as never);
}

/**
 * 添加服务的类型一排：照 Magpie 接入页的顺序，OpenAI 的写法放最前、默认选它。
 * 只列外壳真能接的类型（契约里的 MODEL_SERVICE_TYPES），后端不认的写法不摆出来。
 */
export const TYPE_ORDER: readonly ModelServiceType[] = (
  ['openai-compatible', 'anthropic'] as const
).filter((type) => MODEL_SERVICE_TYPES.includes(type));

/** 每种类型一句话说明它是什么。 */
export const TYPE_INTRO: Readonly<Record<ModelServiceType, string>> = {
  'openai-compatible':
    'OpenAI 的 Chat Completions 写法，大多数服务商和 Magpie、Ollama、LM Studio 都认这种',
  anthropic: 'Anthropic 的 Messages 写法，Claude 官方接口和认这种写法的中转用它',
};

/** 示例：风按这个类型拿地址去请求哪个接口，照着能核对地址填得对不对。 */
export function requestExample(type: ModelServiceType, baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/u, '') || MODEL_SERVICE_TYPE_INFO[type].baseUrl;
  return type === 'anthropic' ? `POST ${base}/v1/messages` : `POST ${base}/chat/completions`;
}

interface Draft {
  readonly id: string;
  readonly type: ModelServiceType;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  /** 本机或局域网的免密服务：存的时候带 noKey，后端把密钥编号记成 0，不存也不发密钥。 */
  readonly noKey: boolean;
  readonly models: readonly string[];
  readonly enabled: boolean;
}

function draftOf(service: ModelService | null): Draft {
  if (service === null) {
    return {
      id: '',
      type: TYPE_ORDER[0] ?? 'openai-compatible',
      name: MODEL_SERVICE_TYPE_INFO[TYPE_ORDER[0] ?? 'openai-compatible'].label,
      baseUrl: MODEL_SERVICE_TYPE_INFO[TYPE_ORDER[0] ?? 'openai-compatible'].baseUrl,
      apiKey: '',
      noKey: false,
      models: [],
      enabled: true,
    };
  }
  return { ...service, apiKey: '', noKey: service.secretRef === 0 };
}

export function ModelServices() {
  const [view, setView] = useState<ListView>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState('');
  const [editing, setEditing] = useState<Draft | null>(null);
  const [confirmRemove, setConfirmRemove] = useState('');
  const [removing, setRemoving] = useState(false);

  const refresh = useCallback(async (): Promise<ListView> => {
    try {
      const next = listViewFrom(await command({ op: 'list' }));
      setView(next);
      setProblem('');
      return next;
    } catch (error: unknown) {
      setProblem(failureLine('没能读到模型服务清单', error, '关掉设置再打开试试，还不行就重启风'));
      return EMPTY;
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** failText 说没做成的是哪件事（「没能换模型」「没能删除服务」），后面接原因，next 说点哪里再来。 */
  async function run(
    payload: Record<string, unknown>,
    failText: string,
    next: string,
  ): Promise<boolean> {
    try {
      await command(payload);
      await refresh();
      return true;
    } catch (error: unknown) {
      setProblem(failureLine(failText, error, next));
      return false;
    }
  }

  const choices = modelChoicesOf(view.services);
  const fengLabel = fengModelLabel(view.fengModel, choices);
  const fengChosen = choices.some((choice) => choice.value === view.fengModel);
  // 算向量只有 OpenAI 兼容接口有，Anthropic 的模型不进这个下拉。
  const embeddingChoices = view.services
    .filter((service) => service.enabled && service.type === 'openai-compatible')
    .flatMap((service) =>
      service.models.map((model) => ({
        value: modelChoice(service.id, model),
        label: `${service.name} · ${model}`,
      })),
    );

  return (
    <section className="settings-group model-services" data-group="模型服务">
      <h2 className="settings-group-title">模型服务</h2>
      {/* 「接入服务」和「风用哪个」是同一件事的两半：合成一行，下拉旁边就是添加，接进来的服务列在这一行下面。 */}
      <ModelPicker
        settingKey="feng.model"
        label="风用的模型"
        description={
          !loaded
            ? '正在读…'
            : view.services.length === 0
              ? '想用自己的模型，点「添加服务」接一个'
              : '风回话、干活用的模型'
        }
        defaultLabel={FENG_CONFIG_MODEL_LABEL}
        value={view.fengModel}
        choices={choices}
        onChange={(choice) =>
          void run({ op: 'choose', target: 'feng', choice }, '没能换模型', '再选一次试试')
        }
        problems={[...(problem === '' ? [] : [problem]), ...view.problems]}
        action={
          <button
            type="button"
            className="btn"
            data-settings-key="models.services"
            disabled={!loaded}
            onClick={() => setEditing(draftOf(null))}
          >
            添加服务
          </button>
        }
      />
      {view.services.length === 0 ? null : (
        <ul className="model-service-list" aria-label="已接入的模型服务">
          {view.services.map((service) => (
            <li key={service.id} className={service.enabled ? undefined : 'is-off'}>
              <div className="model-service-main">
                <strong>{service.name}</strong>
                <span>
                  {MODEL_SERVICE_TYPE_INFO[service.type].label} ·{' '}
                  {keyStateText(view.keys[service.id])}
                  {' · '}
                  {service.models.length === 0 ? '还没选模型' : `${service.models.length} 个模型`}
                  {service.enabled ? '' : ' · 已停用'}
                </span>
              </div>
              {confirmRemove === service.id ? (
                <div className="model-service-actions" role="group" aria-label="确认删除">
                  <span>{service.secretRef === 0 ? '确定删除' : '密钥一起删掉'}</span>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={removing}
                    onClick={() => {
                      setRemoving(true);
                      void run(
                        { op: 'remove', id: service.id },
                        '没能删除服务',
                        '再点一次「删除」试试',
                      )
                        .then(() => setConfirmRemove(''))
                        .finally(() => setRemoving(false));
                    }}
                  >
                    {removing ? '正在删…' : '删除'}
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmRemove('')}>
                    不删
                  </button>
                </div>
              ) : (
                <div className="model-service-actions">
                  {/* 每个服务一组同名按钮：读屏名带上服务名，连着念时分得清是哪个。 */}
                  <button
                    type="button"
                    className="btn"
                    aria-label={`改${service.name}`}
                    onClick={() => setEditing(draftOf(service))}
                  >
                    改
                  </button>
                  {/* 删除比「改」轻一档，和定时任务一样用文字按钮；点了还要再确认一次。 */}
                  <button
                    type="button"
                    className="link-btn"
                    aria-label={`删除${service.name}`}
                    onClick={() => setConfirmRemove(service.id)}
                  >
                    删除
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {/* 主会话没单选时就用风现在用的那个：下拉直接显示并选中它，不写「和风一样」。 */}
      <ModelPicker
        settingKey="butler.model"
        label="主会话用的模型"
        description="主会话里帮你查日志、跑体检、改设置时用的模型"
        defaultLabel={fengLabel}
        hideDefault={view.butlerModel === '' && fengChosen}
        value={view.butlerModel === '' ? view.fengModel : view.butlerModel}
        choices={choices}
        onChange={(choice) =>
          void run({ op: 'choose', target: 'butler', choice }, '没能换模型', '再选一次试试')
        }
      />
      {/*
        资料库找原文先查字面和标题索引，命中少时请这个模型补词、重排；任何启用的服务的模型都能选。
        跟主会话一样：没单选时用风现在用的那个，风选了服务里的模型就直接显示并选中它，同一个模型只出现一次；
        用户在下拉里点了哪个就存哪个。风没选（走配置文件）时才留「风配置文件里的模型」那一项。
      */}
      <ModelPicker
        settingKey="knowledge.chatModel"
        label="资料库主力模型"
        description="资料库找原文时命中少，就请它补几个说法、重新排出最相关的几段；问题和找到的段落会发给它的服务，按用量收费的服务会产生费用"
        missingText="选的模型已经停用或删掉了，现在只查字面和标题索引"
        defaultLabel="不用，只查字面和标题索引"
        value={
          view.knowledgeChatModel === CHAT_REUSE_FENG && fengChosen
            ? view.fengModel
            : view.knowledgeChatModel
        }
        choices={fengChosen ? choices : [{ value: CHAT_REUSE_FENG, label: fengLabel }, ...choices]}
        onChange={(choice) =>
          void run({ op: 'choose', target: 'knowledgeChat', choice }, '没能换模型', '再选一次试试')
        }
      />
      <ModelPicker
        settingKey="knowledge.embeddingModel"
        label="资料库按意思找用的模型"
        description="可选，不选也能找。选了，资料库的笔记会分段发给这个服务，按意思也能找到；按用量收费的服务会产生费用"
        defaultLabel="不用，只按词找"
        value={view.knowledgeModel}
        choices={embeddingChoices}
        onChange={(choice) =>
          void run({ op: 'choose', target: 'knowledge', choice }, '没能换模型', '再选一次试试')
        }
      />
      {editing === null ? null : (
        <ServiceEditor
          draft={editing}
          keyView={editing.id === '' ? undefined : view.keys[editing.id]}
          knownIds={view.services.map((service) => service.id)}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
    </section>
  );
}

function ModelPicker({
  settingKey,
  label,
  description,
  defaultLabel,
  value,
  choices,
  onChange,
  problems = [],
  action,
  hideDefault = false,
  missingText = '选的模型已经停用或删掉了，现在用默认',
}: {
  readonly settingKey: string;
  readonly label: string;
  readonly description: string;
  /** 选的模型已经停用或删掉时，说明换成这一句，讲清现在实际怎么用。 */
  readonly missingText?: string;
  readonly defaultLabel: string;
  readonly value: string;
  readonly choices: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (choice: string) => void;
  /** 读清单、改设置没做成的原因，红字列在说明下面。 */
  readonly problems?: readonly string[];
  /** 下拉右边再放的一个按钮（「风用的模型」放「添加服务」）。 */
  readonly action?: ReactNode;
  /** 值已经落在一个实际的模型上时，不再列空值那一项，免得同一个模型出现两次。 */
  readonly hideDefault?: boolean;
}) {
  const id = useId();
  const known = value === '' || choices.some((choice) => choice.value === value);
  return (
    <div className="settings-group-row settings-field" data-settings-key={settingKey}>
      <div className="settings-field-text">
        <label className="settings-field-label" htmlFor={id}>
          {label}
        </label>
        <p className="settings-field-description">{known ? description : missingText}</p>
        {problems.map((item, index) => (
          <p key={item} className="settings-field-error" role={index === 0 ? 'alert' : undefined}>
            {item}
          </p>
        ))}
      </div>
      <div
        className={
          'settings-field-control' + (action === undefined ? '' : ' model-picker-with-action')
        }
      >
        <select
          id={id}
          className="settings-control"
          value={known ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        >
          {hideDefault ? null : <option value="">{defaultLabel}</option>}
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        {action}
      </div>
    </div>
  );
}

/** 添加或修改一个服务：先连上、取到模型列表，再勾要用的模型保存。 */
function ServiceEditor({
  draft: initial,
  keyView,
  knownIds,
  onClose,
  onSaved,
}: {
  readonly draft: Draft;
  readonly keyView: KeyView | undefined;
  /** 打开时已有的服务编号：新建存完，多出来的那个就是这次建的。 */
  readonly knownIds: readonly string[];
  readonly onClose: () => void;
  readonly onSaved: () => Promise<ListView>;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  /** 这个窗口里已经交给外壳存好的密钥：框里照旧留着，再点连接或保存不重复存。 */
  const [sentKey, setSentKey] = useState('');
  const [available, setAvailable] = useState<readonly string[]>(initial.models);
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState('');
  const [failed, setFailed] = useState(false);
  const formId = useId();

  const patch = (next: Partial<Draft>): void => setDraft((current) => ({ ...current, ...next }));

  const changeType = (type: ModelServiceType): void => {
    const info = MODEL_SERVICE_TYPE_INFO[type];
    const previous = MODEL_SERVICE_TYPE_INFO[draft.type];
    patch({
      type,
      // 名字和地址还是上一类的默认值，就跟着换；用户改过的不动。
      ...(draft.name === previous.label ? { name: info.label } : {}),
      ...(draft.baseUrl === previous.baseUrl ? { baseUrl: info.baseUrl } : {}),
    });
  };

  /** 存一次服务（新建时拿到编号），有新密钥就存密钥，返回服务编号。免密服务带 noKey，不存密钥。 */
  async function persist(models: readonly string[]): Promise<string> {
    const name = draft.name.trim();
    const saved = listViewFrom(
      await command({
        op: 'save',
        service: {
          ...(draft.id === '' ? {} : { id: draft.id }),
          name,
          type: draft.type,
          baseUrl: draft.baseUrl.trim(),
          models,
          enabled: draft.enabled,
        },
        ...(draft.noKey ? { noKey: true } : {}),
      }),
    );
    let id = draft.id;
    if (id === '') {
      // 存完壳回整份清单，比打开时多出来的那条就是新建的；免密服务密钥编号都是 0，不能按最大编号认。
      const known = new Set(knownIds);
      const fresh = saved.services.filter((service) => !known.has(service.id));
      id = (fresh.find((service) => service.name === name) ?? fresh[0])?.id ?? '';
      if (id === '') throw new Error('服务已存上，但没读回它的状态；关掉这个窗口再打开看看');
      patch({ id });
    }
    const key = draft.apiKey.trim();
    if (!draft.noKey && key !== '' && key !== sentKey) {
      await command({ op: 'setKey', id, apiKey: key });
      setSentKey(key);
    }
    return id;
  }

  async function connect(): Promise<void> {
    setBusy('connect');
    setResult('');
    try {
      const id = await persist(draft.models);
      const test = record(await command({ op: 'test', id }));
      if (test['ok'] === true) {
        const models = Array.isArray(test['models'])
          ? test['models'].filter((item): item is string => typeof item === 'string')
          : [];
        setAvailable([...new Set([...models, ...draft.models])]);
        setFailed(false);
        setResult(`连上了，取到 ${models.length} 个模型，勾上要用的再保存`);
      } else {
        setFailed(true);
        setResult(text(test['reason']) || '没连上，也没收到原因；看看密钥、地址和网络，再试一次');
      }
      await onSaved();
    } catch (error: unknown) {
      setFailed(true);
      setResult(
        failureLine('没能连上', error, '看看密钥、地址和网络，再点一次「连接并取模型列表」'),
      );
    } finally {
      setBusy('');
    }
  }

  async function save(): Promise<void> {
    setBusy('save');
    try {
      await persist(draft.models);
      await onSaved();
      onClose();
    } catch (error: unknown) {
      setFailed(true);
      setResult(failureLine('没能保存', error, '再点一次「保存」试试'));
    } finally {
      setBusy('');
    }
  }

  /**
   * 取消：新建时为了测连通先存过一次，这时撤回那条（连同密钥），列表里不留没点保存的服务。
   * 改已有服务时取消不动它。
   */
  async function cancel(): Promise<void> {
    if (busy !== '') return;
    if (initial.id === '' && draft.id !== '') {
      setBusy('cancel');
      try {
        await command({ op: 'remove', id: draft.id });
        await onSaved();
      } catch {
        // 撤不回也照样关窗：那条服务留在列表里，用户能自己删。
      } finally {
        setBusy('');
      }
    }
    onClose();
  }

  const info = MODEL_SERVICE_TYPE_INFO[draft.type];
  const hasKey = keyView?.state === 'available' || sentKey !== '';
  const savedTail = keyView?.state === 'available' ? keyView.maskedTail : sentKey.slice(-4);
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) void cancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog model-service-dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">
            {initial.id === '' ? '添加模型服务' : `改「${initial.name}」`}
          </Dialog.Title>
          <form
            className="model-service-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset className="field">
              <legend className="field-label">类型</legend>
              <div className="settings-segmented" role="radiogroup" aria-label="类型">
                {TYPE_ORDER.map((type) => (
                  <button
                    key={type}
                    type="button"
                    role="radio"
                    aria-checked={draft.type === type}
                    disabled={initial.id !== ''}
                    className={'settings-segment' + (draft.type === type ? ' is-selected' : '')}
                    onClick={() => changeType(type)}
                  >
                    {MODEL_SERVICE_TYPE_INFO[type].label}
                  </button>
                ))}
              </div>
              <span className="field-hint">{TYPE_INTRO[draft.type]}</span>
            </fieldset>
            {/* 照 Magpie 接入页的顺序：类型、Base URL、API 密钥、模型、示例；地址直接摆出来，不藏在链接后面。 */}
            <label className="field" htmlFor={`${formId}-url`}>
              <span className="field-label">Base URL</span>
              <input
                id={`${formId}-url`}
                className="field-input"
                spellCheck={false}
                value={draft.baseUrl}
                onChange={(event) => patch({ baseUrl: event.target.value })}
              />
            </label>
            <label className="field" htmlFor={`${formId}-key`}>
              <span className="field-label">API 密钥</span>
              <input
                id={`${formId}-key`}
                className="field-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                disabled={draft.noKey}
                placeholder={
                  draft.noKey
                    ? '这个服务不用密钥'
                    : hasKey
                      ? `已存 ····${savedTail}，不改就空着`
                      : '粘贴密钥'
                }
                value={draft.apiKey}
                onChange={(event) => patch({ apiKey: event.target.value })}
              />
              <span className="field-hint">
                {!draft.noKey && hasKey && savedTail !== ''
                  ? `${info.keyHint}；已存 ····${savedTail}`
                  : info.keyHint}
              </span>
            </label>
            {/* 免密跟类型一样，建好就定了：后端改不回带密钥的，要换就删了重新添加。 */}
            <label className="check">
              <input
                type="checkbox"
                checked={draft.noKey}
                disabled={initial.id !== ''}
                onChange={(event) => patch({ noKey: event.target.checked, apiKey: '' })}
              />
              不用密钥：本机或局域网的服务，比如 Ollama、LM Studio、Magpie
            </label>
            <div className="model-service-connect">
              <button
                type="button"
                className="btn"
                disabled={busy !== '' || (!draft.noKey && !hasKey && draft.apiKey.trim() === '')}
                onClick={() => void connect()}
              >
                {busy === 'connect' ? '正在连…' : '连接并取模型列表'}
              </button>
              {result === '' ? null : (
                <span
                  className={'model-service-result' + (failed ? ' is-failed' : '')}
                  role={failed ? 'alert' : 'status'}
                >
                  {result}
                </span>
              )}
            </div>
            {available.length === 0 ? null : (
              <fieldset className="field">
                <legend className="field-label">要用的模型</legend>
                <div className="model-service-models">
                  {available.map((model) => (
                    <label key={model} className="check">
                      <input
                        type="checkbox"
                        checked={draft.models.includes(model)}
                        onChange={(event) =>
                          patch({
                            models: event.target.checked
                              ? [...draft.models, model]
                              : draft.models.filter((item) => item !== model),
                          })
                        }
                      />
                      {model}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="field">
              <span className="field-label">示例</span>
              <code className="model-service-example">
                {requestExample(draft.type, draft.baseUrl)}
              </code>
            </div>
            <label className="field" htmlFor={`${formId}-name`}>
              <span className="field-label">名字</span>
              <input
                id={`${formId}-name`}
                className="field-input"
                value={draft.name}
                onChange={(event) => patch({ name: event.target.value })}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => patch({ enabled: event.target.checked })}
              />
              启用这个服务
            </label>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                disabled={busy !== ''}
                onClick={() => void cancel()}
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy !== ''}>
                {busy === 'save' ? '正在保存…' : '保存'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
