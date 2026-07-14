const baseUrl = process.env.ASK_BASE_URL || 'http://127.0.0.1:3002/api/ask';

async function ask(body) {
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.success === false) {
    throw new Error(`HTTP ${res.status}: ${data.error || 'unknown error'}`);
  }
  return data;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sameSales(a, b) {
  return a?.rows?.[0]?.['2025-01'] === b?.rows?.[0]?.['2025-01'];
}

async function main() {
  const financeQuestion = '帮我生成一张表，不需要图，是对金融事业部的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标';
  const fayuQuestion = '帮我生成一张表，不需要图，是对法羽的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标';
  const contentQuestion = '帮我生成一张表，不需要图，是对内容平台事业部的分析，现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，列表头是月份，最后一列加上一列总计，行表头是指标';
  const transposeQuestion = '把上一张表行列调换一下';
  const newQueryWithHeaders = '帮我生成一张表，列表头是月份，行表头是指标，查询跃迁2025年1月到2026年3月收入成本毛利，不要图';

  const finance = await ask({ question: financeQuestion, clarify: false });
  assert(finance.source === 'deterministic-engine', 'finance should use deterministic-engine');
  assert(finance.type === 'month-metric-table', 'finance should return month-metric-table');
  assert(finance.row_count === 6, 'finance should return 6 metric rows');
  assert(finance.chart?.type === 'table', 'finance should not create a chart type');
  assert(finance.display?.needChart === false, 'finance should be table-only');

  const fayu = await ask({ question: fayuQuestion, clarify: false });
  assert(fayu.source === 'deterministic-engine', 'fayu should re-query deterministic-engine');
  assert(fayu.row_count === 6, 'fayu should return 6 metric rows');
  assert(!sameSales(finance, fayu), 'fayu data should differ from finance data');

  const content = await ask({ question: contentQuestion, clarify: false });
  assert(content.source === 'deterministic-engine', 'content platform should use deterministic-engine');
  assert(content.row_count === 6, 'content platform should return 6 metric rows');
  assert(!sameSales(fayu, content), 'content platform data should differ from fayu data');

  const transposed = await ask({
    question: transposeQuestion,
    clarify: false,
    previousTable: { cols: content.columns, rows: content.rows, fromTable: content.table_source },
  });
  assert(transposed.source === 'local-transform', 'explicit transpose should use local-transform');

  const yueqian = await ask({
    question: newQueryWithHeaders,
    clarify: false,
    previousTable: { cols: transposed.columns, rows: transposed.rows, fromTable: transposed.table_source },
  });
  assert(yueqian.source === 'deterministic-engine', 'new query with header hints must not transpose previous table');
  assert(yueqian.type === 'month-metric-table', 'new query with header hints should still return month-metric-table');
  assert(yueqian.chart?.type === 'table', 'new query with header hints should stay table-only');
  assert(yueqian.display?.needChart === false, 'new query with header hints should disable charts');

  const override = await ask({
    question: '帮我生成一张表，是对金融事业部这个部门的分析（需要的是跃迁的数据），现在我需要从2025年1月-2026年3月份每个月的收入、成本、毛利润，列表头是月份，行表头是指标，不要图',
    clarify: false,
  });
  assert(override.source === 'deterministic-engine', 'override query should use deterministic-engine');
  assert(override.rows?.[0]?.['2025-01'] === yueqian.rows?.[0]?.['2025-01'], 'override query should resolve to 跃迁 data');

  console.log(JSON.stringify({
    ok: true,
    checked: [
      'finance deterministic table-only',
      'department switch to 法羽',
      'department switch to 内容平台事业部',
      'explicit transpose',
      'new query with 行表头/列表头 does not transpose',
      '需要的是XXX的数据 overrides earlier department',
    ],
  }, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exit(1);
});
