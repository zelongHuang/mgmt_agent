# 财务智能体 v2.0 — 项目现状与升级指南（供 Codex 阅读）

> **一句话定位**：这是一个 Node.js (ESM) + Express 的「自然语言 → 财务数据库」问答智能体。后端 MariaDB/MySQL，LLM（mimo-v2.5-pro）生成 SQL，带**两层脱敏**与**确定性矩阵引擎**。当前**可运行、核心功能可用**，但存在多处硬编码、规则散落、遗留脚手架，需要清理与重构以便后续升级。

---

## 0. 30 秒快速上手

| 项 | 值 |
|---|---|
| 启动 | 双击 `打开系统.bat` 或 `node server.js`（已含 `node_modules` 与便携 `node.exe`） |
| 访问 | http://127.0.0.1:3001 （前端 `demo.html`） |
| 配置 | `.env`（含 DB 与 LLM 凭据，**含真实密钥，勿外泄**） |
| 核心入口 | `server.js` 的 `POST /api/ask` |
| 端口 | 3001（`.env` 写 3000 但被本机占用，故用 3001） |
| LLM | mimo-v2.5-pro，端点 `https://token-plan-cn.xiaomimimo.com/v1/chat/completions` |

> ⚠️ 本机访问**必须用 127.0.0.1**，不要直接双击 `demo.html`（file:// 会导致 fetch 失败）。外网走 serveo 隧道（不稳定，地址见 `tunnel_url.txt`）。

---

## 1. 技术栈与运行环境

- **运行时**：Node.js v22（本目录自带便携 `node.exe`，无需全局安装）
- **框架**：Express 4，ESM（`"type": "module"`）
- **数据库驱动**：`mysql2`（当前 `DB_TYPE=mysql`）
- **LLM**：mimo（OpenAI 兼容 chat/completions 协议），auth 用 `api-key` 请求头
- **前端**：单文件 `demo.html`（无构建步骤，原生 JS + fetch）
- **依赖**：`express, cors, dotenv, mysql2, multer, xlsx, better-sqlite3, sql-escaper`
  - 注：`better-sqlite3` 是原生模块；当前 MySQL 模式下不被实际使用，但 `db/adapter.js` 顶层 import 了它（仅 sqlite 分支用到）。

---

## 2. 目录结构与文件职责

```
finance-agent-v2-portable/
├── server.js                 ※ 主程序 (2782 行)。全部路由 + /api/ask 编排 + LLM 调用 + postValidate
├── demo.html                 ※ 前端单页应用 (137KB)。聊天界面 + 表格/图表渲染
├── lib/
│   ├── semantic-layer.js     ※ 脱敏「单一可信源」: 代号映射/还原、SEMANTIC 指标定义、提示词、脱敏/还原
│   ├── matrix-engine.js      ※ 确定性矩阵引擎: detectMatrixIntent + computeMatrix（不走 LLM）
│   ├── sql-validator.js      ※ SQL 白名单校验（FROM/JOIN 表名必须来自 schema_catalog）
│   ├── viz.js                ※ 可视化意图解析（单位/维度/过滤），纯规则，不走 LLM
│   ├── conversation.js       ※ 多轮对话记忆（跨轮继承 指标/月份/部门）
│   ├── llm-analyzer.js       ※ 用 LLM 对查询结果做解读（summary/trends/anomalies）
│   ├── finance-ratios.js     ※ 比率计算引擎
│   ├── anomaly-detector.js   ※ 异常检测
│   ├── audit-logger.js       ※ 审计日志
│   ├── auth.js               ※ 鉴权（login/logout/me）
│   └── field-mapper.js       ✗ 死代码（从未被 server.js import），请勿再维护
├── db/
│   ├── adapter.js            ※ 数据库适配器工厂（按 DB_TYPE 选 mysql/sqlite/postgres）
│   ├── mysql.js / sqlite.js / postgres.js  ※ 各适配器实现（实际只用 mysql 分支）
│   ├── migrate.js / seed-extended.js / seed-financials.js  ※ 脚手架遗留，当前 MySQL 模式下不跑
│   ├── schema.sql / migrations/  ※ 仅 sqlite 模式用，遗留
├── schema_catalog.json      ※ 「字段→表→链接」记忆（单一可信源，LLM 只看代号）。由 build_catalog.cjs 生成
├── schema_dump.json         ※ 库结构原始 dump（参考用）
├── build_catalog.cjs        ※ 生成 schema_catalog.json 的工具
├── introspect_db.cjs        ※ 库 introspection（被 build_catalog 调用）
├── introspect_db.js         ※ 早期版本，遗留
├── gen_matrix.cjs           ※ 早期独立矩阵生成脚本（产出 analysis_matrix.html/csv）。逻辑已并入 matrix-engine.js
├── analysis_matrix.html / .csv  ※ 已交付的 20部门×6指标 矩阵（静态产物）
├── .env / .env.example      ※ 运行配置（.env 含密钥）
├── *.bat / *.vbs / *.txt    ※ Windows 启动器与说明文档
└── node_modules/ + node.exe ※ 便携运行时（已就位）
```

