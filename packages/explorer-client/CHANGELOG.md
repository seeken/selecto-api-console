# Changelog

## 0.6.0 - 2026-12-14

- Keep omitted execution timezones host-resolved in capability checks and document database-zone defaults and explicit UTC nested imports.

- Preserve symbolic `as_of` values through nested intent validation, query translation, state URLs and private snapshots; expose the shared read-clock types.

First public beta release. `@selecto/explorer-client` is a framework-neutral adapter
that connects Selecto web explorers to canonical domain APIs. It ships as ESM
with TypeScript declarations, licensed MIT, and depends on
`@selecto/canonical-client` `^0.6.0` for transport and exact wire validation. Requires Node.js 22 or later.

- `createCanonicalHostAdapter` provides one shared host adapter
  (`listDomains`, `getDomain`, `execute`, `export`) for every framework
  explorer. Discovery is refreshed before each query. Drift from the loaded
  publication is refused with `stale_domain_fingerprint` or
  `stale_explorer_features`, and a superseded call is aborted
  (`StaleResultError`).
- `selectHostTransport` chooses SPA or canonical routes before an explorer
  mounts. `auto` probes the canonical catalog and never silently downgrades a
  host that refuses or fails.
- The `remote_query.explorer.v1` profile is tried ahead of Detail. It maps SPA
  requests (aggregates, `all`/`any` filter groups, date group formats, buckets,
  rollup, grid, exact counts, segments, time zone, exports) onto the Explorer
  envelope, and maps results back to SPA columns, drilldown `rowMeta` and
  totals.
- The Detail profile maps the Explorer's bounded Detail request onto
  `remote_query.v1`, with explicit root-predicate and nested-Detail modes.
  Saved and shared URI state uses strict 64 KiB codecs.
- Graceful absence: `metadata.canonical.unsupported`,
  `isExplorerFeatureAvailable` and `assertExplorerRequestSupported` show what a
  host does not provide and refuse unavailable saved intent without changing
  it.
- SPA field ids stay stable across the SPA, Detail and Explorer transports, so
  saved views keep resolving. Authored labels are preserved, with humanized
  fallbacks. Case-insensitive text operators, calendar-period `on` filters and
  `as_of` pass through when the host advertises them.
