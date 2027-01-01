import assert from "node:assert/strict";
import test from "node:test";
import {assertExactResultNumbers, assertExplorerResult} from "@selecto/canonical-client";
import {createCanonicalHostAdapter, parseBucketRanges, planExplorerV1Query, toExplorerV1Descriptor, toExplorerV1Response, ExplorerIntentError} from "../dist/index.js";

// A synthetic explorer.v1 host (independently authored; shapes follow
// docs/remote_query_explorer.md sections 2-4).
const base = {nullable: true, description: null, selectable: true, sortable: true, filterable: true, groupable: true, collection: null, group_formats: [], buckets: [], date_shortcuts: []};
const numeric = ["eq", "ne", "gt", "gte", "lt", "lte", "between", "in", "not_in", "is_null", "not_null"];
const fields = [
  {...base, id: "active", path: "active", label: "active", type: "boolean", encoding: "json", operators: ["eq", "ne", "is_null", "not_null"], aggregates: ["count", "count_distinct", "true_count", "false_count", "true_percentage"]},
  {...base, id: "amount", path: "amount", label: "amount", type: "decimal", encoding: "decimal-string", operators: numeric, aggregates: ["count", "count_distinct", "sum", "avg", "min", "max"], buckets: ["numeric"]},
  {...base, id: "due_on", path: "due_on", label: "due_on", type: "date", encoding: "string", operators: [...numeric, "date_shortcut"], aggregates: ["count", "count_distinct", "min", "max"], group_formats: ["day", "day_hour", "week", "month", "quarter", "year", "month_of_year", "day_of_month", "day_of_week", "hour"], buckets: ["year", "elapsed_days", "relative_days"], date_shortcuts: ["today", "this_year"]},
  {...base, id: "id", path: "id", label: "id", type: "integer", encoding: "json", nullable: false, operators: numeric, aggregates: ["count", "count_distinct", "sum", "avg", "min", "max"], buckets: ["numeric"]},
  {...base, id: "name", path: "name", label: "name", type: "string", encoding: "string", operators: [...numeric, "starts_with", "starts_with_ci", "text_contains", "text_contains_ci", "ends_with", "ends_with_ci"], aggregates: ["count", "count_distinct", "min", "max"]},
];
const supports = {detail: true, aggregate: true, graph: true, rollup: true, grid: true, nested: true, recursive_filters: true, group_formats: true, buckets: true, boolean_aggregates: true, count_exact: true, text_ops: true, date_shortcuts: true, timezones: "iana", export: ["csv", "json"]};
const limits = {max_limit: 100, max_offset: 1000, max_select: 12, max_filters: 8, max_filter_depth: 3, max_filter_values: 6, max_orders: 4, max_group_by: 3, max_aggregates: 4, max_groups: 50, max_result_cells: 200, max_buckets: 6, max_export_rows: 100, max_count_rows: 100};
function features({revision = "sha256:r1", publication = "alpha", overrides = {}} = {}) {
  return {format: "selecto.explorer-features", format_version: 1, profile: "remote_query.explorer.v1", revision,
    domain: {id: "items", fingerprint: "fp", publication}, label: "Items", fields, collections: [],
    default: {select: ["id", "name"], order_by: [], group_by: [], aggregates: [], rollup: true}, query_library: {segments: []},
    limits, supports: {...supports, ...overrides}, services: {}, links: {}};
}
const manifest = (explorer = true) => ({format: "selecto.canonical-domain-api", format_version: 1, domain: {fingerprint: "fp"}, profiles: explorer ? ["remote_query.v1", "remote_query.explorer.v1"] : ["remote_query.v1"],
  routes: [{method: "POST", path: "/api/items/query", operation_id: "queryDomain"}, {method: "GET", path: "/api/items/domain", operation_id: "getDomain"},
    ...(explorer ? [{method: "GET", path: "/api/items/explorer-features", operation_id: "getExplorerFeatures"}, {method: "POST", path: "/api/items/explorer-query", operation_id: "queryExplorer"}] : [])]});
const metadata = {format: "selecto.explorer-metadata", format_version: 1, domain: {id: "items", fingerprint: "fp", publication: "alpha"}, label: "Items",
  fields: [{id: "id", path: "id", label: "id", type: "integer", encoding: "json", nullable: false}], default_select: ["id"],
  query: {profile: "remote_query.v1", operators: ["eq"], limits: {max_limit: 100, max_offset: 1000, max_filters: 8}, supports: {detail: true, nested: false, recursive_filters: false, aggregates: false}}, services: {}};
function result(query, columns, rows, extra = {}) {
  return {ok: true, data: {format: "selecto.explorer-query-result", format_version: 1, domain: {fingerprint: "fp"}, features: {revision: "sha256:r1"}, columns, rows, row_count: rows.length, row_format: "arrays", subtables: {}, page: {limit: query.limit ?? 30, offset: query.offset ?? 0, has_more: false}, ...extra}, meta: {}};
}
function host({explorer = true, publishDomain = true, answer, doc = () => features(), exported} = {}) {
  const calls = [];
  const fetch = async (path, init = {}) => {
    calls.push({path, init});
    if (path === "/api/catalog") return Response.json({format: "selecto.domain-catalog", format_version: 1, domains: [{id: "items", label: "Items", manifest: "/api/items", explorer_metadata: "/api/items/explorer", publication: doc().domain.publication}]});
    if (path === "/api/items") {
      const value = manifest(explorer);
      if (!publishDomain) value.routes = value.routes.filter(route => route.operation_id !== "getDomain");
      return Response.json(value);
    }
    if (path === "/api/items/explorer") return Response.json(metadata);
    if (path === "/api/items/explorer-features") return Response.json(doc());
    if (path === "/api/items/domain") return Response.json({domain_fingerprint: "fp", source: {fields: ["id"], columns: {id: {}}}});
    if (path === "/api/items/explorer-query") {
      const body = JSON.parse(init.body);
      if (exported && new Headers(init.headers).get("accept") !== "application/json") return exported(body, init);
      return answer(body, init);
    }
    throw new Error(`unexpected ${path}`);
  };
  return {calls, fetch};
}
const adapterFor = (fetch) => createCanonicalHostAdapter({baseUrl: "/api", catalogPath: "/api/catalog", fetch});
function spa(view, state, filters = {conjunction: "and", items: []}, page = {number: 1, size: 30}) {
  return {schema: "selecto.spa.query-request/v1", domainId: "items", view, state: {selected: ["source.id"], orderBy: [], groupBy: [], aggregates: [], ...state}, filters, page};
}
const col = (id, type, role, extra = {}) => ({id, label: id, type, encoding: type === "decimal" ? "decimal-string" : type === "string" ? "string" : "json", nullable: true, role, ...extra});

