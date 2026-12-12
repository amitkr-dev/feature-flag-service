import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { RefreshCw } from 'lucide-react';
import type { DashboardApiClient } from '../../api/client';
import { useAsyncData } from '../../hooks/useAsyncData';
import type { EnvironmentSummary } from '../../types/api';
import { EmptyState } from '../common/EmptyState';
import { ErrorBanner, LoadingSpinner } from '../common/StatusFeedback';

type RangePreset = '7d' | '30d' | 'all';

interface FlagStatsPanelProps {
  api: DashboardApiClient;
  flagId: string;
  environment: EnvironmentSummary;
}

function computeFromDate(range: RangePreset): string | undefined {
  if (range === 'all') return undefined;
  const days = range === '7d' ? 7 : 30;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

export function FlagStatsPanel({ api, flagId, environment }: FlagStatsPanelProps) {
  const [range, setRange] = useState<RangePreset>('30d');
  const [scopeToEnv, setScopeToEnv] = useState(true);

  const { data, loading, error, reload } = useAsyncData(
    () =>
      api.getFlagStats(flagId, {
        env: scopeToEnv ? environment.id : undefined,
        from: computeFromDate(range),
      }),
    [api, flagId, environment.id, scopeToEnv, range],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-600">Window:</span>
          {(['7d', '30d', 'all'] as const).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setRange(preset)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                range === preset
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {preset === '7d' ? 'Last 7 days' : preset === '30d' ? 'Last 30 days' : 'All time'}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={scopeToEnv}
              onChange={(e) => setScopeToEnv(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            Only {environment.key}
          </label>
          <button
            type="button"
            onClick={() => void reload()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {loading && !data ? (
        <LoadingSpinner label="Loading evaluation stats..." />
      ) : error ? (
        <ErrorBanner message={error} onRetry={() => void reload()} />
      ) : !data || data.totalEvaluations === 0 ? (
        <EmptyState
          title="No evaluation analytics yet"
          description="Evaluations recorded through /v1/evaluate and /v1/evaluate/all will appear here."
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Total Evaluations</div>
              <div className="mt-1 text-2xl font-semibold text-slate-900">
                {data.totalEvaluations.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Top Reason</div>
              <div className="mt-1 font-mono text-lg font-semibold text-indigo-700">
                {data.byReason[0]?.reason ?? '—'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Top Variant / Bucket</div>
              <div className="mt-1 font-mono text-lg font-semibold text-slate-900">
                {data.byVariant[0]?.variant ?? '—'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="mb-4 text-sm font-semibold text-slate-900">Evaluations per Day</h3>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.byDay}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Line
                      type="monotone"
                      dataKey="count"
                      name="Evaluations"
                      stroke="#4f46e5"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="mb-4 text-sm font-semibold text-slate-900">Variant Distribution</h3>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.byVariant}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="variant" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="count" name="Evaluations" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Breakdown by Reason</h3>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-6">
              {data.byReason.map((item) => (
                <div
                  key={item.reason}
                  className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2"
                >
                  <div className="font-mono text-[11px] font-medium text-slate-500">
                    {item.reason}
                  </div>
                  <div className="mt-0.5 text-base font-semibold text-slate-900">
                    {item.count.toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
