import type { ClientOptions, EvaluatedFlag, StorageAdapter } from './types.js';

interface FsPromisesLike {
  mkdir(path: string, options: { recursive: boolean }): Promise<unknown>;
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>;
}

interface PathLike {
  dirname(p: string): string;
}

export class LocalStorageAdapter implements StorageAdapter {
  constructor(private readonly storageKey: string) {}

  async load(): Promise<Record<string, EvaluatedFlag> | null> {
    try {
      if (typeof globalThis.localStorage === 'undefined') return null;
      const raw = globalThis.localStorage.getItem(this.storageKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isValidFlagRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async save(flags: Record<string, EvaluatedFlag>): Promise<void> {
    try {
      if (typeof globalThis.localStorage === 'undefined') return;
      globalThis.localStorage.setItem(this.storageKey, JSON.stringify(flags));
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }
}

export class NodeFileStorageAdapter implements StorageAdapter {
  constructor(private readonly filePath: string) {}

  async load(): Promise<Record<string, EvaluatedFlag> | null> {
    try {
      const fs = await loadNodeFs();
      if (!fs) return null;
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      return isValidFlagRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async save(flags: Record<string, EvaluatedFlag>): Promise<void> {
    try {
      const [fs, path] = await Promise.all([loadNodeFs(), loadNodePath()]);
      if (!fs || !path) return;
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(this.filePath, JSON.stringify(flags), 'utf8');
    } catch {
      // Ignore disk persistence failures so flag reads never crash.
    }
  }
}

function isNodeRuntime(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: unknown } } }).process;
  return (
    typeof proc === 'object' &&
    proc !== null &&
    typeof proc.versions === 'object' &&
    proc.versions !== null &&
    typeof proc.versions.node === 'string'
  );
}

async function loadNodeFs(): Promise<FsPromisesLike | null> {
  if (!isNodeRuntime()) return null;
  const specifier = ['node', 'fs/promises'].join(':');
  return (await import(specifier)) as FsPromisesLike;
}

async function loadNodePath(): Promise<PathLike | null> {
  if (!isNodeRuntime()) return null;
  const specifier = ['node', 'path'].join(':');
  return (await import(specifier)) as PathLike;
}

function isValidFlagRecord(value: unknown): value is Record<string, EvaluatedFlag> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolveStorage(options: ClientOptions): StorageAdapter | null {
  if (options.storage === false) {
    return null;
  }
  if (options.storage) {
    return options.storage;
  }
  if (options.cacheFilePath && isNodeRuntime()) {
    return new NodeFileStorageAdapter(options.cacheFilePath);
  }
  if (typeof globalThis.localStorage !== 'undefined') {
    return new LocalStorageAdapter(options.cacheKey ?? 'ffs_flag_cache');
  }
  return null;
}
