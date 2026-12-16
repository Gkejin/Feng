/**
 * 成员读、改画布的纯函数：把画布.json 的内容讲给成员看，按成员给的一串动作改出新的一份。
 * 不碰文件；读写和排队由 server/index.mjs 做，画布工具（mcp/）经基座把动作送过来。
 */

/** 一次最多改这么多步；再多拆成几次，免得一次改坏一大片。 */
export const MAX_ACTIONS = 50;
/** 一块文字最多这么多字。 */
export const MAX_TEXT = 20_000;
const TEXT_SIZE = { width: 240, height: 140 };
const GAP = 40;

const BLOCK_NAMES = Object.freeze({
  text: '文字块',
  image: '图片块',
  vector: '矢量块',
  video: '视频块',
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function unit(value) {
  const number = finite(value);
  return number !== undefined && number >= 0 && number <= 1 ? number : undefined;
}

/** 块的中文叫法：界面和成员看到的是同一个词。 */
export function blockName(type) {
  return BLOCK_NAMES[type] ?? '块';
}

/** 讲给成员的一块：只给它用得上的，素材只给画布里的相对路径。 */
export function describeNode(node) {
  const data = isRecord(node.data) ? node.data : {};
  const view = {
    id: node.id,
    种类: blockName(node.type),
    位置: { x: node.position.x, y: node.position.y },
    ...(finite(data.width) === undefined ? {} : { 宽: data.width }),
    ...(finite(data.height) === undefined ? {} : { 高: data.height }),
  };
  if (node.type === 'text') view.文字 = typeof data.text === 'string' ? data.text : '';
  if (typeof data.src === 'string') view.素材 = data.src;
  if (isRecord(data.crop)) view.裁剪 = data.crop;
  if (Array.isArray(data.labels) && data.labels.length > 0) {
    view.图上的字 = data.labels
      .filter(isRecord)
      .map((label) => ({ id: label.id, 文字: label.text, x: label.x, y: label.y }));
  }
  if (typeof data.title === 'string' && data.title !== '') view.标题 = data.title;
  if (isRecord(data.variant)) view.方案 = data.variant;
  if (data.starred === true) view.标星 = true;
  return view;
}

export function describeCanvas(name, canvas) {
  return {
    画布: name,
    块: canvas.nodes.map(describeNode),
    连线: canvas.edges.map((edge) => ({ id: edge.id, 从: edge.source, 到: edge.target })),
  };
}

let counter = 0;
function newId(prefix, taken) {
  for (;;) {
    counter += 1;
    const id = `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`;
    if (!taken.has(id)) return id;
  }
}

/** 没给位置的新块放在现有内容最右边再空一格，和最上面的块对齐；连着加几块就往右排开，不压着已有的块。 */
function freeSpot(nodes) {
  if (nodes.length === 0) return { x: 0, y: 0 };
  let right = -Infinity;
  let top = Infinity;
  for (const node of nodes) {
    const width = finite(node.data?.width) ?? TEXT_SIZE.width;
    right = Math.max(right, node.position.x + width);
    top = Math.min(top, node.position.y);
  }
  return { x: Math.round(right + GAP), y: Math.round(top) };
}

/**
 * 按动作改一份画布。每步单独判：认不得、找不到块、参数不对的那步跳过并写清原因，别的照做。
 * 返回新画布和逐步结果；一步都没成时 changed 为 false，调用方就不存盘。
 */
export function applyActions(canvas, actions) {
  const nodes = canvas.nodes.map((node) => ({
    ...node,
    position: { ...node.position },
    data: { ...node.data },
  }));
  let edges = canvas.edges.map((edge) => ({ ...edge }));
  const results = [];
  let changed = false;
  const list = Array.isArray(actions) ? actions.slice(0, MAX_ACTIONS) : [];
  if (Array.isArray(actions) && actions.length > MAX_ACTIONS) {
    results.push({ 第几步: MAX_ACTIONS + 1, 结果: `一次最多 ${MAX_ACTIONS} 步，后面的没做` });
  }
  const byId = (id) => nodes.find((node) => node.id === id);
  list.forEach((action, index) => {
    const step = index + 1;
    const done = (text, extra = {}) => {
      changed = true;
      results.push({ 第几步: step, 结果: text, ...extra });
    };
    const skip = (text) => results.push({ 第几步: step, 结果: `没做：${text}` });
    if (!isRecord(action) || typeof action.op !== 'string') {
      skip('每一步要写 op');
      return;
    }
    const target = typeof action.id === 'string' ? byId(action.id) : undefined;
    switch (action.op) {
      case 'add_text': {
        const text = typeof action.text === 'string' ? action.text.slice(0, MAX_TEXT) : '';
        const x = finite(action.x);
        const y = finite(action.y);
        const near = typeof action.near === 'string' ? byId(action.near) : undefined;
        const spot =
          x !== undefined && y !== undefined
            ? { x, y }
            : near !== undefined
              ? {
                  x: near.position.x + (finite(near.data.width) ?? TEXT_SIZE.width) + GAP,
                  y: near.position.y,
                }
              : freeSpot(nodes);
        const id = newId('text', new Set(nodes.map((node) => node.id)));
        nodes.push({
          id,
          type: 'text',
          position: { x: Math.round(spot.x), y: Math.round(spot.y) },
          data: {
            text,
            width: Math.round(finite(action.width) ?? TEXT_SIZE.width),
            height: Math.round(finite(action.height) ?? TEXT_SIZE.height),
          },
        });
        if (near !== undefined) {
          edges.push({
            id: newId('e', new Set(edges.map((edge) => edge.id))),
            source: near.id,
            target: id,
          });
        }
        done(`加了文字块 ${id}`, { id });
        return;
      }
      case 'set_text': {
        if (target === undefined) return skip(`找不到块 ${String(action.id)}`);
        if (target.type !== 'text') return skip(`${target.id} 不是文字块`);
        if (typeof action.text !== 'string') return skip('text 要写成文字');
        target.data.text = action.text.slice(0, MAX_TEXT);
        return done(`改了 ${target.id} 的文字`);
      }
      case 'move': {
        if (target === undefined) return skip(`找不到块 ${String(action.id)}`);
        const x = finite(action.x);
        const y = finite(action.y);
        if (x === undefined || y === undefined) return skip('x、y 要写数字');
        target.position = { x: Math.round(x), y: Math.round(y) };
        return done(`挪了 ${target.id}`);
      }
      case 'resize': {
        if (target === undefined) return skip(`找不到块 ${String(action.id)}`);
        const width = finite(action.width);
        const height = finite(action.height);
        if (width === undefined || height === undefined || width < 24 || height < 24) {
          return skip('width、height 要写不小于 24 的数字');
        }
        target.data.width = Math.round(width);
        target.data.height = Math.round(height);
        return done(`改了 ${target.id} 的大小`);
      }
      case 'delete': {
        if (target === undefined) return skip(`找不到块 ${String(action.id)}`);
        nodes.splice(nodes.indexOf(target), 1);
        edges = edges.filter((edge) => edge.source !== target.id && edge.target !== target.id);
        return done(`删了 ${target.id}`);
      }
      case 'connect': {
        const from = typeof action.from === 'string' ? byId(action.from) : undefined;
        const to = typeof action.to === 'string' ? byId(action.to) : undefined;
        if (from === undefined || to === undefined) return skip('from、to 要写画布里有的块');
        if (edges.some((edge) => edge.source === from.id && edge.target === to.id)) {
          return skip('这两块已经连着了');
        }
        const id = newId('e', new Set(edges.map((edge) => edge.id)));
        edges.push({ id, source: from.id, target: to.id });
        return done(`连上了 ${from.id} 到 ${to.id}`, { id });
      }
      case 'disconnect': {
        const before = edges.length;
        edges = edges.filter((edge) =>
          typeof action.edge === 'string'
            ? edge.id !== action.edge
            : !(edge.source === action.from && edge.target === action.to),
        );
        if (edges.length === before) return skip('没找到这条线');
        return done('断开了那条线');
      }
      case 'add_label': {
        if (target === undefined) return skip(`找不到块 ${String(action.id)}`);
        if (target.type !== 'image') return skip(`${target.id} 不是图片块，只有图片能加字`);
        if (typeof action.text !== 'string' || action.text.trim() === '') {
          return skip('text 要写要加的字');
        }
        const labels = Array.isArray(target.data.labels) ? [...target.data.labels] : [];
        const id = newId('label', new Set(labels.map((label) => label?.id)));
        labels.push({
          id,
          text: action.text.slice(0, 500),
          x: unit(action.x) ?? 0.5,
          y: unit(action.y) ?? 0.5,
          size: Math.min(0.5, Math.max(0.02, finite(action.size) ?? 0.08)),
          ...(typeof action.color === 'string' && /^#[0-9a-f]{6}$/iu.test(action.color)
            ? { color: action.color }
            : {}),
        });
        target.data.labels = labels;
        return done(`在 ${target.id} 上加了字`, { id });
      }
      case 'set_crop': {
        if (target === undefined) return skip(`找不到块 ${String(action.id)}`);
        if (target.type !== 'image') return skip(`${target.id} 不是图片块`);
        const crop = {
          x: unit(action.x),
          y: unit(action.y),
          width: unit(action.width),
          height: unit(action.height),
        };
        if (
          Object.values(crop).some((value) => value === undefined) ||
          crop.width <= 0 ||
          crop.height <= 0 ||
          crop.x + crop.width > 1.0001 ||
          crop.y + crop.height > 1.0001
        ) {
          return skip('裁剪框四个数都在 0 到 1 之间，且不出原图');
        }
        target.data.crop = crop;
        return done(`裁了 ${target.id}`);
      }
      default:
        return skip(`认不得 ${action.op}`);
    }
  });
  return { canvas: { ...canvas, nodes, edges }, results, changed };
}
