import type { RuleCondition, RuleOperator } from '@ffs/shared';

export type EvaluationReason =
  'DISABLED' | 'RULE_MATCH' | 'ROLLOUT' | 'VARIANT' | 'DEFAULT' | 'ERROR';

export interface EvaluationResult<T = unknown> {
  value: T;
  variant: string | null;
  reason: EvaluationReason;
}

export interface UserContext {
  key?: string;
  attributes?: Record<string, unknown>;
}

export interface EvaluationVariant {
  key: string;
  value: unknown;
  weight: number;
}

export type EvaluationCondition = Omit<RuleCondition, 'operator'> & {
  operator: RuleOperator | (string & {});
};

export interface EvaluationRule {
  priority: number;
  conditions: EvaluationCondition[];
  serveValue?: unknown;
  serveVariant?: string | null;
  rolloutPercentage?: number | null;
}

export interface FlagConfig {
  key: string;
  type: 'boolean' | 'variant';
  archived: boolean;
  defaultValue: unknown;
  offVariantKey?: string | null;
  enabled: boolean;
  rolloutPercentage: number;
  variants: EvaluationVariant[];
  rules: EvaluationRule[];
}
