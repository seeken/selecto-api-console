"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadStandaloneConsole(extraGlobals = {}) {
  const code = fs.readFileSync(path.join(__dirname, "..", "dist", "selecto-api-console.js"), "utf8");
  const context = {
    console,
    URL,
    URLSearchParams,
    Headers,
    Response,
    Request,
    AbortController,
    TextEncoder,
    TextDecoder,
    Blob,
    performance,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  };
  context.globalThis = context;
  context.window = context;
  vm.runInNewContext(code, context);
  return context;
}

const gatewayManifest = {
  format: "selecto.canonical-domain-api",
  format_version: 1,
  canonical_json: "selecto.canonical-json.v1",
  domain: {name: "orders", version: "1.0.1", schema_version: 3, fingerprint: "sha256:ordersfp"},
  profiles: ["remote_query.v1", "remote_query.explorer.v1"],
  routes: [
    {method: "GET", operation_id: "getDomain", path: "/api/orders/domain"},
    {method: "GET", operation_id: "describeDomain", path: "/api/orders"},
    {method: "GET", operation_id: "getDomainCatalog", path: "/api/_selecto/catalog"},
    {method: "GET", operation_id: "getOpenApi", path: "/api/orders/openapi.json"},
    {method: "POST", operation_id: "queryDomain", path: "/api/orders/query"},
    {method: "GET", operation_id: "getExplorerFeatures", path: "/api/orders/explorer-features"},
    {method: "POST", operation_id: "queryExplorer", path: "/api/orders/explorer-query"},
  ],
  query_capabilities: {optional_domain_pin: true},
};

const gatewayDescribe = {
  ok: true,
  data: {
    name: "orders",
    label: "Orders",
    fingerprint: "sha256:ordersfp",
    all_tenants: false,
    complete: true,
    page: {default: 50, most: 50},
    fields: [
      {path: "id", label: "ID", type: "integer", select: true, sort: true, filter: ["eq", "ne"]},
      {
        path: "status",
        label: "Status",
        type: "string",
        select: true,
        sort: true,
        filter: ["eq", "in"],
        choices: [{value: "open", label: "Open"}, {value: "hold", label: "Hold"}],
      },
      {path: "customer.name", label: "Name", type: "string", select: true, sort: false, filter: ["eq"]},
      {path: "secret_sort_only", label: "Rank", type: "integer", select: false, sort: true, filter: []},
    ],
    associations: [{path: "customer", label: "Customer", cardinality: "one"}],
    projections: [{name: "short", label: "Short list"}],
  },
  meta: {},
};

const gatewayOpenApi = {
  openapi: "3.1.0",
  info: {title: "Orders", version: "1.0.1"},
  paths: {
    "/api/orders/query": {
      post: {
        responses: {
          200: {content: {"application/json": {schema: {type: "object"}}}},
        },
      },
    },
  },
};

test("discoverCanonicalAPI prefers describeDomain and never calls forbidden /domain", async () => {
  const ctx = loadStandaloneConsole();
  const api = ctx.SelectoAPIConsole;
  const requested = [];

  const discovery = await api.discoverCanonicalAPI("/api/orders", async (url) => {
    requested.push(url);
    if (url === "/api/orders/") return gatewayManifest;
    if (url === "/api/orders") return gatewayDescribe;
    if (url === "/api/orders/openapi.json") return gatewayOpenApi;
    if (url === "/api/orders/domain") {
      const err = new Error("The whole domain is not published here.");
      err.status = 403;
      throw err;
    }
    throw new Error(`unexpected ${url}`);
  });

  assert.equal(discovery.sourceKind, "description");
  assert.equal(discovery.domain, null);
  assert.equal(discovery.description.name, "orders");
  assert.equal(discovery.describePath, "/api/orders");
  assert.deepEqual({...discovery.access}, {read: true, write: false, action: false, importer: false});
  assert.ok(!requested.includes("/api/orders/domain"));

  const fields = api.collectFieldsFromDescription(discovery.description);
  const status = fields.find((f) => f.path === "status");
  assert.equal(status.selectable, true);
  assert.equal(status.filterable, true);
  assert.equal(status.sortable, true);
  assert.deepEqual([...api.operatorsForField(status)], ["eq", "in"]);
  assert.deepEqual(JSON.parse(JSON.stringify(status.filterChoices)), [{value: "open", label: "Open"}, {value: "hold", label: "Hold"}]);

  const customerName = fields.find((f) => f.path === "customer.name");
  assert.equal(customerName.label, "Customer: Name");
  assert.equal(customerName.sortable, false);

  const hiddenSelect = fields.find((f) => f.path === "secret_sort_only");
  assert.equal(hiddenSelect.selectable, false);
  assert.equal(hiddenSelect.filterable, false);
  assert.equal(hiddenSelect.sortable, true);
});

