import assert from 'node:assert/strict';
import test from 'node:test';
import { tradeDepth } from './trade-depth.js';

const origin=60003760;
const destination=60008494;
const config=(overrides:Partial<Parameters<typeof tradeDepth>[6]>={})=>({
 capital:10_000,units:1000,strategy:'immediate',tax:0.036,broker:0,
 transportPerJump:0,jumps:5,volume:1,capacity:1000,...overrides
});
const ask=(id:number,price:number,quantity:number,station=origin)=>({
 order_id:id,location_id:station,is_buy_order:false,price,volume_remain:quantity
});
const bid=(id:number,price:number,quantity:number,minVolume=1,station=destination)=>({
 order_id:id,location_id:station,is_buy_order:true,price,volume_remain:quantity,min_volume:minVolume
});

test('calculates the actual levels and a fee-adjusted profit',()=>{
 const trade=tradeDepth(34,'Tritanium',
  [ask(1,10,2),ask(2,20,3)],[bid(3,50,5)],origin,destination,config());
 assert.equal(trade.quantity,5);
 assert.equal(trade.investment,80);
 assert.equal(trade.revenue,250);
 assert.equal(trade.fees,9);
 assert.equal(trade.netProfit,161);
 assert.equal(trade.buyOrders.length,2);
});

test('honors actual capital and cargo capacity',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,50,20)],[bid(2,100,20)],
  origin,destination,config({capital:250,capacity:8,volume:2}));
 assert.equal(trade.quantity,4);
 assert.equal(trade.investment,200);
 assert.equal(trade.volumeM3,8);
});

test('buyer minimum can be reached using several sell price levels',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,10,2),ask(2,12,3)],
  [bid(3,40,5,5)],origin,destination,config());
 assert.equal(trade.quantity,5);
 assert.equal(trade.sellOrders.reduce((n:number,o:{quantity:number})=>n+o.quantity,0),5);
});

test('rejects a buy order whose minimum cannot be reached',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,10,4)],[bid(3,40,5,5)],
  origin,destination,config());
 assert.equal(trade,null);
});

test('can use a different executable buyer when a higher bid has an impossible minimum',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,10,4)],
   [bid(2,100,10,9),bid(3,30,4,1)],origin,destination,config());
 assert.equal(trade.sellPrice,30);
 assert.equal(trade.quantity,4);
});

test('does not confuse orders in another station',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,10,3,123),ask(2,20,1)],
   [bid(3,100,5,1,345),bid(4,40,5,1)],origin,destination,config());
 assert.equal(trade.quantity,1);
 assert.equal(trade.investment,20);
 assert.equal(trade.revenue,40);
});

test('returns most profitable prefix instead of buying loss-making additional units',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,10,2),ask(2,100,3)],
   [bid(3,50,5)],origin,destination,config());
 assert.equal(trade.quantity,2);
 assert.equal(trade.investment,20);
});

test('applies configured transport costs to profit',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,10,2)],
   [bid(2,50,2)],origin,destination,config({transportPerJump:4,jumps:5}));
 assert.equal(trade.transportCost,20);
 assert.equal(trade.netProfit,100-20-3.6-20);
});

test('a trade can look profitable with maximum Accounting but lose money at base tax',()=>{
 const source=[ask(1,95,1)],target=[bid(2,100,1)];
 const noSkill=tradeDepth(34,'Test',source,target,origin,destination,config({tax:0.075}));
 const trained=tradeDepth(34,'Test',source,target,origin,destination,config({tax:0.03375}));
 assert.equal(noSkill.netProfit,-2.5);
 assert.ok(trained.netProfit>0);
});

test('a large wallet does not override a 50 m3 general cargo hold',()=>{
 const trade=tradeDepth(34,'Test',[ask(1,1,1000)],[bid(2,2,1000)],
   origin,destination,config({capital:1_000_000,capacity:50,volume:3}));
 assert.equal(trade.quantity,16);
 assert.equal(trade.volumeM3,48);
});

test('does not sacrifice a profitable smaller sale to an expensive minimum-volume buyer',()=>{
 const source=[ask(1,10,2),ask(2,45,3)];
 const destinationOrders=[bid(3,40,5,5),bid(4,35,2,1)];
 const trade=tradeDepth(34,'Test',source,destinationOrders,origin,destination,config({tax:0}));
 assert.equal(trade.quantity,2);
 assert.equal(trade.sellPrice,35);
 assert.equal(trade.netProfit,50);
});
