// engine/core/registry.ts
// Generic, typed registry with referential-integrity checks. Definitions reference
// each other by id; this enforces that every cross-reference resolves.

export interface RegistryEntry {
  id: string;
}

export class Registry<T extends RegistryEntry> {
  private map = new Map<string, T>();
  private validator?: (v: unknown) => string | null;

  constructor(validator?: (v: unknown) => string | null) {
    this.validator = validator;
  }

  register(def: T): void {
    if (!def || typeof def.id !== 'string' || def.id.length === 0) {
      throw new Error('Registry.register: def.id required');
    }
    if (this.map.has(def.id)) {
      throw new Error(`Registry.register: duplicate id '${def.id}'`);
    }
    if (this.validator) {
      const err = this.validator(def);
      if (err) throw new Error(`Registry.register: invalid '${def.id}': ${err}`);
    }
    this.map.set(def.id, def);
  }

  get(id: string): T {
    const v = this.map.get(id);
    if (!v) throw new Error(`Registry.get: missing '${id}'`);
    return v;
  }

  tryGet(id: string): T | undefined {
    return this.map.get(id);
  }

  has(id: string): boolean {
    return this.map.has(id);
  }

  ids(): string[] {
    return [...this.map.keys()];
  }

  size(): number {
    return this.map.size;
  }

  all(): T[] {
    return [...this.map.values()];
  }

  /** Verify cross-references: every id returned by `refs(def)` must exist in `other`. */
  checkRefs(refs: (def: T) => string[], other: Registry<RegistryEntry>): string[] {
    const errs: string[] = [];
    for (const def of this.map.values()) {
      for (const r of refs(def)) {
        if (!other.has(r)) errs.push(`'${def.id}' references missing '${r}'`);
      }
    }
    return errs;
  }
}
