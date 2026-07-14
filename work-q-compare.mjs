const question = '查看金融事业部2026Q1的含税收入、律师成本、毛利率、运营成本、管理销售费用和净利率与2025Q1的对比';
const res = await fetch('http://127.0.0.1:3002/api/ask', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question, conversationId:'conv_q_compare', clarify:false }) });
const data = await res.json();
console.log(JSON.stringify({ success:data.success, type:data.type, source:data.source, columns:(data.columns||[]).map(c=>c.label||c.key), firstRows:data.rows?.slice(0,3), summary:data.analysis?.summary, error:data.error }, null, 2));
