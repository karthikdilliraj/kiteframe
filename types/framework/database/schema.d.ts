interface FieldOptions {
  required?: boolean;
  unique?: boolean;
  primaryKey?: false;
}

export type DatabaseField =
  | { type: 'integer' | 'text'; primaryKey: true; required: true; unique?: false; default?: never }
  | (FieldOptions & (
    | { type: 'integer' | 'real'; default?: number | null }
    | { type: 'text'; default?: string | null }
    | { type: 'boolean'; default?: boolean | null }
    | { type: 'blob'; default?: null }
  ));

export interface DatabaseSchema {
  models: Record<string, {
    fields: Record<string, DatabaseField>;
    indexes?: Record<string, { fields: readonly string[]; unique?: boolean }>;
  }>;
}

export interface NormalizedDatabaseField {
  name: string;
  type: 'integer' | 'real' | 'text' | 'boolean' | 'blob';
  primaryKey: boolean;
  required: boolean;
  unique: boolean;
  default?: number | string | boolean | null;
}

export interface NormalizedDatabaseIndex {
  name: string;
  fields: string[];
  unique: boolean;
}

export interface NormalizedDatabaseModel {
  name: string;
  fields: NormalizedDatabaseField[];
  indexes: NormalizedDatabaseIndex[];
}

export function normalizeSchema(schema: DatabaseSchema): NormalizedDatabaseModel[];
