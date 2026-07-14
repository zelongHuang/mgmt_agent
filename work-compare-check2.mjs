const question = '查看金融事业部2026年1-3月份的含税收入、律师成本、毛利率、运营成本、管理销售费用和净利率与去年2025年1-3月份的对比，差值也给我一列对比';
const res = await fetch('http://127.0.0.1:3002/api/ask', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question, conversationId:'conv_hybrid_2', clarify:false }) });
const data = await res.json();
console.log(JSON.stringify({ type:data.type, source:data.source, columns:(data.columns||[]).map(c=>c.label||c.key), rows:data.rows?.slice(0,3), summary:data.analysis?.summary }, null, 2));
