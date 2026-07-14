import { detectDeterministicIntent, parsePeriod } from './lib/matrix-engine.js';
const q1 = '帮我生成一张表，不需要图，是对金融事业部的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标';
const q2 = '帮我生成一张表，不需要图，是对法羽这个部门的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标';
console.log(JSON.stringify({ q1: detectDeterministicIntent(q1), p1: parsePeriod(q1), q2: detectDeterministicIntent(q2), p2: parsePeriod(q2) }, null, 2));
