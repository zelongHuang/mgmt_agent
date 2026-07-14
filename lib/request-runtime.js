const STAGE_TIMEOUT_CODES = Object.freeze({
  planner: 'PLANNER_TIMEOUT',
  knowledge_retrieval: 'KNOWLEDGE_RETRIEVAL_TIMEOUT',
  llm_sql_generation: 'LLM_SQL_GENERATION_TIMEOUT',
  database_query: 'DATABASE_QUERY_TIMEOUT',
  result_transform: 'RESULT_TRANSFORM_TIMEOUT',
  chart_generation: 'CHART_GENERATION_TIMEOUT',
});

export const DEFAULT_TIMEOUT_LIMITS = Object.freeze({
  planner: Number(process.env.PLANNER_TIMEOUT_MS || 25000),
  knowledge_retrieval: Number(process.env.KNOWLEDGE_RETRIEVAL_TIMEOUT_MS || 25000),
  llm_sql_generation: Number(process.env.LLM_SQL_TIMEOUT_MS || 45000),
  database_query: Number(process.env.DB_QUERY_TIMEOUT_MS || 45000),
  result_transform: Number(process.env.RESULT_TRANSFORM_TIMEOUT_MS || 15000),
  chart_generation: Number(process.env.CHART_GENERATION_TIMEOUT_MS || 15000),
});

export class StageError extends Error {
  constructor({
    code,
    stage,
    requestId,
    retryCount = 0,
    timeoutLimitMs = null,
    elapsedMs = null,
    analysisContext = null,
    cause = null,
    message = '',
  } = {}) {
    super(message || code || 'STAGE_ERROR');
    this.name = 'StageError';
    this.code = code || 'STAGE_ERROR';
    this.stage = stage || 'unknown';
    this.requestId = requestId || null;
    this.retryCount = retryCount;
    this.timeoutLimitMs = timeoutLimitMs;
    this.elapsedMs = elapsedMs;
    this.analysisContext = analysisContext || null;
    this.cause = cause || null;
  }
}

export function snapshotAnalysisContext(context = null) {
  if (!context) return null;
  return {
    department: context.department || context.departments?.[0] || null,
    departments: Array.isArray(context.departments) ? [...context.departments] : [],
    metrics: Array.isArray(context.metrics) ? [...context.metrics] : [],
    periods: Array.isArray(context.periods) ? [...context.periods] : [],
    current_period: context.current_period || context.period || null,
    comparison_period: context.comparison_period || context.comparison?.label || null,
    comparison: context.comparison || null,
    layout: context.layout || context.outputFormat || null,
    outputPlan: context.outputPlan || null,
    querySpec: context.querySpec || null,
  };
}

export function createStageLogger({ requestId, analysisContext } = {}) {
  return function logStage({
    currentStage,
    startTime,
    elapsedMs,
    timeoutLimitMs,
    retryCount = 0,
    errorMessage = '',
    event = 'stage',
  } = {}) {
    const payload = {
      request_id: requestId || null,
      analysis_context: snapshotAnalysisContext(analysisContext),
      current_stage: currentStage || null,
      start_time: startTime ? new Date(startTime).toISOString() : null,
      elapsed_ms: elapsedMs ?? null,
      timeout_limit_ms: timeoutLimitMs ?? null,
      retry_count: retryCount,
      error_message: errorMessage || '',
      event,
    };
    console.log(`[stage-runtime] ${JSON.stringify(payload)}`);
  };
}

function toAbortError(stage, requestId, retryCount, timeoutLimitMs, analysisContext, elapsedMs) {
  return new StageError({
    code: STAGE_TIMEOUT_CODES[stage] || 'STAGE_TIMEOUT',
    stage,
    requestId,
    retryCount,
    timeoutLimitMs,
    elapsedMs,
    analysisContext,
    message: `${stage} timed out after ${timeoutLimitMs}ms`,
  });
}

