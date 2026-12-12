import { useState, type FormEvent } from 'react';
import { Check, Copy, KeyRound, Plus, ShieldOff } from 'lucide-react';
import type { DashboardApiClient } from '../api/client';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { EmptyState } from '../components/common/EmptyState';
import { ErrorBanner, LoadingSpinner } from '../components/common/StatusFeedback';
import { useAsyncData } from '../hooks/useAsyncData';
import type { ToastKind } from '../hooks/useToast';
import type { ApiKeyDto, ApiKeyScope, EnvironmentSummary } from '../types/api';

interface ApiKeysPageProps {
  api: DashboardApiClient;
  projectId: string;
  environment: EnvironmentSummary;
  showToast: (message: string, kind?: ToastKind) => void;
}

export function ApiKeysPage({ api, projectId, environment, showToast }: ApiKeysPageProps) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ApiKeyScope>('client');
  const [creating, setCreating] = useState(false);
  const [newRawKey, setNewRawKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyDto | null>(null);
  const [revoking, setRevoking] = useState(false);

  const { data, loading, error, reload } = useAsyncData(
    () => api.listApiKeys(projectId, environment.id),
    [api, projectId, environment.id],
  );

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const res = await api.createApiKey(projectId, environment.id, name.trim(), scope);
      setNewRawKey(res.rawKey);
      setCopied(false);
      setName('');
      showToast('API key created. Copy it now—it will not be shown again.', 'success');
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create API key', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!newRawKey) return;
    try {
      await navigator.clipboard.writeText(newRawKey);
      setCopied(true);
      showToast('API key copied to clipboard', 'info');
    } catch {
      showToast('Clipboard access blocked—copy the key manually', 'error');
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await api.revokeApiKey(projectId, environment.id, revokeTarget.id);
      showToast(`Revoked API key "${revokeTarget.name}"`, 'success');
      setRevokeTarget(null);
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to revoke API key', 'error');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">API Keys</h1>
        <p className="text-sm text-slate-500">
          Environment-scoped keys for{' '}
          <span className="font-medium text-slate-700">{environment.key}</span>
        </p>
      </div>

      {newRawKey && (
        <div
          role="status"
          className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-emerald-950"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">New API Key Generated</h2>
              <p className="text-xs text-emerald-800">
                Copy this key now. For security, only its prefix is stored visibly afterward.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setNewRawKey(null)}
              className="text-xs font-medium text-emerald-700 underline"
            >
              Dismiss
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="flex-1 break-all rounded-lg border border-emerald-200 bg-white px-3 py-2 font-mono text-xs text-slate-900">
              {newRawKey}
            </code>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-800"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="min-w-[200px] flex-1">
          <label htmlFor="api-key-name" className="mb-1 block text-xs font-medium text-slate-700">
            Key Name
          </label>
          <input
            id="api-key-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Browser SDK Key"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="api-key-scope" className="mb-1 block text-xs font-medium text-slate-700">
            Scope
          </label>
          <select
            id="api-key-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as ApiKeyScope)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="client">client (Browser SDK)</option>
            <option value="server">server (Backend SDK)</option>
            <option value="admin">admin (Management)</option>
          </select>
        </div>

        <button
          type="submit"
          disabled={creating}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          {creating ? 'Generating...' : 'Generate Key'}
        </button>
      </form>

      {loading && !data ? (
        <LoadingSpinner label="Loading API keys..." />
      ) : error ? (
        <ErrorBanner message={error} onRetry={() => void reload()} />
      ) : !data || data.apiKeys.length === 0 ? (
        <EmptyState
          title="No API keys in this environment"
          description="Generate a client or server SDK key above to connect applications."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">
                  Name
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">
                  Prefix
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">
                  Scope
                </th>
                <th className="hidden px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500 md:table-cell">
                  Last Used
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">
                  Status
                </th>
                <th className="px-4 py-3 text-right text-xs font-semibold uppercase text-slate-500">
                  Action
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.apiKeys.map((key) => {
                const revoked = key.revokedAt !== null;
                return (
                  <tr key={key.id}>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900">
                      <div className="flex items-center gap-2">
                        <KeyRound className="h-4 w-4 text-slate-400" />
                        <span>{key.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {key.keyPrefix}...
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {key.type}
                      </span>
                    </td>
                    <td className="hidden px-4 py-3 text-xs text-slate-500 md:table-cell">
                      {key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : 'Never'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          revoked ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {revoked ? 'Revoked' : 'Active'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!revoked && (
                        <button
                          type="button"
                          onClick={() => setRevokeTarget(key)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
                        >
                          <ShieldOff className="h-3.5 w-3.5" />
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={revokeTarget !== null}
        title="Revoke API Key"
        description={`Revoking "${revokeTarget?.name}" (${revokeTarget?.keyPrefix}...) immediately blocks all SDK requests using it.`}
        confirmLabel="Revoke Key"
        busy={revoking}
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => void handleRevoke()}
      />
    </div>
  );
}
