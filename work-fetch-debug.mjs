const body = {
  question: '帮我生成一张表，不需要图，是对金融事业部的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标',
  conversationId: 'conv_js_debug',
  clarify: false
};
const res = await fetch('http://127.0.0.1:3002/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
console.log(await res.text());
