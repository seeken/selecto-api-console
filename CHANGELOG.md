# Changelog

## Unreleased

### 0.6.0

- Preserve omitted timezones separately from explicit UTC in aggregate handoffs; require explicit UTC in nested chooser imports. Explain the database zone default, show `meta.timezone` beside an empty timezone field after a run, and update As of quick-pick guidance.
- Admit nested `meta.timezone` echoes and expose effective-zone metadata in shared client declarations.

- Keep As of quick picks symbolic on hosts advertising the five read-clock tokens. Preserve tokens in requests, drafts, private state, copied JSON/cURL and request links; restore imported picks and show host-resolved dates after runs. Older hosts retain browser-resolved fixed dates with an explanatory label.
- Extend shared client validation and declarations for symbolic read clocks and nested `meta.as_of_date`; validate Explorer token advertisements.
- Refresh every clock control after a response so the visible POST date shows the host-resolved date when a hidden resource control precedes it.
- Colour picked fields, groups, measures and filters by pick order instead of by a hash of the field name, so neighbouring picks never share a colour and no colour repeats until all eight are in use. The palette now has eight distinct hues (red and gold replace a second blue and a second orange).

- Add opt-in Playwright smoke checks against synthetic Perl, Go, Elixir, and TypeScript canonical hosts, with per-check results, request evidence, and failure screenshots.
- Withhold hidden and redacted fields from chooser roles; discover temporal operators in inline OpenAPI schemas and canonical manifest capabilities; accept imported ascending sorts without an explicit direction and canonical manifests served only at the base path.

- Keep the chooser usable when built from the bare prototype (as hosts do headlessly): loading a payload no longer assumes the per-profile pin choices were set up by the constructor.

- Default Detail, Aggregates, and nested Detail to unpinned envelopes on capable hosts. Add the Request pin checkbox, preserve imported pins and request links, display response fingerprints, and retain mandatory pins for older hosts.

- Show Query profile before Request method in the Request section, since choosing Aggregates or another POST-only profile hides the method choice.

- Section aggregate groups, measures, filters and sort choices by relationship using Detail's field helpers, including root-relative Rows of targets; style the Rows of label consistently.

- Clarify the aggregate target selector as Rows of, with published record labels and help explaining which records filters apply to; keep request values unchanged.

- Group Request method and Query profile in a first Request section, with consecutive visible step numbers and advanced state panels beside the JSON editor.

- Add capability-gated aggregate As of, Rows of targets, typed pivots and subtotal placement; preserve chooser handoffs and render pivot metadata headers.

- Retain canonical Explorer handoff settings in the Aggregates chooser, including row shape, sum null handling, advanced selections and filters, and contract-defined defaults.

- Use the shared three-step chooser for Aggregates with searchable groups and measures, inline aliases and validation, published sorting and subtotals, paging, and profile-aware request links.

- Offer Detail and Aggregates on hosts advertising Explorer aggregate routes without the remote-query profile, and explain unavailable aggregate features beside the disabled option.
- Preserve segment picker choices, server defaults, and explicit Off in chooser handoffs, copied requests, cURL, and remote-query envelopes.
- Examples and fixtures use an invented domain.

## Client packages 0.6.0 - 2026-12-14

- Require Node.js 22 or later (was 18) in the console and all three packages; Node 18 and 20 are end-of-life.
- Publish `@selecto/canonical-client` and `@selecto/explorer-client` at 0.6.0 with public package metadata, declarations, and package changelogs. Explorer depends on canonical `^0.6.0`.
- License `@selecto/explorer-client` and `@selecto/canonical-client` under MIT (was Artistic-2.0), matching the MIT single-page apps that bundle them. The root console and `@selecto/web-assets` stay Artistic-2.0.