test("Explorer preserves an omitted zone and checks explicit zones against utc-only capabilities", () => {
  for (const timezones of ["iana", "utc"]) {
    const doc = features({overrides: {timezones}});
    doc.fields = [...doc.fields, {...base, id:"created", path:"created", label:"Created", type:"utc_datetime", encoding:"string", operators:numeric, aggregates:["count"], group_formats:["day"]}];
    const request = spa("aggregate", {groupBy:["source.created"], groupConfigs:{"source.created":{groupFormat:"day"}}});
    const query = planExplorerV1Query(request, doc).query;
    assert.equal(Object.hasOwn(query, "timezone"), false);
    request.presentation = {timezone:"UTC"};
    assert.equal(planExplorerV1Query(request, doc).query.timezone, "UTC");
    request.presentation.timezone = "America/Los_Angeles";
    if (timezones === "utc") assert.throws(() => planExplorerV1Query(request, doc), /UTC only/);
    else assert.equal(planExplorerV1Query(request, doc).query.timezone, "America/Los_Angeles");
  }
});

test("explorer.v1 descriptor advertises views, grid, export and field capabilities from supports", async () => {
  const {fetch} = host({answer: () => {throw new Error("no query");}});
  const adapter = adapterFor(fetch);
  const descriptor = await adapter.getDomain("items");
  assert.deepEqual(descriptor.views.map((view) => view.id), ["detail", "aggregate", "graph"]);
  assert.deepEqual(descriptor.capabilities, ["detail", "aggregate", "graph", "aggregate_grid", "export"]);
  for (const feature of ["not_in", "true_percentage", "grid_export", "grid_colorize", "column_occurrences"]) assert.ok(descriptor.protocolFeatures.includes(feature), feature);
  const amount = descriptor.fields.find((field) => field.id === "source.amount");
  assert.deepEqual(amount.aggregateFunctions, ["count", "count_distinct", "sum", "avg", "min", "max", "buckets"]);
  assert.equal(amount.encoding, "decimal-string");
  assert.ok(descriptor.fields.find((field) => field.id === "source.name").filterOperators.includes("contains"));
  assert.ok(descriptor.fields.find((field) => field.id === "source.due_on").aggregateFunctions.includes("age_buckets"));
  assert.deepEqual(adapter.binding("items"), {profile: "remote_query.explorer.v1", fingerprint: "fp", publication: "alpha", revision: "sha256:r1"});
  const unsupported = descriptor.metadata.canonical.unsupported.map((item) => item.id);
  assert.ok(!unsupported.includes("view.aggregate"));
  assert.ok(unsupported.includes("service.saved_views"));
});

test("Explorer can bind public features with a private domain and still rejects mismatched fingerprints", async () => {
  const doc = features();
  const {fetch, calls} = host({publishDomain: false, doc: () => doc});
  const adapter = adapterFor(fetch);
  assert.equal((await adapter.getDomain("items")).id, "items");
  doc.domain.fingerprint = "mismatch";
  await assert.rejects(adapter.execute(spa("detail", {})), /fingerprint/);
  assert.ok(!calls.some(call => call.path.endsWith("/domain") || call.init.method === "POST"));
});

test("Detail requires getDomain and Explorer refuses a missing advertised document", async () => {
  const detail = host({explorer: false, publishDomain: false});
  await assert.rejects(adapterFor(detail.fetch).getDomain("items"), /missing GET getDomain/);
  const {fetch} = host();
  const denied = (path, init) => path.endsWith("/domain") ? Response.json({}, {status: 403}) : fetch(path, init);
  await assert.rejects(adapterFor(denied).getDomain("items"));
});

test("a host without explorer.v1 stays Detail-only with the unsupported list", async () => {
  const {fetch, calls} = host({explorer: false});
  const adapter = adapterFor(fetch);
  const descriptor = await adapter.getDomain("items");
  assert.deepEqual(descriptor.capabilities, ["detail"]);
  assert.ok(descriptor.metadata.canonical.unsupported.some((item) => item.id === "view.aggregate"));
  assert.ok(!calls.some((call) => call.path.endsWith("/explorer-features")));
  await assert.rejects(adapter.execute(spa("aggregate", {groupBy: ["source.id"]})), (error) => error instanceof ExplorerIntentError && error.code === "operation_unsupported");
  await assert.rejects(adapter.export(spa("detail", {}), "csv"), /export requires/);
});

test("typed value tones and page ancestors preserve false, null and exact totals", () => {
  const doc = features();
  const tones = [{value: false, tone: "warning"}];
  doc.fields = doc.fields.map(field => field.id === "active" ? {...field, value_tones: tones} : field);
  assert.deepEqual(toExplorerV1Descriptor(doc).fields.find(f => f.id === "source.active").metadata.valueTones, tones);
  const request = spa("aggregate", {groupBy: ["source.active", "source.id"], aggregates: [{field: "source.amount", function: "sum"}], rollup: true});
  const {query} = planExplorerV1Query(request, doc);
  const columns = [col("active", "boolean", "group", {field: "active"}), col("id", "integer", "group", {field: "id"}),
    col("sum_source_amount", "decimal", "aggregate", {aggregate: "sum", field: "amount"})];
  const envelope = result(query, columns, [[false, 2, "10"]], {
    row_meta: [{level: 2, kind: "detail", drilldown: null}],
    rollup_ancestors: [{level: 1, row: [false, null, "32.30"]}]
  });
  const convert = () => toExplorerV1Response(envelope, request, doc);
  assert.deepEqual(convert().rollupAncestors, [{rollupLevel: 1, row: {"source.active": false, "source.id": null, sum_source_amount: "32.30"}}]);
  assert.equal(convert().rows.length, 1);
  envelope.data.rollup_ancestors = [{level: 2, row: [false, null, "32.30"]}];
  assert.throws(convert, /subtotal level/);
  envelope.data.rollup_ancestors = [{level: 1, row: [false]}];
  assert.throws(convert, {path: "rollup_ancestors.0.row", message: /row width/});
  envelope.data.rollup_ancestors = [{level: 1, row: ["false", null, "32.30"]}];
  assert.throws(convert, {path: "rollup_ancestors.0.row.active"});
  const objects = structuredClone(envelope);
  objects.data.row_format = "objects";
  objects.data.rows = [{active: false, id: 2, sum_source_amount: "10"}];
  const validate = () => assertExplorerResult(objects, {features: doc, query: {...query, row_format: "objects"}});
  const parent = {active: false, id: null, sum_source_amount: "32.30"};
  objects.data.rollup_ancestors[0].row = parent;
  assert.equal(validate(), objects);
  objects.data.rollup_ancestors[0].row = {active: false};
  assert.throws(validate, {path: "rollup_ancestors.0.row", message: /row keys/});
  objects.data.rollup_ancestors[0].row = parent;
  objects.data.rows[0].id = "bad";
  assert.throws(validate, {path: "rows.0.id"});
  envelope.data.rollup_ancestors = [{level: 1, row: [false, null, 32.3]}];
  columns[2].encoding = "json";
  assert.throws(() => assertExactResultNumbers(envelope, new Map([["/data/rollup_ancestors/0/row/2", "32.300000000000001"]])), /inexact numeric/);
});

