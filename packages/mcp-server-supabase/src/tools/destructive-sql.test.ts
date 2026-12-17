import { describe, expect, test } from 'vitest';

import {
  checkDestructiveQuery,
  isDestructiveSql,
  isUpdateWithoutWhere,
} from './destructive-sql.js';

describe('checkDestructiveQuery', () => {
  test('drop statement matches', () => {
    expect(checkDestructiveQuery('drop table films, distributors;')).toBe(true);
  });

  test('truncate statement matches', () => {
    expect(checkDestructiveQuery('truncate films;')).toBe(true);
  });

  test('delete statement matches', () => {
    expect(
      checkDestructiveQuery("delete from films where kind <> 'Musical';")
    ).toBe(true);
  });

  test('delete statement after another statement matches', () => {
    expect(
      checkDestructiveQuery(`
        select * from films;
        delete from films where kind <> 'Musical';
      `)
    ).toBe(true);
  });

  test('RLS policy containing delete does not match', () => {
    expect(
      checkDestructiveQuery(`
        create policy "Users can delete their own files"
        on storage.objects for delete to authenticated using (
          bucket_id = 'files' and (select auth.uid()) = owner
        );
      `)
    ).toBe(false);
  });

  test('comment containing keywords does not match', () => {
    expect(
      checkDestructiveQuery(`
        -- Going to drop this in here, might delete later
        select * from films;
      `)
    ).toBe(false);
  });

  test('capitalized statement matches', () => {
    expect(
      checkDestructiveQuery("DELETE FROM films WHERE kind <> 'Musical';")
    ).toBe(true);
  });

  test('EXECUTE string containing DROP TABLE matches', () => {
    expect(checkDestructiveQuery("EXECUTE 'DROP TABLE films';")).toBe(true);
  });
});

