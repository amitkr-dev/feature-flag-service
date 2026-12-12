import { RULE_OPERATORS, ruleInputSchema } from '@ffs/shared';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { FlagRuleDto, FlagVariantDto, RuleInput, RuleOperator } from '../../types/api';

export interface DraftCondition {
  attribute: string;
  operator: RuleOperator;
  valueText: string;
}

export interface DraftRule {
  id: string;
  conditions: DraftCondition[];
  serveType: 'value' | 'variant';
  serveValueText: string;
  serveVariant: string;
  rolloutPercentage: string;
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createEmptyCondition(): DraftCondition {
  return { attribute: '', operator: 'equals', valueText: '' };
}

export function createEmptyRule(
  flagType: 'boolean' | 'variant',
  variants: FlagVariantDto[],
): DraftRule {
  const firstVariant = variants[0]?.key ?? '';
  const useVariant = flagType === 'variant' && firstVariant.length > 0;
  return {
    id: makeId(),
    conditions: [createEmptyCondition()],
    serveType: useVariant ? 'variant' : 'value',
    serveValueText: flagType === 'boolean' ? 'true' : '',
    serveVariant: firstVariant,
    rolloutPercentage: '',
  };
}

function formatConditionValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(', ');
  }
  return value === undefined || value === null ? '' : String(value);
}

function formatServeValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  return JSON.stringify(value);
}

export function apiRulesToDrafts(
  rules: FlagRuleDto[] | undefined,
  flagType: 'boolean' | 'variant',
): DraftRule[] {
  if (!rules || rules.length === 0) return [];
  return [...rules]
    .sort((a, b) => a.priority - b.priority)
    .map((rule) => ({
      id: rule.id || makeId(),
      conditions: rule.conditions.map((c) => ({
        attribute: c.attribute,
        operator: c.operator,
        valueText: formatConditionValue(c.value),
      })),
      serveType: rule.serveVariant ? 'variant' : 'value',
      serveValueText:
        rule.serveValue !== undefined && rule.serveValue !== null
          ? formatServeValue(rule.serveValue)
          : flagType === 'boolean'
            ? 'true'
            : '',
      serveVariant: rule.serveVariant ?? '',
      rolloutPercentage:
        rule.rolloutPercentage !== null && rule.rolloutPercentage !== undefined
          ? String(rule.rolloutPercentage)
          : '',
    }));
}

function parseScalarToken(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
    return Number(trimmed);
  }
  return trimmed;
}

function parseConditionValue(operator: RuleOperator, raw: string): unknown {
  if (operator === 'in' || operator === 'notIn') {
    const items = raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map(parseScalarToken);
    return items;
  }
  if (operator === 'gt' || operator === 'lt') {
    const trimmed = raw.trim();
    const num = Number(trimmed);
    return trimmed !== '' && Number.isFinite(num) ? num : trimmed;
  }
  if (operator === 'contains' || operator === 'startsWith' || operator === 'endsWith') {
    return raw;
  }
  return parseScalarToken(raw);
}

function parseServeValue(raw: string, flagType: 'boolean' | 'variant'): unknown {
  const trimmed = raw.trim();
  if (flagType === 'boolean') {
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    return trimmed;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

export function draftRulesToApiInputs(
  drafts: DraftRule[],
  flagType: 'boolean' | 'variant',
): { rules: RuleInput[]; errors: string[] } {
  const rules: RuleInput[] = [];
  const errors: string[] = [];

  for (const [ruleIdx, draft] of drafts.entries()) {
    const label = `Rule #${ruleIdx + 1}`;
    const rolloutTrimmed = draft.rolloutPercentage.trim();
    const rolloutPercentage = rolloutTrimmed === '' ? null : Number(rolloutTrimmed);

    if (
      rolloutPercentage !== null &&
      (!Number.isInteger(rolloutPercentage) || rolloutPercentage < 0 || rolloutPercentage > 100)
    ) {
      errors.push(`${label}: rollout percentage must be an integer between 0 and 100`);
      continue;
    }

    const candidate: Record<string, unknown> = {
      priority: ruleIdx,
      conditions: draft.conditions.map((c) => ({
        attribute: c.attribute.trim(),
        operator: c.operator,
        value: parseConditionValue(c.operator, c.valueText),
      })),
      rolloutPercentage,
    };

    if (draft.serveType === 'variant') {
      candidate.serveVariant = draft.serveVariant.trim() || null;
    } else {
      const serveVal = parseServeValue(draft.serveValueText, flagType);
      if (flagType === 'boolean' && typeof serveVal !== 'boolean') {
        errors.push(`${label}: boolean flags must serve true or false`);
        continue;
      }
      candidate.serveValue = serveVal;
    }

    const parsed = ruleInputSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push(`${label}: ${issue.message}`);
      }
      continue;
    }

    rules.push(parsed.data);
  }

  return { rules, errors };
}

interface RuleBuilderProps {
  rules: DraftRule[];
  flagType: 'boolean' | 'variant';
  variants: FlagVariantDto[];
  errors: string[];
  onChange: (nextRules: DraftRule[]) => void;
}