test("APIConsole locks down ?api= when bearerToken or origin is configured and uses shared auth transport", async () => {
  const calls = [];
  const customFetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({
      href,
      auth: new Headers(init.headers).get("authorization"),
      credentials: init.credentials,
    });
    const parsed = new URL(href);
    if (parsed.pathname === "/api/orders/") return Response.json(gatewayManifest);
    if (parsed.pathname === "/api/orders") return Response.json(gatewayDescribe);
    if (parsed.pathname === "/api/orders/openapi.json") return Response.json(gatewayOpenApi);
    if (parsed.pathname === "/api/orders/query") {
      return Response.json({
        ok: true,
        data: {
          format: "selecto.remote-query-result",
          format_version: 1,
          domain: {fingerprint: "sha256:ordersfp"},
          columns: [{id: "id", label: "ID", type: "integer", encoding: "json", nullable: false, field: "id"}],
          rows: [[42]],
          row_count: 1,
          row_format: "arrays",
          page: {limit: 10, offset: 0, has_more: false},
        },
        meta: {},
      });
    }
    throw new Error(`unexpected ${href}`);
  };

  const ctx = loadStandaloneConsole({
    location: {origin: "https://app.example", search: "?api=/attacker/evil", hash: ""},
    SELECTO_API_CONSOLE_CONFIG: {
      apiBase: "/api/orders",
      origin: "https://gateway.example",
      credentials: "omit",
      bearerToken: async () => "live-es384-warrant",
      fetch: customFetch,
    },
  });
  const api = ctx.SelectoAPIConsole;

  const editor = {value: '{"select":["id"]}'};
  const curlOut = {textContent: ""};
  const consoleInstance = new api.APIConsole({
    dataset: {},
    querySelector: (sel) => sel === "[data-sac-request]" ? editor : sel === "[data-sac-curl]" ? curlOut : null,
  });

  // ?api=/attacker/evil MUST be ignored when trusted bearer/origin auth is configured.
  assert.equal(consoleInstance.base, "/api/orders");
  assert.equal(consoleInstance.curlAuth, "bearer");

  // cURL output uses a placeholder and never leaks the live bearer token.
  consoleInstance.updateCurl();
  assert.match(curlOut.textContent, /Authorization: Bearer YOUR_SIGNET_WARRANT/);
  assert.doesNotMatch(curlOut.textContent, /live-es384-warrant/);

  // Transport sends pinned cross-origin requests with Authorization: Bearer and credentials: omit.
  const discovery = await api.discoverCanonicalAPI(consoleInstance.base, (p) => consoleInstance.fetchJSON(p));
  assert.equal(discovery.sourceKind, "description");
  assert.ok(calls.length === 3);
  assert.ok(calls.every((c) => c.href.startsWith("https://gateway.example/api/orders")));
  assert.ok(calls.every((c) => c.auth === "Bearer live-es384-warrant"));
  assert.ok(calls.every((c) => c.credentials === "omit"));
});