test("aggregate with rollup: group/aggregate selections, no sort, rowMeta drilldowns", async () => {
  let sent;
  const {fetch} = host({answer: (body) => {
    sent = body;
    return Response.json(result(body.query, [col("active", "boolean", "group", {field: "active"}), col("sum_source_amount", "decimal", "aggregate", {aggregate: "sum", field: "amount"})],
      [[false, "10.5"], [true, "3"], [null, "13.50"]],
      {row_meta: [{level: 1, kind: "detail", drilldown: {column: "active", filters: [{field: "active", op: "eq", value: false}]}}, {level: 1, kind: "detail", drilldown: {column: "active", filters: [{field: "active", op: "eq", value: true}]}}, {level: 0, kind: "total", drilldown: null}]}));
  }});
  const adapter = adapterFor(fetch);
  await adapter.getDomain("items");
  const response = await adapter.execute(spa("aggregate", {groupBy: ["source.active"], aggregates: [{field: "source.amount", function: "sum"}], rollup: true, orderBy: [{field: "source.id", direction: "desc"}]}));
  assert.equal(sent.format, "selecto.explorer-query");
  assert.deepEqual(sent.features, {revision: "sha256:r1"});
  assert.deepEqual(sent.query, {select: ["active", {aggregate: "sum", field: "amount", alias: "sum_source_amount"}], row_format: "arrays", group_by: ["active"], rollup: true, limit: 30, offset: 0});
  assert.deepEqual(response.columns.map((column) => column.id), ["source.active", "sum_source_amount"]);
  assert.equal(response.columns[1].label, "Sum of Amount");
  assert.equal(response.columns[1].encoding, "decimal-string");
  assert.deepEqual(response.rows[2], {"source.active": null, sum_source_amount: "13.50"});
  assert.deepEqual(response.rowMeta[0], {rollupLevel: 1, rollupKind: "detail", drilldowns: [{columnId: "source.active", constraints: [{field: "source.active", operator: "equals", value: false}]}]});
  assert.deepEqual(response.rowMeta[2], {rollupLevel: 0, rollupKind: "total", drilldowns: []});
});

test("grid: complete, two groups, date format group, derived drilldown leaf round trip", async () => {
  let sent;
  const {fetch} = host({answer: (body) => {
    sent = body;
    return Response.json(result(body.query, [col("due_on_month", "string", "group", {field: "due_on", format: "month"}), col("active", "boolean", "group", {field: "active"}), col("n", "integer", "aggregate", {aggregate: "count", field: "id"})],
      [["2026-01", true, 2]], {complete: true, row_meta: [{level: 2, kind: "detail", drilldown: {column: "active", filters: [{field: "due_on", format: "month", op: "eq", value: "2026-01"}, {field: "active", op: "eq", value: true}]}}]}));
  }});
  const adapter = adapterFor(fetch);
  const response = await adapter.execute(spa("aggregate", {groupBy: ["source.due_on", "source.active"], groupConfigs: {"source.due_on": {groupFormat: "month"}}, aggregates: [{field: "source.id", function: "count", alias: "n"}], aggregateGrid: true, aggregateGridColorize: true, rollup: true}));
  assert.equal(sent.query.complete, true);
  assert.equal(sent.query.rollup, undefined);
  assert.equal(sent.query.limit, 50);
  assert.deepEqual(sent.query.group_by, [{field: "due_on", alias: "due_on_month", format: "month"}, "active"]);
  assert.deepEqual(sent.query.select, [{group: "due_on_month"}, "active", {aggregate: "count", field: "id", alias: "n"}]);
  assert.equal(response.columns[0].id, "source.due_on");
  assert.equal(response.columns[0].type, "text");
  assert.equal(response.metadata.canonical.complete, true);
  assert.deepEqual(response.gridColor, {scale: "linear", measure: "n", minimum: 2, maximum: 2, minimumPositive: 2});
  const constraint = response.rowMeta[0].drilldowns[0].constraints[0];
  assert.deepEqual(constraint, {field: "source.due_on", operator: "equals", value: "2026-01", groupConfig: {groupFormat: "month"}});
  // The drilldown constraint as a Detail filter is the host's derived-group leaf.
  const plan = planExplorerV1Query(spa("detail", {}, {conjunction: "and", items: [{id: "d", ...constraint}]}), features());
  assert.deepEqual(plan.query.filters, [{field: "due_on", format: "month", op: "eq", value: "2026-01"}]);
});

test("OR groups become any/all nodes; empty groups drop; integer text values are exact JSON integers", () => {
  const filters = {conjunction: "and", items: [
    {conjunction: "or", items: [{id: "a", field: "source.name", operator: "contains", value: "lt"}, {id: "b", field: "source.id", operator: "in", value: ["1", 3]}]},
    {conjunction: "and", items: []},
    {id: "c", field: "source.amount", operator: "between", value: "1.00", valueTo: "99999999999999999.99"},
    {id: "d", field: "source.active", operator: "is_not_null"},
  ]};
  const {query} = planExplorerV1Query(spa("detail", {selected: ["source.id", "source.amount"]}, filters), features());
  assert.deepEqual(query.filters, [
    {any: [{field: "name", op: "text_contains", value: "lt"}, {field: "id", op: "in", value: [1, 3]}]},
    {field: "amount", op: "between", value: "1.00", end: "99999999999999999.99"},
    {field: "active", op: "not_null"},
  ]);
  assert.equal(query.count, "exact");
  const only = planExplorerV1Query(spa("detail", {}, {conjunction: "or", items: [{id: "a", field: "source.id", operator: "equals", value: 1}, {id: "b", field: "source.id", operator: "equals", value: 2}]}), features()).query;
  assert.deepEqual(only.filters, [{any: [{field: "id", op: "eq", value: 1}, {field: "id", op: "eq", value: 2}]}]);
  assert.throws(() => planExplorerV1Query(spa("detail", {}, {conjunction: "or", items: [{id: "a", field: "source.id", operator: "equals", value: 1}, {id: "b", field: "source.id", operator: "equals", value: 2}]}), features({overrides: {recursive_filters: false}})), /OR and nested/);
  assert.throws(() => planExplorerV1Query(spa("detail", {}, {conjunction: "and", items: [{id: "a", field: "source.id", operator: "equals", value: "9007199254740993"}]}), features()), /exact JSON number range/);
});

