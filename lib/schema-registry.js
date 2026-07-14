import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let cachedRegistry = null;

function loadCatalog() {
  const filePath = fileURLToPath(new URL('../schema_catalog.json', import.meta.url));
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function inferColumnRole(column = {}) {
  const name = String(column.real || '').toLowerCase();
  const type = String(column.type || '').toLowerCase();
  if (/month|date|year|period/.test(name)) return 'date';
  if (/amount|balance|value|income|revenue|cost|profit|expense|receivable/.test(name)) return 'measure';
  if (/dept|department|customer|company|subject|category|name/.test(name)) return 'dimension';
  if (/decimal|int|double|float/.test(type)) return 'measure';
  return 'other';
}

export function getSchemaRegistry() {
  if (cachedRegistry) return cachedRegistry;
  const catalog = loadCatalog();
  const tables = new Map();
  for (const table of catalog.tables || []) {
    const columnMap = new Map();
    for (const column of table.columns || []) {
      columnMap.set(column.real, {
        ...column,
        role: inferColumnRole(column),
      });
    }
    tables.set(table.real, {
      ...table,
      columns: table.columns || [],
      columnMap,
    });
  }
  cachedRegistry = {
    database: catalog.database,
    generatedAt: catalog.generatedAt,
    tables,
  };
  return cachedRegistry;
}

export function getTableSchema(tableName) {
  return getSchemaRegistry().tables.get(tableName) || null;
}

export function hasTable(tableName) {
  return !!getTableSchema(tableName);
}

export function hasColumn(tableName, columnName) {
  const table = getTableSchema(tableName);
  return !!table?.columnMap?.has(columnName);
}

export function validateMetricPhysicalDefinition(metricDefinition) {
  if (!metricDefinition) {
    return {
      ok: false,
      errorCode: 'METRIC_MAPPING_MISS',
      message: 'missing metric definition',
    };
  }

  const sourceTable = metricDefinition.sourceTable;
  if (!sourceTable || !hasTable(sourceTable)) {
    return {
      ok: false,
      errorCode: 'SCHEMA_TABLE_MISSING',
      message: `table not found: ${sourceTable || 'unknown'}`,
    };
  }

  const requiredColumns = [
    metricDefinition.physicalColumn,
    metricDefinition.valueColumn,
    metricDefinition.subjectColumn,
    ...Object.keys(metricDefinition.fixedFilters || {}),
  ].filter(Boolean);

  for (const column of requiredColumns) {
    if (!hasColumn(sourceTable, column)) {
      return {
        ok: false,
        errorCode: 'SCHEMA_COLUMN_MISSING',
        message: `column not found: ${sourceTable}.${column}`,
      };
    }
  }

  return {
    ok: true,
    errorCode: null,
    message: 'ok',
  };
}

export default {
  getSchemaRegistry,
  getTableSchema,
  hasTable,
  hasColumn,
  validateMetricPhysicalDefinition,
};
