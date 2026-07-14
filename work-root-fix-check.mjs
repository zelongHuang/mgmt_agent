const cases = [
  '帮我生成法羽所有客户的近三个月的总含税收入的趋势变化图，不是分成3个月份，而是合起来三个月的总和',
  '查看金融事业部2026年3月份的含税收入、律师成本、毛利率、运营成本、管理销售费用和净利率与去年2025年3月份的对比',
  '查看知识产权事业部2026年1-3月份的含税收入、律师成本、毛利率、运营成本、管理销售费用和净利率与去年2025年1-3月份的对比'
];
for (const question of cases) {
  const res = await fetch('http://127.0.0.1:3002/api/ask', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question, conversationId:'conv_root_fix', clarify:false }) });
  const data = await res.json();
  console.log('---');
  console.log(question);
  console.log(JSON.stringify({ success:data.success, type:data.type, source:data.source, chart:data.chart, display:data.display, row_count:data.row_count, columns:(data.columns||[]).map(c=>c.label||c.key), firstRows:data.rows?.slice(0,3), summary:data.analysis?.summary, error:data.error }, null, 2));
}