test("Phase 1B writer description enables remote_write.v1, target-keyed actions, preview, and scoped lookup", async () => {
  const writerManifest = {
    ...gatewayManifest,
    profiles: ["remote_query.v1", "remote_query.explorer.v1", "remote_lookup.v1", "remote_write.v1"],
    routes: [
      ...gatewayManifest.routes,
      {method: "POST", operation_id: "lookupDomain", path: "/api/orders/lookup"},
      {method: "POST", operation_id: "writeDomain", path: "/api/orders/write"},
      {method: "POST", operation_id: "executeAction", path: "/api/orders/actions/{action}"},
      {method: "POST", operation_id: "previewAction", path: "/api/orders/actions/{action}/preview"},
    ],
  };
  const writerDescribe = {
    ok: true,
    data: {
      ...gatewayDescribe.data,
      writes: {
        insert: {fields: ["cafe_id", "status", "notes"], required: ["cafe_id", "status"], returning: ["id"]},
        update: {fields: ["status", "notes"], row_revision: {required: false}},
      },
      actions: [
        {
          name: "approve",
          label: "Approve order",
          does: "update",
          targets: {key: ["id"], min: 1, max: 1},
          inputs: [],
          confirmation: {required: true, message: "Approve order?"},
        },
      ],
    },
    meta: {},
  };

  const calls = [];
  const customFetch = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({path: parsed.pathname, body});
    if (parsed.pathname === "/api/orders/") return Response.json(writerManifest);
    if (parsed.pathname === "/api/orders") return Response.json(writerDescribe);
    if (parsed.pathname === "/api/orders/openapi.json") return Response.json(gatewayOpenApi);
    if (parsed.pathname === "/api/orders/lookup") {
      return Response.json({
        ok: true,
        data: {
          format: "selecto.lookup-result",
          format_version: 1,
          domain: {fingerprint: "sha256:ordersfp"},
          columns: [],
          rows: [{key: 1, label: "Pinecone Coffee", show: {}}],
          has_more: false,
        },
      });
    }
    if (parsed.pathname === "/api/orders/actions/approve/preview") {
      return Response.json({ok: true, data: {token: "c".repeat(64), rows: [{target: {id: 4}}]}});
    }
    throw new Error(`unexpected ${parsed.pathname}`);
  };

  const ctx = loadStandaloneConsole({
    SELECTO_API_CONSOLE_CONFIG: {
      apiBase: "/api/orders",
      origin: "https://gateway.example",
      credentials: "omit",
      bearerToken: async () => "writer-warrant",
      fetch: customFetch,
    },
  });
  const api = ctx.SelectoAPIConsole;
  const consoleInstance = new api.APIConsole({dataset: {}, querySelector: () => null});
  const discovery = await api.discoverCanonicalAPI("/api/orders", (p) => consoleInstance.fetchJSON(p));
  assert.deepEqual({...discovery.access}, {read: true, write: true, action: true, importer: false});
  assert.equal(discovery.lookupPath, "/api/orders/lookup");
  assert.equal(discovery.previewActionPath, "/api/orders/actions/{action}/preview");

  // Hydrate instance state from discovery as start() does.
  consoleInstance.manifest = discovery.manifest;
  consoleInstance.description = discovery.description;
  consoleInstance.sourceKind = discovery.sourceKind;
  consoleInstance.access = discovery.access;
  consoleInstance.lookupPath = discovery.lookupPath;
  consoleInstance.actionPath = discovery.actionPath;
  consoleInstance.previewActionPath = discovery.previewActionPath;
  consoleInstance.canonicalClient = ctx.SelectoCanonicalClient.createCanonicalClient({
    baseUrl: "/api/orders",
    origin: "https://gateway.example",
    credentials: "omit",
    bearerToken: async () => "writer-warrant",
    fetch: customFetch,
  });
  // seedState respects caller-scoped page.default / page.most from describeDomain (e.g., warrant maxRows: 50).
  consoleInstance.fields = api.collectFieldsFromDescription(discovery.description);
  consoleInstance.fieldMap = new Map(consoleInstance.fields.map((f) => [f.path, f]));
  consoleInstance.seedState();
  assert.equal(consoleInstance.state.limit, 50);

  // Verify descriptionWriteContract & descriptionActionsCatalog via seedMutationState / build calls.
  consoleInstance.descriptionWrites = {
    operations: {insert: {enabled: true}, update: {enabled: true}},
    fields: {
      cafe_id: {insertable: true, updatable: false, required: true, requiredFor: new Set(["insert"])},
      status: {insertable: true, updatable: true, required: true, requiredFor: new Set(["insert"])},
      notes: {insertable: true, updatable: true, required: false, requiredFor: new Set()},
    },
  };
  consoleInstance.descriptionActions = [{
    id: "approve",
    label: "Approve order",
    does: "update",
    remoteWriteV1: true,
    targetsSpec: {key: ["id"], min: 1, max: 1},
    inputs: [],
    confirmation: {required: true, message: "Approve order?"},
  }];

  // Write request builds exact remote_write.v1 update with retry_key and row_revision.
  consoleInstance.writeState.operation = "update";
  consoleInstance.writeState.included = {status: true};
  consoleInstance.writeState.assignments = {status: "roasting"};
  consoleInstance.writeState.filters = [{field: "id", op: "eq", value: "4"}];
  consoleInstance.writeState.retryKey = "rk-123";
  consoleInstance.writeState.rowRevision = "rev-9";
  const writeModel = consoleInstance.buildWriteRequest();
  assert.deepEqual([...writeModel.errors], []);
  assert.deepEqual(JSON.parse(JSON.stringify(writeModel.payload)), {
    operation: "update",
    assignments: {status: "roasting"},
    filters: [{field: "id", op: "eq", value: 4}],
    expected_count: 1,
    retry_key: "rk-123",
    row_revision: "rev-9",
  });

  // Action request builds target-keyed remote_write.v1 payload {targets: [{id: 4}]}.
  consoleInstance.actionState.id = "approve";
  consoleInstance.actionState.targetIds = "4";
  const actionModel = consoleInstance.buildActionRequest();
  assert.deepEqual([...actionModel.errors], []);
  assert.equal(actionModel.path, "/api/orders/actions/approve");
  assert.deepEqual(JSON.parse(JSON.stringify(actionModel.payload)), {targets: [{id: 4}]});

  // Lookup & Preview call the exact gateway routes.
  const lookup = await consoleInstance.lookupField({column: "cafe_id"}, "pine");
  assert.equal(lookup.data.rows[0].label, "Pinecone Coffee");
  const preview = await consoleInstance.previewSelectedAction();
  assert.equal(preview.data.token.length, 64);

  // If-Match header mode omits row_revision from body and emits quoted If-Match header + cross-origin cURL.
  consoleInstance.writeState.rowRevisionMode = "if-match";
  const ifMatchWrite = consoleInstance.buildWriteRequest();
  assert.deepEqual([...ifMatchWrite.errors], []);
  assert.equal(ifMatchWrite.payload.row_revision, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(consoleInstance.mutationHeaders("write"))), {"If-Match": '"rev-9"'});
  const writeCurl = consoleInstance.curlCommand("/api/orders/write", JSON.stringify(ifMatchWrite.payload), "json", "", consoleInstance.mutationHeaders("write"));
  assert.match(writeCurl, /https:\/\/gateway\.example\/api\/orders\/write/);
  assert.match(writeCurl, /If-Match: "rev-9"/);

  // Bulk write with If-Match is rejected locally before sending.
  consoleInstance.writeState.expectedCount = 2;
  const bulkIfMatch = consoleInstance.buildWriteRequest();
  assert.ok(bulkIfMatch.errors.some((e) => /If-Match/.test(e)));
  consoleInstance.writeState.expectedCount = 1;

  // writeStateFromPayload round-trips retry_key and row_revision cleanly.
  const importedWrite = consoleInstance.writeStateFromPayload({
    operation: "update",
    assignments: {status: "open"},
    filters: [{field: "id", op: "eq", value: 4}],
    expected_count: 1,
    retry_key: "rk-roundtrip",
    row_revision: "rev-42",
  });
  assert.equal(importedWrite.retryKey, "rk-roundtrip");
  assert.equal(importedWrite.rowRevision, "rev-42");

  // remote_write.v1 action builds & round-trips targets, row_revision, returning, and retry_key.
  consoleInstance.actionState.retryKey = "rk-act-1";
  consoleInstance.actionState.returning = ["id", "status"];
  consoleInstance.actionState.rowRevision = "rev-act-7";
  consoleInstance.actionState.rowRevisionMode = "body";
  const richAction = consoleInstance.buildActionRequest();
  assert.deepEqual([...richAction.errors], []);
  assert.deepEqual(JSON.parse(JSON.stringify(richAction.payload)), {
    targets: [{id: 4, row_revision: "rev-act-7"}],
    returning: ["id", "status"],
    retry_key: "rk-act-1",
  });
  const importedAction = consoleInstance.actionStateFromPayload(JSON.parse(JSON.stringify(richAction.payload)));
  assert.equal(importedAction.targetIds, "4");
  assert.equal(importedAction.rowRevision, "rev-act-7");
  assert.equal(importedAction.retryKey, "rk-act-1");
  assert.deepEqual([...importedAction.returning], ["id", "status"]);

  // If-Match header mode on action omits row_revision on target and emits If-Match header.
  consoleInstance.actionState.rowRevisionMode = "if-match";
  const ifMatchAction = consoleInstance.buildActionRequest();
  assert.deepEqual([...ifMatchAction.errors], []);
  assert.deepEqual(JSON.parse(JSON.stringify(ifMatchAction.payload)), {
    targets: [{id: 4}],
    returning: ["id", "status"],
    retry_key: "rk-act-1",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(consoleInstance.mutationHeaders("action"))), {"If-Match": '"rev-act-7"'});
});