test("buckets: text grammar to structured specs; bucket measures emit one column per range", () => {
  assert.deepEqual(parseBucketRanges("0-9, 10+, -3, 7", "numeric"), {kind: "numeric", ranges: [{min: 0, max: 9, label: "0-9"}, {min: 10, label: "10+"}, {max: 3, label: "-3"}, {min: 7, max: 7, label: "7"}]});
  assert.deepEqual(parseBucketRanges("*/10", "year"), {kind: "year", step: 10});
  assert.deepEqual(parseBucketRanges("today, yesterday, 2-7", "relative_days").ranges[1], {min: -1, max: -1, label: "yesterday"});
  assert.throws(() => parseBucketRanges("*/5", "elapsed_days"), /step/);
  assert.throws(() => parseBucketRanges("9-1", "numeric"), /reversed/);
  const plan = planExplorerV1Query(spa("aggregate", {groupBy: ["source.amount"], groupConfigs: {"source.amount": {groupFormat: "buckets", bucketRanges: "0-9, 10+"}},
    aggregates: [{field: "source.due_on", function: "age_buckets", bucketRanges: "0-30, 31+"}]}), features());
  assert.deepEqual(plan.query.group_by, [{field: "amount", alias: "amount_buckets", buckets: {kind: "numeric", ranges: [{min: 0, max: 9, label: "0-9"}, {min: 10, label: "10+"}]}}]);
  assert.deepEqual(plan.query.select[1], {aggregate: "bucket_count", field: "due_on", alias: "age_buckets_source_due_on", buckets: {kind: "elapsed_days", ranges: [{min: 0, max: 30, label: "0-30"}, {min: 31, label: "31+"}]}});
  assert.deepEqual(plan.columns.slice(1).map((column) => [column.wire, column.spa.id, column.spa.label]), [["age_buckets_source_due_on__bucket_1", "age_buckets_source_due_on__bucket_1", "Due On: 0-30 days"], ["age_buckets_source_due_on__bucket_2", "age_buckets_source_due_on__bucket_2", "Due On: 31+ days"]]);
  assert.throws(() => planExplorerV1Query(spa("aggregate", {groupBy: ["source.name"], groupConfigs: {"source.name": {groupFormat: "text_prefix"}}, aggregates: []}), features()), /Text prefix groups is not available/);
  assert.throws(() => planExplorerV1Query(spa("aggregate", {groupBy: ["source.amount"], groupConfigs: {"source.amount": {groupFormat: "buckets", bucketRanges: "1-2"}}}), features({overrides: {buckets: false}})), /not available/);
});

test("Detail: repeated columns alias, exact count, summary aggregates and refusals of unpromised members", () => {
  const plan = planExplorerV1Query(spa("detail", {selected: ["source.id", "source.amount"], columns: [{field: "source.id"}, {field: "source.amount", alias: "Amt"}, {field: "source.id", alias: "Again"}], orderBy: [{field: "source.amount", direction: "desc"}]}), features());
  assert.deepEqual(plan.query.select, ["id", "amount", {field: "id", alias: "id_2"}]);
  assert.deepEqual(plan.columns.map((column) => column.spa.id), ["source.id", "source.amount", "source.id~2"]);
  assert.deepEqual(plan.query.order_by, [{field: "amount", direction: "desc"}]);
  const summary = planExplorerV1Query(spa("aggregate", {aggregates: [{field: "source.active", function: "true_percentage"}, {field: "source.amount", function: "sum", ignoreNulls: "auto"}]}), features()).query;
  assert.deepEqual(summary.select, [{aggregate: "true_percentage", field: "active", alias: "true_percentage_source_active"}, {aggregate: "sum", field: "amount", alias: "sum_source_amount", ignore_nulls: "auto"}]);
  assert.equal(summary.group_by, undefined);
  assert.throws(() => planExplorerV1Query(spa("aggregate", {aggregates: [{field: "source.active", function: "true_count"}]}), features({overrides: {boolean_aggregates: false}})), /boolean aggregates/);
  assert.throws(() => planExplorerV1Query(spa("graph", {groupBy: ["source.id"]}), features({overrides: {graph: false}})), /Graph view is not available/);
  assert.equal(planExplorerV1Query(spa("detail", {}), features({overrides: {count_exact: false}})).query.count, undefined);
  assert.throws(() => planExplorerV1Query(spa("detail", {}, undefined, {number: 1, size: 500}), features()), /at most 100 rows/);
});

test("exact codecs: an inexact JSON number lexeme is refused", async () => {
  const {fetch} = host({answer: (body) => new Response(`{"ok":true,"data":{"format":"selecto.explorer-query-result","format_version":1,"domain":{"fingerprint":"fp"},"features":{"revision":"sha256:r1"},"columns":[{"id":"id","label":"id","type":"integer","encoding":"json","nullable":false,"role":"field","field":"id"}],"rows":[[9007199254740993]],"row_count":1,"row_format":"arrays","subtables":{},"page":{"limit":30,"offset":0,"has_more":false},"total_count":1}}`, {headers: {"content-type": "application/json"}})});
  await assert.rejects(adapterFor(fetch).execute(spa("detail", {})), /inexact numeric lexeme|invalid integer/);
});

test("features revision drift after the domain loaded is refused before any query", async () => {
  let revision = "sha256:r1";
  const {fetch, calls} = host({doc: () => features({revision}), answer: () => {throw new Error("must not query");}});
  const adapter = adapterFor(fetch);
  await adapter.getDomain("items");
  revision = "sha256:r2";
  await assert.rejects(adapter.execute(spa("detail", {})), (error) => error.code === "stale_explorer_features");
  assert.ok(!calls.some((call) => call.path.endsWith("/explorer-query")));
});

test("export downloads through queryExplorer with the Accept media type and host filename", async () => {
  let sent, accept;
  const {fetch} = host({answer: () => {throw new Error("no json query");}, exported: (body, init) => { sent = body; accept = new Headers(init.headers).get("accept"); return new Response("id\r\n1\r\n", {headers: {"content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=\"items.csv\""}}); }});
  const adapter = adapterFor(fetch);
  const file = await adapter.export(spa("aggregate", {groupBy: ["source.active", "source.due_on"], aggregates: [{field: "source.id", function: "count"}], aggregateGrid: true}, undefined, {number: 2, size: 10}), "csv");
  assert.equal(accept, "text/csv");
  assert.deepEqual(sent.query.export, {all_rows: true, shape: "rows"});
  assert.equal(sent.query.limit, undefined);
  assert.equal(file.filename, "items.csv");
  assert.equal(await file.data.text(), "id\r\n1\r\n");
  await assert.rejects(adapter.export(spa("detail", {}), "xlsx"), /xlsx export is not available/);
  const grid = planExplorerV1Query({...spa("aggregate", {groupBy: ["source.active", "source.due_on"], aggregates: [{field: "source.id", function: "count"}], aggregateGrid: true}), exportShape: "grid"}, features(), {export: true}).query;
  assert.deepEqual(grid.export, {all_rows: true, shape: "grid"});
  assert.equal(grid.complete, undefined);
});

test("descriptor of a narrow host lists every unpromised feature", () => {
  const descriptor = toExplorerV1Descriptor(features({overrides: {aggregate: false, graph: false, grid: false, buckets: false, export: [], count_exact: false}}));
  assert.deepEqual(descriptor.capabilities, ["detail"]);
  const ids = descriptor.metadata.canonical.unsupported.map((item) => item.id);
  for (const id of ["view.aggregate", "view.graph", "view.aggregate_grid", "group.buckets", "service.export", "page.total_rows"]) assert.ok(ids.includes(id), id);
  assert.ok(!descriptor.fields.find((field) => field.id === "source.amount").aggregateFunctions.includes("buckets"));
});