describe('isUpdateWithoutWhere', () => {
  test('update with WHERE does not match', () => {
    expect(
      isUpdateWithoutWhere(
        "UPDATE public.countries SET name = 'New Name' WHERE id = 1;"
      )
    ).toBe(false);
  });

  test('update without WHERE matches', () => {
    expect(
      isUpdateWithoutWhere("UPDATE public.countries SET name = 'New Name';")
    ).toBe(true);
  });

  test.each([
    'UPDATE films SET elsewhere = 1;',
    'UPDATE films SET nowhere = 1;',
    'UPDATE films SET elsewhere = 1, title = nowhere;',
    'UPDATE films SET where$x = 1;',
    'UPDATE films SET éwhere = 1;',
  ])('identifier containing where without WHERE matches: %s', (sql) => {
    expect(isUpdateWithoutWhere(sql)).toBe(true);
  });

  test.each([
    'UPDATE films SET elsewhere = 1 WHERE id = 1;',
    'UPDATE films SET kind = 1 WHERE(id = 1);',
    'UPDATE films SET kind = 1\nWHERE id = 1;',
  ])('WHERE clause is detected: %s', (sql) => {
    expect(isUpdateWithoutWhere(sql)).toBe(false);
  });

  test('quoted identifier containing where without WHERE matches', () => {
    expect(isUpdateWithoutWhere('UPDATE "where table" SET id = 1;')).toBe(true);
  });

  test('string literal containing where without WHERE matches', () => {
    expect(isUpdateWithoutWhere("UPDATE films SET title = 'where now';")).toBe(
      true
    );
  });

  test.each([
    "UPDATE films SET note = 'a; b' WHERE id = 1;",
    "UPDATE films SET note = note || ' x; y ' WHERE id = 1;",
    "UPDATE films SET note = 'it''s; fine' WHERE id = 1;",
    String.raw`UPDATE films SET note = E'it\'s; fine' WHERE id = 1;`,
    'UPDATE "film;archive" SET id = 1 WHERE id = 2;',
    "select 1; UPDATE films SET note = 'a; b' WHERE id = 1;",
    "UPDATE t SET basis = 'price', what = $t$keep; no exit$t$, why = $t$a rule; agreed$t$ WHERE id = 131;",
    'UPDATE t SET note = $$a; b$$ WHERE id = 1;',
    'UPDATE t SET note = $t$a $$; b$t$ WHERE id = 1;',
    'UPDATE t SET a = $$x; y$$ WHERE id = 1; UPDATE t SET b = $$z; w$$ WHERE id = 2;',
    '/* reset */ UPDATE films SET bio = $$a; b$$ WHERE id = 1;',
    '-- reset\nUPDATE films SET bio = $$a; b$$ WHERE id = 1;',
    'UPDATE films SET bio = $$a; b$$/* c */WHERE id = 1;',
  ])('semicolon inside a quoted span does not split the UPDATE: %s', (sql) => {
    expect(isUpdateWithoutWhere(sql)).toBe(false);
  });

  test.each([
    "UPDATE films SET note = 'a; b';",
    "UPDATE films SET note = 'x'; SELECT * FROM films WHERE id = 1;",
    String.raw`UPDATE films SET note = E'it\'s'; SELECT 1 FROM films WHERE note = 'x';`,
    String.raw`UPDATE t SET note = E'it\'s done; see where it failed'`,
    "UPDATE films SET title = null; SELECT 'unterminated WHERE x",
    'DO $$ BEGIN PERFORM 1; UPDATE films SET title = null; END $$;',
    "SELECT $$it's$$; UPDATE films SET title = null; SELECT 'a WHERE b';",
    "UPDATE films SET title = null; -- it's\nSELECT 'a WHERE b';",
    `SELECT 1 /* outer /* inner */ ' */; UPDATE t SET a = 1; SELECT ' '; -- '`,
    `SELECT 1 AS -- x\r"\n"; UPDATE t SET a = 1; SELECT '"'; -- '`,
    'UPDATE t SET a = 1 -- todo; add a where clause later',
    'UPDATE t SET a = 1 -- where needed',
    'UPDATE t SET note = $$x where y$$;',
    'CREATE FUNCTION f() RETURNS void AS $$ SELECT 1; UPDATE t SET a = 1; $$ LANGUAGE sql;',
    'CREATE FUNCTION /*;*/ update (x int) RETURNS void AS $$ SELECT 1; UPDATE t SET a = 1; $$ LANGUAGE sql;',
    'UPDATE t SET note = $$a; b',
    'UPDATE t SET note = $$a; b$$; SELECT 1 FROM t WHERE id = 1;',
    'UPDATE films SET id = 2 /* open',
    'UPDATE /* ; */ films SET id = 2 /* open',
  ])('UPDATE without WHERE still matches: %s', (sql) => {
    expect(isUpdateWithoutWhere(sql)).toBe(true);
  });

  test.each([
    '-- reset ids\nUPDATE films SET id = 2;',
    '/* reset ids */ UPDATE films SET id = 2;',
    '/* reset */ UPDATE films SET bio = $$ where 1=1 $$;',
    '-- reset\nUPDATE films SET bio = $$ where 1=1 $$;',
    '/* a; b */ UPDATE films SET bio = $$ where 1=1 $$;',
    'UPDATE/* reset */films SET bio = $$ where 1=1 $$;',
    'UPDATE /* ; */ films SET id = 2;',
    'UPDATE films /* ; */ SET id = 2;',
    'UPDATE films SET /* ; */ id = 2;',
    'UPDATE/*;*/films SET bio = $$ where 1=1 $$;',
    'UPDATE /* outer /* ; */ inner */ films SET id = 2;',
    'SELECT 1; -- reset\nUPDATE films SET bio = $t$ where 1=1 $t$;',
    'SELECT 1; -- reset ids\nUPDATE films SET id = 2;',
    'UPDATE ONLY films SET id = 2;',
    'UPDATE films AS f SET id = 2;',
    'UPDATE films f SET id = 2;',
    'UPDATE ONLY public.films AS f SET id = 2;',
    'UPDATE films* SET id = 2;',
    'UPDATE public.films * SET id = 2;',
    'UPDATE films*SET id = 2;',
    'UPDATE "films"* AS f SET id = 2;',
    'UPDATE films * f SET id = 2;',
    'UPDATE ONLY (films) SET id = 2;',
    'UPDATE ONLY(public.films)SET id = 2;',
    'UPDATE ONLY ( "public"."films" ) AS f SET id = 2;',
    'UPDATE ONLY (films) f SET id = 2;',
  ])('UPDATE without WHERE matches: %s', (sql) => {
    expect(isUpdateWithoutWhere(sql)).toBe(true);
  });

  test.each([
    '-- reset ids\nUPDATE films SET id = 2 WHERE id = 1;',
    '/* reset ids */ UPDATE films SET id = 2 WHERE id = 1;',
    'UPDATE films SET id = 2 /* ; */ WHERE id = 1;',
    'UPDATE films SET id = 2 /* outer /* ; */ inner */ WHERE id = 1;',
    'UPDATE ONLY films SET id = 2 WHERE id = 1;',
    'UPDATE films AS f SET id = 2 WHERE f.id = 1;',
    'UPDATE films* SET id = 2 WHERE id = 1;',
    'UPDATE ONLY (films) AS f SET id = 2 WHERE f.id = 1;',
  ])('UPDATE with WHERE does not match: %s', (sql) => {
    expect(isUpdateWithoutWhere(sql)).toBe(false);
  });

  test.each([
    'UPDATE films f SET rating = (SELECT avg(score) FROM reviews r WHERE r.film_id = f.id);',
    'UPDATE films SET rating = coalesce((SELECT max(score) FROM reviews WHERE reviews.film_id = films.id), 0);',
    'UPDATE films SET (title, kind) = (SELECT title, kind FROM imports WHERE imports.id = films.id);',
    'UPDATE films SET kind = 1 FROM (SELECT id FROM imports WHERE ok) i;',
    'UPDATE films SET kind = 1 RETURNING (SELECT count(*) FROM reviews WHERE reviews.film_id = films.id);',
    'UPDATE films SET kind = (SELECT 1 WHERE (true));',
    'UPDATE films SET note = (SELECT note FROM drafts WHERE body = $$ ) where $$);',
  ])('UPDATE whose only WHERE is inside a subquery matches: %s', (sql) => {
    expect(isUpdateWithoutWhere(sql)).toBe(true);
  });

  test.each([
    'UPDATE films f SET rating = (SELECT avg(score) FROM reviews r WHERE r.film_id = f.id) WHERE f.id = 1;',
    'UPDATE films SET kind = 1 WHERE id IN (SELECT film_id FROM reviews WHERE score > 3);',
    'UPDATE films SET kind = 1 FROM (SELECT id FROM imports WHERE ok) i WHERE i.id = films.id;',
    'UPDATE films SET kind = (1) WHERE(id = 1);',
  ])(
    'UPDATE with a top-level WHERE after a subquery does not match: %s',
    (sql) => {
      expect(isUpdateWithoutWhere(sql)).toBe(false);
    }
  );
});

