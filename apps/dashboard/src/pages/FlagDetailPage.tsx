import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Archive,
  BarChart3,
  History,
  Layers,
  Save,
  Settings,
  Sliders,
} from 'lucide-react';
import type { DashboardApiClient } from '../api/client';
import { FlagStatsPanel } from '../components/charts/FlagStatsPanel';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { EmptyState } from '../components/common/EmptyState';
import { ErrorBanner, LoadingSpinner } from '../components/common/StatusFeedback';
import {
  apiRulesToDrafts,
  draftRulesToApiInputs,
  RuleBuilder,
  type DraftRule,
} from '../components/rules/RuleBuilder';
import {
  apiVariantsToDrafts,
  validateVariantDrafts,
  VariantsEditor,
  type DraftVariant,
} from '../components/variants/VariantsEditor';
import { useAsyncData } from '../hooks/useAsyncData';
import type { ToastKind } from '../hooks/useToast';
import type { EnvironmentSummary, FlagDto } from '../types/api';

type DetailTab = 'settings' | 'targeting' | 'variants' | 'stats' | 'history';

interface FlagDetailPageProps {
  api: DashboardApiClient;
  flagId: string;
  environment: EnvironmentSummary;
  onBack: () => void;
  showToast: (message: string, kind?: ToastKind) => void;
}