test("display labels humanize wire defaults and retain publication labels and descriptions", async () => {
  const doc = features();
  doc.fields = doc.fields.map((field) => field.path === "name" ? {...field, label: "Product title", description: "The public product name."} : field);
  const descriptor = toExplorerV1Descriptor(doc);
  assert.equal(descriptor.fields.find((field) => field.id === "source.id").label, "Id");
  assert.equal(descriptor.fields.find((field) => field.id === "source.due_on").label, "Due On");
  assert.equal(descriptor.fields.find((field) => field.id === "source.name").label, "Product title");
  assert.equal(descriptor.fields.find((field) => field.id === "source.name").metadata.description, "The public product name.");
  const {fetch} = host({doc: () => doc, answer: (body) => Response.json(result(body.query, [col("id", "integer", "field", {field: "id"}), col("name", "string", "field", {field: "name"})], [[1, "Widget"]], {total_count: 1}))});
  const response = await adapterFor(fetch).execute(spa("detail", {selected: ["source.id", "source.name"]}));
  assert.deepEqual(response.columns.map((column) => column.label), ["Id", "Product title"]);
  assert.deepEqual(descriptor.fields.find((field) => field.id === "source.due_on").metadata.canonical.dateShortcuts, ["today", "this_year"]);
});

test("availability helpers keep unsupported shared intent intact and refuse before querying", async () => {
  const {assertExplorerRequestSupported, isExplorerFeatureAvailable, unsupportedCanonicalFeatures} = await import("../dist/index.js");
  const doc = features({overrides: {recursive_filters: false, rollup: false, group_formats: false, buckets: false}});
  const descriptor = toExplorerV1Descriptor(doc);
  assert.equal(isExplorerFeatureAvailable(descriptor, "service.saved_views"), false);
  assert.equal(isExplorerFeatureAvailable(descriptor, "view.graph"), true);
  assert.deepEqual(unsupportedCanonicalFeatures({}), []);
  const cases = [
    spa("detail", {rowClickAction: "edit"}),
    spa("detail", {preventDenormalization: false}),
    spa("aggregate", {aggregates: [{field: "source.amount", function: "sum", ignoreNulls: true}]}),
    spa("aggregate", {groupBy: ["source.id"], rollup: true}),
    spa("aggregate", {groupBy: ["source.name"], groupConfigs: {"source.name": {groupFormat: "text_prefix", prefixLength: 1}}}),
    spa("detail", {}, {conjunction: "or", items: []}),
    spa("detail", {}, {conjunction: "and", items: [{conjunction: "and", items: []}]}),
    spa("graph", {graph: {measures: [{transform: {type: "running_total"}}]}})
  ];
  for (const request of cases) {
    const before = structuredClone(request);
    assert.throws(() => assertExplorerRequestSupported(descriptor, request), ExplorerIntentError);
    assert.throws(() => planExplorerV1Query(request, doc), ExplorerIntentError);
    assert.deepEqual(request, before);
    assert.equal(assertExplorerRequestSupported({}, request), request);
  }
  const visualStyled = spa("graph", {
    groupBy: ["source.name"],
    aggregates: [{field: "source.amount", function: "avg", alias: "p50"}, {field: "source.amount", function: "max", alias: "p95"}],
    graph: {
      chartType: "horizontal_bar",
      measures: [
        {seriesId: "p50", chartType: "bar", axis: "left", stack: "lat", color: "#3b82f6", transform: {type: "none"}},
        {seriesId: "p95", chartType: "tail", axis: "right"}
      ]
    }
  });
  assert.equal(assertExplorerRequestSupported(descriptor, visualStyled), visualStyled);
});


test("advertised case-insensitive text operators are preserved in controls and intent", () => {
  const doc = features();
  doc.fields = doc.fields.map((field) => field.path === "name" ? {...field, operators: [...new Set([...field.operators, "starts_with_ci", "text_contains_ci", "ends_with_ci"])]} : field);
  const descriptor = toExplorerV1Descriptor(doc);
  for (const [operator, wire] of [["starts_with_ci", "starts_with_ci"], ["contains_ci", "text_contains_ci"], ["ends_with_ci", "ends_with_ci"]]) {
    assert.ok(descriptor.fields.find((field) => field.id === "source.name").filterOperators.includes(operator));
    const plan = planExplorerV1Query(spaRequest(operator), doc);
    assert.deepEqual(plan.query.filters, [{field: "name", op: wire, value: "aurora"}]);
  }
  function spaRequest(operator) { return spa("detail", {}, {conjunction: "and", items: [{id: "f", field: "source.name", operator, value: "aurora"}]}); }
});

test('Explorer v1 period discovery and translation preserve calendar values at detail and aggregate grain',()=>{
  const document=structuredClone(features());const due=document.fields.find(f=>f.id==='due_on');due.operators.splice(1,0,'on');
  const descriptor=toExplorerV1Descriptor(document);assert.ok(descriptor.fields.find(f=>f.id==='source.due_on').filterOperators.includes('on'));
  const baseRequest={schema:'selecto.spa.query-request/v1',domainId:'items',view:'detail',state:{selected:['source.id'],orderBy:[],groupBy:[],aggregates:[],rollup:false,preventDenormalization:true,fieldConfigs:{},groupConfigs:{}},filters:{conjunction:'and',items:[{id:'f',field:'source.due_on',operator:'on',value:'2026-01'}]},page:{number:1,size:10}};
  assert.deepEqual(planExplorerV1Query(baseRequest,document).query.filters,[{field:'due_on',op:'on',value:'2026-01'}]);
  const aggregate=structuredClone(baseRequest);aggregate.view='aggregate';aggregate.state.groupBy=['source.due_on'];aggregate.state.aggregates=[{field:'source.amount',function:'sum',alias:'total'}];
  assert.deepEqual(planExplorerV1Query(aggregate,document).query.filters,[{field:'due_on',op:'on',value:'2026-01'}]);
  for(const value of ['2026-13','2026-01-15T10']) {const r=structuredClone(baseRequest);r.filters.items[0].value=value;assert.throws(()=>planExplorerV1Query(r,document),/valid calendar period/);}
  due.operators=due.operators.filter(op=>op!=='on');assert.ok(!toExplorerV1Descriptor(document).fields.find(f=>f.id==='source.due_on').filterOperators.includes('on'));assert.throws(()=>planExplorerV1Query(baseRequest,document),/not available/);
});

test('Explorer read-clock advertisements validate the closed tokens and require supports.as_of',async()=>{
  const {assertExplorerFeatures,AS_OF_TOKENS}=await import('@selecto/canonical-client');
  const f=features({overrides:{as_of:true,as_of_tokens:[...AS_OF_TOKENS]}});
  assert.equal(assertExplorerFeatures(f),f);
  for(const as_of_tokens of [['Yesterday'],[' yesterday'],['today'],['yesterday','yesterday'],null,'yesterday']) {
    const bad=structuredClone(f);bad.supports.as_of_tokens=as_of_tokens;
    assert.throws(()=>assertExplorerFeatures(bad),/as_of_tokens/);
  }
  f.supports.as_of=false;assert.throws(()=>assertExplorerFeatures(f),/requires supports.as_of/);
  delete f.supports.as_of_tokens;assert.equal(assertExplorerFeatures(f),f);
});

