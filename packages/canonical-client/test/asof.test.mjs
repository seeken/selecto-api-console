import test from 'node:test';
import assert from 'node:assert/strict';
import {AS_OF_TOKENS, assertAsOf, buildRemoteRequest, buildExplorerRequest, buildNestedDetailRequest, assertNestedDetailResult, createCanonicalClient} from '../dist/index.js';
import {fixture} from './nested-fixture.mjs';

const tokens=['yesterday','end_of_last_week','end_of_last_month','end_of_last_quarter','end_of_last_year'];
test('the closed token set passes unchanged through every read-clock request builder',()=>{
  assert.deepEqual(AS_OF_TOKENS,tokens);
  for(const as_of of tokens) {
    const f=fixture(),query={select:['id'],timezone:'Pacific/Auckland',as_of};
    assert.equal(assertAsOf(as_of),as_of);
    assert.equal(buildRemoteRequest('fp',query).query.as_of,as_of);
    assert.equal(buildExplorerRequest({domain:{fingerprint:'fp'},revision:'rev'},query).query.as_of,as_of);
    assert.equal(buildNestedDetailRequest('fp',{...f.query,as_of},{features:f.features,context:f.context}).query.as_of,as_of);
    f.result.meta.as_of=as_of;f.result.meta.as_of_date='2026-12-03';
    assert.equal(assertNestedDetailResult(f.result,{query:{...f.query,as_of},features:f.features,context:f.context}),f.result);
  }
});

test('malformed tokens retain the as_of refusal and dates and timestamps remain valid',()=>{
  const invalid=[null,undefined,0,{},[],['yesterday'],'today','last_week','end_of_last_day','yesterday\n',...tokens.flatMap(t=>[t.toUpperCase(),` ${t}`,`${t} `])];
  for(const as_of of invalid) assert.throws(()=>assertAsOf(as_of),error=>error.code==='invalid_response' && error.path==='as_of');
  for(const value of ['0001-01-01','2024-02-29','2026-12-04T10:30:00.123456789-07:00','2026-12-04T10:30:00'])assert.equal(assertAsOf(value),value);
  for(const as_of of invalid.filter(v=>v!==undefined)) {
    assert.throws(()=>buildRemoteRequest('fp',{select:['id'],as_of}),/as_of/);
    assert.throws(()=>buildExplorerRequest({domain:{fingerprint:'fp'},revision:'rev'},{select:['id'],as_of}),/as_of/);
  }
});

test('nested metadata admits resolved dates but refuses invalid dates and inconsistent ISO echoes',()=>{
  const f=fixture(),options={query:f.query,features:f.features,context:f.context};
  f.result.meta.as_of='yesterday';
  for(const date of ['2026-02-30','0000-01-01','2026-12-03T00:00:00Z','yesterday',null,1]) {
    f.result.meta.as_of_date=date;assert.throws(()=>assertNestedDetailResult(f.result,options),/as_of_date/);
  }
  f.result.meta.as_of_date='2026-12-03';f.result.meta.as_of='2026-12-03';assertNestedDetailResult(f.result,options);
  f.result.meta.as_of='2026-12-02';assert.throws(()=>assertNestedDetailResult(f.result,options),/as_of_date/);
  f.result.meta.as_of='2026-12-03T00:00:00Z';assert.throws(()=>assertNestedDetailResult(f.result,options),/as_of_date/);
});

test('nested responses admit the database timezone and validate optional zone echoes',()=>{
  const f=fixture(),options={query:f.query,features:f.features,context:f.context};
  delete options.query.timezone;
  for(const timezone of ['America/Los_Angeles','Asia/Tokyo','UTC']) {
    f.result.meta.timezone=timezone;
    assert.equal(assertNestedDetailResult(f.result,options).meta.timezone,timezone);
  }
  for(const timezone of [null,1,'','unknown/zone']) {
    f.result.meta.timezone=timezone;
    assert.throws(()=>assertNestedDetailResult(f.result,options),/timezone/);
  }
  delete f.result.meta.timezone;assertNestedDetailResult(f.result,options);
});

test('JSON exports preserve symbolic requests and the complete host clock metadata as bytes',async()=>{
  const manifest={routes:[{method:'POST',path:'/api/items/explorer-query',operation_id:'queryExplorer'}]};
  const features={domain:{fingerprint:'fp'},revision:'rev',supports:{export:['json']}};
  for(const as_of of tokens) for(const timezone of [undefined,'UTC']) {
    const query={select:['id'],as_of,...(timezone===undefined?{}:{timezone}),export:{all_rows:true,shape:'rows'}};
    const payload={ok:true,meta:{as_of,as_of_date:'1994-12-30',timezone:timezone||'America/Los_Angeles'},data:{rows:[[1]]}},json=JSON.stringify(payload);
    let calls=0;
    const client=createCanonicalClient({fetch:async(path,init)=>{
      calls++;assert.equal(path,'/api/items/explorer-query');assert.equal(init.headers.get('accept'),'application/json');
      assert.deepEqual(JSON.parse(init.body).query,query);
      return new Response(json,{headers:{'content-type':'application/json','content-disposition':'attachment; filename="items.json"'}});
    }});
    const exported=await client.exportExplorer(manifest,features,query,'json');
    assert.equal(calls,1);assert.equal(exported.filename,'items.json');assert.equal(exported.contentType,'application/json');
    assert.deepEqual(new Uint8Array(exported.bytes),new TextEncoder().encode(json));
    assert.deepEqual(JSON.parse(new TextDecoder().decode(exported.bytes)).meta,payload.meta);
  }
});
