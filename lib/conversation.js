/**
 * Multi-turn conversation context management.
 *
 * Only inherit context for genuine follow-up questions. A fully specified
 * new query should not silently borrow department, metric, or time range from
 * the previous turns.
 */

import { getDepartmentCatalog, getMetricCatalog } from './financial-knowledge-base.js';

const TIME_PATTERNS = [
  /Q[1-4]/gi,
  /[一二三四]季度/g,
  /(20\d{2})年/g,
  /去年|上年|同期/g,
  /近\s*(\d+)\s*个季度/g,
  /近\s*(\d+)\s*个月/g,
  /(\d{1,2})月(?:份)?/g,
  /全年|年度|合计/g,
  /YTD|累计/gi,
];

const METRIC_KEYWORDS = getMetricCatalog().flatMap((metric) => [metric.metric_name, ...metric.aliases]);
const DEPARTMENT_KEYWORDS = getDepartmentCatalog().flatMap((dept) => [dept.key, ...dept.aliases]);

const FOLLOW_UP_PRONOUNS = ['\u5b83', '\u8fd9\u4e2a', '\u8fd9\u9879', '\u8fd9\u5f20', '\u8fd9\u4efd', '\u8fd9\u4e2a\u7ed3\u679c', '\u4e0a\u9762', '\u4e0a\u4e00\u5f20', '\u521a\u624d', '\u4e4b\u524d', '\u7ee7\u7eed'];

function detectEntities(question) {
  const text = String(question || '');
  const entities = {
    timeRange: null,
    department: null,
    metric: null,
    hasPronoun: false,
  };

  for (const pattern of TIME_PATTERNS) {
    const match = text.match(pattern);
    if (match) {
      entities.timeRange = match[0];
      break;
    }
  }

  for (const kw of METRIC_KEYWORDS) {
    if (text.includes(kw)) {
      entities.metric = kw;
      break;
    }
  }

  for (const kw of DEPARTMENT_KEYWORDS) {
    if (text.includes(kw)) {
      entities.department = kw;
      break;
    }
  }

  entities.hasPronoun = FOLLOW_UP_PRONOUNS.some((p) => text.includes(p));
  return entities;
}

function shouldInheritContext(question, entities) {
  const text = String(question || '').trim();
  if (!text) return false;
  if (entities?.hasPronoun) return true;
  if (text.length <= 24) return true;
  if (/^(改成|换成|改为|换为|继续|那|那么|这个|这个结果|上一张|上面|刚才)/.test(text)) return true;
  if (/(保持|沿用|继续用).*(上面|刚才|上一轮|之前)/.test(text)) return true;
  return false;
}

function resolveWithContext(question, context) {
  const rawQuestion = String(question || '');
  const entities = detectEntities(rawQuestion);

  if (!shouldInheritContext(rawQuestion, entities)) {
    return {
      resolved: false,
      question: rawQuestion,
      entities,
    };
  }

  let resolved = rawQuestion;
  let changed = false;

  const inheritedMetric = context?.lastMetric || (Array.isArray(context?.lastMetrics) && context.lastMetrics.length ? context.lastMetrics.join('、') : null);
  if (inheritedMetric && !entities.metric) {
    if (!resolved.includes(inheritedMetric)) {
      resolved = `${inheritedMetric} ${resolved}`;
      changed = true;
    }
    entities.metric = context.lastMetric || context.lastMetrics?.[0] || null;
  }

  if (context?.lastTimeRange && !entities.timeRange) {
    if (!resolved.includes(context.lastTimeRange)) {
      resolved = `${context.lastTimeRange} ${resolved}`;
      changed = true;
    }
    entities.timeRange = context.lastTimeRange;
  }

  if (context?.lastDepartment && !entities.department) {
    entities.department = context.lastDepartment;
  }

  return {
    resolved: changed,
    question: resolved,
    entities,
  };
}

