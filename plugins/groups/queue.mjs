/**
 * 排队等发（规格 01 S19）：有成员在回话时你回车发的话先排在这里，这个会话里的成员都回完了按顺序一句句发。
 * 成员这一轮停下了（你点了停止，或者风重启过）就不自动发，排着的话留着等你发、改、删；
 * 重启后还在，由落盘那边读回来放回原会话。
 * 纯逻辑：不发事件，服务端拿结果去发话、推状态。
 */

let counter = 0;

function queues(state) {
  if (!(state.queues instanceof Map)) {
    state.queues = new Map();
  }
  return state.queues;
}

function save(state, sessionId, list) {
  if (list.length === 0) {
    queues(state).delete(sessionId);
  } else {
    queues(state).set(sessionId, list);
  }
}

/** 全部会话排着的话：落盘按会话一份份存。 */
export function queueEntries(state) {
  return [...queues(state).entries()];
}

/**
 * 重启后放回上次没发的：只收带正文的；编号接着往后排，新排的话不会和读回来的撞号。
 */
export function restoreQueue(state, sessionId, items) {
  const list = (Array.isArray(items) ? items : []).filter(
    (item) =>
      typeof item?.id === 'string' &&
      item.id !== '' &&
      typeof item.record?.text === 'string' &&
      item.record.text.trim() !== '',
  );
  for (const item of list) {
    const seq = Number(/^q-(\d+)$/.exec(item.id)?.[1] ?? 0);
    counter = Math.max(counter, seq);
  }
  save(
    state,
    sessionId,
    list.map((item) => ({ id: item.id, record: { ...item.record, sessionId } })),
  );
}

/** 这个群会话里排着的话，先发的在前。 */
export function queueOf(state, sessionId) {
  return queues(state).get(sessionId) ?? [];
}

/** 推给界面的那份：编号和正文。 */
export function queueView(state, sessionId) {
  return queueOf(state, sessionId).map((item) => ({ id: item.id, text: item.record.text }));
}

/** 排一句：记下发话要的全部参数，轮到它时照原样发。 */
export function enqueue(state, record) {
  counter += 1;
  const item = { id: `q-${counter}`, record: { ...record } };
  save(state, record.sessionId, [...queueOf(state, record.sessionId), item]);
  return item;
}

/** 拿出一句：不给编号就拿最前面那句；没有返回 null。 */
export function takeQueued(state, sessionId, id) {
  const list = queueOf(state, sessionId);
  const item = id === undefined ? list[0] : list.find((entry) => entry.id === id);
  if (item === undefined) {
    return null;
  }
  save(
    state,
    sessionId,
    list.filter((entry) => entry !== item),
  );
  return item;
}

/** 发不出去的那句放回最前面，留着让你改或删。 */
export function putBack(state, sessionId, item) {
  save(state, sessionId, [item, ...queueOf(state, sessionId)]);
}

/** 改一句；删空了等于不改。 */
export function editQueued(state, sessionId, id, text) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  const list = queueOf(state, sessionId);
  if (trimmed === '' || !list.some((item) => item.id === id)) {
    return false;
  }
  save(
    state,
    sessionId,
    list.map((item) =>
      item.id === id ? { ...item, record: { ...item.record, text: trimmed } } : item,
    ),
  );
  return true;
}

/** 把一句挪到第 to 位（从 0 数）；出界或原地不动返回 false。 */
export function moveQueued(state, sessionId, id, to) {
  const list = [...queueOf(state, sessionId)];
  const from = list.findIndex((item) => item.id === id);
  if (from < 0 || !Number.isInteger(to) || to < 0 || to >= list.length || to === from) {
    return false;
  }
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  save(state, sessionId, list);
  return true;
}