### 关键文件详解

**`server.js`**
- 路由清单（部分关键）：
  - `POST /api/ask` — 主问答入口（见 §3）
  - `POST /api/report` / `GET /api/report-meta` — 报表
  - `GET /api/health` — 返回 `{db:{business_tables, total_rows}}`，前端状态栏读取
  - `GET /api/schema` / `POST /api/admin/refresh-schema` — 目录记忆查看/热重载
  - `POST /api/verify-sql` — SQL 校验调试
  - 会话/审计/鉴权/预算/比率/异常 等一堆 CRUD 端点
- LLM 调用点（共 4 处，均带 `AbortSignal.timeout`）：SQL 生成 300s、结果解读 300s、另一处 120s、还有 300s。**5 分钟超时是「慢」的根因之一**。

**`lib/semantic-layer.js`**
- `restoreSql(sql)`：把代号（`t_fact`/`f_t_fact_amount`…）还原成真实名后再执行。
- `SEMANTIC.measures`：指标 → 代号列/聚合/WHERE。**金额类指标 WHERE 已带 `f_t_fact_is_summary_row=1`**。
- `SEMANTIC.unsupported`：**⚠️ 过时列表**，仍把「资产周转率/占用资金/前五大客户收入占比」列为不支持——但实际 matrix-engine 已能算（见 §7 不一致点 1）。
- `desensitizeRows()` / `restoreAnalysisTokens()`：结果脱敏与还原。
- `buildMysqlSystemPrompt(question)`：动态拼装给 LLM 的提示词（含 is_summary_row 规则、部门归属规则）。

**`lib/matrix-engine.js`**
- `detectMatrixIntent(q)`：命中条件 = 含「矩阵」关键词 / 含「按列排/按行排/交叉表」/ 同时 ≥5 部门且 ≥3 指标。
- `computeMatrix(q)`：直连 MySQL 确定性计算，返回标准 `/api/ask` 响应格式（rows+columns）。
- **硬编码**：期次固定 `2026-01-01~2026-03-31`、部门固定 20 个、指标固定 6 个、DB 凭据**重复硬编码**（未复用 .env）。

---

## 3. 请求主流程（`POST /api/ask`）

```
用户问题
  → detectMatrixIntent() 命中？ ──是──▶ computeMatrix() 确定性计算 ──▶ 直接返回（~200ms）
  → 否：
     1. buildMysqlSystemPrompt(question) 拼装提示词（含 desensitize 代号 + 业务规则）
     2. 调 LLM 生成「代号 SQL」
     3. postValidateAndFixSql() 正则修正（修正1~10c，含自动补 is_summary_row=1）
     4. restoreSql() 还原成真实 SQL
     5. sql-validator 白名单校验 → 执行
     6. desensitizeRows() 把敏感值换成 token
     7. 调 LLM 解读结果（summary/trends/anomalies）
     8. restoreAnalysisTokens() 还原真实值
     9. viz.js 解析可视化意图 → 返回前端渲染
```

