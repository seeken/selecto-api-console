const assert = require("node:assert/strict");
const test = require("node:test");
const api = require("../dist/selecto-api-console.js");

const field = (id, type, more = {}) => ({id, path: id, label: id, type, groupable: true, aggregates: ["count", "count_distinct"],
  collection: null, ...more});
const features = () => ({
  format: "selecto.explorer-features", format_version: 1, profile: "remote_query.explorer.v1",
  domain: {id: "tasks", fingerprint: "sha256:domain"}, revision: "sha256:features",
  fields: [
    field("state", "string"), field("done", "boolean", {aggregates: ["count", "count_distinct", "true_count"]}),
    field("hours", "decimal", {groupable: false, aggregates: ["count", "count_distinct", "sum", "avg", "min", "max"]}),
    field("steps.label", "string", {collection: "steps"}),
  ],
  limits: {max_limit: 50, max_offset: 1000, max_group_by: 2, max_aggregates: 3},
  supports: {aggregate: true, rollup: true, cube: true, grouping_sets: true},
});

function instance(document = features()) {
  const console = new api.APIConsole({dataset: {apiBase: "/api/tasks"}});
  console.aggregateFeatures = document;
  console.aggregateQueryPath = "/api/tasks/explorer-query";
  console.aggregateState = console.newAggregateState();
  return console;
}

test("recognises an explorer features document that offers aggregates", () => {
  assert.equal(api.usableAggregateFeatures(features()), true);
  assert.equal(api.usableAggregateFeatures({...features(), supports: {aggregate: false}}), false);
  assert.equal(api.usableAggregateFeatures({...features(), format_version: 2}), false);
  assert.equal(api.usableAggregateFeatures({...features(), profile: "remote_query.v1"}), false);
  assert.equal(api.usableAggregateFeatures({...features(), revision: undefined}), false);
  assert.equal(api.usableAggregateFeatures(null), false);
});

test("lists every combination of group positions, most detailed first", () => {
  assert.deepEqual(api.aggregateSetChoices(1), [[0], []]);
  assert.deepEqual(api.aggregateSetChoices(2), [[0, 1], [0], [1], []]);
  assert.equal(api.aggregateSetChoices(3).length, 8);
  assert.deepEqual(api.aggregateSetChoices(3)[0], [0, 1, 2]);
  assert.deepEqual(api.aggregateSetChoices(3).at(-1), []);
});

test("offers only what the publication publishes", () => {
  const console = instance();
  assert.deepEqual(console.aggregateGroupFields().map((f) => f.id), ["state", "done"], "groupable, not a collection field");
  assert.deepEqual(console.aggregateMeasureFields("sum").map((f) => f.id), ["hours"]);
  assert.deepEqual(console.aggregateMeasureFields("true_count").map((f) => f.id), ["done"]);
  assert.deepEqual(console.aggregateFunctions(), ["count", "count_distinct", "sum", "avg", "min", "max", "true_count"]);
  assert.deepEqual(console.aggregateGroupingModes().map((mode) => mode.value), ["none", "rollup", "cube", "sets"]);
  const limited = instance({...features(), supports: {aggregate: true, rollup: true}});
  assert.deepEqual(limited.aggregateGroupingModes().map((mode) => mode.value), ["none", "rollup"]);
});

test("builds the explorer-query envelope bound to the fingerprint and features revision", () => {
  const console = instance();
  let model = console.buildAggregateRequest();
  assert.deepEqual(model.errors, []);
  assert.deepEqual(model.request, {format: "selecto.explorer-query", format_version: 1,
    domain: {fingerprint: "sha256:domain"}, features: {revision: "sha256:features"},
    query: {select: [{aggregate: "count", alias: "count"}]}}, "a summary row has no group, limit or offset");

  Object.assign(console.aggregateState, {groupBy: ["state", "done"], limit: 20, offset: 5,
    aggregates: [{fn: "count", field: "", alias: "n"}, {fn: "sum", field: "hours", alias: "total_hours"}]});
  model = console.buildAggregateRequest();
  assert.deepEqual(model.errors, []);
  assert.deepEqual(model.request.query, {
    select: ["state", "done", {aggregate: "count", alias: "n"}, {aggregate: "sum", field: "hours", alias: "total_hours"}],
    group_by: ["state", "done"], limit: 20, offset: 5});

  console.aggregateState.grouping = "rollup";
  assert.equal(console.buildAggregateRequest().request.query.rollup, true);
  console.aggregateState.grouping = "cube";
  const cube = console.buildAggregateRequest().request.query;
  assert.equal(cube.cube, true);
  assert.equal("rollup" in cube, false, "one subtotal mode at a time");

  Object.assign(console.aggregateState, {grouping: "sets", sets: ["", "1", "0"]});
  model = console.buildAggregateRequest();
  assert.deepEqual(model.errors, []);
  assert.deepEqual(model.request.query.grouping_sets, [[0], [1], []], "positions in group_by, in a fixed order");
});

