/**
 * LLM Analyzer — LLM-powered trend analysis and interpretation
 *
 * Takes aggregated query results and generates structured insights:
 *   - summary: 1-2 sentence summary
 *   - trends: key trend observations
 *   - anomalies: detected anomalies (deviations > 2σ)
 *   - suggestions: follow-up analysis suggestions
 *   - riskLevel: 'low' | 'medium' | 'high'
 *
 * Falls back to local statistical analysis when the LLM is unavailable.
 *
 * @module lib/llm-analyzer
 */

// ============================================================
// Statistics helpers
// ============================================================

/**
 * Compute mean of a numeric array.
 * @param {number[]} xs
 * @returns {number}
 */
function mean(xs) {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * Compute population standard deviation.
 * @param {number[]} xs
 * @returns {number}
 */
function stdDev(xs) {
  if (xs.length === 0) return 0;
  const m = mean(xs);
  const variance = xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
  return Math.sqrt(variance);
}

/**
 * Classify a numeric column.
 * @param {Array<object>} rows
 * @param {string} col
 * @returns {{count, min, max, avg, std, sum}|null}
 */
function numericStats(rows, col) {
  const vals = rows
    .map(r => Number(r[col]))
    .filter(v => Number.isFinite(v));
  if (vals.length === 0) return null;
  return {
    count: vals.length,
    min: Math.min(...vals),
    max: Math.max(...vals),
    avg: mean(vals),
    std: stdDev(vals),
    sum: vals.reduce((a, b) => a + b, 0),
  };
}

/**
 * Detect anomaly rows — values more than 2σ from the column mean.
 *
 * @param {Array<object>} rows
 * @param {string[]} numericCols
 * @returns {Array<{row: number, column: string, value: number, zScore: number}>}
 */
function detectAnomalies(rows, numericCols) {
  const anomalies = [];
  for (const col of numericCols) {
    const stats = numericStats(rows, col);
    if (!stats || stats.std === 0) continue;
    rows.forEach((r, i) => {
      const v = Number(r[col]);
      if (!Number.isFinite(v)) return;
      const z = Math.abs((v - stats.avg) / stats.std);
      if (z > 2) {
        anomalies.push({ row: i, column: col, value: v, zScore: Number(z.toFixed(2)) });
      }
    });
  }
  return anomalies;
}

/**
 * Identify which columns are numeric vs categorical.
 *
 * @param {Array<object>} rows
 * @param {string[]} columns
 * @returns {{numeric: string[], categorical: string[]}}
 */
function classifyColumns(rows, columns) {
  const numeric = [];
  const categorical = [];
  for (const col of columns) {
    const sample = rows.slice(0, 20).map(r => r[col]);
    const numericCount = sample.filter(v => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))).length;
    if (numericCount >= sample.length * 0.8) {
      numeric.push(col);
    } else {
      categorical.push(col);
    }
  }
  return { numeric, categorical };
}

/**
 * Build a compact, desensitized data summary (aggregate stats only — no raw rows).
 *
 * @param {Array<object>} rows
 * @param {string[]} columns
 * @returns {object}
 */
function buildDataSummary(rows, columns) {
  const { numeric, categorical } = classifyColumns(rows, columns);
  const numericSummary = {};
  for (const col of numeric) {
    const s = numericStats(rows, col);
    if (s) {
      numericSummary[col] = {
        min: Number(s.min.toFixed(2)),
        max: Number(s.max.toFixed(2)),
        avg: Number(s.avg.toFixed(2)),
        std: Number(s.std.toFixed(2)),
      };
    }
  }
  const categoricalSummary = {};
  for (const col of categorical) {
    const counts = {};
    for (const r of rows) {
      const v = String(r[col] ?? '');
      counts[v] = (counts[v] || 0) + 1;
    }
    const top = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([value, count]) => ({ value, count }));
    categoricalSummary[col] = top;
  }
  return {
    rowCount: rows.length,
    numericColumns: numericSummary,
    categoricalColumns: categoricalSummary,
  };
}

// ============================================================
// Local fallback analysis
// ============================================================

/**
 * Generate a trend description by comparing first vs last numeric values.
 *
 * @param {Array<object>} rows
 * @param {string[]} numericCols
 * @returns {string[]}
 */
