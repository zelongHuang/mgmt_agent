'use strict';
// 从 schema_dump.json 生成 schema_catalog.json（"字段→表→链接" 的持久化记忆）
// 用法: ./node.exe build_catalog.cjs
const fs = require('fs');

const dump = JSON.parse(fs.readFileSync('schema_dump.json', 'utf8'));
const realTables = dump.tables;

// ---- 表级策展（代号 / 中文标签 / 角色）----
// role: fact=业务事实表, dim=维度表, agg=聚合汇总表, stmt=财务报表, sys=系统表(不进LLM目录)
const TABLE_META = {
  mgmt_dwd_management_report_monthly:     { code: 't_fact',    zh: '管理报表明细',          role: 'fact', note: '核心表：部门×客户×科目×月份×金额，每条=某部门某月某科目数值' },
  mgmt_bi_management_monthly_summary:     { code: 't_bi_sum',  zh: '管理报表BI汇总',        role: 'agg',  note: '与t_fact同源的汇总表（含客户/部门/科目/金额）' },
  mgmt_bi_department_kpi_monthly:        { code: 't_kpi',     zh: '部门月度KPI',           role: 'agg',  note: '部门级：收入/成本/费用/回款/毛利/净利/毛利率/净利率' },
  mgmt_dwd_accounts_receivable_detail:    { code: 't_ar',      zh: '应收账款明细',          role: 'fact', note: '客户/案件/部门/月份的应收金额（DWD层，65万行）' },
  mgmt_dwd_financial_statement:           { code: 't_fs',      zh: '财务报表明细',          role: 'fact', note: '公司级：报表类型×科目×金额' },
  mgmt_dim_date:                         { code: 't_ddate',   zh: '日期维度',              role: 'dim',  note: '日期维：year_month等，用于按年/季/月归属' },
  mgmt_dim_subject_mapping:              { code: 't_dsubj',   zh: '科目映射维表',          role: 'dim',  note: '科目归一化映射（8行）' },
  mgmt_dwd_channel_business_monthly:     { code: 't_chan_m',  zh: '渠道业务月度',          role: 'fact', note: '渠道业务月度' },
  mgmt_dwd_channel_business_annual:      { code: 't_chan_a',  zh: '渠道业务年度',          role: 'fact', note: '渠道业务年度' },
  mgmt_bi_collection_monthly_summary:    { code: 't_coll',    zh: '回款月度汇总',          role: 'agg',  note: '回款月度汇总' },
  mgmt_dwd_collection_monthly:           { code: 't_coll_d',  zh: '回款月度明细',          role: 'fact', note: '回款月度明细' },
  mgmt_bi_headcount_data:                { code: 't_hc',      zh: '人力编制数据',          role: 'fact', note: '人力编制' },
  mgmt_dwd_headcount_data:               { code: 't_hc_d',    zh: '人力编制明细',          role: 'fact', note: '人力编制明细' },
  mgmt_bi_headcount_data_copy1:          { code: 't_hc_c1',   zh: '人力编制数据副本',      role: 'fact', note: '人力编制数据副本（与t_hc重复）' },
  mgmt_bi_personnel_v20260421:           { code: 't_person',  zh: '人员信息',              role: 'fact', note: '人员信息' },
  mgmt_dwd_personnel_info_v20260421:     { code: 't_person_d',zh: '人员信息明细',          role: 'fact', note: '人员信息明细' },
  mgmt_bi_financial_overview:            { code: 't_fin_ov',  zh: '财务总览BI',            role: 'agg',  note: '财务总览' },
  mgmt_bi_subject_summary_clean:         { code: 't_subj_cl', zh: '科目汇总(清洗)',        role: 'agg',  note: '科目汇总清洗' },
  mgmt_bi_management_subject_mapped:     { code: 't_subj_mp', zh: '管理科目映射',          role: 'agg',  note: '管理科目映射' },
  mgmt_record_2025_ic_detail:            { code: 't_ic',      zh: '2025收入成本明细',      role: 'fact', note: '2025收入成本明细' },
  mgmt_bi_quarterly_analysis:            { code: 't_q',       zh: '季度分析',              role: 'agg',  note: '季度分析（空表）' },
  mgmt_bi_yoy_mom_analysis:              { code: 't_yoy',     zh: '同比环比分析',          role: 'agg',  note: '同比环比分析（空表）' },
  income_statements:                     { code: 't_is',      zh: '利润表',                role: 'stmt', note: '公司级利润表' },
  balance_sheets:                       { code: 't_bs',      zh: '资产负债表',            role: 'stmt', note: '公司级资产负债表（含总资产/净资产/资产负债率所需字段）' },
  cash_flows:                            { code: 't_cf',      zh: '现金流量表',            role: 'stmt', note: '公司级现金流量表' },
  companies:                            { code: 't_co',      zh: '公司主表',              role: 'dim',  note: '公司主数据（id/name/department/region）' },
  account_balances:                     { code: 't_ab',      zh: '账户余额',              role: 'fact', note: '账户余额' },
  ar_collection_target:                  { code: 't_ar_tgt', zh: '应收催收目标',          role: 'fact', note: '应收催收目标' },
  ar_receivable_snapshot:               { code: 't_ar_snap',zh: '应收快照',              role: 'fact', note: '应收快照' },
  budget_executions:                    { code: 't_budget',  zh: '预算执行',              role: 'fact', note: '预算执行' },
  management_reports:                   { code: 't_mr',      zh: '管理报表(旧)',          role: 'fact', note: '旧管理报表（可能与mgmt_*重复）' },
  // 系统表（不进入 LLM 目录）
  knex_migrations:                      { code: null, role: 'sys' },
  knex_migrations_lock:                 { code: null, role: 'sys' },
  audit_logs:                           { code: null, role: 'sys' },
  conversations:                        { code: null, role: 'sys' },
  conversation_messages:                { code: null, role: 'sys' },
  login_attempts:                       { code: null, role: 'sys' },
  ar_operation_log:                     { code: null, role: 'sys' },
  ar_import_batch:                      { code: null, role: 'sys' },
  ar_users:                             { code: null, role: 'sys' },
  ar_user_sales_mapping:                { code: null, role: 'sys' },
  ar_department_mapping:                { code: null, role: 'sys' },
  users:                                { code: null, role: 'sys' },
  _migrations:                          { code: null, role: 'sys' },
};

