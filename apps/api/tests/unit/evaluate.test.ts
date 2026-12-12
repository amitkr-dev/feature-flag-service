import { describe, expect, it } from 'vitest';
import { getBucket } from '../../src/evaluation/bucketing.js';
import { evaluate } from '../../src/evaluation/evaluate.js';
import type { FlagConfig } from '../../src/evaluation/types.js';

function makeBooleanFlag(overrides: Partial<FlagConfig> = {}): FlagConfig {
  return {
    key: 'new-checkout',
    type: 'boolean',
    archived: false,
    defaultValue: false,
    enabled: true,
    rolloutPercentage: 100,
    variants: [],
    rules: [],
    ...overrides,
  };
}

function makeVariantFlag(overrides: Partial<FlagConfig> = {}): FlagConfig {
  return {
    key: 'pricing-experiment',
    type: 'variant',
    archived: false,
    defaultValue: 'fallback-default',
    offVariantKey: 'control',
    enabled: true,
    rolloutPercentage: 100,
    variants: [
      { key: 'control', value: { tier: 'control' }, weight: 50 },
      { key: 'pro', value: { tier: 'pro' }, weight: 30 },
      { key: 'enterprise', value: { tier: 'enterprise' }, weight: 20 },
    ],
    rules: [],
    ...overrides,
  };
}

