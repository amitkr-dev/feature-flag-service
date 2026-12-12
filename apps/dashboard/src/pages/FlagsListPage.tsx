import { useState } from 'react';
import { Archive, Plus, Search, SlidersHorizontal } from 'lucide-react';
import type { CreateFlagPayload, DashboardApiClient } from '../api/client';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { EmptyState } from '../components/common/EmptyState';
import { ErrorBanner, LoadingSpinner } from '../components/common/StatusFeedback';
import { CreateFlagModal } from '../components/flags/CreateFlagModal';
import { useAsyncData } from '../hooks/useAsyncData';
import type { ToastKind } from '../hooks/useToast';
import type { EnvironmentSummary, FlagDto } from '../types/api';

interface FlagsListPageProps {
  api: DashboardApiClient;
  projectId: string;
  environment: EnvironmentSummary;
  onSelectFlag: (flagId: string) => void;
  showToast: (message: string, kind?: ToastKind) => void;
}

export function FlagsListPage({
  api,
  projectId,
  environment,
  onSelectFlag,
  showToast,
}: FlagsListPageProps) {
  const [search, setSearch] = useState('');
  const [archivedFilter, setArchivedFilter] = useState<'false' | 'true' | 'all'>('false');
  const [createOpen, setCreateOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<FlagDto | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const { data, loading, error, reload } = useAsyncData(
    () =>
      api.listFlags(projectId, {
        search: search.trim() || undefined,
        archived: archivedFilter,
        page: 1,
        pageSize: 50,
      }),
    [api, projectId, search, archivedFilter],
  );

  const handleToggle = async (flag: FlagDto) => {
    setTogglingId(flag.id);
    try {
      const res = await api.toggleFlag(flag.id, environment.id);
      showToast(
        `${flag.key} is now ${res.state.enabled ? 'enabled' : 'disabled'} in ${environment.key}`,
        'success',
      );
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to toggle flag', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleArchive = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      await api.archiveFlag(archiveTarget.id);
      showToast(`Archived "${archiveTarget.key}"`, 'success');
      setArchiveTarget(null);
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to archive flag', 'error');
    } finally {
      setArchiving(false);
    }
  };

  const handleCreate = async (payload: CreateFlagPayload) => {
    await api.createFlag(projectId, payload);
    showToast(`Created flag "${payload.key}"`, 'success');
    await reload();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Feature Flags</h1>
          <p className="text-sm text-slate-500">
            Showing states for <span className="font-medium text-slate-700">{environment.key}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          <Plus className="h-4 w-4" />
          Create Flag
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search flags by key or name..."
            className="w-full rounded-lg border border-slate-300 py-1.5 pl-9 pr-3 text-sm focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="archived-filter" className="text-xs font-medium text-slate-600">
            Status:
          </label>
          <select
            id="archived-filter"
            value={archivedFilter}
            onChange={(e) => setArchivedFilter(e.target.value as 'false' | 'true' | 'all')}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700"
          >
            <option value="false">Active</option>
            <option value="true">Archived</option>
            <option value="all">All</option>
          </select>
        </div>
      </div>

      {loading && !data ? (
        <LoadingSpinner label="Loading flags..." />
      ) : error ? (
        <ErrorBanner message={error} onRetry={() => void reload()} />
      ) : !data || data.flags.length === 0 ? (
        <EmptyState
          title="No feature flags found"
          description={
            search
              ? 'Try clearing your search filter or switching archived status.'
              : 'Create your first feature flag to start targeting users.'
          }
          action={
            !search && archivedFilter === 'false' ? (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700"
              >
                <Plus className="h-4 w-4" />
                Create Flag
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Flag
                </th>
                <th className="hidden px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 md:table-cell">
                  Type
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {environment.key} Rollout
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Enabled
                </th>
                <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.flags.map((flag) => {
                const envState = flag.states.find((s) => s.environmentId === environment.id);
                const enabled = envState?.enabled ?? false;
                const rollout = envState?.rolloutPercentage ?? 0;

                return (
                  <tr key={flag.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => onSelectFlag(flag.id)}
                        className="text-left group"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-900 group-hover:text-indigo-600">
                            {flag.name}
                          </span>
                          {flag.archived && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-800">
                              Archived
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-xs text-slate-500">{flag.key}</div>
                      </button>
                    </td>
                    <td className="hidden px-4 py-3.5 md:table-cell">
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {flag.type}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-sm text-slate-700">
                      {envState ? `${rollout}%` : '—'}
                      {envState && (
                        <span className="ml-2 text-xs text-slate-400">v{envState.version}</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={`Toggle ${flag.key}`}
                        disabled={!envState || flag.archived || togglingId === flag.id}
                        onClick={() => void handleToggle(flag)}
                        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                          enabled ? 'bg-indigo-600' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                            enabled ? 'translate-x-5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectFlag(flag.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                          Configure
                        </button>
                        {!flag.archived && (
                          <button
                            type="button"
                            onClick={() => setArchiveTarget(flag)}
                            aria-label={`Archive ${flag.key}`}
                            className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50"
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <CreateFlagModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreate}
      />

      <ConfirmDialog
        open={archiveTarget !== null}
        title="Archive Feature Flag"
        description={`Are you sure you want to archive "${archiveTarget?.key}"? Archived flags stop evaluating and always return caller defaults.`}
        confirmLabel="Archive Flag"
        busy={archiving}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => void handleArchive()}
      />
    </div>
  );
}