function localTrends(rows, numericCols) {
  const trends = [];
  if (rows.length < 2) return trends;
  for (const col of numericCols) {
    const first = Number(rows[0][col]);
    const last = Number(rows[rows.length - 1][col]);
    if (!Number.isFinite(first) || !Number.isFinite(last)) continue;
    if (first === 0) continue;
    const pct = ((last - first) / Math.abs(first)) * 100;
    const dir = pct > 0 ? '上升' : pct < 0 ? '下降' : '持平';
    trends.push(`${col} 从 ${first.toFixed(2)} ${dir}至 ${last.toFixed(2)}（${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%）`);
  }
  return trends;
}

/**
 * Local anomaly detection — flag values > 2σ from mean.
 * @param {Array<object>} rows
 * @param {string[]} numericCols
 * @returns {string[]}
 */
function localAnomalies(rows, numericCols) {
  const anomalies = detectAnomalies(rows, numericCols);
  return anomalies.map(a =>
    `${a.column} 在第 ${a.row + 1} 行出现异常值 ${a.value.toFixed(2)}（偏离均值 ${a.zScore}σ）`
  );
}

/**
 * Generate follow-up suggestions based on question keywords and data shape.
 *
 * @param {string} question
 * @param {Array<object>} rows
 * @param {string[]} numericCols
 * @returns {string[]}
 */
function localSuggestions(question, rows, numericCols) {
  const suggestions = [];
  if (numericCols.length > 1) {
    suggestions.push('可对多指标进行相关性分析，识别驱动因素');
  }
  if (/趋势|走势|变化/.test(question)) {
    suggestions.push('可延长观察周期，查看更长期的趋势变化');
  }
  if (/部门|对比|排名/.test(question)) {
    suggestions.push('可结合人均指标进一步对比各部门效率');
  }
  if (/成本|费用/.test(question)) {
    suggestions.push('可拆解二级科目，定位成本变动的主要来源');
  }
  if (rows.length >= 10) {
    suggestions.push('可对异常值进行钻取分析，排除偶发因素');
  }
  if (suggestions.length === 0) {
    suggestions.push('可结合历史同期数据进行同比/环比分析');
  }
  return suggestions;
}

/**
 * Determine a risk level from the detected anomalies.
 * @param {Array} anomalies
 * @returns {'low'|'medium'|'high'}
 */
function localRiskLevel(anomalies) {
  if (anomalies.length >= 5) return 'high';
  if (anomalies.length >= 1) return 'medium';
  return 'low';
}

/**
 * Run the local fallback analysis end-to-end.
 *
 * @param {object} p
 * @returns {object}
 */
function localAnalysis({ question, rows, columns }) {
  const { numeric } = classifyColumns(rows, columns);
  const anomalies = detectAnomalies(rows, numeric);
  return {
    summary: `共返回 ${rows.length} 行数据，包含 ${columns.length} 个字段。` +
      (numeric.length > 0
        ? `${numeric.join('、')} 的均值/标准差已计算。`
        : ''),
    trends: localTrends(rows, numeric),
    anomalies: localAnomalies(rows, numeric),
    suggestions: localSuggestions(question || '', rows, numeric),
    riskLevel: localRiskLevel(anomalies),
  };
}

// ============================================================
// LLM call
// ============================================================

/**
 * Call the LLM with an analysis prompt and parse the structured response.
 *
 * @param {object} opts
 * @param {string} opts.endpoint
 * @param {string} opts.apiKey
 * @param {string} opts.model
 * @param {string} opts.prompt
 * @returns {Promise<object|null>}
 */