> **重要**：矩阵类查询在 LLM 之前被拦截走确定性路径（修复了「智能体又慢又错」问题）；普通单指标/少部门查询仍走 LLM。

---

## 4. 数据库关键知识（必读，否则会算错）

### 4.1 连接
```
host=192.168.20.73, port=3306, user=hzl, db=mgmt_finance (MariaDB)
```

### 4.2 两张核心业务表
| 代号 | 真实表 | 角色 | 内容 |
|---|---|---|---|
| `t_fact` | `mgmt_dwd_management_report_monthly` | 管报（管理报表） | 27775 行。按部门/科目/客户拆分。**11 个管报部门的数据源** |
| `t_fs`  | `mgmt_dwd_financial_statement`      | 财报（财务报表） | 20565 行。按 `company_short_name` 区分公司，含利润表/资产负债表。**9 个财报部门的数据源** |

> ⚠️ `schema_catalog.json` 列了 31 张表，但**绝大多数（t_mr/t_is/t_bs/t_co/t_ar/t_chan_*/…）是空遗留表或仅含旧数据（如 KPI 表仅 2022 年）**。真实业务数据基本只在 `t_fact` 与 `t_fs`。**不要轻信目录里的表都有数据**。

### 4.3 ⚠️ `is_summary_row` 双计数陷阱（最易踩的坑）
`t_fact` 中每个部门的「含税收入」等金额**有两份行**：
- `is_summary_row = 1` → **总额行**（客户列为空）= 月度总收入
- `is_summary_row = 0` → **明细行**（按 `customer_name_norm` 拆分）= 各客户子行，金额之和 ≈ 总额

**算「某部门含税收入总额」必须 `AND is_summary_row = 1`，否则 SUM 把总额+明细全加 → 正好翻倍。**
算「各客户收入」则 `AND is_summary_row = 0 AND customer_name_norm <> ''`。
律师成本同理。该规则已写进 semantic-layer 提示词 + `postValidate` 修正 4b 自动补，但**仅覆盖单表管报场景**。

### 4.4 部门 → 数据源映射（用户口述的业务规则）
- **管报部门（11，源 `t_fact`，用 `dept_analysis` 字段）**：
  金融事业部、阿里事业部、内容平台事业部、本地生活事业部、京东事业部、知识产权业务部（库内值='知识产权事业部'）、大湾战区、解决方案部、**法羽**（=保险事业部+诉责险业务部汇总）、**烁法**（=增值业务部）、**跃迁**
- **财报部门（9，源 `t_fs`，用 `company_short_name`）**：
  宝单侠、品维、亿中达、星法云、烨律通、律创数科、百信诚、贵州律通、公法

> 矩阵中：管报部门可算 销售额/毛利率/前五大客户收入占比；财报部门可算 全部 6 指标；管报部门缺净利润/应收/应付科目 → 净利润率/资金周转率/占用资金 对管报部门**永远为空**（数据源限制，非 bug）。

### 4.5 期次与指标公式
- 当前矩阵固定算 **2026 年 1–3 月总额**。
- 指标公式：
  - 销售额 = 含税收入（管报）/ 营业收入（财报）
  - 毛利率 = (收入 − 成本) / 收入
  - 净利润率 = 净利润 / 收入
  - 资金周转率 = 收入 / 应收账款期末余额
  - 占用资金 = 应收账款 − 应付职工薪酬 − 应付账款
  - 前五大客户收入占比 = TOP5 客户收入 / 总收入（仅管报有客户维度）

---

## 5. 脱敏机制（安全红线，勿破坏）

