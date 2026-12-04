# Changelog

## Unreleased

- The eight `sc-pick-tone-*` accents are now distinct hues (red and gold replace a second blue and a second orange). Hosts should assign tones by pick order (the nth distinct picked field gets tone n mod 8), so neighbours never share a colour.
- Require Node.js 22 or later (was 18) for the package tooling.
- Action result selectors use `sc-action-built-record` and its related classes;
  identifier suffix styling uses `selecto-reference-suffix`. Hosts using these
  styles must update their markup when refreshing the assets.
- Row labels stay frozen while a table scrolls sideways, including summary pivots whose rows are named by a `th`.
- Carry over the Perl components' pivot header rules (row-group headings span every header row, per-group header rules, closing rule) and the drilldown dialog layout, so `perl.css` matches what the components ship.
- Pivot tables set their column groups apart: a divider before each group (`sc-pivot-group-start`), a stronger one before Total (`sc-pivot-total-start`), and column values centred over their sub-columns.

## 0.6.0

- Add the `spring-components` profile: `perl.css` as `selecto-components.css`, the dialog helper as `selecto-dialogs.js` and htmx 4 as `htmx.min.js`, for the Spring Boot Explorer.

## 0.5.0

- Add the `django-components` profile: `perl.css` as `selecto-components.css`, the dialog helper as `selecto-dialogs.js` and htmx 4 as `htmx.min.js`, for the Django Explorer.

## 0.4.0

- Add the `blazor-components` profile: `perl.css` as `selecto-components.css` and the dialog helper as `selecto-dialogs.js`.

## 0.3.0

- Make `perl.css` CSP-safe: heat, rollup indentation and the no-script chart fallback use classes and media queries instead of inline styles.
