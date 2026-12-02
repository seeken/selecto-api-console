# Opt-in runtime browser smoke

`npm run smoke:runtimes` builds every workspace package and attaches to externally
started canonical hosts. It is separate from `npm test` and `pack:check`. It uses
Playwright's bundled headless Chromium, never an installed browser application.

```sh
npm ci
npx playwright install chromium
SELECTO_SMOKE_CONFIG=/absolute/path/to/hosts.json npm run smoke:runtimes
```

Copy `hosts.example.json` and adjust the loopback origins. The initial December 1
run's exact scratch host sources, fetched revisions, build commands, limitations,
and failure evidence are recorded in `../REPORT-console-runtimes.md` relative to
the repository root. Hosts remain the caller's responsibility; this test never
starts a database, writes runtime repositories, or stops an attached host.

The fixtures must be synthetic and use an in-memory database. This suite expects
these public fields on `/api/items` (override that base with `api`): `id`, `name`,
`region`, `amount`, `day`, `no_filter` (`filterable: false`), `no_sort`
(`sortable: false`), and `secret` (`hidden: true`). Expected root rows are:

| id | name | region | amount | day |
| --- | --- | --- | --- | --- |
| 1 | Alpha | North | 10 | 2026-03-14 |
| 2 | Beta | North | 20 | 2026-03-15 |
| 3 | Gamma | South | 30 | 2026-03-14 |

Publish the `identity` projection (`id`, `name`) in the canonical query library,
and a direct to-many `lines` collection with primary key `id`, linked to the root
by `item_id`. Children 11 and 12 belong to item 1; child 13 belongs to item 3;
item 2 has no children. Enable Explorer aggregates, recursive filters, and complete
nested Detail where supported, plus native engine schemas. Resource GET must
return requested public fields, including the date. Go needs a row revision
declaration to advertise resources; this fixture can use the immutable `id`.
A fixed Explorer clock of `2026-03-14T12:00:00Z` is useful; clock checks explicitly
set `as_of` when the operation publishes it. The suite reads the fingerprint from
discovery, rather than requiring a fixed runtime fingerprint.

Configuration keys per runtime:

- `origin`: credential-free loopback HTTP origin. Required to attach.
- `api`: canonical manifest base (default `/api/items`).
- `console`: optional embedded console page path, e.g. Perl's `/console`.
  Otherwise the runner serves this checkout's built standalone page.
- `resourceAPI`: optional separate canonical publication for resource GET.
- `fingerprint`: optional expected request pin; normally omit and discover it.

Instead of a config file, set `SELECTO_SMOKE_PERL_ORIGIN`,
`SELECTO_SMOKE_GO_ORIGIN`, `SELECTO_SMOKE_ELIXIR_ORIGIN`, and
`SELECTO_SMOKE_TYPESCRIPT_ORIGIN`. A runtime without an origin or an unreachable
host records a skip and does not fail the command. With no configured hosts the
command exits successfully with four skips and does not launch Chromium. Invalid
origins, discovered API failures, failed assertions, and browser launch failures
fail the command. Unsupported advertised features are distinguished from absent
features: an advertised nested route that cannot be used fails.

Each configured host gets a temporary same-origin proxy. API traffic is forwarded
unchanged; the built JS/CSS are served under `/__console/` and the Perl embed's
`/selecto-api-console/` asset paths. The embedded Perl HTML comes from Perl itself.
The proxy has no application domains, runtime query translations, API mocks,
credentials, or database logic. It closes with the browser context after testing.

`artifacts/runtime-smoke/results.json` records pass/fail/skip for every check;
`exchanges.json` records the synthetic API exchanges and export evidence. Failed
checks capture full-page PNGs. Set `SELECTO_SMOKE_OUTPUT` to change the directory.
Use synthetic, unauthenticated fixtures: request/response evidence is saved.
`PLAYWRIGHT_BROWSERS_PATH` can relocate browser downloads; keep browser installs,
node_modules and caches off a small shared RAM disk.

Checks cover discovery, field roles, choosing fields, filtering, ordering,
paging, result tables, named projections, `on`, date shortcuts and `as_of`, JSON
import, generated query links and cURL, groups/measures/subtotals, recursive
Explorer filters, typed nested tables, resource GET, and displayed API/JSON
errors. Flat `as_of` and `on` checks skip when discovery does not publish them;
the separate aggregate clock check verifies Explorer's advertised clock support.
All advertised Explorer exports are requested through Chromium's same-origin
Fetch and checked for content type and nonempty bytes (including XLSX ZIP
signature). The aggregate UI currently renders JSON; export checks do not claim
that it has an export selector or download interaction.
