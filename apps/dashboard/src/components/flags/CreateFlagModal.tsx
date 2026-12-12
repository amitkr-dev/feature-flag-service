import { useState, type FormEvent } from 'react';
import { FLAG_KEY_REGEX } from '@ffs/shared';
import { X } from 'lucide-react';
import type { CreateFlagPayload } from '../../api/client';
import {
  validateVariantDrafts,
  VariantsEditor,
  type DraftVariant,
} from '../variants/VariantsEditor';

interface CreateFlagModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (payload: CreateFlagPayload) => Promise<void>;
}

const DEFAULT_VARIANTS: DraftVariant[] = [
  { id: 'v1', key: 'control', valueText: 'control', weight: '50' },
  { id: 'v2', key: 'treatment', valueText: 'treatment', weight: '50' },
];

export function CreateFlagModal({ open, onClose, onCreate }: CreateFlagModalProps) {
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<'boolean' | 'variant'>('boolean');
  const [boolDefault, setBoolDefault] = useState(false);
  const [variantDefault, setVariantDefault] = useState('control');
  const [offVariantKey, setOffVariantKey] = useState('control');
  const [variants, setVariants] = useState<DraftVariant[]>(DEFAULT_VARIANTS);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedKey = key.trim().toLowerCase();
    if (!FLAG_KEY_REGEX.test(trimmedKey)) {
      setError('Flag key must match ^[a-z0-9-]+$');
      return;
    }

    if (!name.trim()) {
      setError('Flag name is required');
      return;
    }

    let payload: CreateFlagPayload;
    if (type === 'boolean') {
      payload = {
        key: trimmedKey,
        name: name.trim(),
        description: description.trim(),
        type: 'boolean',
        defaultValue: boolDefault,
      };
    } else {
      const checked = validateVariantDrafts(variants);
      if (checked.errors.length > 0) {
        setError(checked.errors[0] ?? 'Invalid variants');
        return;
      }
      payload = {
        key: trimmedKey,
        name: name.trim(),
        description: description.trim(),
        type: 'variant',
        defaultValue: variantDefault.trim() || checked.variants[0]?.value || 'control',
        offVariantKey: offVariantKey.trim() || null,
        variants: checked.variants,
      };
    }

    setSubmitting(true);
    try {
      await onCreate(payload);
      setKey('');
      setName('');
      setDescription('');
      setType('boolean');
      setBoolDefault(false);
      setVariants(DEFAULT_VARIANTS);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create flag');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-flag-title"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 id="create-flag-title" className="text-lg font-semibold text-slate-900">
            Create Feature Flag
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="flag-name">
                Name
              </label>
              <input
                id="flag-name"
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!key) {
                    setKey(
                      e.target.value
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, '-')
                        .replace(/^-|-$/g, ''),
                    );
                  }
                }}
                placeholder="New Checkout Flow"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="flag-key">
                Key
              </label>
              <input
                id="flag-key"
                type="text"
                required
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="new-checkout-flow"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              className="mb-1 block text-xs font-medium text-slate-700"
              htmlFor="flag-description"
            >
              Description
            </label>
            <input
              id="flag-description"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Controls rollout of the redesigned checkout experience"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="flag-type">
                Flag Type
              </label>
              <select
                id="flag-type"
                value={type}
                onChange={(e) => setType(e.target.value as 'boolean' | 'variant')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="boolean">Boolean (true / false)</option>
                <option value="variant">Variant (multi-variate)</option>
              </select>
            </div>

            {type === 'boolean' ? (
              <div>
                <label
                  className="mb-1 block text-xs font-medium text-slate-700"
                  htmlFor="flag-default-bool"
                >
                  Off / Fallback Value
                </label>
                <select
                  id="flag-default-bool"
                  value={String(boolDefault)}
                  onChange={(e) => setBoolDefault(e.target.value === 'true')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="false">false</option>
                  <option value="true">true</option>
                </select>
              </div>
            ) : (
              <div>
                <label
                  className="mb-1 block text-xs font-medium text-slate-700"
                  htmlFor="flag-off-variant"
                >
                  Off Variant Key
                </label>
                <select
                  id="flag-off-variant"
                  value={offVariantKey}
                  onChange={(e) => {
                    setOffVariantKey(e.target.value);
                    setVariantDefault(e.target.value);
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {variants
                    .filter((v) => v.key.trim().length > 0)
                    .map((v) => (
                      <option key={v.id} value={v.key.trim()}>
                        {v.key.trim()}
                      </option>
                    ))}
                </select>
              </div>
            )}
          </div>

          {type === 'variant' && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <VariantsEditor variants={variants} onChange={setVariants} />
            </div>
          )}

          <div className="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {submitting ? 'Creating...' : 'Create Flag'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