test("grouped/graph orderBy translates underlying sortable measure field to canonical aggregate alias", () => {
  const doc = structuredClone(features());
  doc.fields.push(
    {...base, id: "p50_us", path: "p50_us", label: "p50 (µs)", type: "decimal", encoding: "decimal-string", operators: numeric, aggregates: ["avg", "min", "max"]},
    {...base, id: "p95_us", path: "p95_us", label: "p95 (µs)", type: "decimal", encoding: "decimal-string", sortable: false, operators: numeric, aggregates: ["avg", "min", "max"]}
  );
  // Graph view: orderBy references underlying sortable field source.p50_us -> translated to aggregate canonical alias p50_s
  const graphPlan = planExplorerV1Query(spa("graph", {
    groupBy: ["source.name"],
    aggregates: [{field: "source.p50_us", function: "avg", alias: "p50 (µs)"}, {field: "source.p95_us", function: "avg", alias: "p95 (µs)"}],
    orderBy: [{field: "source.p50_us", direction: "asc"}]
  }), doc);
  assert.deepEqual(graphPlan.query.order_by, [{field: "p50_s", direction: "asc"}]);

  // Aggregate view (non-rollup): same translation applies; non-sortable field is ignored
  const aggPlan = planExplorerV1Query(spa("aggregate", {
    groupBy: ["source.name"],
    aggregates: [{field: "source.p50_us", function: "avg", alias: "p50 (µs)"}, {field: "source.p95_us", function: "avg", alias: "p95 (µs)"}],
    rollup: false,
    orderBy: [{field: "source.p95_us", direction: "desc"}, {field: "source.p50_us", direction: "desc"}]
  }), doc);
  assert.deepEqual(aggPlan.query.order_by, [{field: "p50_s", direction: "desc"}]);

  // Aggregate view with rollup keeps group-path order (no order_by)
  const rollupPlan = planExplorerV1Query(spa("aggregate", {
    groupBy: ["source.name"],
    aggregates: [{field: "source.p50_us", function: "avg", alias: "p50 (µs)"}],
    rollup: true,
    orderBy: [{field: "source.p50_us", direction: "asc"}]
  }), doc);
  assert.equal(rollupPlan.query.order_by, undefined);

  // Explicit aggregate alias and group field still resolve directly
  const aliasPlan = planExplorerV1Query(spa("graph", {
    groupBy: ["source.name"],
    aggregates: [{field: "source.amount", function: "sum", alias: "Total"}],
    orderBy: [{field: "Total", direction: "desc"}, {field: "source.name", direction: "asc"}]
  }), doc);
  assert.deepEqual(aliasPlan.query.order_by, [{field: "Total", direction: "desc"}, {field: "name", direction: "asc"}]);
});

test("canonical graph without additive v1.x fields preserves exact existing response shape", async () => {
  const {fetch} = host({answer: (body) => Response.json(result(body.query, [
    col("name", "string", "group", {field: "name"}),
    col("sum_source_amount", "decimal", "aggregate", {aggregate: "sum", field: "amount"})
  ], [["Rust", "12.50"], ["Go", "24.00"]], {
    total_count: 2,
    row_meta: [
      {level: 1, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: "Rust"}]}},
      {level: 1, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: "Go"}]}}
    ]
  }))});
  const adapter = adapterFor(fetch);
  const response = await adapter.execute(spa("graph", {
    groupBy: ["source.name"],
    aggregates: [{field: "source.amount", function: "sum"}],
    graph: {chartType: "bar"}
  }));
  assert.equal(Object.hasOwn(response, "graph"), false);
  assert.deepEqual(response.rows, [
    {"source.name": "Rust", sum_source_amount: "12.50"},
    {"source.name": "Go", sum_source_amount: "24.00"}
  ]);
});

test("canonical graph synthesizes horizontal_bar + tail, log scale, colorBy/patternBy label exclusion, referenceLines, showValues, relativeMultiplier", async () => {
  const doc = structuredClone(features());
  doc.fields.push(
    {...base, id: "group_name", path: "group_name", label: "Group", type: "string", encoding: "string", operators: numeric, aggregates: ["count"]},
    {...base, id: "is_pure", path: "is_pure", label: "Is Pure", type: "boolean", encoding: "json", operators: ["eq"], aggregates: ["count"]},
    {...base, id: "p50_us", path: "p50_us", label: "p50 (µs)", type: "decimal", encoding: "decimal-string", operators: numeric, aggregates: ["avg"]},
    {...base, id: "p95_us", path: "p95_us", label: "p95 (µs)", type: "decimal", encoding: "decimal-string", operators: numeric, aggregates: ["avg"]}
  );
  doc.limits.max_group_by = 4;
  let sent;
  const {fetch} = host({doc: () => doc, answer: (body) => {
    sent = body;
    return Response.json(result(body.query, [
      col("name", "string", "group", {field: "name"}),
      col("group_name", "string", "group", {field: "group_name"}),
      col("is_pure", "boolean", "group", {field: "is_pure"}),
      col("p50_s", "decimal", "aggregate", {aggregate: "avg", field: "p50_us"}),
      col("p95_s", "decimal", "aggregate", {aggregate: "avg", field: "p95_us"})
    ], [
      ["Rust", "compiled", false, "120.50", "240.00"],
      ["Python", "#f97316", true, "1450.25", "2900.75"],
      ["Unknown", "other", null, "2500.00", null]
    ], {
      total_count: 3,
      row_meta: [
        {level: 3, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: "Rust"}]}},
        {level: 3, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: "Python"}]}},
        {level: 3, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: "Unknown"}]}}
      ]
    }));
  }});
  const adapter = adapterFor(fetch);
  const response = await adapter.execute(spa("graph", {
    groupBy: ["source.name", "source.group_name", "source.is_pure"],
    aggregates: [
      {field: "source.p50_us", function: "avg", alias: "p50 (µs)"},
      {field: "source.p95_us", function: "avg", alias: "p95 (µs)"}
    ],
    orderBy: [{field: "source.p50_us", direction: "asc"}],
    graph: {
      chartType: "horizontal_bar",
      valueScale: "log",
      showValues: true,
      relativeMultiplier: "min",
      colorBy: "source.group_name",
      patternBy: "source.is_pure",
      colorPalette: {compiled: "#3b82f6", managed: "#22c55e"},
      referenceLines: [{value: 1000, label: "1 ms SLA", color: "#f59e0b", axis: "left"}],
      measures: [{chartType: "bar"}, {chartType: "tail"}]
    }
  }));
  assert.deepEqual(sent.query.order_by, [{field: "p50_s", direction: "asc"}]);
  assert.ok(response.graph);
  assert.equal(response.graph.chartType, "horizontal_bar");
  assert.deepEqual(response.graph.labelFields, ["source.name"]);
  assert.deepEqual(response.graph.labels, ["Rust", "Python", "Unknown"]);
  assert.equal(response.graph.valueScale, "log");
  assert.equal(response.graph.showValues, true);
  assert.equal(response.graph.relativeMultiplier, "min");
  assert.equal(response.graph.colorBy, "source.group_name");
  assert.equal(response.graph.patternBy, "source.is_pure");
  assert.deepEqual(response.graph.pointColors, ["#3b82f6", "#f97316", null]);
  assert.deepEqual(response.graph.pointPatterns, [null, "hatch", null]);
  assert.deepEqual(response.graph.referenceLines, [{value: 1000, label: "1 ms SLA", color: "#f59e0b", axis: "left"}]);
  assert.deepEqual(response.graph.axes, [{id: "left"}]);
  assert.equal(response.graph.series.length, 2);
  assert.deepEqual(response.graph.series[0], {
    id: "series_1", name: "p50 (µs)", measure: "p50 (µs)",
    values: [120.5, 1450.25, 2500], rawValues: ["120.50", "1450.25", "2500.00"],
    rows: [0, 1, 2], chartType: "bar", axis: "left"
  });
  assert.deepEqual(response.graph.series[1], {
    id: "series_2", name: "p95 (µs)", measure: "p95 (µs)",
    values: [240, 2900.75, null], rawValues: ["240.00", "2900.75", null],
    rows: [0, 1, 2], chartType: "tail", axis: "left"
  });
});

