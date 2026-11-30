/**
 * M12 Marvis 假驱动：只在测试和 e2e 注入，不碰 9222 端口，也不启动真 Marvis。
 */
function textOf(payload) {
  return typeof payload === 'string' ? payload : JSON.stringify(payload ?? '');
}

export function createFakeMarvisDriver(options = {}) {
  const conversations = new Map();
  const clicks = [];
  const actions = [];
  let seq = 0;
  const maxPolls = typeof options.maxPolls === 'number' ? options.maxPolls : 10;

  function cardFor(text) {
    if (!text.includes('确认-批准') && !text.includes('确认-拒绝')) {
      return [];
    }
    return [
      {
        cardId: 'ask-1',
        text: '这条改动要现在执行吗？选项：确认、取消',
        question: '这条改动要现在执行吗？',
        options: ['确认', '取消'],
        raw: '这条改动要现在执行吗？\n1. 确认\n2. 取消',
        type: 'confirm',
        fingerprint: 'confirm|0|这条改动要现在执行吗？',
        needSelect: false,
        needPick: false,
      },
    ];
  }

  return {
    readonly: Object.freeze({ fake: true, maxPolls }),
    clicks,
    actions,
    conversations,
    async connect() {
      return { action: 'reuse', launched: false };
    },
    async createConversation(text) {
      seq += 1;
      const sessionId = `conv_fake_${seq}`;
      conversations.set(sessionId, {
        sessionId,
        status: 'completed',
        prompt: text,
        reply: `Marvis 已完成：${text}`,
        cards: cardFor(text),
      });
      return { sessionId };
    },
    async listConversations() {
      return [...conversations.values()].map((item) => ({
        sessionId: item.sessionId,
        status: item.status,
      }));
    },
    async getReply(sessionId) {
      return conversations.get(sessionId)?.reply ?? '';
    },
    async stop(sessionId) {
      const item = conversations.get(sessionId);
      if (item !== undefined) {
        item.status = 'completed';
      }
      return { stopped: item !== undefined };
    },
    async listPendingCards(sessionId) {
      const item = conversations.get(sessionId);
      if (item === undefined) {
        return [];
      }
      return item.cards
        .filter(
          (card) =>
            card.answered !== true &&
            card.historical !== true &&
            card.test !== true &&
            (card.disabled !== true || card.needSelect === true || card.needPick === true),
        )
        .map((card) => ({ ...card }));
    },
    async clickCard(sessionId, cardId, choice) {
      const item = conversations.get(sessionId);
      const card = item?.cards.find(
        (entry) => entry.cardId === cardId || entry.fingerprint === cardId,
      );
      if (card === undefined) {
        throw new Error(`假 Marvis 里找不到确认卡片：${textOf(cardId)}`);
      }
      if (
        card.answered === true ||
        card.historical === true ||
        card.test === true ||
        (card.disabled === true && card.needSelect !== true && card.needPick !== true)
      ) {
        throw new Error('假 Marvis 拒绝点击历史、禁用或测试卡片');
      }
      if (choice === 'confirm' && card.needSelect === true) {
        actions.push({ sessionId, cardId, action: 'select-all' });
        card.needSelect = false;
      }
      if (choice === 'confirm' && card.needPick === true) {
        actions.push({ sessionId, cardId, action: 'pick-option', option: card.options?.[0] });
        card.needPick = false;
      }
      card.answered = true;
      card.choice = choice;
      clicks.push({ sessionId, cardId, choice });
      return { ok: true, choice };
    },
    async dispose() {
      conversations.clear();
    },
  };
}
