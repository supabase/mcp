import { stripIndent } from 'common-tags';
import columnsSql from './columns.sql';
import extensionsSql from './extensions.sql';
import tablesSql from './tables.sql';

export const SYSTEM_SCHEMAS = [
  'information_schema',
  'pg_catalog',
  'pg_toast',
  '_timescaledb_internal',
];

/**
 * Generates the SQL query to list tables in the database.
 */
export function listTablesSql(
  schemas: string[] = [],
  { includeColumns = false }: { includeColumns?: boolean } = {}
) {
  let sql = includeColumns
    ? stripIndent`
        with
          tables as (${tablesSql}),
          columns as (${columnsSql})
        select
          *,
          ${coalesceRowsToArray(
            'columns',
            'columns.table_id = tables.id',
            'columns.ordinal_position'
          )}
        from tables
      `
    : stripIndent`
        with
          tables as (${tablesSql})
        select
          *
        from tables
      `;

  sql += '\n';
  let parameters: any[] = [];

  if (schemas.length > 0) {
    const placeholders = schemas.map((_, i) => `$${i + 1}`).join(', ');
    sql += `where schema in (${placeholders})`;
    parameters = schemas;
  } else {
    const placeholders = SYSTEM_SCHEMAS.map((_, i) => `$${i + 1}`).join(', ');
    sql += `where schema not in (${placeholders})`;
    parameters = SYSTEM_SCHEMAS;
  }

  return { query: sql, parameters };
}

/**
 * Generates the SQL query that keeps the tables `anon` or `authenticated` hold
 * a table or column privilege on, like the database linter's
 * `rls_disabled_in_public`. When neither role exists (plain Postgres), every
 * table is kept.
 */
export function listDataApiTablesSql(tableIds: number[]) {
  // Inlined: the ids are integers parsed from our own table query.
  const ids = tableIds.join(', ');
  return stripIndent`
    select c.oid :: int8 as id
    from pg_class c
    where c.oid in (${ids})
      and (
        not exists (
          select 1 from pg_roles where rolname in ('anon', 'authenticated')
        )
        or exists (
          select 1 from pg_roles r
          where r.rolname in ('anon', 'authenticated')
            and (
              has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
              -- A column grant such as select (email) also exposes every row.
              or has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE')
            )
        )
      )
  `;
}

/**
 * Generates the SQL query to list all extensions in the database.
 */
export function listExtensionsSql() {
  return extensionsSql;
}

/**
 * Generates a SQL segment that coalesces rows into an array of JSON objects.
 */
export const coalesceRowsToArray = (
  source: string,
  filter: string,
  orderBy?: string
) => {
  const order = orderBy ? ` ORDER BY ${orderBy}` : '';
  return stripIndent`
    COALESCE(
      (
        SELECT
          array_agg(row_to_json(${source})${order})
        FROM
          ${source}
        WHERE
          ${filter}
      ),
      '{}'
    ) AS ${source}
  `;
};
