import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  draftRulesToApiInputs,
  RuleBuilder,
  type DraftRule,
} from '../src/components/rules/RuleBuilder';

function RuleBuilderHarness({ initial }: { initial: DraftRule[] }) {
  const [rules, setRules] = useState<DraftRule[]>(initial);
  const [errors, setErrors] = useState<string[]>([]);

  return (
    <div>
      <RuleBuilder
        rules={rules}
        flagType="boolean"
        variants={[]}
        errors={errors}
        onChange={setRules}
      />
      <button
        type="button"
        onClick={() => {
          const parsed = draftRulesToApiInputs(rules, 'boolean');
          setErrors(parsed.errors);
        }}
      >
        Validate Rules
      </button>
    </div>
  );
}

describe('RuleBuilder and rule validation', () => {
  it('adds rules, reorders them with up/down buttons, and validates operator inputs via @ffs/shared', async () => {
    const user = userEvent.setup();
    render(
      <RuleBuilderHarness
        initial={[
          {
            id: 'r1',
            conditions: [{ attribute: 'country', operator: 'equals', valueText: 'US' }],
            serveType: 'value',
            serveValueText: 'true',
            serveVariant: '',
            rolloutPercentage: '',
          },
          {
            id: 'r2',
            conditions: [{ attribute: 'age', operator: 'gt', valueText: '21' }],
            serveType: 'value',
            serveValueText: 'true',
            serveVariant: '',
            rolloutPercentage: '',
          },
        ]}
      />,
    );

    const attrInputs = () =>
      screen.getAllByPlaceholderText('attribute (e.g. country)') as HTMLInputElement[];

    expect(attrInputs().map((i) => i.value)).toEqual(['country', 'age']);

    // Move Rule 2 up -> order becomes ['age', 'country'].
    await user.click(screen.getByRole('button', { name: 'Move rule 2 up' }));
    expect(attrInputs().map((i) => i.value)).toEqual(['age', 'country']);

    // Change rule 1 (age gt) value to non-numeric -> validation shows error from @ffs/shared.
    const valInputs = screen.getAllByLabelText(/condition 1 value/) as HTMLInputElement[];
    await user.clear(valInputs[0]!);
    await user.type(valInputs[0]!, 'not-a-number');
    await user.click(screen.getByRole('button', { name: 'Validate Rules' }));

    expect(screen.getByRole('alert')).toHaveTextContent(/numeric value/i);
  });
});
