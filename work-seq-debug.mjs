const conversationId = 'conv_seq_debug';
const questions = [
  '帮我生成一张表，不需要图，是对金融事业部的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标',
  '帮我生成一张表，不需要图，是对法羽这个部门的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标',
  '帮我生成一张表，不需要图，按列排投资企业（金融事业部、阿里事业部、内容平台事业部、本地生活事业部、京东事业部、知识产权业务部、大湾战区、解决方案部、法羽、宝单侠、品维、亿中达、星法云、烨律通、律创数科、百信诚、跃迁、烁法、贵州律通、公法），按行排指标（销售额、前五大客户收入占比、毛利率、净利率、资产周转率、占用资金），这些值是2026年1-3月份的总额数',
  '帮我生成一张表，不需要图，是对内容平台事业部的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标'
];
for (const question of questions) {
  const res = await fetch('http://127.0.0.1:3002/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, conversationId, clarify: false })
  });
  const data = await res.json();
  console.log('---');
  console.log(question);
  console.log(JSON.stringify({ success:data.success, type:data.type, source:data.source, row_count:data.row_count, question:data.question, summary:data.analysis?.summary, firstRow:data.rows?.[0], columns:(data.columns||[]).map(c=>c.label||c.key).slice(0,8) }, null, 2));
}
