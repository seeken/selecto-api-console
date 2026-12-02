#!/usr/bin/env node
// Opt-in browser integration checks. Runtime hosts are externally owned; this
// runner only attaches, adds a same-origin static proxy, and closes what it owns.
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {consoleProxy} from './runtime-smoke/proxy.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(process.env.SELECTO_SMOKE_OUTPUT || 'artifacts/runtime-smoke');
const config = process.env.SELECTO_SMOKE_CONFIG ? JSON.parse(await readFile(process.env.SELECTO_SMOKE_CONFIG, 'utf8')) : {};
const names = ['perl', 'go', 'elixir', 'typescript'];
await mkdir(output, {recursive: true});
const results = [], exchanges = [];
let browser;
const skip = reason => { const error = new Error(reason); error.skip = true; throw error; };
const selector = name => `[data-sac-${name}]`;

try {
  for (const name of names) {
    const host = config[name] || {};
    const origin = host.origin || process.env[`SELECTO_SMOKE_${name.toUpperCase()}_ORIGIN`];
    if (!origin) { results.push({runtime: name, check: 'host', status: 'skip', detail: 'No loopback origin configured.'}); continue; }
    let proxy, context;
    try {
      proxy = await consoleProxy(origin, resolve(root, 'dist'));
      const api = host.api || '/api/items';
      // Probe through the proxy: reject invalid origins before any network IO.
      try {
        const response = await fetch(proxy.origin + api, {signal: AbortSignal.timeout(5000)});
        if (response.status === 502 || response.status === 503) skip(`Host unavailable (${response.status}).`);
      } catch (error) { if (error.skip) throw error; skip(`Host unavailable: ${error.message}`); }
      if (!browser) {
        const {chromium} = await import('playwright');
        browser = await chromium.launch(); // Bundled Chromium only, no browser channel.
      }
      context = await browser.newContext({viewport: {width: 1440, height: 1000}, permissions: ['clipboard-read', 'clipboard-write']});
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const jsErrors = [];
      page.on('pageerror', error => jsErrors.push(error.message));
      const documents = new Map();
      const pending = new Set();
      page.on('response', response => {
        if (!response.url().startsWith(proxy.origin + '/api/')) return;
        const task = (async () => {
          const body = await response.text().catch(() => '');
          let json; try { json = JSON.parse(body); } catch { /* export */ }
          const path = new URL(response.url()).pathname;
          const entry = {runtime: name, method: response.request().method(), path, search: new URL(response.url()).search, status: response.status(), request: response.request().postData(), body: json ?? body.slice(0, 1000)};
          exchanges.push(entry);
          if (json && entry.method === 'GET') documents.set(path.replace(/\/$/, ''), json);
        })();
        pending.add(task); task.finally(() => pending.delete(task));
      });
      const url = proxy.origin + (host.console || `/__console/index.html?api=${encodeURIComponent(api)}&curl_auth=none`);
      const fresh = async (target = url) => {
        await page.goto(target);
        await page.waitForFunction(() => document.querySelector('[data-sac-request], .sac-fatal'));
        assert.equal(await page.locator('.sac-fatal').count(), 0, await page.locator('body').innerText());
        await Promise.all([...pending]);
      };
      const read = async () => JSON.parse(await page.locator(selector('request')).inputValue());
      const query = async () => {const value = await read(); return value.query || value;};
      const importRequest = async value => {
        await page.locator(selector('request')).fill(JSON.stringify(value));
        await page.locator(selector('load-json')).click();
        const error = page.locator('[data-sac-import-message][data-kind="error"]');
        if (await error.isVisible()) assert.fail(await error.textContent());
      };
      const flat = q => ({format: 'selecto.remote-query', format_version: 1, domain: {fingerprint: host.fingerprint || documents.get(api)?.domain?.fingerprint}, query: q});
      const run = async (expected = 200) => {
        await page.locator(selector('run')).click();
        await page.waitForFunction(() => !document.querySelector('[data-sac-run]').disabled && !document.querySelector('[data-sac-run]').classList.contains('is-running'));
        const value = JSON.parse(await page.locator(selector('response-json')).textContent());
        assert.equal(value.ok, expected === 200, JSON.stringify(value));
        if (expected === 200) assert.ok((await page.locator(selector('response-status')).textContent()).startsWith('200'), await page.locator(selector('response-status')).textContent());
        return value;
      };
      const add = async (kind, field) => {
        const search = page.locator(selector(`${kind === 'filter' ? 'filter' : kind === 'group' ? 'group' : 'field'}-search`));
        await search.fill(field);
        await page.locator(`[data-sac-add-${kind}="${field}"]`).click();
        await search.fill('');
      };
      const check = async (checkName, body) => {
        try { await body(); results.push({runtime: name, check: checkName, status: 'pass'}); }
        catch (error) {
          const entry = {runtime: name, check: checkName, status: error.skip ? 'skip' : 'fail', detail: error.message};
          if (!error.skip) {
            entry.screenshot = `${name}-${checkName}.png`;
            await page.screenshot({path: resolve(output, entry.screenshot), fullPage: true}).catch(() => {});
          }
          results.push(entry);
        }
        console.log(`${name}: ${checkName}: ${results.at(-1).status}${results.at(-1).detail ? ' — ' + results.at(-1).detail.slice(0, 220) : ''}`);
      };
      const rows = value => value.data?.rows;
      await check('discovery', async () => {
        await fresh();
        const manifest = documents.get(api), domain = documents.get(api + '/domain'), openapi = documents.get(api + '/openapi.json');
        assert.equal(manifest?.format, 'selecto.canonical-domain-api');
        assert.equal(openapi?.openapi, '3.1.0'); assert.ok(domain?.source?.columns);
        assert.ok(manifest.routes.some(r => r.operation_id === 'queryDomain'));
        assert.equal(jsErrors.length, 0, jsErrors.join('\n'));
      });
      await check('field-roles', async () => {
        await fresh();
        assert.equal(await page.locator('[data-sac-add-field="secret"], [data-sac-add-filter="secret"], [data-sac-add-filter="no_filter"]').count(), 0);
        await page.locator(selector('add-order')).click();
        assert.equal(await page.locator('[data-sac-order-field] option[value="no_sort"], [data-sac-order-field] option[value="secret"]').count(), 0);
      });
      await check('builder-order-page-results', async () => {
        await fresh();
        while (await page.locator('[data-sac-field-action="remove"]').count()) await page.locator('[data-sac-field-action="remove"]').first().click();
        for (const field of ['id', 'name', 'region']) await add('field', field);
        await add('filter', 'region'); await page.locator(selector('filter-value')).fill('North');
        await page.locator(selector('add-order')).click();
        await page.locator(selector('order-field')).selectOption('id'); await page.locator(selector('order-direction')).selectOption('desc');
        await page.locator(selector('limit')).fill('1'); await page.locator(selector('offset')).fill('1');
        assert.deepEqual((await query()).select, ['id', 'name', 'region']);
        assert.deepEqual(rows(await run()), [[1, 'Alpha', 'North']]);
        assert.match(await page.locator(selector('result-body')).innerText(), /Alpha/);
      });
      await check('date-result-rendering', async () => {
        await fresh(); await importRequest(flat({select: ['id', 'day'], order_by: [{field: 'id', direction: 'asc'}]}));
        assert.deepEqual(rows(await run()), [[1, '2026-03-14'], [2, '2026-03-15'], [3, '2026-03-14']]);
        assert.match(await page.locator(selector('result-body')).innerText(), /2026-03-14/);
        await page.locator(selector('row-format')).selectOption('objects');
        assert.deepEqual(rows(await run()), [{id: 1, day: '2026-03-14'}, {id: 2, day: '2026-03-15'}, {id: 3, day: '2026-03-14'}]);
      });
      await check('query-library', async () => {
        await fresh(); await page.locator(selector('mode')).selectOption('projection');
        await page.locator(selector('projection')).selectOption('identity');
        assert.deepEqual(rows(await run()), [[1, 'Alpha'], [2, 'Beta'], [3, 'Gamma']]);
      });
      await check('temporal-on', async () => {
        await fresh(); await importRequest(flat({select: ['id'], filters: [], order_by: [{field: 'id'}]}));
        await add('filter', 'day');
        const options = await page.locator('[data-sac-filter-op] option').evaluateAll(nodes => nodes.map(n => n.value));
        if (!options.includes('on')) skip('on not advertised by this query schema.');
        await page.locator(selector('filter-op')).selectOption('on');
        await page.locator('[data-sac-period-part="value"]').fill('2026-03-14');
        assert.equal((await query()).filters[0].op, 'on');
        assert.deepEqual(rows(await run()), [[1], [3]]);
      });
      await check('temporal-quick-period-as-of', async () => {
        await fresh(); await importRequest(flat({select: ['id'], filters: [], order_by: [{field: 'id'}]}));
        const clock = page.locator('[data-sac-as-of-part="date"]:visible');
        if (!await clock.count()) skip('as_of not published in this operation schema.');
        await clock.fill('2026-03-14'); await add('filter', 'day');
        await page.locator(selector('filter-op')).selectOption('date_shortcut');
        await page.locator(selector('filter-value')).selectOption('today');
        assert.deepEqual(rows(await run()), [[1], [3]]);
        assert.match(await page.locator(selector('response-as-of')).textContent(), /2026|Mar/);
      });
      await check('import-url-curl', async () => {
        await fresh(); const value = flat({select: ['id', 'name'], filters: [{field: 'id', op: 'eq', value: 2}], limit: 2, offset: 0});
        await importRequest(value);
        assert.deepEqual(rows(await run()), [[2, 'Beta']]);
        await page.locator('[data-sac-result-tab="curl"]').click();
        const curl = await page.locator(selector('curl')).innerText();
        assert.ok(curl.includes(api + '/query') && curl.includes('"id"') && curl.includes('"Beta"') === false, curl);
        await page.locator(selector('copy-link')).click();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        assert.ok(new URL(copied).hash.includes('request='), copied);
        await fresh(copied);
        assert.deepEqual((await query()).filters, value.query.filters);
        assert.deepEqual(rows(await run()), [[2, 'Beta']]);
      });
      const aggregate = async () => {await fresh(); const option = page.locator('[data-sac-root-mode] option[value="aggregate"]'); if (await option.isDisabled()) skip('Explorer aggregate profile unavailable.'); await page.locator(selector('root-mode')).selectOption('aggregate');};
      await check('aggregates-subtotals', async () => {
        await aggregate(); await add('group', 'region');
        // Count of rows is the initial measure. Add a second public measure.
        await page.locator(selector('measure-search')).fill('amount');
        await page.locator('[data-sac-add-measure="amount"][data-fn="sum"]').click();
        const first = await run(); assert.equal(rows(first).length, 2, JSON.stringify(first));
        const grouping = page.locator('[data-sac-aggregate-control="grouping"]');
        if (await grouping.locator('option[value="rollup"]').count()) {
          await grouping.selectOption('rollup'); const total = await run();
          assert.equal(rows(total).length, 3, JSON.stringify(total));
          assert.ok(rows(total).some(r => r[0] === null && r.at(-1) === 60), JSON.stringify(total));
        } else skip('Subtotals not advertised.');
      });
      await check('aggregate-temporal-clock', async () => {
        await aggregate(); await add('group', 'region');
        const clock = page.locator('[data-sac-as-of-part="date"]:visible');
        if (!await clock.count()) skip('as_of not published by Explorer operation.');
        await clock.fill('2026-03-14'); await add('filter', 'day');
        await page.locator(selector('filter-op')).selectOption('date_shortcut');
        await page.locator(selector('filter-value')).selectOption('today');
        const value = await run();
        assert.deepEqual(rows(value), [['North', 1], ['South', 1]]);
        assert.equal(value.meta?.as_of, '2026-03-14');
      });
      await check('recursive-request', async () => {
        await aggregate(); const features = documents.get(api + '/explorer-features');
        if (!features?.supports?.recursive_filters) skip('Recursive filters not advertised.');
        const value = await read(); value.query = {select: ['id'], filters: [{any: [{field: 'id', op: 'eq', value: 1}, {field: 'id', op: 'eq', value: 3}]}], order_by: [{field: 'id'}]};
        await page.locator(selector('request')).fill(JSON.stringify(value));
        assert.deepEqual(rows(await run()), [[1], [3]]);
      });
      await check('nested-request-rendering', async () => {
        await fresh(); const option = page.locator('[data-sac-root-mode] option[value="nested"]');
        if (await option.isDisabled()) {
          const manifest = documents.get(api);
          assert.ok(!manifest.routes.some(r => r.operation_id === 'getNestedDetailFeatures'), await page.locator('[data-sac-nested-availability]').textContent());
          skip('Complete nested Detail not advertised.');
        }
        await page.locator(selector('root-mode')).selectOption('nested');
        const value = await run(); assert.deepEqual(rows(value), [[1, [[11], [12]]], [2, []], [3, [[13]]]]);
        assert.equal(await page.locator('.sac-nested-results').count(), 2);
        assert.ok(await page.locator(selector('result-body')).locator('tr').count());
      });
      await check('resource-get', async () => {
        const resourceAPI = host.resourceAPI || api;
        await fresh(proxy.origin + `/__console/index.html?api=${encodeURIComponent(resourceAPI)}&curl_auth=none`);
        const control = page.locator('[data-sac-query-method="get"], [data-sac-query-method][value="get"]');
        if (!await control.count() || !await control.first().isVisible()) skip('Resource GET not advertised.');
        await control.first().check(); await page.locator(selector('resource-id')).fill('1');
        const value = await run(); assert.ok(JSON.stringify(value).includes('Alpha'), JSON.stringify(value));
      });
      await check('advertised-exports', async () => {
        await aggregate(); const features = documents.get(api + '/explorer-features');
        const formats = features?.supports?.export || [];
        if (!formats.length) skip('No exports advertised.');
        const value = await read(); value.query = {select: ['id', 'name'], order_by: [{field: 'id'}], export: {all_rows: true, shape: 'rows'}};
        // Aggregate UI currently renders JSON. Exercise every published export
        // through Chromium's same-origin Fetch, recording status, type and bytes.
        for (const format of formats) {
          const media = {csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}[format];
          const result = await page.evaluate(async ({path, value, media}) => {
            const response = await fetch(path, {method: 'POST', headers: {'content-type': 'application/json', accept: media}, body: JSON.stringify(value)});
            const data = new Uint8Array(await response.arrayBuffer());
            return {status: response.status, type: response.headers.get('content-type'), bytes: data.length, prefix: [...data.slice(0, 2)], text: media.includes('xlsx') ? '' : new TextDecoder().decode(data)};
          }, {path: api + '/explorer-query', value, media});
          assert.equal(result.status, 200, JSON.stringify({format, ...result}));
          assert.ok(result.bytes > 0); assert.ok(result.type.startsWith(media), JSON.stringify(result));
          if (format === 'xlsx') assert.deepEqual(result.prefix, [80, 75]); else assert.match(result.text, /Alpha/);
          exchanges.push({runtime: name, check: 'export', format, ...result});
        }
      });
      await check('errors', async () => {
        await fresh(); const value = flat({select: ['missing_smoke_field']});
        await page.locator(selector('request')).fill(JSON.stringify(value));
        const response = await run(422); assert.match(JSON.stringify(response.error), /field/i);
        assert.match(await page.locator(selector('response-json')).innerText(), /field/i);
        assert.equal(await page.locator('[data-sac-result-panel="json"]').isVisible(), true);
        await page.locator(selector('request')).fill('{'); await page.locator(selector('run')).click();
        assert.match(await page.locator(selector('response-status')).innerText(), /invalid|JSON/i);
      });
      await Promise.all([...pending]);
    } catch (error) { results.push({runtime: name, check: 'host', status: error.skip ? 'skip' : 'fail', detail: error.message}); }
    finally { await context?.close(); await proxy?.close(); }
  }
} finally {
  await browser?.close();
  await writeFile(resolve(output, 'results.json'), JSON.stringify({results, counts: Object.fromEntries(['pass', 'fail', 'skip'].map(status => [status, results.filter(r => r.status === status).length]))}, null, 2) + '\n');
  await writeFile(resolve(output, 'exchanges.json'), JSON.stringify(exchanges, null, 2) + '\n');
}
console.log(`Smoke results: ${output}/results.json`);
if (results.some(result => result.status === 'fail')) process.exitCode = 1;
