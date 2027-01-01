const test = require('node:test');
const assert = require('node:assert/strict');
const {APIConsole, collectFields, collectFilterFields, fieldTraversesMany} = require('../dist/selecto-api-console.js');

test('runtime canonical documents withhold hidden and redacted root and child fields from all chooser roles and imports', () => {
  const domain = {redact_fields: ['lines.private'], source: {
    fields: ['id', 'hidden', 'redacted', 'internal', 'listed', 'global', 'no_filter', 'no_sort'],
    hidden_fields: ['listed'], redact_fields: ['global'],
    columns: {id: {type: 'integer'}, hidden: {hidden: true}, redacted: {redacted: true},
      internal: {internal: true}, listed: {}, global: {}, no_filter: {filterable: false}, no_sort: {sortable: false}},
    associations: {lines: {queryable: 'lines', cardinality: 'many'}},
  }, schemas: {lines: {fields: ['label', 'secret', 'private', 'listed'], hidden_fields: ['listed'],
    columns: {label: {}, secret: {hidden: true}, private: {}, listed: {}}}}};
  const fields = collectFields(domain);
  assert.deepEqual(new Set(fields.map(f => f.path)), new Set(['id', 'no_filter', 'no_sort', 'lines.label']));
  assert.ok(!collectFilterFields(domain, fields).some(f => f.path === 'no_filter'));
  const console = new APIConsole({dataset: {apiBase: '/api/items'}});
  Object.assign(console, {domain, fields, fieldMap: new Map(fields.map(f => [f.path, f])), filterFields: collectFilterFields(domain, fields)});
  console.filterFieldMap = new Map(console.filterFields.map(f => [f.path, f]));
  assert.ok(!console.sortFields().some(f => f.path === 'no_sort'));
  for (const field of ['hidden', 'redacted', 'internal', 'listed', 'global', 'lines.private', 'lines.secret', 'lines.listed']) {
    assert.throws(() => console.loadPayloadIntoChooser({select: [field]}), /field|select/i);
    assert.throws(() => console.loadPayloadIntoChooser({select: ['id'], filters: [{field, op: 'eq', value: 'x'}]}), /field/i);
    assert.throws(() => console.loadPayloadIntoChooser({select: ['id'], order_by: [{field}]}), /field|sort/i);
  }
});

test('canonical manifest discovery accepts a base without a slash alias and never retries authorization failures', async () => {
  const {discoverCanonicalAPI} = require('../dist/selecto-api-console.js');
  const calls = [];
  const fetchJSON = async path => {
    calls.push(path);
    if (path === '/api/items/') throw Object.assign(new Error('absent route'), {status: 404});
    if (path === '/api/items') return {routes: []};
    if (path.endsWith('/domain')) return {source: {}};
    return {paths: {}};
  };
  const value = await discoverCanonicalAPI('/api/items', fetchJSON);
  assert.equal(value.queryPath, '/api/items/query');
  assert.deepEqual(calls, ['/api/items/', '/api/items', '/api/items/domain', '/api/items/openapi.json']);
  for (const status of [401, 403, 429, 500]) {
    let count = 0;
    await assert.rejects(discoverCanonicalAPI('/api/items', async () => {count++; throw Object.assign(new Error('refused'), {status});}));
    assert.equal(count, 1);
  }
});

test('imported canonical sort entries default an omitted direction to ascending and refuse malformed explicit directions', () => {
  for (const remote of [false, true]) {
    const console = new APIConsole({dataset: {apiBase: '/api/items'}});
    const domain = {source: {fields: ['id'], columns: {id: {type: 'integer'}}}};
    const fields = collectFields(domain);
    Object.assign(console, {domain, fields, fieldMap: new Map(fields.map(f => [f.path, f])), remoteMode: remote, manifest: {domain: {fingerprint: 'fp'}}});
    const wrap = query => remote ? {format: 'selecto.remote-query', format_version: 1, domain: {fingerprint: 'fp'}, query} : query;
    console.loadPayloadIntoChooser(wrap({select: ['id'], order_by: [{field: 'id'}]}));
    assert.deepEqual(console.state.orders.map(({field,direction}) => ({field,direction})), [{field: 'id', direction: 'asc'}]);
    for (const direction of [null, '', 0, false, 'sideways']) {
      assert.throws(() => console.loadPayloadIntoChooser(wrap({select: ['id'], order_by: [{field: 'id', direction}]})), /direction/);
    }
  }
});

