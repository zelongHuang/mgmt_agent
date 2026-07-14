const cases = [
  { name:'trend_pct', question:'内容平台事业部近三个月毛利率趋势走向图，月份应该是在图的横坐标轴上显示', conversationId:'conv_fix_1' },
  { name:'matrix_order', question:'你帮我生成一张表，不需要图，按列排投资企业（金融事业部、阿里事业部、内容平台事业部、本地生活事业部、京东事业部、知识产权业务部、大湾战区、解决方案部、法羽、宝单侠、品维、亿中达、星法云、烨律通、律创数科、百信诚、跃迁、烁法、贵州律通、公法），按行排指标（销售额、前五大客户收入占比、毛利率、净利润率、资产周转率、占用资金），这些值是2026年1-3月份的总额数', conversationId:'conv_fix_2' },
  { name:'all_customers', question:'帮我生成法羽所有客户近三个月的含税收入趋势变化图', conversationId:'conv_fix_3' }
];
for (const item of cases) {
  const res = await fetch('http://127.0.0.1:3002/api/ask', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question:item.question, conversationId:item.conversationId, clarify:false }) });
  const data = await res.json();
  console.log('---'+item.name+'---');
  console.log(JSON.stringify({ success:data.success, type:data.type, source:data.source, chart:data.chart, row_count:data.row_count, columns:(data.columns||[]).map(c=>c.label||c.key), firstRow:data.rows?.[0], firstSixRowNames:data.rows?.slice(0,6).map(r=>r['指标']), summary:data.analysis?.summary, error:data.error }, null, 2));
}