export function createConversationManager(db) {
  const isMysql = (db.type || 'sqlite') === 'mysql';
  const nowExpr = isMysql ? 'NOW()' : "datetime('now')";

  async function createConversation(userId = 'demo', title = '新对话') {
    const id = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await db.prepare('INSERT INTO conversations (id, title, user_id) VALUES (?, ?, ?)').run(id, title, userId);
    return id;
  }

  async function getConversation(id) {
    const conv = await db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
    if (!conv) return null;
    const messages = await db.prepare(
      'SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY id ASC'
    ).all(id);
    return {
      ...conv,
      messages: (messages || []).map((m) => ({
        ...m,
        entities: m.entities ? JSON.parse(m.entities) : null,
      })),
    };
  }

  async function listConversations(userId = 'demo') {
    const rows = await db.prepare(
      `SELECT c.*, COUNT(m.id) AS message_count
       FROM conversations c
       LEFT JOIN conversation_messages m ON m.conversation_id = c.id
       WHERE c.user_id = ?
       GROUP BY c.id
       ORDER BY c.pinned DESC, c.updated_at DESC`
    ).all(userId);
    return rows || [];
  }

  async function addMessage(conversationId, msg) {
    await db.prepare(
      'INSERT INTO conversation_messages (conversation_id, role, content, `sql`, result_summary, entities) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      conversationId,
      msg.role,
      msg.content || '',
      msg.sql || null,
      msg.resultSummary || null,
      msg.entities ? JSON.stringify(msg.entities) : null
    );

    await db.prepare(`UPDATE conversations SET updated_at = ${nowExpr} WHERE id = ?`).run(conversationId);

    const conv = await db.prepare('SELECT title FROM conversations WHERE id = ?').get(conversationId);
    if (conv && (conv.title === '新对话' || !conv.title) && msg.role === 'user') {
      const title = msg.content.slice(0, 30) + (msg.content.length > 30 ? '...' : '');
      await db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, conversationId);
    }
  }

  async function ensureConversation(id, userId = 'demo') {
    if (!id) return;
    const existing = await db.prepare('SELECT id FROM conversations WHERE id = ?').get(id);
    if (!existing) {
      await db.prepare('INSERT INTO conversations (id, title, user_id) VALUES (?, ?, ?)').run(id, '新对话', userId);
    }
  }

  async function getContext(conversationId) {
    const messages = await db.prepare(
      'SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 10'
    ).all(conversationId);

    const context = {
      lastTimeRange: null,
      lastDepartment: null,
      lastMetric: null,
      lastMetrics: [],
      lastQueryPlan: null,
      lastChartType: null,
    };

    for (const message of (messages || [])) {
      if (!message.entities) continue;
      let entities = message.entities;
      if (typeof entities === 'string') entities = JSON.parse(entities);

      if (!context.lastTimeRange && entities.timeRange) context.lastTimeRange = entities.timeRange;
      if (!context.lastDepartment && entities.department) context.lastDepartment = entities.department;
      if (!context.lastMetric && entities.metric) context.lastMetric = entities.metric;
      if (!context.lastMetrics.length && Array.isArray(entities.metrics)) context.lastMetrics = entities.metrics;
      if (!context.lastQueryPlan && entities.queryPlanSummary) context.lastQueryPlan = entities.queryPlanSummary;
      if (!context.lastChartType && entities.chartType) context.lastChartType = entities.chartType;

      if (context.lastTimeRange && context.lastDepartment && (context.lastMetric || context.lastMetrics.length)) break;
    }

    return context;
  }

  async function resolveContext(question, conversationId) {
    const context = await getContext(conversationId);
    return resolveWithContext(question, context);
  }

  async function searchConversations(userId, keyword) {
    const pattern = `%${keyword}%`;
    return db.prepare(
      `SELECT DISTINCT c.*
       FROM conversations c
       LEFT JOIN conversation_messages m ON m.conversation_id = c.id
       WHERE c.user_id = ? AND (c.title LIKE ? OR m.content LIKE ?)
       ORDER BY c.pinned DESC, c.updated_at DESC`
    ).all(userId, pattern, pattern);
  }

  async function deleteConversation(id) {
    await db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?').run(id);
    await db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  }

  async function renameConversation(id, newTitle) {
    await db.prepare(`UPDATE conversations SET title = ?, updated_at = ${nowExpr} WHERE id = ?`).run(newTitle, id);
  }

  async function pinConversation(id, pinned = true) {
    await db.prepare('UPDATE conversations SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
  }

  async function shareConversation(id, expiryDays = 7) {
    const token = `share_${crypto.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
    const expires = new Date(Date.now() + expiryDays * 86400000).toISOString();
    await db.prepare('UPDATE conversations SET share_token = ?, share_expires = ? WHERE id = ?').run(token, expires, id);
    return token;
  }

  async function getSharedConversation(token) {
    const conv = await db.prepare(
      `SELECT * FROM conversations WHERE share_token = ? AND share_expires > ${nowExpr}`
    ).get(token);
    if (!conv) return null;
    return getConversation(conv.id);
  }

  return {
    createConversation,
    getConversation,
    listConversations,
    addMessage,
    ensureConversation,
    getContext,
    resolveContext,
    resolveWithContext,
    searchConversations,
    deleteConversation,
    renameConversation,
    pinConversation,
    shareConversation,
    getSharedConversation,
  };
}
