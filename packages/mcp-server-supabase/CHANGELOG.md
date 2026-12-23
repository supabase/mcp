# Changelog

## [0.23.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.22.0...mcp-server-supabase-v0.23.0) (2026-12-23)


### Features

* **mcp-server-supabase:** add the show_query tool and query view ([#697](https://github.com/supabase/mcp/issues/697)) ([9f59258](https://github.com/supabase/mcp/commit/9f59258310ffbc02cfb77d4a0d03ba6858ea4c8e))
* **mcp-ui:** add charts to the query view ([#714](https://github.com/supabase/mcp/issues/714)) ([9f59258](https://github.com/supabase/mcp/commit/9f59258310ffbc02cfb77d4a0d03ba6858ea4c8e))
* **mcp-ui:** let the issues view declare fullscreen behind openaiPluginExtensions. ([#710](https://github.com/supabase/mcp/issues/710)) ([aadc651](https://github.com/supabase/mcp/commit/aadc65122356c80f12aaff89ce6c798f89dba3b9))


### Bug Fixes

* **mcp-server-supabase:** confirm UPDATEs with WHERE only in a subquery ([#747](https://github.com/supabase/mcp/issues/747)) ([df8f748](https://github.com/supabase/mcp/commit/df8f748cdbe004e57e520adca363a2ab7c52e7ce))
* **mcp-server-supabase:** only flag RLS-disabled tables the data API roles can reach ([#728](https://github.com/supabase/mcp/issues/728)) ([34ee456](https://github.com/supabase/mcp/commit/34ee45634287a4a25c5d48defdf1ba8794663152))
* **mcp-server-supabase:** reject --project-ref and --read-only with --http ([#772](https://github.com/supabase/mcp/issues/772)) ([bfd383f](https://github.com/supabase/mcp/commit/bfd383f8597058feb615a5f29e31499ed16f27b2)), closes [#718](https://github.com/supabase/mcp/issues/718)
* **mcp-server-supabase:** steer models toward show_issues when surfacing issues ([#673](https://github.com/supabase/mcp/issues/673)) ([c760571](https://github.com/supabase/mcp/commit/c760571601fbc5e578eeecf0aa578d86e8ea1139))
* **mcp-server-supabase:** treat empty project ref as unscoped ([#770](https://github.com/supabase/mcp/issues/770)) ([9fdba87](https://github.com/supabase/mcp/commit/9fdba879c1ed6404699b9f3da55e5beea623838e))
* **mcp-server-supabase:** validate update_storage_config fileSizeLimit in bytes ([#735](https://github.com/supabase/mcp/issues/735)) ([33e00c9](https://github.com/supabase/mcp/commit/33e00c9091d9bb9228b8769f13f3742f874ecd43))
* **pg-meta:** report partition rows for partitioned tables in list_tables ([#781](https://github.com/supabase/mcp/issues/781)) ([49d6cee](https://github.com/supabase/mcp/commit/49d6ceeda52fc896df6104be1eec591d20286919)), closes [#748](https://github.com/supabase/mcp/issues/748)

## [0.22.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.21.0...mcp-server-supabase-v0.22.0) (2026-12-16)


### Features

* **apps:** keep MCP Apps views drain-safe during rollback ([#653](https://github.com/supabase/mcp/issues/653)) ([76ff610](https://github.com/supabase/mcp/commit/76ff6107fbc9369783001ef78568746069ddefff))
* **http:** add bind address, allowed hosts, HTTP token and startup features to --http ([#680](https://github.com/supabase/mcp/issues/680)) ([6a35d3f](https://github.com/supabase/mcp/commit/6a35d3fb8f52df30c4a8b0eb7d254324dbd89485))
* **mcp-apps:** add backend telemetry contract and view_instance_id ([#654](https://github.com/supabase/mcp/issues/654)) ([40870e8](https://github.com/supabase/mcp/commit/40870e8201ebfe6925559b1ded224e82f101f0b9))
* **mcp-apps:** add category counts, app_get_issue and app-only tool telemetry for the issues view ([#703](https://github.com/supabase/mcp/issues/703)) ([fbb8664](https://github.com/supabase/mcp/commit/fbb866474a8a513b2379399d50b0d3379cbefef6))
* **mcp-apps:** add the show-issues view ([#636](https://github.com/supabase/mcp/issues/636)) ([a603b3a](https://github.com/supabase/mcp/commit/a603b3a867fe7ef8ab5428b296110ca1d011912b))
* **mcp-apps:** emit MCP Apps telemetry events from the views ([#662](https://github.com/supabase/mcp/issues/662)) ([627ee49](https://github.com/supabase/mcp/commit/627ee4968208b9ee8c4f3b23292b09e2c463d036))
* **mcp-server-supabase:** add the SQL confirmation classifier interface ([#582](https://github.com/supabase/mcp/issues/582)) ([483ddff](https://github.com/supabase/mcp/commit/483ddff4f0f5c147327f8d3092126db761c73ef6))
* return next steps from create_project ([#649](https://github.com/supabase/mcp/issues/649)) ([d50069c](https://github.com/supabase/mcp/commit/d50069c0f7d64ec76ef0cbd0f398d23328596391))


### Bug Fixes

* **mcp-server-supabase:** accept us-west-2 in create_project region ([#639](https://github.com/supabase/mcp/issues/639)) ([86bba25](https://github.com/supabase/mcp/commit/86bba25869260d7139027e26ba60834f823ef852))
* **mcp-server-supabase:** confirm destructive SQL before a quoted identifier ([#663](https://github.com/supabase/mcp/issues/663)) ([57f15c8](https://github.com/supabase/mcp/commit/57f15c830046fc985f3c28aaf648d897bcd3bb52))
* **mcp-server-supabase:** keep tools/list working when the docs Content API is down ([#721](https://github.com/supabase/mcp/issues/721)) ([b080343](https://github.com/supabase/mcp/commit/b08034388829b8f6dc667a86eb89ecfc75830d17))
* **mcp-server-supabase:** leave select into unlimited in run_notebook ([#692](https://github.com/supabase/mcp/issues/692)) ([7ebfb70](https://github.com/supabase/mcp/commit/7ebfb707c6a7ccd21e0a935b028e616769b195e3))
* **mcp-server-supabase:** scope rls advisory to inspected schemas ([#641](https://github.com/supabase/mcp/issues/641)) ([325a660](https://github.com/supabase/mcp/commit/325a6604faa9398271695b1f977ecddd7161d81f))
* **mcp:** stop splitting SQL statements on semicolons inside block comments ([#635](https://github.com/supabase/mcp/issues/635)) ([c67ad2e](https://github.com/supabase/mcp/commit/c67ad2e158e975627be2971cbead9708eb2c5629))
* **pg-meta:** mark columns with a single-column unique index as unique ([#667](https://github.com/supabase/mcp/issues/667)) ([75453e3](https://github.com/supabase/mcp/commit/75453e343093631da83c5e1a00dca11800beed46))
* **pg-meta:** stop list_tables rescanning every column for each table ([#634](https://github.com/supabase/mcp/issues/634)) ([ae07d1c](https://github.com/supabase/mcp/commit/ae07d1c9fb898a66b2d689c0e5d0d4982d134c6f))

## [0.21.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.20.0...mcp-server-supabase-v0.21.0) (2026-11-26)


### Features

* **mcp-server-supabase:** add openaiPluginExtensions option ([#630](https://github.com/supabase/mcp/issues/630)) ([cae9122](https://github.com/supabase/mcp/commit/cae91222e5e62e975dfdee4acac338fddae876fc))

## [0.20.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.19.0...mcp-server-supabase-v0.20.0) (2026-11-26)


### Features

* **debugging:** add project issues DEBUG-311 ([#546](https://github.com/supabase/mcp/issues/546)) ([01f8021](https://github.com/supabase/mcp/commit/01f8021f4978ba71c978286ce4943a8dcfbdb5ff))
* **mcp-server-supabase:** add optional schemas parameter to generate_typescript_types ([#592](https://github.com/supabase/mcp/issues/592)) ([7532f53](https://github.com/supabase/mcp/commit/7532f53beab51944e199031006fa2a3f9c1ebd5d))


### Bug Fixes

* **debugging:** link docs once per issue in get_issues ([#610](https://github.com/supabase/mcp/issues/610)) ([74801d8](https://github.com/supabase/mcp/commit/74801d8e3ae405f6663fb6ab9f75d6530eb3fc68))
* **mcp-server-supabase:** detect import maps uploaded with a ./ prefix ([#591](https://github.com/supabase/mcp/issues/591)) ([6b8f4dc](https://github.com/supabase/mcp/commit/6b8f4dc5021ea18fb14cbdd7d7bcacbcaebef155))
* **mcp-server-supabase:** keep a declined or cancelled SQL confirmation final ([#581](https://github.com/supabase/mcp/issues/581)) ([03afe8e](https://github.com/supabase/mcp/commit/03afe8e7a021b13d1611c8b7dc77e1144fa044da))
* **mcp-server-supabase:** match Studio's notebook row_limit and clarify skip and blank-input messages ([#593](https://github.com/supabase/mcp/issues/593)) ([ad07f1b](https://github.com/supabase/mcp/commit/ad07f1b72db7b322a5804a0b49b443c53f4a692d))
* **mcp-server-supabase:** skip cost confirmation for $0 projects on clients without forms ([#608](https://github.com/supabase/mcp/issues/608)) ([50cfc37](https://github.com/supabase/mcp/commit/50cfc37034c724c8bdd22d562cc8fd4f02175882))
* **mcp-server-supabase:** stop reusing a removed import map on edge function redeploy ([#588](https://github.com/supabase/mcp/issues/588)) ([56093a6](https://github.com/supabase/mcp/commit/56093a69247a6831b23f8653d337a9f0139f2842))
* **mcp-ui:** shared project card for create-project and create-branch ([#578](https://github.com/supabase/mcp/issues/578)) ([efe189f](https://github.com/supabase/mcp/commit/efe189fe02eb8d0d06eb272eab55e729ca5c70e9))
* **mcp:** confirm UPDATEs without WHERE that follow a comment and set a dollar-quoted value ([#612](https://github.com/supabase/mcp/issues/612)) ([468907a](https://github.com/supabase/mcp/commit/468907afe97a8b393af46a7954cb58afa74134fb))
* **mcp:** confirm UPDATEs without WHERE that use inheritance syntax ([#565](https://github.com/supabase/mcp/issues/565)) ([687b3ee](https://github.com/supabase/mcp/commit/687b3eee9636add65c9a3652fbf06b269148dece))
* **mcp:** confirm UPDATEs without WHERE when a column name ends in where ([#557](https://github.com/supabase/mcp/issues/557)) ([57fa34b](https://github.com/supabase/mcp/commit/57fa34bb0ffd27912c540b79b694f9c64376deb8))

## [0.19.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.18.0...mcp-server-supabase-v0.19.0) (2026-11-19)


### Features

* **mcp apps:** create project and create branch ui ([#573](https://github.com/supabase/mcp/issues/573)) ([a4e8c43](https://github.com/supabase/mcp/commit/a4e8c43beabc752fc66607003c13a005e170e65c))


### Bug Fixes

* **mcp-server-supabase:** detect deno.jsonc as the default edge function import map ([#559](https://github.com/supabase/mcp/issues/559)) ([16bde19](https://github.com/supabase/mcp/commit/16bde199ef6a1361caf9cdeeecb760aefa5f594d))

## [0.18.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.17.0...mcp-server-supabase-v0.18.0) (2026-11-17)


### Features

* **mcp-apps:** MCP Apps foundation ([#551](https://github.com/supabase/mcp/issues/551)) ([0dbacba](https://github.com/supabase/mcp/commit/0dbacba0e1f16fc4c2d4a67a1258ba8eb7832115))

## [0.17.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.16.1...mcp-server-supabase-v0.17.0) (2026-11-13)


### ⚠ BREAKING CHANGES

* **elicitation:** split confirmation and secret collection TTLs ([#538](https://github.com/supabase/mcp/issues/538))

### Features

* agent feedback capabilities including docs ([#488](https://github.com/supabase/mcp/issues/488)) ([698ccd5](https://github.com/supabase/mcp/commit/698ccd5affc847c37b7d57dd719afe9bc97588d7))
* **elicitation:** split confirmation and secret collection TTLs ([#538](https://github.com/supabase/mcp/issues/538)) ([8a08e48](https://github.com/supabase/mcp/commit/8a08e48de4af80d26bf5d64dc812e865083eb6ff))
* tag cost-confirmation errors and report caller-input errors as ToolCallerError ([#543](https://github.com/supabase/mcp/issues/543)) ([ac366c4](https://github.com/supabase/mcp/commit/ac366c4fcad94b6b6b2aea04d9c3519ceca14975))


### Bug Fixes

* **content api:** report GraphQL errors that have no locations ([#528](https://github.com/supabase/mcp/issues/528)) ([6b2fca9](https://github.com/supabase/mcp/commit/6b2fca972b5264474949fd738f02537082f5c898))
* **mcp:** confirm UPDATEs without WHERE that have a leading comment, ONLY or an alias ([#524](https://github.com/supabase/mcp/issues/524)) ([7df9fb8](https://github.com/supabase/mcp/commit/7df9fb83c60b35b1f951526042ffef992b81f821))
* **mcp:** don't read semicolons or EXECUTE inside data literals as destructive SQL ([#533](https://github.com/supabase/mcp/issues/533)) ([0dcdd2d](https://github.com/supabase/mcp/commit/0dcdd2d0cb0eaef5eb673f649d36f98783c36876))
* tell agents the log window, project readiness, docs query and SQL size rules up front ([#542](https://github.com/supabase/mcp/issues/542)) ([23f0df0](https://github.com/supabase/mcp/commit/23f0df0ff598ef35a25ef66e5faae9fe44a7190f))

## [0.16.1](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.16.0...mcp-server-supabase-v0.16.1) (2026-11-06)


### Bug Fixes

* **mcp-server-supabase:** add url to notebook create, get and list outputs ([#526](https://github.com/supabase/mcp/issues/526)) ([5d474fd](https://github.com/supabase/mcp/commit/5d474fd5c0fdf6c45f82dd0af387ac2e7d5e631e))
* **mcp-server-supabase:** enable notebook tools by default ([#525](https://github.com/supabase/mcp/issues/525)) ([d8bba9e](https://github.com/supabase/mcp/commit/d8bba9ee0b1f4a5647d7eae41a5f411f62385901))

## [0.16.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.15.0...mcp-server-supabase-v0.16.0) (2026-11-05)


### Features

* bound run_notebook cost ([#511](https://github.com/supabase/mcp/issues/511)) ([e90d110](https://github.com/supabase/mcp/commit/e90d110b1d5379955c7490d292ed017064aab704))
* **mcp-server-supabase:** run selected notebook cells ([#514](https://github.com/supabase/mcp/issues/514)) ([8d04248](https://github.com/supabase/mcp/commit/8d04248c9f8264561befe4f867de1219d801b209))
* **notebooks:** add delete_notebook tool with elicitation confirmation ([#510](https://github.com/supabase/mcp/issues/510)) ([f36f74a](https://github.com/supabase/mcp/commit/f36f74a034ac8507558f14c1b51b4dbfa59354cb))
* **notebooks:** enable create_notebook and run_notebook tools ([#509](https://github.com/supabase/mcp/issues/509)) ([addc4e5](https://github.com/supabase/mcp/commit/addc4e562c70ba21c4c1a33d2668724ca22f911c))


### Bug Fixes

* **feedback:** accept null project_id and surface the feedback length limit ([#521](https://github.com/supabase/mcp/issues/521)) ([994f56c](https://github.com/supabase/mcp/commit/994f56cf149e4982b5f6021bc53d97f4d83c45d5))
* hint agents to re-copy malformed project refs ([#522](https://github.com/supabase/mcp/issues/522)) ([0c650bf](https://github.com/supabase/mcp/commit/0c650bf2fe5694e69143c45bd906dedd648e97f0))
* **notebooks:** return caller errors for client-caused notebook refusals ([#512](https://github.com/supabase/mcp/issues/512)) ([5f0d393](https://github.com/supabase/mcp/commit/5f0d393073cbbefbc4ea7122cd1fd058aeb60e5c))
* **pg-meta:** report partition FKs once and add partition_of to list_tables ([#508](https://github.com/supabase/mcp/issues/508)) ([2c7fa82](https://github.com/supabase/mcp/commit/2c7fa824fc1164dae8dd6c9c2c59828cd8b1cbcd))
* **pg-meta:** return complete check expressions for NOT VALID and NO INHERIT constraints ([#517](https://github.com/supabase/mcp/issues/517)) ([c54bb40](https://github.com/supabase/mcp/commit/c54bb40014fbdbba8ccbc277aeda57eed08d718b))
* **sql:** skip destructive confirmation for planner-only EXPLAIN ([#519](https://github.com/supabase/mcp/issues/519)) ([95745e5](https://github.com/supabase/mcp/commit/95745e5324171d1f8b051ad9ab9af3a6a39f7482))
* tolerate non-URL edge function paths in api platform ([#438](https://github.com/supabase/mcp/issues/438)) ([00d07a4](https://github.com/supabase/mcp/commit/00d07a4e4a4b1a431f424b7be8459972f5802186))

## [0.15.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.14.0...mcp-server-supabase-v0.15.0) (2026-10-29)


### Features

* `submit_feedback` and `delete_feedback` tools ([#474](https://github.com/supabase/mcp/issues/474)) ([f50318a](https://github.com/supabase/mcp/commit/f50318a15ea5b73dffd3b754d5968bb526fdbec4))
* mark client-caused tool errors as ToolCallerError ([#480](https://github.com/supabase/mcp/issues/480)) ([4a619c1](https://github.com/supabase/mcp/commit/4a619c13f6dd054bac4ee7fbd3757dd27509ac63))
* **mcp-server-supabase:** detect instant elicitation cancels ([#483](https://github.com/supabase/mcp/issues/483)) ([5ad1a2a](https://github.com/supabase/mcp/commit/5ad1a2ac3410cf8368af1310f2ffd1783a7685a7))


### Bug Fixes

* **mcp-server-supabase:** return a tool error when a confirmation expires ([#490](https://github.com/supabase/mcp/issues/490)) ([5ab9a98](https://github.com/supabase/mcp/commit/5ab9a9800c4834eebf640472301cc4284959a819))
* **mcp-server-supabase:** use POSIX path resolution for edge function filenames ([#393](https://github.com/supabase/mcp/issues/393)) ([55d2d24](https://github.com/supabase/mcp/commit/55d2d24dff85f5893dcfb7aee48d911d54edc08d))
* **mcp:** don't split an UPDATE on a semicolon inside a dollar-quoted value ([#482](https://github.com/supabase/mcp/issues/482)) ([9f07410](https://github.com/supabase/mcp/commit/9f0741069409169e60a7f984b4cf8e9e0d1b7397))
* **mcp:** don't split an UPDATE on a semicolon inside a quoted value ([#459](https://github.com/supabase/mcp/issues/459)) ([6d93b50](https://github.com/supabase/mcp/commit/6d93b50e0a4fae23626fe59fb1a8e05f90e26891))
* **pg-meta:** order list_tables columns by ordinal position ([c242e63](https://github.com/supabase/mcp/commit/c242e63b38ed1cea5d5bd2f32e49aa38d290776a))
* **pg-meta:** order primary key columns by key position and exclude INCLUDE columns ([#382](https://github.com/supabase/mcp/issues/382)) ([25d357c](https://github.com/supabase/mcp/commit/25d357c20849453fbee08f2e000fecf0c032f076))

## [0.14.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.13.0...mcp-server-supabase-v0.14.0) (2026-10-14)


### Features

* **advisors:** add health advisor support ([#420](https://github.com/supabase/mcp/issues/420)) ([8a26508](https://github.com/supabase/mcp/commit/8a2650891e2fa6e5e895075663ba4f35867083d6))
* **mcp-server-supabase:** add bounded cost lifecycle observations ([#428](https://github.com/supabase/mcp/issues/428)) ([657d1f3](https://github.com/supabase/mcp/commit/657d1f30cac0f24242db1c3402e15800cfd4504c))
* **mcp-server-supabase:** add destructive SQL observations ([#455](https://github.com/supabase/mcp/issues/455)) ([4595698](https://github.com/supabase/mcp/commit/4595698ced4b14080c2c2d4d958d8678387f3694))


### Bug Fixes

* **mcp:** clarify cost and deploy tool descriptions for OpenAI scanner ([#467](https://github.com/supabase/mcp/issues/467)) ([1f9da03](https://github.com/supabase/mcp/commit/1f9da038a07767b594d241cbfe2076a9a9631e47))
* **mcp:** stop double cost confirmation on create_project and create_branch ([#468](https://github.com/supabase/mcp/issues/468)) ([3c3b1fc](https://github.com/supabase/mcp/commit/3c3b1fce89c43324b316a76db6d9fb0cf475f344))

## [0.13.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.12.0...mcp-server-supabase-v0.13.0) (2026-09-17)


### ⚠ BREAKING CHANGES

* **mcp:** confirm destructive SQL via elicitation and rename costConfirmation option ([#408](https://github.com/supabase/mcp/issues/408))

### Features

* add --http local HTTP entry to mcp-server-supabase ([#401](https://github.com/supabase/mcp/issues/401)) ([ff063b4](https://github.com/supabase/mcp/commit/ff063b44a934c3b9d0b7bc54370aaa8ff168c1de))
* **management:** add v2 api client ([#419](https://github.com/supabase/mcp/issues/419)) ([02ca542](https://github.com/supabase/mcp/commit/02ca54273202ac8de5a7d7b6b5d1a2c8800b1374))
* **mcp:** confirm destructive SQL via elicitation and rename costConfirmation option ([#408](https://github.com/supabase/mcp/issues/408)) ([c9c4e3f](https://github.com/supabase/mcp/commit/c9c4e3f95fe86ec42ac7a3280194d78338b84918))
* support skip_elicitations in the local HTTP server ([#434](https://github.com/supabase/mcp/issues/434)) ([9442e82](https://github.com/supabase/mcp/commit/9442e8283acc3a5701552fc0766d30d069bb71b4))
* URL-mode secret collection for create_edge_function_secret ([#412](https://github.com/supabase/mcp/issues/412)) ([fb88629](https://github.com/supabase/mcp/commit/fb886295f11c99c7c91584f49214edaa9f2feb72))


### Bug Fixes

* discourage host-filesystem access in raw-SQL tool descriptions ([#410](https://github.com/supabase/mcp/issues/410)) ([641ed1e](https://github.com/supabase/mcp/commit/641ed1ef09dbd0597dd53e763ab80c7a1209e0c3))

## [0.12.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.11.0...mcp-server-supabase-v0.12.0) (2026-09-04)


### Features

* group lints in `get_advisors` response ([#390](https://github.com/supabase/mcp/issues/390)) ([48d593a](https://github.com/supabase/mcp/commit/48d593adeb0401e547caee4cdca5258cd7410ab1))
* **mcp:** add branch cost confirmation elicitation ([#394](https://github.com/supabase/mcp/issues/394)) ([867a160](https://github.com/supabase/mcp/commit/867a1609d7dd215faf0cf7fcc44737d6304b8307))
* **mcp:** add project cost confirmation elicitation ([#391](https://github.com/supabase/mcp/issues/391)) ([fb50882](https://github.com/supabase/mcp/commit/fb5088279b6fdc4f3049400b1f1da393fd83e2fb))
* **mcp:** hide legacy cost tools from form-capable clients ([#411](https://github.com/supabase/mcp/issues/411)) ([2f04461](https://github.com/supabase/mcp/commit/2f04461fda022d1bde326310e641be87fccbb90c))


### Bug Fixes

* ensure correct escaping in advisor ([#407](https://github.com/supabase/mcp/issues/407)) ([a6cf4a0](https://github.com/supabase/mcp/commit/a6cf4a02c5b6427a2afdc1f031ed85498d51c336))
* make server instructions intent-based instead of naming tools ([#372](https://github.com/supabase/mcp/issues/372)) ([fc54ea2](https://github.com/supabase/mcp/commit/fc54ea291e7c43e4501d8198d756d2c86a14538a))

## [0.11.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.10.0...mcp-server-supabase-v0.11.0) (2026-08-20)


### ⚠ BREAKING CHANGES

* the peer dependency is now `@modelcontextprotocol/server` instead of `@modelcontextprotocol/sdk`, so consumers must install the new package. `@supabase/mcp-utils` also drops the exported types `ExtractRequest`, `ExtractNotification`, `ExtractResult` and `ExpandRecursively`, and `createMcpServer` returns a bare `Server` rather than `Server<Request, Notification, Result>`, because v2's `Server` class takes no type parameters. Because that returned value is now a v2 `Server`, a consumer who registered extra handlers on it must rewrite `server.setRequestHandler(SomeRequestSchema, ...)` as `server.setRequestHandler('some/method', ...)`; the v1 Zod-schema overload no longer exists. `InitData.clientCapabilities` now follows v2's `ClientCapabilities`, which is narrower than v1's and not assignable from it. Finally, a `tools/call` request whose `params` are malformed, meaning no `name` key or a non-string `name`, now returns JSON-RPC `-32602` with the message prefix `Invalid tools/call request: ` where v1 returned `-32603` with a bare stringified ZodError.

### Features

* add dual-era package serving entries ([#358](https://github.com/supabase/mcp/issues/358)) ([989eb4e](https://github.com/supabase/mcp/commit/989eb4e8e392305510e3aa119855bab0e2bd3bdb))
* migrate published packages to MCP SDK v2 ([#327](https://github.com/supabase/mcp/issues/327)) ([ead56f2](https://github.com/supabase/mcp/commit/ead56f228fcc316dd7d8db9030807fb7b3bfb73b))

## [0.10.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.9.0...mcp-server-supabase-v0.10.0) (2026-08-10)


### ⚠ BREAKING CHANGES

* add query_logs tool for custom log queries ([#333](https://github.com/supabase/mcp/issues/333))

### Features

* add --content-api-url flag and SUPABASE_CONTENT_API_URL env var ([#343](https://github.com/supabase/mcp/issues/343)) ([6fcaaa3](https://github.com/supabase/mcp/commit/6fcaaa39061545d21aeae9f19672437f4b1f617d))
* add query_logs tool for custom log queries ([#333](https://github.com/supabase/mcp/issues/333)) ([798806b](https://github.com/supabase/mcp/commit/798806b4a4c132be39d5578a77186ad0e5e4c875))
* hide tools from tools/list ([#334](https://github.com/supabase/mcp/issues/334)) ([d80471a](https://github.com/supabase/mcp/commit/d80471a13b9ceafbdadfec30a0d38c80baa7e718))


### Bug Fixes

* hide read-only mode ([#349](https://github.com/supabase/mcp/issues/349)) ([5cda067](https://github.com/supabase/mcp/commit/5cda0672702c65fe672280ee4cf306593e643fb6))
* **pg-meta:** pair composite FK columns positionally to avoid cartesi… ([#317](https://github.com/supabase/mcp/issues/317)) ([10af00b](https://github.com/supabase/mcp/commit/10af00bbce7ff1dc116be36a78670119220fb2da))
* select query_logs dialect via logsDialect ([#357](https://github.com/supabase/mcp/issues/357)) ([80ff453](https://github.com/supabase/mcp/commit/80ff4538afe5385db6c896fe851c4f5b7f66eb3b))

## [0.9.0](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.8.3...mcp-server-supabase-v0.9.0) (2026-07-16)


### Features

* support edge function runtime logs in get_logs ([#326](https://github.com/supabase/mcp/issues/326)) ([b9675aa](https://github.com/supabase/mcp/commit/b9675aabee68ea703565e06a1887a95dd2124f77))

## [0.8.3](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.8.2...mcp-server-supabase-v0.8.3) (2026-07-15)


### Bug Fixes

* actionable error for wrong-org permission failures on database tools ([#329](https://github.com/supabase/mcp/issues/329)) ([add45f5](https://github.com/supabase/mcp/commit/add45f53d83e452ca9d4b338b2990fb629e46cba))

## [0.8.2](https://github.com/supabase/mcp/compare/mcp-server-supabase-v0.8.1...mcp-server-supabase-v0.8.2) (2026-06-05)


### Bug Fixes

* **test:** resolve edge function test typo and invalid branch array access ([#279](https://github.com/supabase/mcp/issues/279)) ([da182d6](https://github.com/supabase/mcp/commit/da182d6633f7ae5144abfdb9a9b168d882bfc03f))
* update repo URLs after `supabase/mcp` transfer ([#295](https://github.com/supabase/mcp/issues/295)) ([71e48cc](https://github.com/supabase/mcp/commit/71e48cce0350e1b53191e8a0f9c6120314e4fcc1))

## [0.8.1](https://github.com/supabase-community/supabase-mcp/compare/mcp-server-supabase-v0.8.0...mcp-server-supabase-v0.8.1) (2026-05-01)


### Bug Fixes

* tools not loading on stdio server ([#269](https://github.com/supabase-community/supabase-mcp/issues/269)) ([29acd6c](https://github.com/supabase-community/supabase-mcp/commit/29acd6c6efca82d1e1d2b55c160b74beb8dcc6ab)), closes [#261](https://github.com/supabase-community/supabase-mcp/issues/261)

## [0.8.0](https://github.com/supabase-community/supabase-mcp/compare/mcp-server-supabase-v0.7.0...mcp-server-supabase-v0.8.0) (2026-04-30)


### Features

* extra validation to platform schemas ([faac42b](https://github.com/supabase-community/supabase-mcp/commit/faac42b9527159476fd7702f29a9c34018707934))
* extra validation to platform schemas ([06e66c5](https://github.com/supabase-community/supabase-mcp/commit/06e66c5f3e5d8e526a33d3632e0391177daf86fa))
* inject RLS advisory into list_tables response ([7f80119](https://github.com/supabase-community/supabase-mcp/commit/7f8011987c4800acb83e005ea6f5287d686a853a))
* inject RLS advisory into list_tables response ([9d9ce76](https://github.com/supabase-community/supabase-mcp/commit/9d9ce7615047b22cef6929437bad81c30a7bc711))
* remove cost confirmation mention in instructions ([dc376b9](https://github.com/supabase-community/supabase-mcp/commit/dc376b90407b7be1f453e0efee6b8c9134790888))
* server instruction test ([24908e9](https://github.com/supabase-community/supabase-mcp/commit/24908e9f03a6130ed52935e459ace1da30f47678))
* server instructions ([17fb90f](https://github.com/supabase-community/supabase-mcp/commit/17fb90f8655ad1ce7ee320614d22eb68bb26e510))
* server instructions ([6e39c6f](https://github.com/supabase-community/supabase-mcp/commit/6e39c6f9885f639b98c6d5759215ce9391737f6e))


### Bug Fixes

* sync management API types and add slug to list_organizations output ([#234](https://github.com/supabase-community/supabase-mcp/issues/234)) ([755b5db](https://github.com/supabase-community/supabase-mcp/commit/755b5db6b849d1a6e60e3e51aa02b767bdb5394a))
* update RLS advisory message for clarity and user guidance ([bbc2131](https://github.com/supabase-community/supabase-mcp/commit/bbc2131cec7b8c4e69db4ba2359ebc2c675ae591))
