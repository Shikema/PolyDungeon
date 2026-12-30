// engine/core/schema.ts
// Lightweight shape validation. Used by definitions/registries for cross-reference
// validation. Definitions hold data + validation, never live game state.

export type Validator = (v: unknown) => string | null; // null = valid

export interface Shape {
  [key: string]: Validator;
}

export function validateShape(obj: unknown, shape: Shape, path = ''): string[] {
  const errs: string[] = [];
  if (typeof obj !== 'object' || obj === null) {
    errs.push(`${path || 'root'}: expected object`);
    return errs;
  }
  const o = obj as Record<string, unknown>;
  for (const key of Object.keys(shape)) {
    const res = shape[key](o[key]);
    if (res) errs.push(`${path ? path + '.' : ''}${key}: ${res}`);
  }
  return errs;
}

export const isString: Validator = (v) => (typeof v === 'string' ? null : 'expected string');
export const isNonEmptyString: Validator = (v) =>
  typeof v === 'string' && v.length > 0 ? null : 'expected non-empty string';
export const isNumber: Validator = (v) =>
  typeof v === 'number' && Number.isFinite(v) ? null : 'expected finite number';
export const isPositiveNumber: Validator = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? null : 'expected positive number';
export const isRecord: Validator = (v) => (typeof v === 'object' && v !== null ? null : 'expected object');
export const isBoolean: Validator = (v) => (typeof v === 'boolean' ? null : 'expected boolean');