export function FlagDetailPage({
  api,
  flagId,
  environment,
  onBack,
  showToast,
}: FlagDetailPageProps) {
  const [tab, setTab] = useState<DetailTab>('targeting');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Settings form state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [defaultBool, setDefaultBool] = useState(false);
  const [defaultJsonText, setDefaultJsonText] = useState('');
  const [offVariantKey, setOffVariantKey] = useState('');

  // Targeting & Rollout state
  const [enabled, setEnabled] = useState(false);
  const [rolloutPercentage, setRolloutPercentage] = useState(0);
  const [draftRules, setDraftRules] = useState<DraftRule[]>([]);
  const [ruleErrors, setRuleErrors] = useState<string[]>([]);

  // Variants state
  const [draftVariants, setDraftVariants] = useState<DraftVariant[]>([]);

  const { data, loading, error, reload } = useAsyncData(() => api.getFlag(flagId), [api, flagId]);

  const historyQuery = useAsyncData(
    () =>
      tab === 'history'
        ? api.listAuditLogs({ flagId, page: 1, pageSize: 50 })
        : Promise.resolve(null),
    [api, flagId, tab],
  );

  const flag: FlagDto | undefined = data?.flag;
  const envState = flag?.states.find((s) => s.environmentId === environment.id);

  useEffect(() => {
    if (!flag) return;
    setName(flag.name);
    setDescription(flag.description);
    if (flag.type === 'boolean') {
      setDefaultBool(Boolean(flag.defaultValue));
    } else {
      setDefaultJsonText(
        typeof flag.defaultValue === 'string'
          ? flag.defaultValue
          : JSON.stringify(flag.defaultValue),
      );
    }
    setOffVariantKey(flag.offVariantKey ?? '');
    setDraftVariants(apiVariantsToDrafts(flag.variants));
  }, [flag]);

  useEffect(() => {
    if (!flag || !envState) return;
    setEnabled(envState.enabled);
    setRolloutPercentage(envState.rolloutPercentage);
    setDraftRules(apiRulesToDrafts(envState.rules, flag.type));
    setRuleErrors([]);
  }, [flag, envState]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!flag) return;
    setSaving(true);
    try {
      let defaultValue: unknown = defaultBool;
      if (flag.type === 'variant') {
        try {
          defaultValue = JSON.parse(defaultJsonText);
        } catch {
          defaultValue = defaultJsonText;
        }
      }

      await api.updateFlag(flag.id, {
        name: name.trim(),
        description: description.trim(),
        defaultValue,
        ...(flag.type === 'variant' ? { offVariantKey: offVariantKey || null } : {}),
      });
      showToast('Flag settings saved', 'success');
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTargeting = async () => {
    if (!flag || !envState) return;
    const { rules, errors } = draftRulesToApiInputs(draftRules, flag.type);
    setRuleErrors(errors);
    if (errors.length > 0) return;

    setSaving(true);
    try {
      await api.updateFlagState(flag.id, environment.id, {
        enabled,
        rolloutPercentage,
        rules,
      });
      showToast(`Saved targeting for ${environment.key}`, 'success');
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save targeting', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveVariants = async () => {
    if (!flag || !envState) return;
    const checked = validateVariantDrafts(draftVariants);
    if (checked.errors.length > 0) {
      showToast(checked.errors[0] ?? 'Variant validation failed', 'error');
      return;
    }

    const { rules, errors } = draftRulesToApiInputs(draftRules, flag.type);
    if (errors.length > 0) {
      showToast('Fix targeting rule errors before saving variants', 'error');
      return;
    }

    setSaving(true);
    try {
      await api.updateFlagState(flag.id, environment.id, {
        enabled,
        rolloutPercentage,
        variants: checked.variants,
        rules,
      });
      showToast('Variants saved', 'success');
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save variants', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleArchive = async () => {
    if (!flag) return;
    setSaving(true);
    try {
      await api.archiveFlag(flag.id);
      showToast(`Archived "${flag.key}"`, 'success');
      setArchiveOpen(false);
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to archive flag', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !flag) {
    return <LoadingSpinner label="Loading flag details..." />;
  }

  if (error || !flag) {
    return <ErrorBanner message={error ?? 'Flag not found'} onRetry={() => void reload()} />;
  }

  const tabs: Array<{ id: DetailTab; label: string; icon: typeof Settings }> = [
    { id: 'targeting', label: 'Targeting & Rollout', icon: Sliders },
    { id: 'variants', label: 'Variants', icon: Layers },
    { id: 'stats', label: 'Stats', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'history', label: 'History', icon: History },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Flags
          </button>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold text-slate-900">{flag.name}</h1>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
              {flag.key}
            </span>
            <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
              {flag.type}
            </span>
            {flag.archived && (
              <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                Archived
              </span>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600">
          Environment: <span className="font-semibold text-slate-900">{environment.key}</span>
          {envState && <span className="ml-2 text-slate-400">v{envState.version}</span>}
        </div>
      </div>

      <div className="border-b border-slate-200">
        <nav className="-mb-px flex flex-wrap gap-2" aria-label="Flag detail tabs">
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium ${
                  active
                    ? 'border-indigo-600 text-indigo-600'
                    : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>

      {tab === 'targeting' && (
        <div className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          {!envState ? (
            <ErrorBanner message={`No state found for environment "${environment.key}"`} />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Environment Kill Switch ({environment.key})
                  </h2>
                  <p className="text-xs text-slate-500">
                    When disabled, evaluations immediately return the off value.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  onClick={() => setEnabled((prev) => !prev)}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full border-2 border-transparent transition-colors ${
                    enabled ? 'bg-indigo-600' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                      enabled ? 'translate-x-5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="space-y-2 border-b border-slate-100 pb-5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="flag-rollout-slider"
                    className="text-sm font-semibold text-slate-900"
                  >
                    Default Rollout Percentage
                  </label>
                  <span className="rounded-md bg-slate-100 px-2.5 py-0.5 text-sm font-semibold text-slate-800">
                    {rolloutPercentage}%
                  </span>
                </div>
                <input
                  id="flag-rollout-slider"
                  type="range"
                  min={0}
                  max={100}
                  value={rolloutPercentage}
                  onChange={(e) => setRolloutPercentage(Number(e.target.value))}
                  className="w-full accent-indigo-600"
                />
              </div>

              <RuleBuilder
                rules={draftRules}
                flagType={flag.type}
                variants={flag.variants}
                errors={ruleErrors}
                onChange={(next) => {
                  setRuleErrors([]);
                  setDraftRules(next);
                }}
              />

              <div className="flex justify-end border-t border-slate-100 pt-4">
                <button
                  type="button"
                  disabled={saving || flag.archived}
                  onClick={() => void handleSaveTargeting()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {saving ? 'Saving...' : 'Save Targeting & Rollout'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'variants' && (
        <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          {flag.type === 'boolean' ? (
            <EmptyState
              title="Boolean flag"
              description="Variants are only configurable on multi-variate flags."
            />
          ) : (
            <>
              <VariantsEditor variants={draftVariants} onChange={setDraftVariants} />
              <div className="flex justify-end border-t border-slate-100 pt-4">
                <button
                  type="button"
                  disabled={
                    saving ||
                    flag.archived ||
                    validateVariantDrafts(draftVariants).errors.length > 0
                  }
                  onClick={() => void handleSaveVariants()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {saving ? 'Saving...' : 'Save Variants'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'stats' && <FlagStatsPanel api={api} flagId={flag.id} environment={environment} />}

      {tab === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="edit-name">
              Flag Name
            </label>
            <input
              id="edit-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="edit-desc">
              Description
            </label>
            <input
              id="edit-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {flag.type === 'boolean' ? (
            <div>
              <label
                className="mb-1 block text-xs font-medium text-slate-700"
                htmlFor="edit-default-bool"
              >
                Off / Fallback Value
              </label>
              <select
                id="edit-default-bool"
                value={String(defaultBool)}
                onChange={(e) => setDefaultBool(e.target.value === 'true')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="false">false</option>
                <option value="true">true</option>
              </select>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  className="mb-1 block text-xs font-medium text-slate-700"
                  htmlFor="edit-default-json"
                >
                  Fallback Value (JSON or string)
                </label>
                <input
                  id="edit-default-json"
                  type="text"
                  value={defaultJsonText}
                  onChange={(e) => setDefaultJsonText(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label
                  className="mb-1 block text-xs font-medium text-slate-700"
                  htmlFor="edit-off-variant"
                >
                  Off Variant Key
                </label>
                <select
                  id="edit-off-variant"
                  value={offVariantKey}
                  onChange={(e) => setOffVariantKey(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">None (use fallback value)</option>
                  {flag.variants.map((v) => (
                    <option key={v.id} value={v.key}>
                      {v.key}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            {!flag.archived ? (
              <button
                type="button"
                onClick={() => setArchiveOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm font-medium text-rose-700 hover:bg-rose-100"
              >
                <Archive className="h-4 w-4" />
                Archive Flag
              </button>
            ) : (
              <span className="text-xs text-amber-700">This flag is archived.</span>
            )}

            <button
              type="submit"
              disabled={saving || flag.archived}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      )}

      {tab === 'history' && (
        <div className="space-y-3">
          {historyQuery.loading ? (
            <LoadingSpinner label="Loading audit history..." />
          ) : historyQuery.error ? (
            <ErrorBanner message={historyQuery.error} onRetry={() => void historyQuery.reload()} />
          ) : !historyQuery.data || historyQuery.data.auditLogs.length === 0 ? (
            <EmptyState
              title="No audit history yet"
              description="Changes to this flag and its environment states will appear here."
            />
          ) : (
            historyQuery.data.auditLogs.map((entry) => (
              <div
                key={entry.id}
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-indigo-50 px-2 py-0.5 font-mono text-xs font-medium text-indigo-700">
                      {entry.action}
                    </span>
                    <span className="text-xs text-slate-500">
                      actor: <span className="font-mono">{entry.actor}</span>
                    </span>
                  </div>
                  <span className="text-xs text-slate-400">
                    {new Date(entry.createdAt).toLocaleString()}
                  </span>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase text-slate-500">
                      Before
                    </div>
                    <pre className="max-h-40 overflow-auto rounded-lg bg-slate-50 p-2.5 text-xs text-slate-700">
                      {entry.before ? JSON.stringify(entry.before, null, 2) : 'null'}
                    </pre>
                  </div>
                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase text-slate-500">
                      After
                    </div>
                    <pre className="max-h-40 overflow-auto rounded-lg bg-slate-50 p-2.5 text-xs text-slate-700">
                      {entry.after ? JSON.stringify(entry.after, null, 2) : 'null'}
                    </pre>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      <ConfirmDialog
        open={archiveOpen}
        title="Archive Feature Flag"
        description={`Archiving "${flag.key}" disables evaluation across all environments while preserving audit history.`}
        confirmLabel="Archive Flag"
        busy={saving}
        onCancel={() => setArchiveOpen(false)}
        onConfirm={() => void handleArchive()}
      />
    </div>
  );
}
