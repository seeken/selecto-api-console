import assert from "node:assert/strict";
import test from "node:test";
import {CanonicalHttpError} from "@selecto/canonical-client";
import {createCanonicalHostAdapter, selectHostTransport} from "../dist/index.js";

const baseField = {
  nullable: false,
  description: null,
  selectable: true,
  sortable: true,
  filterable: true,
  groupable: true,
  collection: null,
  group_formats: [],
  buckets: [],
  date_shortcuts: [],
};

function makeFeatures(id, fingerprint, revision) {
  return {
    format: "selecto.explorer-features",
    format_version: 1,
    profile: "remote_query.explorer.v1",
    revision,
    domain: {id, fingerprint, publication: fingerprint},
    label: id === "orders" ? "Orders" : "Cafes",
    fields: [
      {...baseField, id: "id", path: "id", label: "id", type: "integer", encoding: "json", operators: ["eq", "ne"], aggregates: ["count"]},
      {...baseField, id: "status", path: "status", label: "status", type: "string", encoding: "string", operators: ["eq", "ne", "in"], aggregates: ["count", "count_distinct"]},
    ],
    collections: [],
    default: {select: ["id", "status"], order_by: [], group_by: [], aggregates: [], rollup: true},
    query_library: {segments: []},
    limits: {
      max_limit: 50, max_offset: 1000, max_select: 20, max_filters: 10, max_filter_depth: 3,
      max_filter_values: 20, max_orders: 4, max_group_by: 3, max_aggregates: 4, max_groups: 1000,
      max_result_cells: 1000, max_buckets: 10, max_export_rows: 0, max_count_rows: 100000,
    },
    supports: {
      detail: true, aggregate: true, graph: true, rollup: true, grid: true, nested: false,
      recursive_filters: true, group_formats: true, buckets: true, boolean_aggregates: true,
      count_exact: true, text_ops: true, date_shortcuts: true, timezones: "iana", export: [],
    },
    services: {},
    links: {},
  };
}

function makeGatewayHost() {
  const calls = [];
  let revision = "sha256:rev1";
  let token = "warrant-1";

  const fetch = async (url, init = {}) => {
    const href = String(url);
    const parsed = new URL(href);
    const auth = new Headers(init.headers).get("authorization");
    calls.push({href, path: parsed.pathname, auth, credentials: init.credentials});
    if (auth !== `Bearer ${token}`) {
      return Response.json({ok: false, error: {code: "warrant_expired", message: "expired", details: {}}}, {status: 401});
    }
    if (parsed.pathname === "/api/_selecto/catalog") {
      return Response.json({
        format: "selecto.domain-catalog",
        format_version: 1,
        domains: [
          {id: "orders", label: "Orders", publication: "sha256:orders1", manifest: "/api/orders/"},
          {id: "cafes", label: "Cafes", publication: "sha256:cafes1", manifest: "/api/cafes/"},
        ],
      });
    }
    for (const [id, fp] of [["orders", "sha256:orders1"], ["cafes", "sha256:cafes1"]]) {
      if (parsed.pathname === `/api/${id}/`) {
        return Response.json({
          format: "selecto.canonical-domain-api",
          format_version: 1,
          domain: {name: id, version: "1.0.0", schema_version: 3, fingerprint: fp},
          profiles: ["remote_query.v1", "remote_query.explorer.v1"],
          routes: [
            {method: "GET", operation_id: "getDomain", path: `/api/${id}/domain`},
            {method: "GET", operation_id: "describeDomain", path: `/api/${id}`},
            {method: "GET", operation_id: "getDomainCatalog", path: "/api/_selecto/catalog"},
            {method: "GET", operation_id: "getOpenApi", path: `/api/${id}/openapi.json`},
            {method: "POST", operation_id: "queryDomain", path: `/api/${id}/query`},
            {method: "GET", operation_id: "getExplorerFeatures", path: `/api/${id}/explorer-features`},
            {method: "POST", operation_id: "queryExplorer", path: `/api/${id}/explorer-query`},
          ],
          query_capabilities: {optional_domain_pin: true},
        });
      }
      if (parsed.pathname === `/api/${id}/domain`) {
        return Response.json(
          {ok: false, error: {code: "operation_forbidden", message: "The whole domain is not published here.", details: {}}},
          {status: 403},
        );
      }
      if (parsed.pathname === `/api/${id}/explorer-features`) {
        return Response.json(makeFeatures(id, fp, revision));
      }
      if (parsed.pathname === `/api/${id}/explorer-query`) {
        const body = JSON.parse(init.body);
        if (body.features?.revision !== revision) {
          return Response.json(
            {ok: false, error: {code: "stale_explorer_features", message: "Features changed.", details: {}}},
            {status: 409},
          );
        }
        return Response.json({
          ok: true,
          data: {
            format: "selecto.explorer-query-result",
            format_version: 1,
            domain: {fingerprint: fp},
            features: {revision},
            columns: [
              {id: "id", label: "id", type: "integer", encoding: "json", nullable: false, role: "field", field: "id"},
              {id: "status", label: "status", type: "string", encoding: "string", nullable: false, role: "field", field: "status"},
            ],
            rows: [[1, "open"]],
            row_count: 1,
            row_format: "arrays",
            subtables: {},
            page: {limit: 25, offset: 0, has_more: false},
            total_count: 1,
          },
          meta: {},
        });
      }
    }
    throw new Error(`unexpected ${href}`);
  };

  return {
    calls,
    fetch,
    setRevision(next) { revision = next; },
    setToken(next) { token = next; },
    currentToken: () => token,
  };
}