describe('isDestructiveSql', () => {
  test('select statement does not match', () => {
    expect(isDestructiveSql('select * from films;')).toBe(false);
  });

  test('composite destructive query matches', () => {
    expect(
      isDestructiveSql('select * from films; UPDATE films SET title = null;')
    ).toBe(true);
  });

  test.each([
    '-- reset ids\nUPDATE films SET id = 2;',
    '/* reset */ UPDATE films SET bio = $$ where 1=1 $$;',
    '-- reset\nUPDATE films SET bio = $$ where 1=1 $$;',
    'UPDATE/* reset */films SET bio = $$ where 1=1 $$;',
    'UPDATE /* ; */ films SET id = 2;',
    'UPDATE/*;*/films SET bio = $$ where 1=1 $$;',
  ])('UPDATE without WHERE with comments matches: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test.each([
    '/* reset */ UPDATE films SET bio = $$a; b$$ WHERE id = 1;',
    '-- reset\nUPDATE films SET bio = $$a; b$$ WHERE id = 1;',
    'UPDATE films SET id = 2 /* ; */ WHERE id = 1;',
    '/* plan */ EXPLAIN (ANALYZE) UPDATE films SET bio = $$a; b$$ WHERE id = 1;',
    '/* plan */ EXPLAIN ANALYZE SELECT $$ ; UPDATE films SET id = 2 $$;',
  ])(
    'UPDATE with WHERE or read-only EXPLAIN ANALYZE with comment or dollar-quoted semicolons does not match: %s',
    (sql) => {
      expect(isDestructiveSql(sql)).toBe(false);
    }
  );

  test.each([
    'update public.films* set id = 2',
    'update only (films) set id = 2',
  ])('UPDATE without WHERE with inheritance syntax matches: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test('UPDATE whose only WHERE is in a SET subquery matches', () => {
    expect(
      isDestructiveSql(
        'update films f set rating = (select avg(score) from reviews r where r.film_id = f.id)'
      )
    ).toBe(true);
  });

  test.each([
    "EXECUTE format('DROP TABLE %I', 'films');",
    "EXECUTE format('%s', '') || 'DELETE FROM films';",
    "EXECUTE IMMEDIATE 'TRUNCATE films';",
    "OPEN films_cursor FOR EXECUTE 'DROP TABLE films';",
    "RETURN QUERY EXECUTE format('DELETE FROM %I', 'films');",
    'EXECUTE $sql$ALTER TABLE films DROP COLUMN title$sql$;',
    "EXECUTE concat('DROP', ' TABLE films');",
    "EXECUTE concat_ws(' ', 'ALTER TABLE films', 'DROP COLUMN title');",
    "EXECUTE E'DROP TABLE films';",
    "EXECUTE 'SELECT 1'; EXECUTE $sql$DROP TABLE films$sql$;",
    "EXECUTE format('SELECT 1; ' || 'ALTER TABLE %I', 'films') || ' DROP COLUMN title';",
  ])('dynamic destructive warning is preserved: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test('repeated dynamic-looking text does not skip a later warning', () => {
    const select = `SELECT '${'execute '.repeat(4000)}';`;
    expect(isDestructiveSql(select)).toBe(false);
    expect(isDestructiveSql(`${select}\nDROP TABLE films;`)).toBe(true);
  });

  test.each([
    'ALTER TABLE films DROP title;',
    'ALTER TABLE public.films DROP title;',
    'ALTER TABLE "public"."film archive" DROP "display title";',
    'ALTER TABLE "film""archive" DROP "display""title";',
    'ALTER TABLE IF EXISTS public.films DROP IF EXISTS title;',
    'ALTER TABLE ONLY public.films DROP title CASCADE;',
    'ALTER TABLE ONLY "public"."films" DROP COLUMN IF EXISTS "title" RESTRICT;',
    'ALTER TABLE films DROP "constraint";',
    'ALTER TABLE films DROP constraint$archive;',
    'ALTER TABLE films DROP constrainté;',
    'SELECT 1;\nALTER TABLE films DROP title;',
  ])('direct DROP-column action matches: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test.each([
    'ALTER TABLE films DROP CONSTRAINT films_pkey;',
    'ALTER TABLE "public"."films" DROP CONSTRAINT IF EXISTS films_pkey;',
    'ALTER TABLE films ALTER COLUMN title DROP DEFAULT;',
    'ALTER TABLE films ALTER COLUMN title DROP NOT NULL;',
    'ALTER TABLE films ALTER COLUMN id DROP IDENTITY;',
    'ALTER TABLE films ALTER COLUMN title DROP EXPRESSION;',
  ])('other ALTER actions remain outside the policy: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(false);
  });

  test.each([
    'ALTER TABLE films DROP COLUMN title;',
    'ALTER TABLE films ADD COLUMN rating int, DROP COLUMN title;',
    "DO $$ BEGIN EXECUTE 'ALTER TABLE films DROP COLUMN title'; END $$;",
  ])('existing explicit-column detection is preserved: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test.each([
    // AI-1424 probe. The DELETE is inside the '...'::text literal, so nothing runs after the plan.
    "EXPLAIN (ANALYZE FALSE, FORMAT JSON) SELECT '...; DELETE FROM fictional_table_only_in_literal;'::text",
    'EXPLAIN DELETE FROM films;',
    'EXPLAIN UPDATE films SET title = null;',
    'explain verbose delete from films',
    'EXPLAIN (ANALYZE FALSE) DELETE FROM films;',
    'EXPLAIN (ANALYZE OFF) DELETE FROM films;',
    'EXPLAIN (analyse 0) DELETE FROM films;',
    'EXPLAIN (VERBOSE, COSTS OFF, FORMAT JSON) DELETE FROM films;',
    'EXPLAIN(FORMAT JSON)DELETE FROM films',
    "EXPLAIN SELECT 'DROP TABLE films';",
    "EXPLAIN SELECT E'it\\'s; DROP TABLE films';",
    'EXPLAIN SELECT $t$a; DROP TABLE films$t$;',
    '/* plan */ EXPLAIN SELECT $$ ; UPDATE films SET id = 2 $$;',
    '-- plan\nEXPLAIN (ANALYZE FALSE) SELECT $t$a; UPDATE films SET id = 2$t$;',
    'EXPLAIN SELECT 1 -- ; DROP TABLE films\n;',
    'EXPLAIN /* ; TRUNCATE films */ SELECT 1;',
    'EXPLAIN /* ; */ UPDATE films SET id = 2;',
    'EXPLAIN (ANALYZE FALSE /* ; */) DELETE FROM films;',
    'EXPLAIN SELECT 1; EXPLAIN (ANALYZE FALSE) DELETE FROM films;',
    'EXPLAIN SELECT 1;\n-- trailing comment\n',
  ])('planner-only EXPLAIN does not match: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(false);
  });

  test.each([
    'EXPLAIN ANALYZE DELETE FROM films;',
    'EXPLAIN ANALYSE DELETE FROM films;',
    'EXPLAIN ANALYZE VERBOSE DELETE FROM films;',
    'EXPLAIN (ANALYZE) DELETE FROM films;',
    'EXPLAIN (ANALYZE TRUE) DELETE FROM films;',
    'EXPLAIN (ANALYZE ON, FORMAT JSON) DELETE FROM films;',
    'EXPLAIN (FORMAT JSON, ANALYZE 1) DELETE FROM films;',
    'EXPLAIN /**/ ANALYZE UPDATE films SET title = null;',
    'EXPLAIN ANALYZE /* ; */ DELETE FROM films;',
    'EXPLAIN /* ; */ (ANALYZE) DELETE FROM films;',
    'EXPLAIN (ANALYZE) /* ; */ UPDATE /* ; */ films SET id = 2;',
    'EXPLAIN SELECT 1; DROP TABLE films;',
    'DROP TABLE films; EXPLAIN SELECT 1;',
    'EXPLAIN SELECT 1; UPDATE films SET title = null;',
    "EXPLAIN SELECT 1; EXECUTE 'DROP TABLE films';",
    // Same probe with the DELETE outside the literal, so it runs after the plan.
    "EXPLAIN (ANALYZE FALSE, FORMAT JSON) SELECT '...'::text; DELETE FROM films;",
  ])('EXPLAIN that executes, or with other statements, matches: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test.each([
    "EXPLAIN (ANALYZE 'false') DELETE FROM films;",
    'EXPLAIN ("analyze" false) DELETE FROM films;',
    'EXPLAIN (ANALYZE maybe) DELETE FROM films;',
    'EXPLAIN (ANALYZE FALSE FALSE) DELETE FROM films;',
    'EXPLAIN (ANALYZE FALSE DELETE FROM films;',
  ])('unparseable EXPLAIN options keep the warning: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test.each([
    "insert into notes (body) values ('Moved the list to 11/3; drop the two duplicates');",
    'insert into notes (body) values ($b$Kept the deck; delete the old one$b$);',
    "update notes set body = 'x; drop y' where id = 1;",
    "select 'a; truncate b';",
    String.raw`select E'it\'s; delete later';`,
    "select f('ok; alter table t drop column c');",
    `insert into asks (proposal, options) values ('Execute the outreach plan', '[{"proposed": "drop"}]');`,
    "insert into execute_log (note) values ('a; drop b');",
    "do 'select 1'; insert into notes (body) values ('a; drop b');",
    "execute 'select 1'; insert into notes (body) values ('a; drop b');",
  ])('data literal does not match: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(false);
  });

  test.each([
    "do 'begin perform 1; drop table t; end'",
    "DO E'begin perform 1; truncate t; end'",
    "do $$ begin execute 'drop table t'; end $$",
    'do language plpgsql $f$ begin perform 1; delete from t; end $f$',
    "/* note */ do 'begin perform 1; drop table t; end'",
    "insert into t values ('a'); do 'begin perform 1; drop table t; end'",
    "create function f() returns void as 'begin perform 1; delete from t; end' language plpgsql",
    "create function f() returns void as E'begin perform 1; delete from t; end' language plpgsql",
    'create procedure p() as /* body */ $$ begin perform 1; drop table t; end $$ language plpgsql',
    'drop table t',
    'select 1; delete from t',
    "select 'a'; truncate t",
    'delete/**/from t',
    "select 'unterminated; drop table t",
  ])('code body or real statement still matches: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test('EXPLAIN ANALYZE of a read keeps its existing classification', () => {
    expect(isDestructiveSql('EXPLAIN ANALYZE SELECT * FROM films;')).toBe(
      false
    );
    expect(
      isDestructiveSql(
        'EXPLAIN ANALYZE UPDATE films SET title = null WHERE id = 1;'
      )
    ).toBe(false);
  });

  test('handles many interleaved comments and dollar-quoted values', () => {
    const withComments = `UPDATE films SET title = 'x'${' x/**/'.repeat(40000)} WHERE id = 1;`;
    const withDollars = `UPDATE films SET bio = $$x$$${' || $$y$$'.repeat(40000)};`;
    expect(isDestructiveSql(withComments)).toBe(false);
    expect(isDestructiveSql(withDollars)).toBe(true);
  });

  test('handles a long whitespace run after ALTER TABLE', () => {
    const start = performance.now();
    expect(isDestructiveSql(`alter table t x${' '.repeat(80_000)}y`)).toBe(
      false
    );
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('keyword directly before a quoted identifier', () => {
  test.each([
    'truncate"films"',
    'truncate"public"."films"',
    'select 1; truncate"films"',
    'update"films" set id = 2',
    'update"films"set id = 2',
    'update "films"set id = 2',
    'update films set"id" = 2',
    'update"public"."films" set id = 2',
    'update"films" as f set id = 2',
    'update films as"f" set id = 2',
    'update only"films" set id = 2',
    'update"films" set bio = $$a; b$$',
    'alter table"films" drop column x',
    'alter table "films"drop column x',
    'alter table"films" add column y int, drop column x',
    'alter table films drop column"title"',
    'alter table films drop"title"',
    'explain analyze update"films" set id = 2',
  ])('matches: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(true);
  });

  test.each([
    'update"films" set id = 2 where id = 1',
    'update"films" set bio = $$a; b$$ where id = 1',
    'select "truncate"',
    'select 1 as "drop"',
    'insert into "update"(id) values (1)',
  ])('does not match: %s', (sql) => {
    expect(isDestructiveSql(sql)).toBe(false);
  });
});
