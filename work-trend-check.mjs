const res = await fetch('http://127.0.0.1:3002/api/ask', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question:'金融事业部近三个月毛利率趋势走向图', conversationId:'conv_case_trend2', clarify:false }) });
const data = await res.json();
console.log(JSON.stringify({ type:data.type, source:data.source, chart:data.chart, row_count:data.row_count, columns:(data.columns||[]).map(c=>c.label||c.key), firstRow:data.rows?.[0], summary:data.analysis?.summary }, null, 2));