test("canonical graph synthesizes dumbbell, dual axes, xScale log + seriesGroup breakout, patternBy coercions, and styling-only label fallback", async () => {
  const doc = structuredClone(features());
  doc.fields.push(
    {...base, id: "workers", path: "workers", label: "Workers", type: "integer", encoding: "json", operators: numeric, aggregates: ["avg"]},
    {...base, id: "flag", path: "flag", label: "Flag", type: "string", encoding: "string", operators: numeric, aggregates: ["count"]}
  );
  // 1. Dumbbell with dual axes, stack/color/seriesId, and patternBy truthy string/numeric coercions
  const {fetch: dbFetch} = host({doc: () => doc, answer: (body) => Response.json(result(body.query, [
    col("name", "string", "group", {field: "name"}),
    col("flag", "string", "group", {field: "flag"}),
    col("min_source_amount", "decimal", "aggregate", {aggregate: "min", field: "amount"}),
    col("max_source_amount", "decimal", "aggregate", {aggregate: "max", field: "amount"})
  ], [
    ["A", "1", "10.00", "50.00"],
    ["B", "true", "20.00", "80.00"],
    ["C", "0", "30.00", "90.00"],
    ["D", "false", "40.00", "100.00"]
  ], {
    total_count: 4,
    row_meta: ["A", "B", "C", "D"].map((v) => ({level: 2, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: v}]}}))
  }))});
  const dbRes = await adapterFor(dbFetch).execute(spa("graph", {
    groupBy: ["source.name", "source.flag"],
    aggregates: [{field: "source.amount", function: "min"}, {field: "source.amount", function: "max"}],
    graph: {
      chartType: "dumbbell",
      showValues: true,
      relativeMultiplier: "max",
      patternBy: "source.flag",
      measures: [
        {seriesId: "low", chartType: "bar", axis: "left", stack: "range", color: "#22c55e"},
        {seriesId: "high", chartType: "line", axis: "right", color: "#ef4444"}
      ]
    }
  }));
  assert.equal(dbRes.graph.chartType, "dumbbell");
  assert.equal(dbRes.graph.relativeMultiplier, "max");
  assert.deepEqual(dbRes.graph.labelFields, ["source.name"]);
  assert.deepEqual(dbRes.graph.labels, ["A", "B", "C", "D"]);
  assert.deepEqual(dbRes.graph.pointPatterns, ["hatch", "hatch", null, null]);
  assert.deepEqual(dbRes.graph.axes, [{id: "left"}, {id: "right"}]);
  assert.equal(dbRes.graph.series[0].id, "low");
  assert.equal(dbRes.graph.series[0].stack, "range");
  assert.equal(dbRes.graph.series[0].color, "#22c55e");
  assert.equal(dbRes.graph.series[1].id, "high");
  assert.equal(dbRes.graph.series[1].axis, "right");
  assert.equal(dbRes.graph.series[1].chartType, "line");

  // 2. xScale: "log" + valueScale: "log" with seriesGroup breakout and sparse rows
  const {fetch: scaleFetch} = host({doc: () => doc, answer: (body) => Response.json(result(body.query, [
    col("workers", "integer", "group", {field: "workers"}),
    col("name", "string", "group", {field: "name"}),
    col("avg_source_amount", "decimal", "aggregate", {aggregate: "avg", field: "amount"})
  ], [
    [1, "Rust", "100"],
    [4, "Rust", "120"],
    [1, "Go", "200"]
  ], {
    total_count: 3,
    row_meta: [
      {level: 2, kind: "detail", drilldown: {column: "workers", filters: [{field: "workers", op: "eq", value: 1}]}},
      {level: 2, kind: "detail", drilldown: {column: "workers", filters: [{field: "workers", op: "eq", value: 4}]}},
      {level: 2, kind: "detail", drilldown: {column: "workers", filters: [{field: "workers", op: "eq", value: 1}]}}
    ]
  }))});
  const scaleRes = await adapterFor(scaleFetch).execute(spa("graph", {
    groupBy: ["source.workers", "source.name"],
    aggregates: [{field: "source.amount", function: "avg"}],
    graph: {chartType: "line", xScale: "log", valueScale: "log", seriesGroup: "source.name"}
  }));
  assert.equal(scaleRes.graph.xScale, "log");
  assert.equal(scaleRes.graph.valueScale, "log");
  assert.deepEqual(scaleRes.graph.labelFields, ["source.workers"]);
  assert.deepEqual(scaleRes.graph.labels, ["1", "4"]);
  assert.deepEqual(scaleRes.graph.seriesGroup, {field: "source.name", label: "Name", values: ["Rust", "Go"]});
  assert.equal(scaleRes.graph.series.length, 2);
  assert.equal(scaleRes.graph.series[0].chartType, "line");
  assert.equal(scaleRes.graph.series[0].groupValue, "Rust");
  assert.deepEqual(scaleRes.graph.series[0].values, [100, 120]);
  assert.deepEqual(scaleRes.graph.series[0].rows, [0, 1]);
  assert.equal(scaleRes.graph.series[1].groupValue, "Go");
  assert.deepEqual(scaleRes.graph.series[1].values, [200, null]);
  assert.deepEqual(scaleRes.graph.series[1].rows, [2, null]);

  // 3. When colorBy is the only non-breakout group, it is retained in labelFields
  const {fetch: onlyColorFetch} = host({doc: () => doc, answer: (body) => Response.json(result(body.query, [
    col("name", "string", "group", {field: "name"}),
    col("count_source_id", "integer", "aggregate", {aggregate: "count", field: "id"})
  ], [["compiled", 5], ["managed", 3]], {
    total_count: 2,
    row_meta: [
      {level: 1, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: "compiled"}]}},
      {level: 1, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value: "managed"}]}}
    ]
  }))});
  const onlyColorRes = await adapterFor(onlyColorFetch).execute(spa("graph", {
    groupBy: ["source.name"],
    aggregates: [{field: "source.id", function: "count"}],
    graph: {colorBy: "source.name", colorPalette: {compiled: "#3b82f6", managed: "#22c55e"}}
  }));
  assert.deepEqual(onlyColorRes.graph.labelFields, ["source.name"]);
  assert.deepEqual(onlyColorRes.graph.labels, ["compiled", "managed"]);
  assert.deepEqual(onlyColorRes.graph.pointColors, ["#3b82f6", "#22c55e"]);
});

