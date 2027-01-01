import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCatalog,
  assertDescription,
  assertManifest,
  authenticatedFetch,
  CanonicalWireError,
  createCanonicalClient,
} from "../dist/index.js";

test("assertCatalog accepts feature-driven entries without explorer_metadata and still validates when present", () => {
  const catalog = assertCatalog({
    format: "selecto.domain-catalog",
    format_version: 1,
    domains: [
      {id: "orders", label: "Orders", publication: "sha256:abc", manifest: "/api/orders/"},
    ],
  });
  assert.equal(catalog.domains[0].explorer_metadata, undefined);
  assert.throws(
    () => assertCatalog({
      format: "selecto.domain-catalog",
      format_version: 1,
      domains: [
        {id: "orders", label: "Orders", publication: "sha256:abc", manifest: "/api/orders/", explorer_metadata: "https://evil.example/meta"},
      ],
    }),
    CanonicalWireError,
  );
});

test("assertManifest and client.describe validate caller-scoped selecto.describe responses", async () => {
  const manifest = assertManifest({
    format: "selecto.canonical-domain-api",
    format_version: 1,
    domain: {name: "orders", version: "1.0.1", schema_version: 3, fingerprint: "sha256:fp1"},
    profiles: ["remote_query.v1", "remote_query.explorer.v1"],
    routes: [
      {method: "GET", operation_id: "getDomain", path: "/api/orders/domain"},
      {method: "GET", operation_id: "describeDomain", path: "/api/orders"},
      {method: "GET", operation_id: "getDomainCatalog", path: "/api/_selecto/catalog"},
      {method: "GET", operation_id: "getOpenApi", path: "/api/orders/openapi.json"},
      {method: "POST", operation_id: "queryDomain", path: "/api/orders/query"},
    ],
  });

  const descriptionBody = {
    ok: true,
    data: {
      name: "orders",
      label: "Orders",
      fingerprint: "sha256:fp1",
      all_tenants: false,
      complete: true,
      page: {default: 100, most: 10000},
      fields: [
        {path: "id", label: "ID", type: "integer", select: true, sort: true, filter: ["eq"]},
        {path: "status", label: "Status", type: "string", select: true, sort: true, filter: ["eq", "ne"]},
      ],
      associations: [{path: "customer", label: "Customer", cardinality: "one"}],
    },
    meta: {},
  };

  let receivedAuth = null;
  let receivedCredentials = null;
  let receivedUrl = null;
  const client = createCanonicalClient({
    baseUrl: "/api",
    catalogPath: "/api/_selecto/catalog",
    origin: "https://gateway.example",
    credentials: "omit",
    bearerToken: async () => "es384-warrant-token",
    fetch: async (url, init) => {
      receivedUrl = String(url);
      receivedAuth = new Headers(init.headers).get("authorization");
      receivedCredentials = init.credentials;
      if (receivedUrl === "https://gateway.example/api/orders") return Response.json(descriptionBody);
      throw new Error(`unexpected ${receivedUrl}`);
    },
  });

  const desc = await client.describe(manifest);
  assert.equal(desc.name, "orders");
  assert.equal(desc.fields.length, 2);
  assert.equal(receivedUrl, "https://gateway.example/api/orders");
  assert.equal(receivedAuth, "Bearer es384-warrant-token");
  assert.equal(receivedCredentials, "omit");

  assert.throws(
    () => assertDescription({...descriptionBody, data: {...descriptionBody.data, fingerprint: "sha256:other"}}, "sha256:fp1"),
    /differs from manifest fingerprint/,
  );
});

test("authenticatedFetch rejects invalid origins and non-relative URLs", async () => {
  assert.throws(() => authenticatedFetch({}, "https://gateway.example/api"), CanonicalWireError);
  assert.throws(() => authenticatedFetch({}, "javascript:alert(1)"), CanonicalWireError);
  const fetcher = authenticatedFetch({
    fetch: async () => Response.json({}),
    bearerToken: "secret",
    credentials: "omit",
  }, "https://gateway.example");
  await assert.rejects(() => fetcher("https://evil.example/api/orders"), CanonicalWireError);
});

test("client.lookup, write, previewAction and executeAction speak remote_lookup.v1 and remote_write.v1", async () => {
  const manifest = assertManifest({
    format: "selecto.canonical-domain-api",
    format_version: 1,
    domain: {name: "orders", version: "1.0.1", schema_version: 3, fingerprint: "sha256:fp1"},
    profiles: ["remote_query.v1", "remote_lookup.v1", "remote_write.v1"],
    routes: [
      {method: "GET", operation_id: "describeDomain", path: "/api/orders"},
      {method: "POST", operation_id: "queryDomain", path: "/api/orders/query"},
      {method: "POST", operation_id: "lookupDomain", path: "/api/orders/lookup"},
      {method: "POST", operation_id: "writeDomain", path: "/api/orders/write"},
      {method: "POST", operation_id: "executeAction", path: "/api/orders/actions/{action}"},
      {method: "POST", operation_id: "previewAction", path: "/api/orders/actions/{action}/preview"},
    ],
  });

  const calls = [];
  const client = createCanonicalClient({
    baseUrl: "/api",
    origin: "https://gateway.example",
    credentials: "omit",
    bearerToken: "warrant-writer",
    fetch: async (url, init = {}) => {
      const parsed = new URL(String(url));
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({path: parsed.pathname, ifMatch: new Headers(init.headers).get("if-match"), body});
      if (parsed.pathname === "/api/orders/lookup") {
        return Response.json({
          ok: true,
          data: {
            format: "selecto.lookup-result",
            format_version: 1,
            domain: {fingerprint: "sha256:fp1"},
            columns: [],
            rows: [{key: 1, label: "Pinecone Coffee", show: {}}],
            has_more: false,
          },
        });
      }
      if (parsed.pathname === "/api/orders/write") {
        return Response.json({ok: true, data: {operation: "update", affected_rows: 1}});
      }
      if (parsed.pathname === "/api/orders/actions/approve/preview") {
        return Response.json({ok: true, data: {token: "a".repeat(64), rows: [{target: {id: 4}}]}});
      }
      if (parsed.pathname === "/api/orders/actions/approve") {
        return Response.json({ok: true, data: {affected_rows: 1, confirmed_by: "dana"}});
      }
      throw new Error(`unexpected ${parsed.pathname}`);
    },
  });

  const lookupRes = await client.lookup(manifest, {for: {column: "cafe_id"}, search: "pine"});
  assert.equal(lookupRes.data.rows[0].key, 1);
  assert.equal(calls[0].body.format, "selecto.lookup");

  const writeRes = await client.write(manifest, {
    operation: "update",
    assignments: {status: "roasting"},
    filters: [{field: "id", op: "eq", value: 4}],
    retry_key: "rk-1",
  }, {ifMatch: '"rev-1"'});
  assert.equal(writeRes.data.affected_rows, 1);
  assert.equal(calls[1].ifMatch, '"rev-1"');

  const previewRes = await client.previewAction(manifest, "approve", {targets: [{id: 4}]});
  assert.equal(previewRes.data.token.length, 64);

  const actRes = await client.executeAction(manifest, "approve", {targets: [{id: 4}]});
  assert.equal(actRes.data.confirmed_by, "dana");

  await assert.rejects(() => client.executeAction(manifest, "../evil", {targets: [{id: 4}]}), CanonicalWireError);
});