export function classifyTechnicalError(error, stage = 'unknown') {
  if (error instanceof StageError) return error;
  const message = String(error?.message || error || '');
  if (/aborted due to timeout|timeout|ETIMEDOUT|ECONNABORTED/i.test(message)) {
    return new StageError({
      code: STAGE_TIMEOUT_CODES[stage] || 'STAGE_TIMEOUT',
      stage,
      message,
      cause: error,
    });
  }
  if (/fetch failed|network|ECONNRESET|ENOTFOUND|EAI_AGAIN|EACCES/i.test(message)) {
    return new StageError({
      code: `${String(stage || 'unknown').toUpperCase()}_NETWORK_ERROR`,
      stage,
      message,
      cause: error,
    });
  }
  if (/syntax|parse|Unknown column|doesn't exist|no such column|no such table/i.test(message)) {
    return new StageError({
      code: `${String(stage || 'unknown').toUpperCase()}_SQL_ERROR`,
      stage,
      message,
      cause: error,
    });
  }
  return new StageError({
    code: `${String(stage || 'unknown').toUpperCase()}_ERROR`,
    stage,
    message,
    cause: error,
  });
}

export async function runStageWithTimeout({
  stage,
  requestId,
  analysisContext,
  timeoutMs,
  retryCount = 0,
  logger = null,
  fn,
} = {}) {
  const startTime = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  logger?.({
    event: 'start',
    currentStage: stage,
    startTime,
    elapsedMs: 0,
    timeoutLimitMs: timeoutMs,
    retryCount,
    errorMessage: '',
  });
  try {
    const result = await fn({ signal: controller.signal, stage, retryCount });
    clearTimeout(timer);
    logger?.({
      event: 'success',
      currentStage: stage,
      startTime,
      elapsedMs: Date.now() - startTime,
      timeoutLimitMs: timeoutMs,
      retryCount,
      errorMessage: '',
    });
    return result;
  } catch (error) {
    clearTimeout(timer);
    const elapsedMs = Date.now() - startTime;
    const wrapped = error?.name === 'AbortError' || /aborted due to timeout|timeout/i.test(String(error?.message || ''))
      ? toAbortError(stage, requestId, retryCount, timeoutMs, analysisContext, elapsedMs)
      : classifyTechnicalError(error, stage);
    wrapped.requestId = wrapped.requestId || requestId || null;
    wrapped.retryCount = retryCount;
    wrapped.timeoutLimitMs = wrapped.timeoutLimitMs ?? timeoutMs;
    wrapped.elapsedMs = wrapped.elapsedMs ?? elapsedMs;
    wrapped.analysisContext = wrapped.analysisContext || analysisContext || null;
    logger?.({
      event: 'error',
      currentStage: stage,
      startTime,
      elapsedMs: wrapped.elapsedMs,
      timeoutLimitMs: timeoutMs,
      retryCount,
      errorMessage: wrapped.message || String(error),
    });
    throw wrapped;
  }
}

export async function retryStage({
  stage,
  requestId,
  analysisContext,
  timeoutMs,
  maxRetries = 2,
  logger = null,
  fn,
  shouldRetry = () => false,
} = {}) {
  let lastError = null;
  for (let retryCount = 0; retryCount <= maxRetries; retryCount += 1) {
    try {
      return await runStageWithTimeout({
        stage,
        requestId,
        analysisContext,
        timeoutMs,
        retryCount,
        logger,
        fn,
      });
    } catch (error) {
      lastError = error;
      if (retryCount >= maxRetries || !shouldRetry(error, retryCount)) throw error;
    }
  }
  throw lastError;
}

export function shouldClarifyFromPlan(plan = null) {
  if (!plan) return true;
  const missing = new Set(plan.diagnostics?.missing || []);
  const warnings = new Set(plan.diagnostics?.warnings || []);
  const monthlyLayoutExplicit =
    plan.display?.layout === 'metric_row_period_column' ||
    (plan.display?.rowDimension === 'metric' && plan.display?.columnDimension === 'period');
  return (
    missing.has('department') ||
    missing.has('time') ||
    missing.has('metric') ||
    (warnings.has('range may require explicit total-vs-monthly clarification') && !monthlyLayoutExplicit) ||
    (!!plan.comparison?.needDifference && !plan.comparison?.type && plan.analysisType === 'comparison')
  );
}

export function isTechnicalStageError(error) {
  const code = String(error?.code || '');
  return (
    code.endsWith('_TIMEOUT') ||
    code.endsWith('_NETWORK_ERROR') ||
    code.endsWith('_SQL_ERROR') ||
    code.endsWith('_ERROR')
  );
}

export default {
  DEFAULT_TIMEOUT_LIMITS,
  STAGE_TIMEOUT_CODES,
  StageError,
  snapshotAnalysisContext,
  createStageLogger,
  runStageWithTimeout,
  retryStage,
  shouldClarifyFromPlan,
  isTechnicalStageError,
  classifyTechnicalError,
};