// ---- 列中文词典 ----
const GLOSS = {
  id: '主键', snapshot_month: '快照月份', data_source: '数据来源', internal_code: '内部编码',
  accounting_period: '会计期间', customer_name: '客户名称', customer_name_norm: '客户名称',
  province: '省份', region: '区域', sales_person: '业务员', original_department: '原始部门',
  case_number: '案号', case_code: '案件编码', case_or_debtor: '案件或债务人', vehicle_number: '车牌号',
  plaintiff: '原告', defendant: '被告', remark: '备注', invoice_number: '发票号',
  receivable_amount: '应收金额', invoice_date: '开票日期', revenue_entity: '收入主体',
  department: '部门', created_at: '创建时间',
  dept_name_norm: '部门名称', dept_analysis: '分析部门', dept_type: '部门类型',
  level1_subject: '一级科目', level2_subject: '二级科目',
  report_month: '月份', report_year: '年份', source_year: '所属年份',
  metric_kind: '指标类型', amount: '金额', amount_year_total: '年累计金额', is_summary_row: '是否汇总行',
  currency_unit: '币种单位',
  revenue: '收入', cost: '成本', expense: '费用', collection_amount: '回款金额',
  gross_profit: '毛利', net_profit: '净利', gross_margin: '毛利率', net_margin: '净利率',
  input_output_ratio: '投入产出比', refresh_time: '刷新时间',
  report_granularity: '报表粒度', company_short_name: '公司简称', company_full_name: '公司全称',
  report_date: '报表日期', statement_scope: '报表范围', statement_type: '报表类型',
  account_item: '科目项', metric_type: '指标类型',
  date_key: '日期键', year_num: '年', quarter_num: '季', month_num: '月', day_num: '日',
  year_month: '年月', year_quarter: '年季', month_name_cn: '月份中文', quarter_name_cn: '季度中文',
  is_month_start: '是否月初', is_year_start: '是否年初',
  subject_level: '科目层级', source_system: '来源系统', subject_name_norm: '归一科目名',
  metric_group: '指标组', metric_name: '指标名', is_active: '是否启用', updated_at: '更新时间',
  company_id: '公司ID', period: '期间', year: '年份', total_assets: '总资产',
  current_assets: '流动资产', total_liabilities: '总负债', current_liabilities: '流动负债',
  equity: '所有者权益', operating_cf: '经营现金流', investing_cf: '投资现金流',
  financing_cf: '筹资现金流', net_cash_flow: '净现金流', operating_expense: '营业费用',
  name: '名称', department: '部门', region: '区域',
  source_row_count: '源行数',
};

