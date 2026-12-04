# Changelog

## 0.6.0 - 2026-12-14

- Admit and validate nested `meta.timezone` echoes, declare effective timezone metadata, and document host-default/database-session zone resolution.

- Accept the five symbolic `as_of` tokens without resolving them locally; publish token/value declarations, validate Explorer token advertisements, and admit nested resolved `meta.as_of_date` echoes.

First public beta release. `@selecto/canonical-client` is a dependency-free ESM
client for Selecto canonical domain APIs, with TypeScript declarations,
licensed MIT. Requires Node.js 22 or later.

- Discovery: reads the domain catalog, manifest, complete domain and profile
  metadata from safe same-origin routes. Requests are bound to the published
  domain fingerprint.
- `remote_query.v1` queries with exact scalar and result-shape validation.
  Decimal and unsafe integers stay strings, and JSON numbers must be lossless
  lexemes (`assertExactResultNumbers`).
- Root predicate queries (`remote_query.v2`): validated sidecar features,
  recursive AND/OR filters, and raw-text submission that keeps the exact bytes.
- Canonical nested Detail (`canonical_nested_detail.v1`): one bounded child
  collection per parent, strict byte caps and typed local-refusal reasons
  (`nestedDetailRefusal`).
- Explorer (`remote_query.explorer.v1`): validated `selecto.explorer-features`
  sidecar, the `selecto.explorer-query` envelope, result validation (column
  roles, `row_meta`, totals, paging) and full-result export downloads.
- Read clocks (`as_of`) and calendar-period `on` filters when the host
  advertises them.
- Optional domain pins: pass `pinDomain: false` to send unpinned requests to
  hosts that advertise `optional_domain_pin`. Requests are pinned by default.
- Native HTTP error envelopes are preserved (`CanonicalHttpError`). Request
  headers can be a function, so authentication and CSRF values stay current.
  `AbortSignal` is forwarded. Requests are never retried implicitly, and
  redirects are refused.
