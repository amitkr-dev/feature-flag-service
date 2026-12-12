import { variantsListSchema } from '@ffs/shared';
import { Plus, Trash2 } from 'lucide-react';
import type { FlagVariantDto, VariantInput } from '../../types/api';

export interface DraftVariant {
  id: string;
  key: string;
  valueText: string;
  weight: string;
}

export function apiVariantsToDrafts(variants: FlagVariantDto[]): DraftVariant[] {
  return variants.map((v) => ({
    id: v.id,
    key: v.key,
    valueText: typeof v.value === 'string' ? v.value : JSON.stringify(v.value),
    weight: String(v.weight),
  }));
}

function parseVariantValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

export function validateVariantDrafts(drafts: DraftVariant[]): {
  totalWeight: number;
  variants: VariantInput[];
  errors: string[];
} {
  let totalWeight = 0;
  const candidate = drafts.map((d) => {
    const parsedWeight = Number(d.weight);
    if (Number.isFinite(parsedWeight)) {
      totalWeight += parsedWeight;
    }
    return {
      key: d.key.trim(),
      value: parseVariantValue(d.valueText),
      weight: parsedWeight,
    };
  });

  const result = variantsListSchema.safeParse(candidate);
  if (!result.success) {
    return {
      totalWeight,
      variants: [],
      errors: result.error.issues.map((i) => i.message),
    };
  }

  return {
    totalWeight,
    variants: result.data,
    errors: [],
  };
}

interface VariantsEditorProps {
  variants: DraftVariant[];
  onChange: (next: DraftVariant[]) => void;
}

export function VariantsEditor({ variants, onChange }: VariantsEditorProps) {
  const validation = validateVariantDrafts(variants);
  const weightValid = validation.totalWeight === 100;

  const addVariant = () => {
    onChange([
      ...variants,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        key: '',
        valueText: '',
        weight: '0',
      },
    ]);
  };

  const updateVariant = (index: number, patch: Partial<DraftVariant>) => {
    onChange(variants.map((v, i) => (i === index ? { ...v, ...patch } : v)));
  };

  const removeVariant = (index: number) => {
    onChange(variants.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold text-slate-900">Variants</h3>
          <span
            data-testid="variants-weight-total"
            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
              weightValid ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
            }`}
          >
            Total: {validation.totalWeight}% / 100%
          </span>
        </div>

        <button
          type="button"
          onClick={addVariant}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Variant
        </button>
      </div>

      {validation.errors.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800"
        >
          <ul className="list-disc space-y-0.5 pl-4">
            {validation.errors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-2.5">
        {variants.map((variant, idx) => (
          <div
            key={variant.id}
            className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-12 sm:items-center"
          >
            <input
              type="text"
              placeholder="variant-key"
              aria-label={`Variant ${idx + 1} key`}
              value={variant.key}
              onChange={(e) => updateVariant(idx, { key: e.target.value })}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs sm:col-span-4"
            />
            <input
              type="text"
              placeholder='Value (string or JSON, e.g. {"tier":"pro"})'
              aria-label={`Variant ${idx + 1} value`}
              value={variant.valueText}
              onChange={(e) => updateVariant(idx, { valueText: e.target.value })}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs sm:col-span-5"
            />
            <div className="flex items-center gap-1.5 sm:col-span-2">
              <input
                type="number"
                min={0}
                max={100}
                aria-label={`Variant ${idx + 1} weight`}
                value={variant.weight}
                onChange={(e) => updateVariant(idx, { weight: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <span className="text-xs text-slate-500">%</span>
            </div>
            <div className="flex justify-end sm:col-span-1">
              <button
                type="button"
                disabled={variants.length <= 1}
                onClick={() => removeVariant(idx)}
                aria-label={`Remove variant ${idx + 1}`}
                className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