LLM **全程不见真实表名/列名/数据值**：
1. **结构脱敏**：提示词只给代号（`t_fact`/`f_amount`…），执行前 `restoreSql()` 还原。
2. **结果脱敏**：送 LLM 解读前 `desensitizeRows()` 把客户/公司/科目/部门换成稳定 token（`CUST_001`…），还原前 `restoreAnalysisTokens()` 换回。
3. 前端始终拿真实数据；只有 LLM 侧是脱敏的。

> 新增指标/分析部门/表时，**只改 `semantic-layer.js` 的 `SEMANTIC` 与 `schema_catalog.json`** 即可，LLM 提示词与 SQL 还原会自动同步。勿把脱敏逻辑散落到 prompt 长文本或正则里。

---

## 6. 已知 Bug 与不一致（必须知道）

1. **`SEMANTIC.unsupported` 与真实能力矛盾**：`semantic-layer.js` 把「占用资金/资产周转率/前五大客户收入占比」标为不支持，但 `matrix-engine.js` 已能算。后果：用户在**普通对话**里问「法羽的占用资金」会被拒，但「生成矩阵」能出值。→ 需统一。
2. **矩阵期次/部门/指标硬编码**：`computeMatrix` 写死 2026Q1、20 部门、6 指标、且 **DB 凭据重复硬编码**（未读 .env）。问「2025 年矩阵」「其他部门」「自定义指标」均不支持。
3. **`postValidateAndFixSql` 是脆弱的正则补丁链**（修正 1~10c），易回归、难维护。曾出现「透视 ORDER BY 聚合别名」MariaDB 报错回归。
4. **`field-mapper.js` 是死代码**，与 semantic-layer 功能重叠，易误导。
5. **`db/` 适配层是脚手架遗留**：sqlite/postgres/migrations/seeds 当前不用；`finance.db`（sqlite 残留文件）也非当前数据源（`DB_TYPE=mysql`）。`DB_TYPE=sqlite` 时仍会创建本地库，与真实 MySQL 数据脱节。
6. **`package.json` 的 `test` 脚本指向 `tests/security-test.js` 等，但 `tests/` 目录不存在**，CI/测试跑不起来。
7. **无 `.gitignore`**：`node_modules/`、`finance.db*`、`*.log`、`.env` 易被误提交。
8. **外网隧道 serveo 不稳定**，仅靠手动 `外网隧道.bat` 重连，无健康自检。
9. **前端 `demo.html` 单文件 137KB**，无组件化/构建，难维护。
10. **LLM 提示词每次请求动态拼装**（`buildMysqlSystemPrompt`），长提示词可能拖慢首 token；且 300s 超时在 LLM 卡住时会让用户苦等。

---

## 7. 未完善点 / 技术债清单（升级 TODO，按优先级）

### P0 — 正确性 / 一致性
- [ ] 统一「指标可用性」：删掉或修正 `SEMANTIC.unsupported` 中已被 matrix-engine 实现的指标，让普通对话也能算占用资金等。
- [ ] 清理 `schema_catalog.json` 的空遗留表，避免误导 LLM（标记 `hasData:false` 或直接剔除 t_mr/t_is/t_bs/t_co/t_ar 等）。
- [ ] 管报部门缺净利润/应收/应付科目：产品决策——要么接入其他表补全，要么前端明确标注「管报不适用」。

### P1 — 泛化能力
- [ ] 矩阵引擎从问题解析**期次**（2025/2026Q1/某月）、**动态部门/指标**，不再硬编码；复用 `.env` 的 DB 连接（删掉重复硬编码凭据）。
- [ ] 复杂多部门对比查询（如「对比法羽和烁法每月销售额」）目前仍走慢 LLM 路径，考虑也走确定性/半确定性计划器。
- [ ] 用「指标→SQL 计划器」替代脆弱正则补丁链：LLM 只选 `SEMANTIC.measures` + 维度，由代码拼 SQL（减少 LLM 出错面）。