test("explains a draft that cannot be sent", () => {
  const broken = (change) => { const console = instance(); change(console.aggregateState); return console.buildAggregateRequest().errors.join(" "); };
  assert.match(broken((s) => { s.aggregates = []; }), /at least one aggregate/);
  assert.match(broken((s) => { s.aggregates[0].alias = "bad name"; }), /needs a name/);
  assert.match(broken((s) => { s.groupBy = ["state"]; s.aggregates[0].alias = "state"; }), /repeats the name state/);
  assert.match(broken((s) => { s.aggregates = [{fn: "sum", field: "", alias: "s"}]; }), /needs a field/);
  assert.match(broken((s) => { s.aggregates = [{fn: "sum", field: "state", alias: "s"}]; }), /sum is not offered for state/);
  assert.match(broken((s) => { s.grouping = "cube"; }), /need at least one group/);
  assert.match(broken((s) => { s.groupBy = ["state", "done"]; s.grouping = "sets"; }), /at least one grouping set/);
  assert.match(broken((s) => { s.groupBy = ["state", "done"]; s.grouping = "sets"; s.sets = ["0", ""]; }), /Every group must appear/);
  assert.match(broken((s) => { s.groupBy = ["state"]; s.limit = 51; }), /Limit must be 1 to 50/);
  assert.match(broken((s) => { s.groupBy = ["state"]; s.offset = -1; }), /Offset/);
  assert.match(broken((s) => { s.aggregates = [1, 2, 3, 4].map((n) => ({fn: "count", field: "", alias: `c${n}`})); }), /At most 3 aggregates/);
  const console = instance();
  console.aggregateState.groupBy = ["state", "hours", "nowhere"];
  assert.deepEqual(console.buildAggregateRequest().request.query.group_by, ["state"], "a field that is not groupable is never sent");
});

test("tells a left-out group from a NULL value in a result row", () => {
  const columns = [{id: "state", role: "group"}, {id: "done", role: "group"}, {id: "n", role: "aggregate"}];
  assert.equal(api.aggregateRowHolds({level: 1, kind: "subtotal"}, columns[0], columns), true, "rollup: the first level groups");
  assert.equal(api.aggregateRowHolds({level: 1, kind: "subtotal"}, columns[1], columns), false);
  assert.equal(api.aggregateRowHolds({level: 1, kind: "subtotal", groups: ["done"]}, columns[1], columns), true, "cube: the named groups");
  assert.equal(api.aggregateRowHolds({level: 1, kind: "subtotal", groups: ["done"]}, columns[0], columns), false);
  assert.equal(api.aggregateRowHolds({level: 0, kind: "total", groups: []}, columns[0], columns), false);
});

test("a chooser built from the bare prototype loads aggregate payloads", () => {
  // Hosts drive the chooser headlessly with Object.create, so loading must not
  // depend on constructor state such as the per-profile domain pin choices.
  const chooser = Object.create(api.APIConsole.prototype);
  chooser.aggregateFeatures = {...features(), supports: {...features().supports, optional_domain_pin: true}};
  chooser.state = {rawDirty: true};
  const query = {group_by: ["state"], select: ["state", {aggregate: "count", alias: "n"}]};
  chooser.loadAggregatePayload({format: "selecto.explorer-query", format_version: 1, query});
  assert.equal(chooser.pinsDomain("aggregate"), false);
  chooser.loadAggregatePayload({format: "selecto.explorer-query", format_version: 1,
    domain: {fingerprint: "sha256:domain"}, features: {revision: "sha256:features"}, query});
  assert.equal(chooser.pinsDomain("aggregate"), true);
});

test("editing an alias through a collision preserves each sort and the ranked measure", () => {
  const console = instance();
  const state = console.aggregateState;
  state.aggregates = [{fn: "count", alias: "sum"}, {fn: "count", alias: "x"}];
  state.orders = [{field: "sum"}, {field: "x"}];
  state.pivot = {top: {measure: "sum"}};
  const rank = {children: [{value: "sum"}, {value: "x"}]};
  console.root.querySelector = selector => selector.includes("pivot-top-measure") ? rank : null;
  console.cancelQuery = console.clearQueryResult = console.syncAggregateRequest = () => {};
  for (const value of ["s", "su", "sum", "sum_", "sum_2"])
    console.aggregateControl({dataset: {sacAggregateControl: "aggregate-alias", index: "1"}, value});
  assert.deepEqual(state.orders.map(order => order.field), ["sum", "sum_2"]);
  assert.equal(state.pivot.top.measure, "sum");
  assert.deepEqual(rank.children.map(option => option.value), ["sum", "sum_2"]);
  assert.equal(rank.value, "sum");
});

