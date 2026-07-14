const res = await fetch('http://127.0.0.1:3002/api/ask', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question:'金融事业部近三个月毛利率趋势走向图', conversationId:'conv_case_trend3', clarify:false }) });
const data = await res.json();
console.log(data.question);
console.log('resolved=', data.resolvedQuestion);
console.log(JSON.stringify(data.rows, null, 2));