### P2 — 工程化
- [ ] 删除死代码 `field-mapper.js`；收敛 `db/` 到只用 MySQL（或保留适配器但明确标注 sqlite/postgres 未启用）。
- [ ] 加 `.gitignore`；把 `.env` 密钥移出仓库或用环境变量注入。
- [ ] 补真实测试（用 MySQL fixture 或测试库验证 is_summary_row 不翻倍、矩阵数值正确）。
- [ ] 隧道健康自检 + 自动重连（替代手动 bat）。
- [ ] 前端组件化/构建（如 Vite + 框架），拆分 137KB 单文件。
- [ ] 统一错误码与前端报错；把 500 字硬限制（已放宽为 4000）等隐藏限制梳理成配置。

---

## 8. 如何本地运行 / 验证

```bash
cd finance-agent-v2-portable
# 依赖已装（node_modules 就位）；如缺失：npm install
node server.js
# 另开终端
curl http://127.0.0.1:3001/api/health
```

**验证矩阵正确性（关键回归测试）**：
```bash
curl -s -X POST http://127.0.0.1:3001/api/ask \
  -H "Content-Type: application/json" \
  -d '{"question":"帮我生成一张经营分析矩阵表，按列排投资企业（金融事业部、法羽、跃迁），按行排指标（销售额、毛利率），2026年1-3月"}'
# 期望：source=matrix-engine，法羽销售额≈10,211,900，金融事业部≈6,662,370，跃迁≈2,147,739
```

**验证 is_summary_row 不翻倍**：
- 问「法羽 2026 年 1-3 月含税收入总额」，LLM 生成的 SQL 应含 `AND is_summary_row=1`，返回 ≈10,211,900（与矩阵一致）。若返回 ≈20,423,799 即翻倍 bug 复发。

---

## 9. 给 Codex 的升级建议（执行顺序）

1. **先读 `semantic-layer.js` + `matrix-engine.js` + `schema_catalog.json`**，理解脱敏与指标定义，再动任何 SQL 相关代码。
2. **修 P0 一致性**：`SEMANTIC.unsupported` 与 matrix 对齐；清理目录空表。这是「用户觉得智能体不准」的根因。
3. **泛化矩阵引擎**：抽出一个 `QueryPlanner`，从问题解析 期次/部门/指标/维度，复用 `.env` 连接与 `SEMANTIC.measures`，让矩阵支持任意期次与部门。
4. **用计划器替代正则补丁**：`postValidateAndFixSql` 的修正 1~10c 应逐步迁移到「LLM 选 measures + 代码拼 SQL + 计划器校验」模式。
5. **工程清理**：删死代码、加 `.gitignore`、补测试、隧道自愈。
6. **脱敏红线**：无论怎么重构，保持「LLM 只见代号与 token」——新增字段/表时只在 `semantic-layer.js` 配置。

---

## 10. 红线警告（千万别动 / 别破坏）

- 🔴 **绝不让 LLM 看到真实列名/表名/客户名/金额实体**。所有脱敏逻辑集中在 `lib/semantic-layer.js`，不要散落。
- 🔴 **算管报金额必须 `is_summary_row=1`**，否则翻倍。任何改动后必须用 §8 的回归测试验证。
- 🔴 **`.env` 含真实 DB 密码与 LLM API Key**，打包/提交时勿泄露；升级文档可描述结构，不要明文写密钥。
- 🔴 **`schema_catalog.json` 是「字段→表」记忆的单一可信源**，改动它会影响 LLM 生成的表/列代号，改后记得 `POST /api/admin/refresh-schema` 热重载。
- 🔴 矩阵引擎与 `gen_matrix.cjs` 的数值必须一致，改动任一处需同步另一处（或废掉 gen_matrix.cjs，统一到 matrix-engine）。

---

*文档生成时间：2026-07-09。项目路径：D:\finance-agent-v2-portable。当前状态：可运行（3001），核心问答+矩阵可用，泛化/工程化待升级。*