test("selecto-postgres explorer works without /domain, with cross-origin bearer warrant and cached steady-state queries", async () => {
  const gw = makeGatewayHost();
  const transportOptions = {
    baseUrl: "/api",
    catalogPath: "/api/_selecto/catalog",
    origin: "https://gateway.example",
    credentials: "omit",
    bearerToken: async () => gw.currentToken(),
    fetch: gw.fetch,
  };

  const mode = await selectHostTransport({...transportOptions, mode: "auto"});
  assert.equal(mode, "canonical");

  gw.calls.length = 0;
  const adapter = createCanonicalHostAdapter({...transportOptions, cacheDiscovery: true});
  const domains = await adapter.listDomains();
  assert.deepEqual(domains.map((d) => d.id), ["orders", "cafes"]);
  // Catalog fetched once, never N+1; /domain never called.
  assert.equal(gw.calls.filter((c) => c.path === "/api/_selecto/catalog").length, 1);
  assert.equal(gw.calls.filter((c) => c.path.endsWith("/domain")).length, 0);
  assert.ok(gw.calls.every((c) => c.auth === "Bearer warrant-1" && c.credentials === "omit"));

  gw.calls.length = 0;
  const response = await adapter.execute({
    schema: "selecto.spa.query-request/v1",
    domainId: "orders",
    view: "detail",
    state: {selected: ["source.id", "source.status"], orderBy: [], groupBy: [], aggregates: []},
    filters: {conjunction: "and", items: []},
    page: {number: 1, size: 25},
  });
  assert.deepEqual(response.rows, [{"source.id": 1, "source.status": "open"}]);
  // Steady-state query makes exactly ONE HTTP call when cacheDiscovery is enabled.
  assert.equal(gw.calls.length, 1);
  assert.equal(gw.calls[0].path, "/api/orders/explorer-query");

  // On 409 features drift, cache invalidates so reload/re-discovery picks up the new revision.
  gw.setRevision("sha256:rev2");
  await assert.rejects(
    () => adapter.execute({
      schema: "selecto.spa.query-request/v1",
      domainId: "orders",
      view: "detail",
      state: {selected: ["source.id", "source.status"], orderBy: [], groupBy: [], aggregates: []},
      filters: {conjunction: "and", items: []},
      page: {number: 1, size: 25},
    }),
    (err) => err instanceof CanonicalHttpError && err.status === 409 && err.code === "stale_explorer_features",
  );

  // Explicit reload after 409 rebinds cleanly to rev2.
  await adapter.getDomain("orders");
  assert.equal(adapter.binding("orders").revision, "sha256:rev2");
  const refreshed = await adapter.execute({
    schema: "selecto.spa.query-request/v1",
    domainId: "orders",
    view: "detail",
    state: {selected: ["source.id", "source.status"], orderBy: [], groupBy: [], aggregates: []},
    filters: {conjunction: "and", items: []},
    page: {number: 1, size: 25},
  });
  assert.deepEqual(refreshed.rows, [{"source.id": 1, "source.status": "open"}]);

  // Probing optional root-predicate and nested-detail contexts on selecto-postgres
  // refuses from the manifest without ever requesting forbidden /domain.
  gw.calls.length = 0;
  await assert.rejects(() => adapter.getRootPredicateContext("orders"), /remote_query\.v2 unavailable/);
  await assert.rejects(() => adapter.getNestedDetailContext("orders"), /getNestedDetailFeatures/);
  assert.equal(gw.calls.filter((c) => c.path.endsWith("/domain")).length, 0);
});