async function callLLM({ endpoint, apiKey, model, prompt, provider }) {
  try {
    const timeoutMs = Number(process.env.LLM_ANALYSIS_TIMEOUT_MS || 45000);
    const enableThinking = /^(1|true|yes)$/i.test(process.env.LLM_ENABLE_THINKING || '');
    const headers = provider === 'mimo'
      ? { 'Content-Type': 'application/json', 'api-key': apiKey }
      : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` };

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: '你是财务数据分析专家。只输出 JSON，不要额外解释。' },
          { role: 'user', content: prompt },
        ],
        temperature: 0,
        max_tokens: Number(process.env.LLM_ANALYSIS_MAX_TOKENS || 2048),
        stream: false,
        reasoning_effort: enableThinking ? 'low' : undefined,
        enable_thinking: enableThinking,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json();
    let content = data.choices?.[0]?.message?.content || '';
    // MiMo reasoning model: content 为空时从 reasoning_content 提取 JSON
    if (!content) {
      const reasoning = data.choices?.[0]?.message?.reasoning_content || '';
      const jsonMatch = reasoning.match(/\{[\s\S]*\}/);
      if (jsonMatch) content = jsonMatch[0];
    }
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

// ============================================================
// Factory
// ============================================================

/**
 * Create an LLM analyzer.
 *
 * @param {object} [options]
 * @param {string} [options.apiKey]   Defaults to process.env.LLM_API_KEY.
 * @param {string} [options.model]    Defaults to process.env.LLM_MODEL.
 * @param {string} [options.endpoint] Defaults to process.env.LLM_ENDPOINT.
 * @returns {{analyzeResults: Function}}
 */
export function createLLMAnalyzer(options = {}) {
  const apiKey = options.apiKey ?? process.env.LLM_API_KEY ?? '';
  const model = options.model ?? process.env.LLM_MODEL ?? 'deepseek-chat';
  const endpoint = options.endpoint ?? process.env.LLM_ENDPOINT ?? 'https://api.deepseek.com/v1/chat/completions';
  const provider = (process.env.LLM_PROVIDER || 'deepseek').toLowerCase();
  const llmEnabled = apiKey && apiKey !== 'your_deepseek_api_key_here';

  /**
   * Analyze query results and produce structured insights.
   *
   * @param {object} p
   * @param {string} p.question    User's original question.
   * @param {string} [p.sql]       The SQL that was executed (for context).
   * @param {Array<object>} p.rows Result rows.
   * @param {string[]} p.columns   Column names.
   * @param {string} [p.chartType] 'line' | 'bar' | 'grouped' | ...
   * @returns {Promise<{summary, trends, anomalies, suggestions, riskLevel}>}
   */
  async function analyzeResults(p) {
    const { question, sql, rows, columns, chartType } = p;

    if (!rows || rows.length === 0) {
      return {
        summary: '查询未返回任何数据。',
        trends: [],
        anomalies: [],
        suggestions: ['检查筛选条件是否过严，或数据源是否为空'],
        riskLevel: 'low',
      };
    }

    // Always compute the local summary + anomalies — used as fallback and as
    // part of the LLM prompt.
    const dataSummary = buildDataSummary(rows, columns);
    const { numeric } = classifyColumns(rows, columns);
    const anomalies = detectAnomalies(rows, numeric);
    const localResult = localAnalysis({ question, rows, columns });

    if (!llmEnabled) {
      return localResult;
    }

    const prompt = `请基于以下财务数据分析结果，生成结构化洞察。

【用户问题】${question || '(无)'}

【数据摘要】
${JSON.stringify(dataSummary, null, 2)}

【检测到的异常（偏离均值 >2σ）】
${anomalies.length > 0 ? JSON.stringify(anomalies, null, 2) : '无'}

【图表类型】${chartType || '未指定'}

请输出 JSON（不要 markdown 代码块，不要额外文字），格式如下：
{
  "summary": "1-2句话总结",
  "trends": ["趋势观察1", "趋势观察2"],
  "anomalies": ["异常说明1"],
  "suggestions": ["后续分析建议1"],
  "riskLevel": "low" | "medium" | "high",
  "followUps": ["可以继续追问的问题1（用户可直接点击执行）", "可以继续追问的问题2"]
}

【followUps 生成规则】
- 生成 2-3 条用户可能想继续追问的问题
- 每条问题必须是一句完整的、可以直接作为新查询提交的自然语言问题
- 基于当前查询结果的内容，给出有价值的深入分析方向
- 例如：当前查了"各事业部收入排名"，可以追问"查看排名第一的保险事业部各月收入趋势"或"与去年同期对比"
- 例如：当前查了"月度趋势"，可以追问"查看对应的成本和毛利率"或"与去年同期数据对比"
- 不要输出宽泛的问题如"还有什么可以分析"，要给出具体的、可执行的查询`;

    const llmResult = await callLLM({ endpoint, apiKey, model, prompt, provider });
    if (!llmResult) {
      return localResult;
    }

    // Merge — prefer LLM output but fall back to local for missing fields
    return {
      summary: llmResult.summary || localResult.summary,
      trends: Array.isArray(llmResult.trends) ? llmResult.trends : localResult.trends,
      anomalies: Array.isArray(llmResult.anomalies) ? llmResult.anomalies : localResult.anomalies,
      suggestions: Array.isArray(llmResult.suggestions) ? llmResult.suggestions : localResult.suggestions,
      riskLevel: ['low', 'medium', 'high'].includes(llmResult.riskLevel)
        ? llmResult.riskLevel
        : localResult.riskLevel,
      followUps: Array.isArray(llmResult.followUps) ? llmResult.followUps.slice(0, 3) : [],
    };
  }

  return { analyzeResults };
}

export default { createLLMAnalyzer };