test("canonical graph validates colorBy, patternBy, colorPalette, referenceLines, and still refuses server-side transforms", () => {
  const doc = features();
  const baseGraph = (graph) => spa("graph", {
    groupBy: ["source.name", "source.active"],
    aggregates: [{field: "source.amount", function: "sum"}],
    graph
  });
  // colorBy / patternBy must be in groupBy and not equal to seriesGroup
  assert.throws(() => planExplorerV1Query(baseGraph({colorBy: "source.id"}), doc), /colorBy must be listed in groupBy/);
  assert.throws(() => planExplorerV1Query(baseGraph({colorBy: "source.active", seriesGroup: "source.active"}), doc), /colorBy must not equal seriesGroup/);
  assert.throws(() => planExplorerV1Query(baseGraph({patternBy: "source.id"}), doc), /patternBy must be listed in groupBy/);
  assert.throws(() => planExplorerV1Query(baseGraph({patternBy: "source.active", seriesGroup: "source.active"}), doc), /patternBy must not equal seriesGroup/);
  // colorPalette <= 64 entries and #RRGGBB values
  const tooManyColors = Object.fromEntries(Array.from({length: 65}, (_, i) => [`k${i}`, "#3b82f6"]));
  assert.throws(() => planExplorerV1Query(baseGraph({colorBy: "source.active", colorPalette: tooManyColors}), doc), /at most 64 entries/);
  assert.throws(() => planExplorerV1Query(baseGraph({colorBy: "source.active", colorPalette: {a: "red"}}), doc), /#RRGGBB/);
  assert.throws(() => planExplorerV1Query(baseGraph({colorBy: "source.active", colorPalette: {["x".repeat(81)]: "#3b82f6"}}), doc), /1 to 80 characters/);
  // referenceLines <= 8 entries and finite value
  const tooManyRefs = Array.from({length: 9}, (_, i) => ({value: i + 1}));
  assert.throws(() => planExplorerV1Query(baseGraph({referenceLines: tooManyRefs}), doc), /at most 8 reference lines/);
  assert.throws(() => planExplorerV1Query(baseGraph({referenceLines: [{value: Number.NaN}]}), doc), /finite number/);
  assert.throws(() => planExplorerV1Query(baseGraph({referenceLines: [{value: Number.POSITIVE_INFINITY}]}), doc), /finite number/);
  assert.throws(() => planExplorerV1Query(baseGraph({referenceLines: [{value: "1000"}]}), doc), /finite number/);
  // Server-side transform is still refused when graph.series_planning is unsupported
  assert.throws(() => planExplorerV1Query(baseGraph({measures: [{chartType: "line", transform: {type: "running_total"}}]}), doc), /Host-planned graph series/);
});

test("styled graph groups retain every distinct aggregate and refuse duplicate cells", async () => {
  const rows = [["East", true, "12.50"], ["East", false, "24.00"]];
  const {fetch} = host({answer: body => Response.json(result(body.query, [
    col("name", "string", "group", {field: "name"}),
    col("active", "boolean", "group", {field: "active"}),
    col("sum_source_amount", "decimal", "aggregate", {aggregate: "sum", field: "amount"})
  ], rows, {total_count: 2, row_meta: rows.map(([value]) => ({
    level: 2, kind: "detail", drilldown: {column: "name", filters: [{field: "name", op: "eq", value}]}
  }))}))});
  const request = spa("graph", {
    groupBy: ["source.name", "source.active"],
    aggregates: [{field: "source.amount", function: "sum"}],
    graph: {colorBy: "source.active", patternBy: "source.active"}
  });
  const {graph} = await adapterFor(fetch).execute(request);
  assert.deepEqual(graph.labelFields, ["source.name", "source.active"]);
  assert.deepEqual(graph.labels, ["East · true", "East · false"]);
  assert.deepEqual(graph.pointPatterns, ["hatch", null]);
  assert.deepEqual(graph.series[0].rows, [0, 1]);
  assert.deepEqual(graph.series[0].values, [12.5, 24]);
  assert.deepEqual(graph.series[0].rawValues, ["12.50", "24.00"]);
  rows[1][1] = true;
  await assert.rejects(adapterFor(fetch).execute(request), /duplicate graph cell/);
});

test("graph planning rejects unknown options with or without additive styling", () => {
  for (const graph of [{unexpected: true}, {showValues: true, unexpected: true}]) {
    assert.throws(() => planExplorerV1Query(spa("graph", {
      groupBy: ["source.name"], aggregates: [{field: "source.amount", function: "sum"}], graph
    }), features()), /unexpected/);
  }
});

test("graph options cannot bypass validation or overwrite generated series IDs", () => {
  const state = {groupBy: ["source.name"], aggregates: [
    {field: "source.amount", function: "sum"}, {field: "source.amount", function: "avg"}]};
  const plan = (measures, view = "graph") => planExplorerV1Query(spa(view, {...state, graph: {measures}}), features());
  assert.throws(() => plan([{seriesId: "series_2"}]), /duplicate seriesId/);
  assert.throws(() => plan([{}, {seriesId: "series_1"}]), /duplicate seriesId/);
  assert.throws(() => plan([{chartType: "bar"}], "aggregate"), /graph/i);
  assert.throws(() => plan([null]), /object/);
  assert.throws(() => plan([{}, {}, {}]), /exceed/);
});

test("grouped and graph sorts deduplicate resolved columns before max_orders, keeping the first direction", () => {
  const doc = structuredClone(features());
  doc.limits.max_orders = 2;
  for (const view of ["aggregate", "graph"]) {
    for (const [first, second] of [["Total", "source.amount"], ["source.amount", "Total"]]) {
      const plan = planExplorerV1Query(spa(view, {
        groupBy: ["source.name"], rollup: false,
        aggregates: [{field: "source.amount", function: "sum", alias: "Total"}],
        orderBy: [
          {field: first, direction: "desc"},
          {field: second, direction: "asc"},
          {field: "source.name", direction: "asc"}
        ]
      }), doc);
      assert.deepEqual(plan.query.order_by, [
        {field: "Total", direction: "desc"},
        {field: "name", direction: "asc"}
      ]);
    }
  }
});
