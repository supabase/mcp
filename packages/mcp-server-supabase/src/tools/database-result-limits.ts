import type { PostgresTable } from '../pg-meta/types.js';
import type { Migration } from '../platform/types.js';

export const DEFAULT_LIST_MIGRATIONS_MAX_RESULT_BYTES = 50_000;
export const DEFAULT_LIST_TABLES_MAX_RESULT_BYTES = 50_000;

export function assertMaxResultBytesOption(
  optionName: string,
  value: number | undefined
): void {
  if (
    value !== undefined &&
    value !== Number.POSITIVE_INFINITY &&
    !(Number.isSafeInteger(value) && value > 0)
  ) {
    throw new Error(`${optionName} must be a positive integer or Infinity`);
  }
}

/** Leading items that fit in `maxBytes` of a UTF-8 JSON array. */
export function countJsonArrayItemsWithinBytes(
  items: readonly unknown[],
  maxBytes: number
): number {
  const encoder = new TextEncoder();
  let bytes = 2; // `[` and `]`
  for (let index = 0; index < items.length; index++) {
    const serialized = JSON.stringify(items[index]) ?? 'null';
    bytes += encoder.encode(serialized).byteLength + (index > 0 ? 1 : 0);
    if (bytes > maxBytes) return index;
  }
  return items.length;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const migrationsMoreAdvice =
  'To inspect older migrations, query supabase_migrations.schema_migrations with execute_sql using ORDER BY version DESC, LIMIT, and OFFSET.';

export function limitMigrationsResult(
  migrations: readonly Migration[],
  maxBytes: number
): { notice?: string; migrations: Migration[] } {
  if (migrations.length === 0 || maxBytes === Number.POSITIVE_INFINITY) {
    return { migrations: [...migrations] };
  }

  // Tie-break equal versions by later index for platforms that append.
  const sorted = migrations
    .map((migration, index) => ({ migration, index }))
    .sort(
      (a, b) =>
        compareCodeUnits(b.migration.version, a.migration.version) ||
        b.index - a.index
    )
    .map(({ migration }) => migration);

  const shown = countJsonArrayItemsWithinBytes(sorted, maxBytes);
  if (shown === migrations.length) {
    return { migrations: [...migrations] };
  }

  if (shown > 0) {
    return {
      notice: `Showing the ${shown} most recent of ${migrations.length} migrations (newest first), because the full list is larger than the ${maxBytes}-byte limit. ${migrationsMoreAdvice}`,
      migrations: sorted.slice(0, shown),
    };
  }

  const newestVersionOnly: Migration = { version: sorted[0]!.version };
  if (countJsonArrayItemsWithinBytes([newestVersionOnly], maxBytes) === 1) {
    return {
      notice: `Showing only the version of the most recent of ${migrations.length} migrations (its name was omitted because that entry alone is larger than the ${maxBytes}-byte limit). ${migrationsMoreAdvice}`,
      migrations: [newestVersionOnly],
    };
  }

  return {
    notice: `Showing 0 of ${migrations.length} migrations, because the most recent migration alone is larger than the ${maxBytes}-byte limit. ${migrationsMoreAdvice}`,
    migrations: [],
  };
}

export function toCompactTable(table: PostgresTable) {
  const {
    id: _id,
    bytes: _bytes,
    size: _size,
    rls_forced: _rlsForced,
    live_rows_estimate,
    dead_rows_estimate: _deadRowsEstimate,
    replica_identity: _replicaIdentity,
    columns: _columns,
    primary_keys: _primaryKeys,
    relationships: _relationships,
    comment,
    partition_of,
    schema,
    name,
    ...rest
  } = table;

  return {
    name: `${schema}.${name}`,
    ...rest,
    rows: live_rows_estimate,
    ...(comment !== null && { comment }),
    ...(partition_of !== null && { partition_of }),
  };
}

export function toVerboseTable(table: PostgresTable) {
  const compactTable = toCompactTable(table);
  const { columns, primary_keys, relationships } = table;

  const foreign_key_constraints = relationships?.map(
    ({
      constraint_name,
      source_schema,
      source_table_name,
      source_columns,
      target_table_schema,
      target_table_name,
      target_columns,
    }) => ({
      name: constraint_name,
      source_table: `${source_schema}.${source_table_name}`,
      source_columns,
      target_table: `${target_table_schema}.${target_table_name}`,
      target_columns,
    })
  );

  return {
    ...compactTable,
    columns: columns
      ? columns.map(
          ({
            id: _id,
            table: _table,
            table_id: _tableId,
            schema: _schema,
            ordinal_position: _ordinalPosition,
            default_value,
            is_identity,
            identity_generation,
            is_generated,
            is_nullable,
            is_updatable,
            is_unique,
            check,
            comment,
            enums,
            ...column
          }) => {
            const options: string[] = [];
            if (is_identity) options.push('identity');
            if (is_generated) options.push('generated');
            if (is_nullable) options.push('nullable');
            if (is_updatable) options.push('updatable');
            if (is_unique) options.push('unique');

            return {
              ...column,
              options,
              ...(default_value !== null && { default_value }),
              ...(identity_generation !== null && { identity_generation }),
              ...(enums.length > 0 && { enums }),
              ...(check !== null && { check }),
              ...(comment !== null && { comment }),
            };
          }
        )
      : null,
    primary_keys: primary_keys ? primary_keys.map(({ name }) => name) : null,
    ...(foreign_key_constraints &&
      foreign_key_constraints.length > 0 && {
        foreign_key_constraints,
      }),
  };
}

export type CompactTable = ReturnType<typeof toCompactTable>;
export type VerboseTable = ReturnType<typeof toVerboseTable>;

const verboseTablesMoreAdvice =
  "Call list_tables with verbose set to false to list all table names, pass specific schemas to narrow the query, or inspect specific tables' columns and constraints with execute_sql.";

export function limitVerboseTablesResult(
  parsedTables: readonly PostgresTable[],
  maxBytes: number
): { notice?: string; tables: Array<CompactTable | VerboseTable> } {
  if (parsedTables.length === 0) {
    return { tables: [] };
  }

  const ordered = [...parsedTables].sort(
    (a, b) =>
      compareCodeUnits(a.schema, b.schema) || compareCodeUnits(a.name, b.name)
  );

  if (maxBytes === Number.POSITIVE_INFINITY) {
    return { tables: ordered.map(toVerboseTable) };
  }

  const encoder = new TextEncoder();
  const kept: VerboseTable[] = [];
  let bytes = 2; // `[` and `]`

  for (let index = 0; index < ordered.length; index++) {
    const verboseTable = toVerboseTable(ordered[index]!);
    const serialized = JSON.stringify(verboseTable);
    bytes += encoder.encode(serialized).byteLength + (index > 0 ? 1 : 0);
    if (bytes > maxBytes) break;
    kept.push(verboseTable);
  }

  if (kept.length === ordered.length) {
    return { tables: kept };
  }

  if (kept.length > 0) {
    return {
      notice: `Showing ${kept.length} of ${ordered.length} tables in verbose mode, because the full result is larger than the ${maxBytes}-byte limit. ${verboseTablesMoreAdvice}`,
      tables: kept,
    };
  }

  const firstCompact = toCompactTable(ordered[0]!);
  const minimalCompact: CompactTable = {
    name: firstCompact.name,
    rls_enabled: firstCompact.rls_enabled,
    rows: firstCompact.rows,
  };
  for (const candidate of [firstCompact, minimalCompact]) {
    if (countJsonArrayItemsWithinBytes([candidate], maxBytes) === 1) {
      return {
        notice: `Showing compact summary only for table 1 of ${ordered.length}: its verbose column and constraint details alone are larger than the ${maxBytes}-byte limit. Call list_tables with verbose set to false to list all table names, or query information_schema.columns and pg_constraint with execute_sql using LIMIT and OFFSET.`,
        tables: [candidate],
      };
    }
  }

  return {
    notice: `Showing 0 of ${ordered.length} tables, because the first table alone is larger than the ${maxBytes}-byte limit. ${verboseTablesMoreAdvice}`,
    tables: [],
  };
}
