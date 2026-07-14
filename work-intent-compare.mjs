import { detectDeterministicIntent } from './lib/matrix-engine.js';
process.env.DB_TYPE='mysql';
const qs = [
  '帮我生成法羽所有客户的近三个月的总含税收入的趋势变化图，不是分成3个月份，而是合起来三个月的总和',
  '查看金融事业部2026年3月份的含税收入、律师成本、毛利率、运营成本、管理销售费用和净利率与去年2025年3月份的对比',
  '查看知识产权事业部2026年1-3月份的含税收入、律师成本、毛利率、运营成本、管理销售费用和净利率与去年2025年1-3月份的对比'
];
for (const q of qs) console.log(JSON.stringify({ q, intent: detectDeterministicIntent(q) }, null, 2));