export function RuleBuilder({ rules, flagType, variants, errors, onChange }: RuleBuilderProps) {
  const moveRule = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= rules.length) return;
    const next = [...rules];
    const current = next[index]!;
    next[index] = next[target]!;
    next[target] = current;
    onChange(next);
  };

  const updateRule = (index: number, patch: Partial<DraftRule>) => {
    onChange(rules.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const removeRule = (index: number) => {
    onChange(rules.filter((_, i) => i !== index));
  };

  const addCondition = (ruleIndex: number) => {
    const rule = rules[ruleIndex];
    if (!rule) return;
    updateRule(ruleIndex, { conditions: [...rule.conditions, createEmptyCondition()] });
  };

  const updateCondition = (
    ruleIndex: number,
    condIndex: number,
    patch: Partial<DraftCondition>,
  ) => {
    const rule = rules[ruleIndex];
    if (!rule) return;
    updateRule(ruleIndex, {
      conditions: rule.conditions.map((c, i) => (i === condIndex ? { ...c, ...patch } : c)),
    });
  };

  const removeCondition = (ruleIndex: number, condIndex: number) => {
    const rule = rules[ruleIndex];
    if (!rule || rule.conditions.length <= 1) return;
    updateRule(ruleIndex, {
      conditions: rule.conditions.filter((_, i) => i !== condIndex),
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Targeting Rules</h3>
          <p className="text-xs text-slate-500">
            Evaluated top-to-bottom. Conditions inside a rule use AND logic.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onChange([...rules, createEmptyRule(flagType, variants)])}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Rule
        </button>
      </div>

      {errors.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
        >
          <ul className="list-disc space-y-0.5 pl-4">
            {errors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {rules.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
          No targeting rules configured. Evaluation falls through to percentage rollout.
        </p>
      ) : (
        <div className="space-y-3">
          {rules.map((rule, ruleIdx) => (
            <div
              key={rule.id}
              className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Rule #{ruleIdx + 1}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={ruleIdx === 0}
                    onClick={() => moveRule(ruleIdx, -1)}
                    aria-label={`Move rule ${ruleIdx + 1} up`}
                    className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={ruleIdx === rules.length - 1}
                    onClick={() => moveRule(ruleIdx, 1)}
                    aria-label={`Move rule ${ruleIdx + 1} down`}
                    className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeRule(ruleIdx)}
                    aria-label={`Delete rule ${ruleIdx + 1}`}
                    className="ml-1 rounded border border-rose-200 p-1 text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {rule.conditions.map((cond, condIdx) => (
                  <div
                    key={condIdx}
                    className="grid grid-cols-1 gap-2 sm:grid-cols-12 sm:items-center"
                  >
                    <input
                      type="text"
                      placeholder="attribute (e.g. country)"
                      aria-label={`Rule ${ruleIdx + 1} condition ${condIdx + 1} attribute`}
                      value={cond.attribute}
                      onChange={(e) =>
                        updateCondition(ruleIdx, condIdx, { attribute: e.target.value })
                      }
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none sm:col-span-4"
                    />
                    <select
                      aria-label={`Rule ${ruleIdx + 1} condition ${condIdx + 1} operator`}
                      value={cond.operator}
                      onChange={(e) =>
                        updateCondition(ruleIdx, condIdx, {
                          operator: e.target.value as RuleOperator,
                        })
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none sm:col-span-3"
                    >
                      {RULE_OPERATORS.map((op) => (
                        <option key={op} value={op}>
                          {op}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder={
                        cond.operator === 'in' || cond.operator === 'notIn'
                          ? 'comma-separated (US, CA)'
                          : 'value'
                      }
                      aria-label={`Rule ${ruleIdx + 1} condition ${condIdx + 1} value`}
                      value={cond.valueText}
                      onChange={(e) =>
                        updateCondition(ruleIdx, condIdx, { valueText: e.target.value })
                      }
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none sm:col-span-4"
                    />
                    <div className="flex justify-end sm:col-span-1">
                      <button
                        type="button"
                        disabled={rule.conditions.length <= 1}
                        onClick={() => removeCondition(ruleIdx, condIdx)}
                        aria-label={`Remove condition ${condIdx + 1}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600 disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => addCondition(ruleIdx)}
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                <Plus className="h-3 w-3" />
                Add condition (AND)
              </button>

              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    Serve Mode
                  </label>
                  <select
                    value={rule.serveType}
                    disabled={flagType === 'boolean' || variants.length === 0}
                    onChange={(e) =>
                      updateRule(ruleIdx, { serveType: e.target.value as 'value' | 'variant' })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-50"
                  >
                    <option value="value">Direct Value</option>
                    {flagType === 'variant' && variants.length > 0 && (
                      <option value="variant">Variant</option>
                    )}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {rule.serveType === 'variant' ? 'Serve Variant' : 'Serve Value'}
                  </label>
                  {rule.serveType === 'variant' ? (
                    <select
                      aria-label={`Rule ${ruleIdx + 1} serve variant`}
                      value={rule.serveVariant}
                      onChange={(e) => updateRule(ruleIdx, { serveVariant: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      {variants.map((v) => (
                        <option key={v.key} value={v.key}>
                          {v.key}
                        </option>
                      ))}
                    </select>
                  ) : flagType === 'boolean' ? (
                    <select
                      aria-label={`Rule ${ruleIdx + 1} serve value`}
                      value={rule.serveValueText === 'false' ? 'false' : 'true'}
                      onChange={(e) => updateRule(ruleIdx, { serveValueText: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      aria-label={`Rule ${ruleIdx + 1} serve value`}
                      placeholder="JSON or string"
                      value={rule.serveValueText}
                      onChange={(e) => updateRule(ruleIdx, { serveValueText: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    Rule Rollout % (optional)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    placeholder="100 (all matched)"
                    aria-label={`Rule ${ruleIdx + 1} rollout percentage`}
                    value={rule.rolloutPercentage}
                    onChange={(e) => updateRule(ruleIdx, { rolloutPercentage: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
