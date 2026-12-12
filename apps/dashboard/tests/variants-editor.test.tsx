import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { VariantsEditor, type DraftVariant } from '../src/components/variants/VariantsEditor';

function VariantsHarness() {
  const [variants, setVariants] = useState<DraftVariant[]>([
    { id: 'v1', key: 'control', valueText: 'control', weight: '60' },
    { id: 'v2', key: 'treatment', valueText: 'treatment', weight: '40' },
  ]);
  return <VariantsEditor variants={variants} onChange={setVariants} />;
}

describe('VariantsEditor weight validation', () => {
  it('shows live total weight and displays error when weights do not sum to 100', async () => {
    const user = userEvent.setup();
    render(<VariantsHarness />);

    expect(screen.getByTestId('variants-weight-total')).toHaveTextContent('Total: 100% / 100%');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const weight2 = screen.getByLabelText('Variant 2 weight');
    await user.clear(weight2);
    await user.type(weight2, '30');

    expect(screen.getByTestId('variants-weight-total')).toHaveTextContent('Total: 90% / 100%');
    expect(screen.getByRole('alert')).toHaveTextContent(/sum to 100/i);
  });
});
