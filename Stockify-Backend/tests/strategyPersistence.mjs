import {mock} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import express from 'express';
import {ObjectId} from 'mongodb';
import ts from '../../Stockify-Frontend/node_modules/typescript/lib/typescript.js';

const source = readFileSync(new URL('../../Stockify-Frontend/src/components/studio/strategyPersistence.ts', import.meta.url),'utf8');
const js = ts.transpile(source,{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext});
const {persistStrategy} = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const docs = [];
let uid = 'alice';
const collection = {
  async createIndex() { return "fixture_index"; },
  async findOne(query) {
    return docs.find(d => d.userId === query.userId && d.name === query.name &&
      !d._id.equals(query._id?.$ne));
  },
  async insertOne(data) {
    data._id = new ObjectId();
    docs.push(data);
    return {insertedId:data._id};
  },
  async updateOne(query, update) {
    const doc = docs.find(d => d.userId === query.userId && d._id.equals(query._id));
    if (doc) Object.assign(doc,update.$set);
    return {matchedCount:doc ? 1 : 0};
  },
  find(query) {
    return {sort:()=>({toArray:async()=>docs.filter(d => d.userId === query.userId)})};
  }
};
mock.module('../db/mongo.js',{namedExports:{getDb:()=>({collection:()=>collection})}});
mock.module('../Middleware/requireAuth.js',{defaultExport:(req,res,next)=>{req.user={uid};next();}});
const router = (await import('../modules/paperbull/paperbull.routes.js')).default;
const app = express();
const requests = [];
app.use(express.json(),(req,res,next)=>{requests.push(req.method);next();});
app.use('/api/paperbull',router);
const server = app.listen(0,'127.0.0.1');
await once(server,'listening');
const host = 'http://127.0.0.1:' + server.address().port;
const list = async()=> (await fetch(host+'/api/paperbull/strategies')).json();
try {
  const rules = JSON.stringify({operator:'AND',conditions:[{indicator:'RSI',params:{period:14},comparison:'<',value:30}]});
  const draft = {name:'Example',capital:100000,tickers:['TCS.NS'],stopLossType:'fixed',stopLossPct:0.5,
    startTime:'10:00',endTime:'14:00',timeframe:'15m',buyDsl:rules,sellDsl:rules};
  await assert.rejects(persistStrategy(host,{...draft,buyDsl:'{' }),/Invalid buy/);
  await assert.rejects(persistStrategy(host,{...draft,capital:0}),/positive/);
  assert.equal(requests.length,0);
  const start = performance.now();
  const saved = await persistStrategy(host,draft);
  const edited = await persistStrategy(host,{...draft,capital:25000},saved._id);
  console.log('POST + PUT local fixture ms',Math.round(performance.now()-start));
  assert.deepEqual(requests,['POST','PUT']);
  const rows = await list();
  assert.equal(rows.length,1);
  for (const [key,value] of Object.entries(edited)) assert.deepEqual(rows[0][key],value);
  await assert.rejects(persistStrategy(host,draft),/already exists/);
  uid = 'bob';
  await assert.rejects(persistStrategy(host,draft,saved._id),/unauthorized/);
  assert.deepEqual(await list(),[]);
  console.log('Draft create, edit, reload, duplicate, validation and user isolation passed');
} finally {
  server.close();
  server.closeAllConnections();
}
