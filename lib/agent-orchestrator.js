import { buildQueryPlan, buildClarificationFromPlan } from './query-planner.js';
import { retrieveKnowledge } from './financial-knowledge-base.js';
import { createAnalysisContext, validateAnalysisContext } from './analysis-context.js';
import { evaluateFinancialRules } from './analysis-rule-engine.js';

export function runIntentAgent(question, options = {}) {
  const queryPlan = buildQueryPlan(question, options);
  return {
    queryPlan,
    intent: {
      kind: queryPlan.kind,
      analysisType: queryPlan.analysisType,
      department: queryPlan.scope.departments?.[0] || null,
      period: queryPlan.time.label || null,
      metrics: queryPlan.metrics || [],
      outputFormat: queryPlan.display.layout || null,
    },
  };
}

export function runKnowledgeAgent(question, queryPlan) {
  return retrieveKnowledge(question, queryPlan);
}

export function runAnalysisPlanner(question, options = {}) {
  const { queryPlan } = runIntentAgent(question, options);
  const knowledge = runKnowledgeAgent(question, queryPlan);
  const analysisContext = createAnalysisContext({
    userQuestion: question,
    resolvedQuestion: question,
    queryPlan,
    knowledge,
  });
  const validation = validateAnalysisContext(analysisContext);
  return {
    queryPlan,
    knowledge,
    analysisContext,
    validation,
  };
}

export function buildClarificationFromContext(question, options = {}) {
  const planned = runAnalysisPlanner(question, options);
  const clarification = buildClarificationFromPlan(question, planned.queryPlan, options);
  return {
    ...planned,
    clarification,
  };
}

export function runFinancialAnalysisAgent(analysisContext, responsePayload) {
  return evaluateFinancialRules(analysisContext, responsePayload);
}

export function orchestrateQuestion(question, options = {}) {
  return buildClarificationFromContext(question, options);
}

export default {
  runIntentAgent,
  runKnowledgeAgent,
  runAnalysisPlanner,
  buildClarificationFromContext,
  runFinancialAnalysisAgent,
  orchestrateQuestion,
};
