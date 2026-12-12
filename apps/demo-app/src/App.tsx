import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { createClient, type ConnectionStatus, type FlagDetail } from '@ffs/sdk';
import { Activity, RefreshCw, ShoppingBag, Sparkles, UserCheck, Wifi, WifiOff } from 'lucide-react';

interface ButtonVariantValue {
  label: string;
  hex: string;
}

const DEFAULT_BUTTON: ButtonVariantValue = { label: 'Classic Blue', hex: '#2563eb' };

function StatusBadge({ status }: { status: ConnectionStatus }) {
  const styles =
    status === 'live'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : status === 'polling'
        ? 'border-amber-200 bg-amber-50 text-amber-800'
        : status === 'connecting'
          ? 'border-slate-200 bg-slate-100 text-slate-700'
          : 'border-rose-200 bg-rose-50 text-rose-800';

  const label =
    status === 'live'
      ? 'Live (SSE)'
      : status === 'polling'
        ? 'Polling'
        : status === 'connecting'
          ? 'Connecting'
          : 'Offline';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${styles}`}
    >
      {status === 'offline' ? (
        <WifiOff className="h-3.5 w-3.5" />
      ) : (
        <Wifi className={`h-3.5 w-3.5 ${status === 'live' ? 'animate-pulse' : ''}`} />
      )}
      {label}
    </span>
  );
}

function FlagMetadataBadge({ detail }: { detail: FlagDetail }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-xs text-slate-600">
      <span>
        Value:{' '}
        <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-800">
          {JSON.stringify(detail.value)}
        </code>
      </span>
      <span>
        Reason:{' '}
        <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono font-medium text-indigo-700">
          {detail.reason}
        </span>
      </span>
      {detail.variant && (
        <span>
          Variant:{' '}
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-800">
            {detail.variant}
          </span>
        </span>
      )}
    </div>
  );
}

export function App() {
  const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
  const apiKey = import.meta.env.VITE_API_KEY || '';

  const [activeUserKey, setActiveUserKey] = useState('user-101');
  const [activeCountry, setActiveCountry] = useState('IN');
  const [activePlan, setActivePlan] = useState('free');

  const [draftUserKey, setDraftUserKey] = useState('user-101');
  const [draftCountry, setDraftCountry] = useState('IN');
  const [draftPlan, setDraftPlan] = useState('free');

  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [renderTick, setRenderTick] = useState(0);
  const [lastLiveEventAt, setLastLiveEventAt] = useState<string | null>(null);
  const [updatingUser, setUpdatingUser] = useState(false);

  const client = useMemo(() => {
    return createClient({
      baseUrl: apiUrl,
      apiKey,
      user: {
        key: 'user-101',
        attributes: { country: 'IN', plan: 'free' },
      },
      defaults: {
        'new-banner': false,
        'button-color': DEFAULT_BUTTON,
        'new-checkout': false,
      },
      pollIntervalMs: 10_000,
    });
  }, [apiUrl, apiKey]);

  useEffect(() => {
    const unsubStatus = client.onStatusChange((next) => {
      setStatus(next);
    });
    const unsubChange = client.onChange(() => {
      setLastLiveEventAt(new Date().toLocaleTimeString());
      setRenderTick((t) => t + 1);
    });

    void client.ready().then(() => {
      setStatus(client.getStatus());
      setRenderTick((t) => t + 1);
    });

    return () => {
      unsubStatus();
      unsubChange();
      client.close();
    };
  }, [client]);

  const applyUserContext = async (key: string, country: string, plan: string) => {
    setUpdatingUser(true);
    setActiveUserKey(key);
    setActiveCountry(country);
    setActivePlan(plan);
    setDraftUserKey(key);
    setDraftCountry(country);
    setDraftPlan(plan);
    try {
      await client.setUser({
        key,
        attributes: { country, plan },
      });
      setRenderTick((t) => t + 1);
    } finally {
      setUpdatingUser(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void applyUserContext(draftUserKey.trim(), draftCountry.trim(), draftPlan.trim());
  };

  // Read synchronously from SDK cache (renderTick triggers re-evaluation on SSE/user changes).
  void renderTick;
  const bannerEnabled = client.isEnabled('new-banner', false);
  const bannerDetail = client.getFlagDetail('new-banner', false);

  const buttonValue = client.getVariant<ButtonVariantValue>('button-color', DEFAULT_BUTTON);
  const buttonDetail = client.getFlagDetail('button-color', DEFAULT_BUTTON);

  const checkoutEnabled = client.isEnabled('new-checkout', false);
  const checkoutDetail = client.getFlagDetail('new-checkout', false);

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <ShoppingBag className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-slate-900">Demo Storefront</h1>
              <p className="text-xs text-slate-500">Powered by @ffs/sdk real-time evaluation</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {lastLiveEventAt && (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-700">
                <Activity className="h-3.5 w-3.5" />
                Live update at {lastLiveEventAt}
              </span>
            )}
            <StatusBadge status={status} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
        {!apiKey && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <strong>Missing VITE_API_KEY:</strong> Run{' '}
            <code className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-xs">
              npm run seed:demo
            </code>{' '}
            and copy the generated client key into{' '}
            <code className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-xs">
              apps/demo-app/.env
            </code>
            . Currently serving fallback defaults.
          </div>
        )}

        {bannerEnabled && (
          <div className="flex items-center gap-3 rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-4 text-white shadow-sm">
            <Sparkles className="h-5 w-5 shrink-0" />
            <div>
              <p className="text-sm font-semibold">
                Special Regional Launch Offer! (new-banner = true)
              </p>
              <p className="text-xs text-indigo-100">
                Targeted via rule match for your user attributes.
              </p>
            </div>
          </div>
        )}

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-indigo-600" />
              <h2 className="text-sm font-semibold text-slate-900">Active User Context</h2>
            </div>
            <div className="text-xs text-slate-600">
              Current key:{' '}
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-900">
                {activeUserKey || '(none)'}
              </code>{' '}
              | country: <strong>{activeCountry || '—'}</strong> | plan:{' '}
              <strong>{activePlan || '—'}</strong>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div>
              <label htmlFor="user-key" className="mb-1 block text-xs font-medium text-slate-600">
                User Key
              </label>
              <input
                id="user-key"
                type="text"
                value={draftUserKey}
                onChange={(e) => setDraftUserKey(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="user-country"
                className="mb-1 block text-xs font-medium text-slate-600"
              >
                Country
              </label>
              <select
                id="user-country"
                value={draftCountry}
                onChange={(e) => setDraftCountry(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              >
                <option value="IN">IN (India)</option>
                <option value="US">US (United States)</option>
                <option value="DE">DE (Germany)</option>
                <option value="GB">GB (United Kingdom)</option>
              </select>
            </div>

            <div>
              <label htmlFor="user-plan" className="mb-1 block text-xs font-medium text-slate-600">
                Plan
              </label>
              <select
                id="user-plan"
                value={draftPlan}
                onChange={(e) => setDraftPlan(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              >
                <option value="free">free</option>
                <option value="pro">pro</option>
                <option value="enterprise">enterprise</option>
              </select>
            </div>

            <div className="flex items-end gap-2">
              <button
                type="submit"
                disabled={updatingUser}
                className="w-full rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {updatingUser ? 'Updating...' : 'Apply Context'}
              </button>
            </div>
          </form>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">Presets:</span>
            <button
              type="button"
              onClick={() => void applyUserContext('user-101', 'IN', 'free')}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
            >
              IN + free
            </button>
            <button
              type="button"
              onClick={() => void applyUserContext('user-202', 'US', 'enterprise')}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
            >
              US + enterprise
            </button>
            <button
              type="button"
              onClick={() =>
                void applyUserContext(
                  `user-${Math.floor(Math.random() * 10000)}`,
                  draftCountry,
                  draftPlan,
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3 w-3" />
              Randomize User Key
            </button>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-5 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h3 className="font-mono text-sm font-semibold text-slate-900">new-banner</h3>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                  bannerEnabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {bannerEnabled ? 'Shown' : 'Hidden'}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Boolean targeting rule (e.g. country equals IN).
            </p>
            <FlagMetadataBadge detail={bannerDetail} />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="font-mono text-sm font-semibold text-slate-900">button-color</h3>
            <p className="mt-1 text-xs text-slate-500">3-variant A/B/C experiment.</p>
            <div className="mt-3">
              <button
                type="button"
                style={{ backgroundColor: buttonValue?.hex || DEFAULT_BUTTON.hex }}
                className="w-full rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
              >
                {buttonValue?.label || DEFAULT_BUTTON.label}
              </button>
            </div>
            <FlagMetadataBadge detail={buttonDetail} />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h3 className="font-mono text-sm font-semibold text-slate-900">new-checkout</h3>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                  checkoutEnabled ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {checkoutEnabled ? 'Checkout v2' : 'Classic Checkout'}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Deterministic percentage rollout based on user key.
            </p>
            <FlagMetadataBadge detail={checkoutDetail} />
          </div>
        </section>
      </main>
    </div>
  );
}
