import { describe, expect, it } from 'vitest';
import { evaluateCondition, evaluateRuleConditions } from '../../src/evaluation/operators.js';

describe('evaluateCondition operators', () => {
  it('equals: matches equal string/number/boolean values', () => {
    expect(
      evaluateCondition({ attribute: 'plan', operator: 'equals', value: 'pro' }, { plan: 'pro' }),
    ).toBe(true);
    expect(
      evaluateCondition({ attribute: 'seats', operator: 'equals', value: 5 }, { seats: 5 }),
    ).toBe(true);
    expect(
      evaluateCondition({ attribute: 'beta', operator: 'equals', value: true }, { beta: true }),
    ).toBe(true);
  });

  it('equals: rejects unequal values or type mismatches', () => {
    expect(
      evaluateCondition({ attribute: 'plan', operator: 'equals', value: 'pro' }, { plan: 'free' }),
    ).toBe(false);
    expect(
      evaluateCondition({ attribute: 'seats', operator: 'equals', value: 5 }, { seats: '5' }),
    ).toBe(false);
  });

  it('notEquals: matches unequal values', () => {
    expect(
      evaluateCondition(
        { attribute: 'plan', operator: 'notEquals', value: 'free' },
        { plan: 'pro' },
      ),
    ).toBe(true);
  });

  it('notEquals: rejects equal values', () => {
    expect(
      evaluateCondition(
        { attribute: 'plan', operator: 'notEquals', value: 'free' },
        { plan: 'free' },
      ),
    ).toBe(false);
  });

  it('in: matches values present in array', () => {
    expect(
      evaluateCondition(
        { attribute: 'country', operator: 'in', value: ['US', 'CA'] },
        { country: 'CA' },
      ),
    ).toBe(true);
  });

  it('in: rejects values absent from array', () => {
    expect(
      evaluateCondition(
        { attribute: 'country', operator: 'in', value: ['US', 'CA'] },
        { country: 'DE' },
      ),
    ).toBe(false);
  });

  it('notIn: matches values absent from array', () => {
    expect(
      evaluateCondition(
        { attribute: 'country', operator: 'notIn', value: ['US', 'CA'] },
        { country: 'DE' },
      ),
    ).toBe(true);
  });

  it('notIn: rejects values present in array', () => {
    expect(
      evaluateCondition(
        { attribute: 'country', operator: 'notIn', value: ['US', 'CA'] },
        { country: 'US' },
      ),
    ).toBe(false);
  });

  it('contains: matches substring', () => {
    expect(
      evaluateCondition(
        { attribute: 'email', operator: 'contains', value: '@acme.' },
        { email: 'alice@acme.com' },
      ),
    ).toBe(true);
  });

  it('contains: rejects missing substring or non-string attribute', () => {
    expect(
      evaluateCondition(
        { attribute: 'email', operator: 'contains', value: '@acme.' },
        { email: 'alice@other.com' },
      ),
    ).toBe(false);
    expect(
      evaluateCondition({ attribute: 'email', operator: 'contains', value: '12' }, { email: 123 }),
    ).toBe(false);
  });

  it('startsWith: matches prefix', () => {
    expect(
      evaluateCondition(
        { attribute: 'role', operator: 'startsWith', value: 'eng-' },
        { role: 'eng-lead' },
      ),
    ).toBe(true);
  });

  it('startsWith: rejects non-matching prefix', () => {
    expect(
      evaluateCondition(
        { attribute: 'role', operator: 'startsWith', value: 'eng-' },
        { role: 'pm-lead' },
      ),
    ).toBe(false);
  });

  it('endsWith: matches suffix', () => {
    expect(
      evaluateCondition(
        { attribute: 'email', operator: 'endsWith', value: '@acme.com' },
        { email: 'alice@acme.com' },
      ),
    ).toBe(true);
  });

  it('endsWith: rejects non-matching suffix', () => {
    expect(
      evaluateCondition(
        { attribute: 'email', operator: 'endsWith', value: '@acme.com' },
        { email: 'alice@acme.org' },
      ),
    ).toBe(false);
  });

  it('gt: matches strictly greater numeric values', () => {
    expect(evaluateCondition({ attribute: 'age', operator: 'gt', value: 18 }, { age: 21 })).toBe(
      true,
    );
  });

  it('gt: rejects equal or smaller numeric values', () => {
    expect(evaluateCondition({ attribute: 'age', operator: 'gt', value: 18 }, { age: 18 })).toBe(
      false,
    );
    expect(evaluateCondition({ attribute: 'age', operator: 'gt', value: 18 }, { age: 12 })).toBe(
      false,
    );
  });

  it('lt: matches strictly smaller numeric values', () => {
    expect(evaluateCondition({ attribute: 'age', operator: 'lt', value: 18 }, { age: 12 })).toBe(
      true,
    );
  });

  it('lt: rejects equal or larger numeric values', () => {
    expect(evaluateCondition({ attribute: 'age', operator: 'lt', value: 18 }, { age: 18 })).toBe(
      false,
    );
    expect(evaluateCondition({ attribute: 'age', operator: 'lt', value: 18 }, { age: 25 })).toBe(
      false,
    );
  });

  it('rejects non-numeric values for gt and lt', () => {
    expect(evaluateCondition({ attribute: 'age', operator: 'gt', value: 18 }, { age: '25' })).toBe(
      false,
    );
    expect(evaluateCondition({ attribute: 'age', operator: 'lt', value: 18 }, { age: NaN })).toBe(
      false,
    );
    expect(
      evaluateCondition({ attribute: 'age', operator: 'gt', value: 18 }, { age: Infinity }),
    ).toBe(false);
    expect(evaluateCondition({ attribute: 'age', operator: 'lt', value: 18 }, { age: true })).toBe(
      false,
    );
  });

  it('never matches missing, undefined, or null attributes (even for notEquals and notIn)', () => {
    expect(evaluateCondition({ attribute: 'plan', operator: 'equals', value: 'pro' }, {})).toBe(
      false,
    );
    expect(evaluateCondition({ attribute: 'plan', operator: 'notEquals', value: 'free' }, {})).toBe(
      false,
    );
    expect(
      evaluateCondition({ attribute: 'plan', operator: 'notIn', value: ['free'] }, undefined),
    ).toBe(false);
    expect(
      evaluateCondition(
        { attribute: 'plan', operator: 'notEquals', value: 'free' },
        { plan: undefined },
      ),
    ).toBe(false);
    expect(
      evaluateCondition({ attribute: 'plan', operator: 'notIn', value: ['free'] }, { plan: null }),
    ).toBe(false);
  });

  it('treats unknown operators at runtime as non-matching without crashing', () => {
    expect(
      evaluateCondition(
        { attribute: 'plan', operator: 'regexMatch', value: '.*' },
        { plan: 'pro' },
      ),
    ).toBe(false);
  });
});

describe('evaluateRuleConditions', () => {
  it('matches when all conditions succeed (AND)', () => {
    const conditions = [
      { attribute: 'plan', operator: 'equals' as const, value: 'pro' },
      { attribute: 'age', operator: 'gt' as const, value: 18 },
    ];
    expect(evaluateRuleConditions(conditions, { plan: 'pro', age: 25 })).toBe(true);
  });

  it('rejects when any condition fails (AND)', () => {
    const conditions = [
      { attribute: 'plan', operator: 'equals' as const, value: 'pro' },
      { attribute: 'age', operator: 'gt' as const, value: 18 },
    ];
    expect(evaluateRuleConditions(conditions, { plan: 'pro', age: 16 })).toBe(false);
    expect(evaluateRuleConditions(conditions, { plan: 'free', age: 25 })).toBe(false);
  });

  it('returns false for empty conditions array', () => {
    expect(evaluateRuleConditions([], { plan: 'pro' })).toBe(false);
  });
});
