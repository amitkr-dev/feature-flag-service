import { RULE_OPERATORS, type RuleOperator } from '@ffs/shared';
import type { EvaluationCondition } from './types.js';

const SUPPORTED_OPERATORS = new Set<string>(RULE_OPERATORS);

function isNumeric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function evaluateCondition(
  condition: EvaluationCondition,
  attributes?: Record<string, unknown>,
): boolean {
  if (!attributes || !Object.prototype.hasOwnProperty.call(attributes, condition.attribute)) {
    return false;
  }

  const actual = attributes[condition.attribute];
  if (actual === undefined || actual === null) {
    return false;
  }

  if (!SUPPORTED_OPERATORS.has(condition.operator)) {
    return false;
  }

  const operator = condition.operator as RuleOperator;
  const target = condition.value;

  switch (operator) {
    case 'equals':
      return actual === target;
    case 'notEquals':
      return actual !== target;
    case 'in':
      return Array.isArray(target) && (target as unknown[]).includes(actual);
    case 'notIn':
      return Array.isArray(target) && !(target as unknown[]).includes(actual);
    case 'contains':
      return typeof actual === 'string' && typeof target === 'string' && actual.includes(target);
    case 'startsWith':
      return typeof actual === 'string' && typeof target === 'string' && actual.startsWith(target);
    case 'endsWith':
      return typeof actual === 'string' && typeof target === 'string' && actual.endsWith(target);
    case 'gt':
      return isNumeric(actual) && isNumeric(target) && actual > target;
    case 'lt':
      return isNumeric(actual) && isNumeric(target) && actual < target;
    default:
      return false;
  }
}

export function evaluateRuleConditions(
  conditions: EvaluationCondition[],
  attributes?: Record<string, unknown>,
): boolean {
  if (!Array.isArray(conditions) || conditions.length === 0) {
    return false;
  }
  return conditions.every((condition) => evaluateCondition(condition, attributes));
}