test("renaming a bucket measure preserves the chosen bucket for ranking and sorting", () => {
  const console = instance();
  const state = console.aggregateState;
  state.aggregates = [{fn: "bucket_count", alias: "sales", retained: {buckets: {ranges: [{}, {}]}}}];
  state.orders = [{field: "sales__bucket_1"}, {field: "sales__bucket_2"}];
  state.pivot = {top: {measure: "sales__bucket_2"}};
  console.root.querySelector = () => null;
  console.cancelQuery = console.clearQueryResult = console.syncAggregateRequest = () => {};
  console.aggregateControl({dataset: {sacAggregateControl: "aggregate-alias", index: "0"}, value: "count"});
  assert.deepEqual(state.orders.map(order => order.field), ["count__bucket_1", "count__bucket_2"]);
  assert.equal(state.pivot.top.measure, "count__bucket_2");
});

test("malformed retarget labels never publish partially discovered aggregate features", async () => {
  const console = instance();
  console.manifest = {routes: [
    {method: "GET", operation_id: "getExplorerFeatures", path: "/api/tasks/features"},
    {method: "POST", operation_id: "queryExplorer", path: "/api/tasks/query"}
  ]};
  const doc = features();
  doc.supports.retarget = true;
  doc.retargets = [{path: "steps", fields: [field("steps.label", "string", {label: 23})]}];
  console.fetchJSON = async () => doc;
  console.domain = {source: {fields: [], columns: {}}, joins: {}};
  await console.discoverAggregates();
  assert.equal(console.aggregateFeatures, null);
  assert.equal(console.aggregateQueryPath, "");
  assert.match(console.aggregateAvailabilityError, /invalid or unsupported features/);
});

test("removing the pivot group clears its dependent draft but removing other groups preserves it", () => {
  const console = instance(), state = console.aggregateState;
  console.aggregateFeatures.supports.pivot = true;
  state.groupBy = ["done", "state"];
  state.pivot = {column: "state", values: ["open"]};
  state.pivotChoices = ["open"];
  state.pivotInputError = "bad value";
  state.pivotInput = "bad";
  console.root.querySelectorAll = () => [];
  console.root.querySelector = () => null;
  console.announceChooser = () => {};
  console.aggregateChanged = change => change(state);
  const remove = () => console.aggregateAction({dataset: {sacAggregateAction: "group-remove", index: "0"}});
  remove();
  assert.deepEqual(state.pivot, {column: "state", values: ["open"]});
  remove();
  for (const key of ["pivot", "pivotChoices", "pivotInputError", "pivotInput"]) assert.equal(Object.hasOwn(state, key), false);
  assert.deepEqual(console.buildAggregateRequest().errors, []);
});

test("pivot timestamp keys preserve nanoseconds and deduplicate equivalent values", () => {
  const console = instance();
  for (const [type, suffix, equivalent] of [
    ["naive_datetime", "", "2026-12-03 12:00:00.0100"],
    ["utc_datetime", "Z", "2026-12-03T13:00:00.0100+01:00"]
  ]) {
    const key = value => {
      assert.equal(console.aggregatePivotValueValid(value, type), true);
      return console.aggregatePivotValueKey(value, type);
    };
    const base = "2026-12-03T12:00:00";
    assert.notEqual(key(base + ".000000001" + suffix), key(base + ".000000002" + suffix));
    assert.equal(key(base + ".01" + suffix), key(equivalent));
    assert.equal(key(base + suffix), key(base + ".000" + suffix));
  }
});

test("an initial group and measure name collision never binds the ranking to the group", () => {
  const console = instance(), state = console.aggregateState;
  state.aggregates = [{fn: "count", alias: "state"}];
  state.groupBy = ["state", "done"];
  state.orders = [{field: "state"}];
  state.pivot = {column: "done", top: {measure: "state"}};
  console.root.querySelector = () => null;
  console.renameAggregate(0, "count");
  assert.equal(state.orders[0].field, "state");
  assert.equal(state.pivot.top.measure, "count");
});

test("bucket aliases use the same trimmed names for sorting and ranking", () => {
  const console = instance(), state = console.aggregateState;
  state.groupBy = ["state"];
  state.aggregates = [{fn: "bucket_count", alias: "sales", retained: {buckets: {ranges: [{label: "High"}]}}}];
  state.orders = [{field: "sales__bucket_1"}];
  state.pivot = {top: {measure: "sales__bucket_1"}};
  console.root.querySelector = () => null;
  console.renameAggregate(0, "  renamed  ");
  assert.equal(state.orders[0].field, "renamed__bucket_1");
  assert.equal(state.pivot.top.measure, "renamed__bucket_1");
  assert.deepEqual(console.aggregateMeasureIds(), ["renamed__bucket_1"]);
  assert.ok(console.aggregateSortFields().some(field => field.path === "renamed__bucket_1" && field.label === "renamed: High"));
});
