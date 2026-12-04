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
    if (text.includes('选方案')) {
      // 多方案的卡：认得出三个选项，谁都不替你选。
      const options = ['方式甲', '方式乙', '方式丙'];
      return [
        {
          cardId: 'ask-pick',
          text: '用哪种方式改？选项：方式甲、方式乙、方式丙',
          question: '用哪种方式改？',
          options,
          optionCount: options.length,
          raw: '用哪种方式改？\n1. 方式甲\n2. 方式乙\n3. 方式丙',
          type: 'text',
          fingerprint: 'text|0|用哪种方式改？',
          needSelect: false,
          needPick: true,
        },
      ];
    }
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
        optionCount: 0,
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
      if (card.needPick === true && (card.options?.length ?? 0) > 1) {
        // 卡上多个方案：真驱动也不点，这里照真驱动抛一样的标记。
        throw Object.assign(
          new Error(`假 Marvis：卡上有 ${card.options.length} 个方案，等本人选`),
          { code: 'needs_human_options', options: [...card.options] },
        );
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
