import { getBucket } from './bucketing.js';
import { evaluateRuleConditions } from './operators.js';
import type { EvaluationReason, EvaluationResult, FlagConfig, UserContext } from './types.js';

function resolveOffResult(flagConfig: FlagConfig, reason: EvaluationReason): EvaluationResult {
  if (flagConfig.type === 'variant' && flagConfig.offVariantKey) {
    const offVariant = flagConfig.variants.find((v) => v.key === flagConfig.offVariantKey);
    if (offVariant) {
      return { value: offVariant.value, variant: offVariant.key, reason };
    }
  }
  return { value: flagConfig.defaultValue, variant: null, reason };
}

function resolveMatchedRuleResult(
  flagConfig: FlagConfig,
  rule: FlagConfig['rules'][number],
): EvaluationResult {
  if (rule.serveVariant) {
    const matchedVariant = flagConfig.variants.find((v) => v.key === rule.serveVariant);
    if (matchedVariant) {
      return { value: matchedVariant.value, variant: matchedVariant.key, reason: 'RULE_MATCH' };
    }
    if (rule.serveValue === undefined) {
      throw new Error(`Rule references unknown variant "${rule.serveVariant}"`);
    }
  }
  return { value: rule.serveValue, variant: null, reason: 'RULE_MATCH' };
}

function evaluateInternal(
  flagConfig: FlagConfig | null | undefined,
  userContext: UserContext | null | undefined,
  defaultValue: unknown,
): EvaluationResult {
  // 1. Flag missing or archived.
  if (!flagConfig || flagConfig.archived) {
    return { value: defaultValue, variant: null, reason: 'DEFAULT' };
  }

  // 2. Not enabled in this environment.
  if (!flagConfig.enabled) {
    return resolveOffResult(flagConfig, 'DISABLED');
  }

  const userKey = userContext?.key;
  const hasUserKey = typeof userKey === 'string' && userKey.length > 0;
  const bucket = hasUserKey ? getBucket(flagConfig.key, userKey) : null;

  // 3. Evaluate rules sorted by priority ascending; first matching rule decides.
  const sortedRules = [...flagConfig.rules].sort((a, b) => a.priority - b.priority);
  for (const rule of sortedRules) {
    if (evaluateRuleConditions(rule.conditions, userContext?.attributes)) {
      if (rule.rolloutPercentage !== null && rule.rolloutPercentage !== undefined) {
        if (bucket === null || bucket >= rule.rolloutPercentage) {
          // Outside rule-level rollout: skip to step 4 (do not evaluate later rules).
          break;
        }
      }
      return resolveMatchedRuleResult(flagConfig, rule);
    }
  }

  // 4. Flag rollout check (no user key => treated as outside rollout).
  if (bucket === null || bucket >= flagConfig.rolloutPercentage) {
    return resolveOffResult(flagConfig, 'DEFAULT');
  }

  if (flagConfig.type === 'boolean') {
    return { value: true, variant: null, reason: 'ROLLOUT' };
  }

  // 5. Variant flag: choose variant by cumulative weights using the same bucket number.
  let cumulativeWeight = 0;
  for (const variant of flagConfig.variants) {
    cumulativeWeight += variant.weight;
    if (bucket < cumulativeWeight) {
      return { value: variant.value, variant: variant.key, reason: 'VARIANT' };
    }
  }

  // 6. Fallback when no variant matched.
  return resolveOffResult(flagConfig, 'DEFAULT');
}

export function evaluate<T = unknown>(
  flagConfig: FlagConfig | null | undefined,
  userContext: UserContext | null | undefined,
  defaultValue: T,
): EvaluationResult<T> {
  try {
    return evaluateInternal(flagConfig, userContext, defaultValue) as EvaluationResult<T>;
  } catch {
    return { value: defaultValue, variant: null, reason: 'ERROR' };
  }
}
