-- The fields of tables.sql that a compact list_tables result returns. It skips
-- the columns, primary keys, relationships and sizes that only verbose output
-- needs, so its cost does not grow with the number of columns or foreign keys.

SELECT
  nc.nspname AS schema,
  c.relname AS name,
  c.relrowsecurity AS rls_enabled,
  pg_stat_get_live_tuples(c.oid) AS live_rows_estimate,
  obj_description(c.oid) AS comment,
  (
    select
      pn.nspname || '.' || pc.relname
    from
      pg_inherits i
      join pg_class pc on pc.oid = i.inhparent
      join pg_namespace pn on pn.oid = pc.relnamespace
    where
      i.inhrelid = c.oid
      and pc.relkind = 'p'
  ) as partition_of
FROM
  pg_namespace nc
  JOIN pg_class c ON nc.oid = c.relnamespace
WHERE
  c.relkind IN ('r', 'p')
  AND NOT pg_is_other_temp_schema(nc.oid)
  AND (
    pg_has_role(c.relowner, 'USAGE')
    OR has_table_privilege(
      c.oid,
      'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
    )
    OR has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
  )
