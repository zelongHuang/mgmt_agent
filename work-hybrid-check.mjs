const question = '帮我生成金融事业部所有客户近三个月的含税收入趋势变化图，然后表的横轴是2026年1-3个月份，竖轴是不同的客户名称，内容是含税收入，这样展现';
const res = await fetch('http://127.0.0.1:3002/api/ask', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question, conversationId:'conv_hybrid_1', clarify:true }) });
const data = await res.json();
console.log(JSON.stringify(data, null, 2));