function colZh(realCol, comment) {
  if (comment) return comment;
  if (GLOSS[realCol]) return GLOSS[realCol];
  // 兜底：按 _ 拆分翻译
  const parts = realCol.split('_').map(p => GLOSS[p] || p);
  return parts.join('');
}

// ---- 组装目录 ----
const tables = [];
let autoIdx = 0;
for (const t of realTables) {
  const meta = TABLE_META[t.name] || {};
  if (meta.role === 'sys') continue; // 系统表不进目录
  const code = meta.code || (`t_${++autoIdx}`);
  const columns = t.columns.map(c => ({
    real: c.name,
    code: `f_${code}_${c.name}`,
    zh: colZh(c.name, c.comment),
    type: c.type,
    key: c.key || '',
    nullable: c.nullable,
  }));
  tables.push({
    real: t.name,
    code,
    zh: meta.zh || t.name,
    role: meta.role || 'fact',
    note: meta.note || (t.comment || ''),
    rows: t.rows,
    columns,
  });
}

// ---- 派生 JOIN 链接图（库内无外键，按业务键语义定义）----
// on 用「表代号.列代号」限定，避免别名歧义；type: hard=可直接等值JOIN；soft=需名称归一/LIKE
const JOIN_GRAPH = [
  { name: 't_fact↔t_bi_sum', type: 'hard', left: 't_fact', right: 't_bi_sum',
    on: 't_fact.f_t_fact_dept_analysis = t_bi_sum.f_t_bi_sum_dept_analysis AND t_fact.f_t_fact_customer_name_norm = t_bi_sum.f_t_bi_sum_customer_name_norm AND t_fact.f_t_fact_report_month = t_bi_sum.f_t_bi_sum_report_month AND t_fact.f_t_fact_level1_subject = t_bi_sum.f_t_bi_sum_level1_subject',
    note: '同源表的明细与汇总，按 部门/客户/月份/科目 关联' },
  { name: 't_fact↔t_ddate', type: 'hard', left: 't_fact', right: 't_ddate',
    on: 't_fact.f_t_fact_report_month = t_ddate.f_t_ddate_year_month',
    note: '按月份串关联到日期维，获取年/季/月属性' },
  { name: 't_fact↔t_dsubj', type: 'soft', left: 't_fact', right: 't_dsubj',
    on: 't_fact.f_t_fact_level1_subject = t_dsubj.f_t_dsubj_subject_name_norm',
    note: '科目归一映射（需科目名一致）' },
  { name: 't_ar↔t_fact', type: 'soft', left: 't_ar', right: 't_fact',
    on: "t_ar.f_t_ar_customer_name = t_fact.f_t_fact_customer_name_norm AND DATE_FORMAT(t_ar.f_t_ar_snapshot_month,'%Y-%m') = DATE_FORMAT(t_fact.f_t_fact_report_month,'%Y-%m')",
    note: '应收明细按 客户+月份 软关联（客户名/月份格式需归一）' },
  { name: 't_fs↔t_co', type: 'soft', left: 't_fs', right: 't_co',
    on: 't_fs.f_t_fs_company_short_name = t_co.f_t_co_name',
    note: '财务报表按公司简称关联公司主表' },
  { name: 't_is↔t_co', type: 'hard', left: 't_is', right: 't_co',
    on: 't_is.f_t_is_company_id = t_co.f_t_co_id',
    note: '利润表按 company_id 关联公司主表' },
  { name: 't_bs↔t_co', type: 'hard', left: 't_bs', right: 't_co',
    on: 't_bs.f_t_bs_company_id = t_co.f_t_co_id',
    note: '资产负债表按 company_id 关联公司主表' },
  { name: 't_cf↔t_co', type: 'hard', left: 't_cf', right: 't_co',
    on: 't_cf.f_t_cf_company_id = t_co.f_t_co_id',
    note: '现金流量表按 company_id 关联公司主表' },
];

const catalog = {
  database: dump.database,
  generatedAt: new Date().toISOString(),
  tables,
  joins: JOIN_GRAPH,
};

fs.writeFileSync('schema_catalog.json', JSON.stringify(catalog, null, 2), 'utf8');
console.error(`catalog written: ${tables.length} business tables, ${JOIN_GRAPH.length} join links`);
// 预览表清单
for (const t of tables) {
  console.error(`  ${t.code.padEnd(12)} ${t.real.padEnd(42)} ${t.role.padEnd(5)} cols=${t.columns.length}`);
}
