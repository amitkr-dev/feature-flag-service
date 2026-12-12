import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DashboardApiClient } from '../src/api/client';
import { FlagStatsPanel } from '../src/components/charts/FlagStatsPanel';

describe('FlagStatsPanel', () => {
  it('loads and displays flag evaluation metrics and reason breakdown', async () => {
    const mockApi = {
      getFlagStats: vi.fn(async () => ({
        flagId: 'flag-1',
        environmentId: 'env-1',
        totalEvaluations: 42,
        byReason: [
          { reason: 'VARIANT', count: 30 },
          { reason: 'RULE_MATCH', count: 12 },
        ],
        byVariant: [
          { variant: 'blue', count: 30 },
          { variant: 'green', count: 12 },
        ],
        byDay: [{ date: '2026-12-12', count: 42 }],
      })),
    } as unknown as DashboardApiClient;

    render(
      <FlagStatsPanel
        api={mockApi}
        flagId="flag-1"
        environment={{
          id: 'env-1',
          projectId: 'proj-1',
          key: 'development',
          name: 'Development',
          createdAt: '',
          updatedAt: '',
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('42')).toBeInTheDocument();
    });

    expect(screen.getByText('Evaluations per Day')).toBeInTheDocument();
    expect(screen.getByText('Variant Distribution')).toBeInTheDocument();
    expect(screen.getByText('Breakdown by Reason')).toBeInTheDocument();
    expect(screen.getAllByText('VARIANT').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('30')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
  });
});