describe('evaluate', () => {
  it('returns passed defaultValue with DEFAULT when flagConfig is missing', () => {
    expect(evaluate(null, { key: 'user-1' }, 'safe-fallback')).toEqual({
      value: 'safe-fallback',
      variant: null,
      reason: 'DEFAULT',
    });
    expect(evaluate(undefined, { key: 'user-1' }, false)).toEqual({
      value: false,
      variant: null,
      reason: 'DEFAULT',
    });
  });

  it('returns passed defaultValue with DEFAULT when flag is archived', () => {
    const flag = makeBooleanFlag({ archived: true, enabled: true, defaultValue: true });
    expect(evaluate(flag, { key: 'user-1' }, false)).toEqual({
      value: false,
      variant: null,
      reason: 'DEFAULT',
    });
  });

  it('returns flag defaultValue with DISABLED for disabled boolean flags', () => {
    const flag = makeBooleanFlag({
      enabled: false,
      defaultValue: false,
      rules: [
        {
          priority: 0,
          conditions: [{ attribute: 'plan', operator: 'equals', value: 'pro' }],
          serveValue: true,
        },
      ],
    });
    expect(evaluate(flag, { key: 'user-1', attributes: { plan: 'pro' } }, true)).toEqual({
      value: false,
      variant: null,
      reason: 'DISABLED',
    });
  });

  it('returns offVariantKey variant with DISABLED for disabled variant flags', () => {
    const flag = makeVariantFlag({ enabled: false, offVariantKey: 'control' });
    expect(evaluate(flag, { key: 'user-1' }, null)).toEqual({
      value: { tier: 'control' },
      variant: 'control',
      reason: 'DISABLED',
    });
  });

  it('returns flag defaultValue with DISABLED when variant flag has no offVariantKey', () => {
    const flag = makeVariantFlag({ enabled: false, offVariantKey: null });
    expect(evaluate(flag, { key: 'user-1' }, 'caller-default')).toEqual({
      value: 'fallback-default',
      variant: null,
      reason: 'DISABLED',
    });
  });

  it('evaluates rules in ascending priority order and picks first matching rule', () => {
    const flag = makeBooleanFlag({
      rolloutPercentage: 0,
      rules: [
        {
          priority: 20,
          conditions: [{ attribute: 'country', operator: 'equals', value: 'US' }],
          serveValue: false,
        },
        {
          priority: 5,
          conditions: [{ attribute: 'plan', operator: 'equals', value: 'enterprise' }],
          serveValue: true,
        },
      ],
    });

    expect(
      evaluate(flag, { key: 'user-1', attributes: { country: 'US', plan: 'enterprise' } }, false),
    ).toEqual({
      value: true,
      variant: null,
      reason: 'RULE_MATCH',
    });
  });

  it('returns variant value and key when a rule matches with serveVariant', () => {
    const flag = makeVariantFlag({
      rolloutPercentage: 0,
      rules: [
        {
          priority: 1,
          conditions: [{ attribute: 'email', operator: 'endsWith', value: '@vip.com' }],
          serveVariant: 'enterprise',
        },
      ],
    });

    expect(evaluate(flag, { key: 'user-1', attributes: { email: 'ceo@vip.com' } }, null)).toEqual({
      value: { tier: 'enterprise' },
      variant: 'enterprise',
      reason: 'RULE_MATCH',
    });
  });

  it('handles rule-level rolloutPercentage: inside returns RULE_MATCH, outside skips to step 4 without trying later rules', () => {
    let insideUser = '';
    let outsideUser = '';
    for (let i = 0; i < 500; i++) {
      const candidate = `user-${i}`;
      const bucket = getBucket('rule-rollout-flag', candidate);
      if (bucket < 20 && !insideUser) insideUser = candidate;
      if (bucket >= 20 && !outsideUser) outsideUser = candidate;
      if (insideUser && outsideUser) break;
    }

    const flag = makeBooleanFlag({
      key: 'rule-rollout-flag',
      rolloutPercentage: 0,
      rules: [
        {
          priority: 1,
          conditions: [{ attribute: 'country', operator: 'equals', value: 'US' }],
          serveValue: true,
          rolloutPercentage: 20,
        },
        {
          priority: 2,
          conditions: [{ attribute: 'country', operator: 'equals', value: 'US' }],
          serveValue: true,
        },
      ],
    });

    expect(evaluate(flag, { key: insideUser, attributes: { country: 'US' } }, false)).toEqual({
      value: true,
      variant: null,
      reason: 'RULE_MATCH',
    });

    // Outside rule rollout must skip later rule #2 and proceed to step 4 (flag rollout = 0 => DEFAULT).
    expect(evaluate(flag, { key: outsideUser, attributes: { country: 'US' } }, false)).toEqual({
      value: false,
      variant: null,
      reason: 'DEFAULT',
    });
  });

  it('treats missing userKey in rule-level rollout as outside and skips to step 4', () => {
    const flag = makeBooleanFlag({
      rolloutPercentage: 100,
      rules: [
        {
          priority: 1,
          conditions: [{ attribute: 'plan', operator: 'equals', value: 'pro' }],
          serveValue: true,
          rolloutPercentage: 50,
        },
        {
          priority: 2,
          conditions: [{ attribute: 'plan', operator: 'equals', value: 'pro' }],
          serveValue: true,
        },
      ],
    });

    expect(evaluate(flag, { attributes: { plan: 'pro' } }, false)).toEqual({
      value: false,
      variant: null,
      reason: 'DEFAULT',
    });
  });

  it('returns the same result deterministically for the same user', () => {
    const flag = makeBooleanFlag({ rolloutPercentage: 50 });
    const first = evaluate(flag, { key: 'steady-user' }, false);
    for (let i = 0; i < 20; i++) {
      expect(evaluate(flag, { key: 'steady-user' }, false)).toEqual(first);
    }
  });

  it('keeps every original 10% user when boolean rollout rises from 10% to 20%', () => {
    const flag10 = makeBooleanFlag({ key: 'ramp-flag', rolloutPercentage: 10 });
    const flag20 = makeBooleanFlag({ key: 'ramp-flag', rolloutPercentage: 20 });

    const originalUsers: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const userKey = `user-${i}`;
      const res10 = evaluate(flag10, { key: userKey }, false);
      if (res10.value === true) {
        expect(res10.reason).toBe('ROLLOUT');
        originalUsers.push(userKey);
      }
    }

    expect(originalUsers.length).toBeGreaterThan(100);
    for (const userKey of originalUsers) {
      expect(evaluate(flag20, { key: userKey }, false)).toEqual({
        value: true,
        variant: null,
        reason: 'ROLLOUT',
      });
    }
  });

  it('distributes variant weights 50/30/20 over 10,000 users within 2 percentage points', () => {
    const flag = makeVariantFlag({ key: 'variant-ratio-test', rolloutPercentage: 100 });
    const counts = new Map<string | null, number>();

    for (let i = 0; i < 10_000; i++) {
      const res = evaluate(flag, { key: `user-${i}` }, null);
      expect(res.reason).toBe('VARIANT');
      counts.set(res.variant, (counts.get(res.variant) ?? 0) + 1);
    }

    const pct = (key: string) => ((counts.get(key) ?? 0) / 10_000) * 100;
    expect(pct('control')).toBeGreaterThanOrEqual(48);
    expect(pct('control')).toBeLessThanOrEqual(52);
    expect(pct('pro')).toBeGreaterThanOrEqual(28);
    expect(pct('pro')).toBeLessThanOrEqual(32);
    expect(pct('enterprise')).toBeGreaterThanOrEqual(18);
    expect(pct('enterprise')).toBeLessThanOrEqual(22);
  });

  it('returns offVariantKey with DEFAULT when variant flag is outside rolloutPercentage', () => {
    const flag = makeVariantFlag({ rolloutPercentage: 0, offVariantKey: 'control' });
    expect(evaluate(flag, { key: 'user-1' }, null)).toEqual({
      value: { tier: 'control' },
      variant: 'control',
      reason: 'DEFAULT',
    });
  });

  it('never buckets users without a key: rollout returns off value (DEFAULT) while targeting rules still run', () => {
    const flag = makeBooleanFlag({
      rolloutPercentage: 100,
      rules: [
        {
          priority: 1,
          conditions: [{ attribute: 'country', operator: 'equals', value: 'IN' }],
          serveValue: true,
        },
      ],
    });

    // No key + no matching rule => DEFAULT (outside rollout)
    expect(evaluate(flag, { attributes: { country: 'US' } }, false)).toEqual({
      value: false,
      variant: null,
      reason: 'DEFAULT',
    });
    expect(evaluate(flag, { key: '', attributes: { country: 'US' } }, false)).toEqual({
      value: false,
      variant: null,
      reason: 'DEFAULT',
    });

    // No key + matching rule => RULE_MATCH
    expect(evaluate(flag, { attributes: { country: 'IN' } }, false)).toEqual({
      value: true,
      variant: null,
      reason: 'RULE_MATCH',
    });
  });

  it('never throws on internal errors and returns passed defaultValue with reason ERROR', () => {
    const brokenFlag = {
      key: 'broken',
      type: 'boolean',
      archived: false,
      defaultValue: false,
      enabled: true,
      rolloutPercentage: 100,
      variants: [],
      get rules() {
        throw new Error('corrupted state');
      },
    } as unknown as FlagConfig;

    expect(evaluate(brokenFlag, { key: 'user-1' }, 'safe-default')).toEqual({
      value: 'safe-default',
      variant: null,
      reason: 'ERROR',
    });
  });
});
