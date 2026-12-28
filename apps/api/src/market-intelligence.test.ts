import {test} from 'node:test';
import assert from 'node:assert/strict';
import {saleAfterTax,scoreTrade} from './market-intelligence.js';

test('fallback sale consumes highest bids and applies tax',()=>{
  const rev=saleAfterTax([{price:100,volume:2,minimum:1},{price:120,volume:1,minimum:1}],3,.1);
  assert.equal(rev,288);
});
test('fallback cannot claim full sale if available depth is insufficient',()=>{
  assert.equal(saleAfterTax([{price:100,volume:1,minimum:1}],2,.075),null);
});
test('buyer minimum blocks underfilled alternative order',()=>{
  assert.equal(saleAfterTax([{price:100,volume:5,minimum:3}],2,.075),null);
});
test('scoring rewards useful alternative liquidity and penalizes longer trip',()=>{
  const trade={netProfit:1_000_000,investment:2_000_000,jumps:12,quantity:1};
  const withBackup=scoreTrade(trade,2,800_000);
  const noBackup=scoreTrade(trade,0,null);
  assert.ok(withBackup>noBackup);
  assert.ok(scoreTrade({...trade,jumps:7},0,null)>noBackup);
});