test('remote temporal operators follow the query operation inline schemas and canonical manifest capabilities', () => {
  const console = new APIConsole({dataset: {apiBase: '/api/items'}});
  console.queryPath = '/api/items/query';
  console.openapi = {paths: {'/api/items/query': {post: {requestBody: {content: {'application/json': {schema: {
    properties: {query: {properties: {filters: {items: {oneOf: [{properties: {op: {enum: ['eq', 'on']}}}]}}}}}
  }}}}}}}};
  assert.deepEqual(console.queryFilterOperators({type: 'date'}, 'flat').slice(0, 2), ['eq', 'on']);
  assert.ok(!console.queryFilterOperators({type: 'integer'}, 'flat').includes('on'));
  console.openapi = {}; console.remoteMode = true; console.manifest = {query_capabilities: {filters: ['eq', 'on']}};
  assert.ok(console.queryFilterOperators({type: 'date'}, 'flat').includes('on'));
  console.remoteMode = false;
  assert.ok(!console.queryFilterOperators({type: 'date'}, 'flat').includes('on'));
});

test('v3 picker imports governed association fields and respects hidden paths and nested cardinality', () => {
  const domain = {
    schema_version: 3, hidden_paths: ['team.region'],
    source: {primary_key: 'id', columns: {id: {}, team_code: {}, credential: {write_only: true}, filter_only: {selectable: false}, private: {selectable: false, filterable: false}},
      associations: {
        team: {to: 'teams', on: {team_code: 'id'}, cardinality: 'one', label: 'Assigned team'},
        secret: {to: 'teams', on: {team_code: 'id'}, cardinality: 'one', hidden: true},
      }},
    schemas: {
      teams: {columns: {name: {}, region: {}, tenant_id: {hidden: true}},
        associations: {members: {to: 'members', on: {id: 'team_id'}, cardinality: 'many'}}},
      members: {columns: {name: {}}},
    },
    annotations: {explorer: {components: {filter_choices: {'team.name': {choices: [{value: 'x', label: 'X'}]}}}}},
  };
  const fields = collectFields(domain);
  const fieldMap = new Map(fields.map(f => [f.path, f]));
  assert.deepEqual(new Set(fieldMap.keys()), new Set(['id', 'team_code', 'team.name', 'team.members.name']));
  assert.equal(fieldMap.get('team.name').groupLabel, 'Assigned team');
  assert.ok(fieldMap.get('team_code').pickerHidden);
  assert.equal(fieldTraversesMany(domain, 'team.name'), false);
  assert.deepEqual(collectFields({...domain, hidden_paths: ['team']}).map(f => f.path).sort(), ['id', 'team_code']);
  const legacy = {...domain, components: {filter_picker_hidden_paths: ['team.name']}};
  assert.ok(collectFilterFields(legacy, fields).find(f => f.path === 'team.name').pickerHidden);
  assert.equal(fieldTraversesMany({source: {associations: {members: {to: 'members', on: {id: 'team_id'}}}},
    schemas: domain.schemas}, 'members.name'), true);
  assert.equal(fieldTraversesMany(domain, 'team.members.name'), true);
  const filterFields = collectFilterFields(domain, fields);
  assert.ok(filterFields.some(f => f.path === 'filter_only'));
  assert.ok(!filterFields.some(f => f.path === 'private' || f.path === 'credential'));
  assert.deepEqual(filterFields.find(f => f.path === 'team.name').filterChoices, [{value: 'x', label: 'X'}]);
  const console = new APIConsole({dataset: {apiBase: '/api/items'}});
  Object.assign(console, {domain, fields, fieldMap, filterFields, filterFieldMap: new Map(filterFields.map(f => [f.path, f]))});
  console.loadPayloadIntoChooser({select: ['id', 'team.name']});
  assert.throws(() => console.loadPayloadIntoChooser({select: ['team.region']}), /field|select/i);
});
