import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { readCache, writeCache } from './redis-cache.js';
import { tradeDepth } from './trade-depth.js';
import { registerProductRoutes } from './product-routes.js';
import { registerMarketIntelligence } from './market-intelligence.js';
import { localHighSecRoute } from './universe-routes.js';
import cors from '@fastify/cors';
import sensible from '@fastify/sensible';
import { z } from 'zod';
import { query } from './db.js';
import { esi, fetchOrders } from './esi.js';
import { catalogStatus, startCatalogSync } from './catalog.js';
import { staticType, staticSystem, staticStationName } from './static.js';
import { ensureSchema } from './schema.js';
import type { SearchResult } from '@eve-market/shared';

const app = Fastify({ logger: true });
await app.register(cors, { origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000' });
await app.register(sensible);
const regions = [{ id: 10000002, name: 'The Forge', regionId: 10000002 }, { id: 10000043, name: 'Domain', regionId: 10000043 }];
const cache = new Map<string, { expires: number; value: any }>();
const cached = async <T>(key: string, fn: () => Promise<T>, ttl = 300_000) => { const hit = cache.get(key); if (hit && hit.expires > Date.now()) return hit.value as T; const value = await fn(); cache.set(key, { value, expires: Date.now() + ttl }); return value; };
const commonTypeIds = [34,35,36,37,38,39,40,11399,1663,16274,2018,3068,3586,4051,4247,6037,6271,638,17738];
const destinationConfig = [
  { regionId: 10000002, name: 'Jita', systemId: 30000142, security: 'high-sec' },
  { regionId: 10000043, name: 'Amarr', systemId: 30002187, security: 'high-sec' },
  { regionId: 10000032, name: 'Dodixie', systemId: 30002659, security: 'high-sec' },
  { regionId: 10000030, name: 'Rens', systemId: 30002510, security: 'high-sec' },
  { regionId: 10000042, name: 'Hek', systemId: 30002053, security: 'high-sec' },
];
const tradeHubs: Record<string, {stationId:number;regionId:number;systemId:number;name:string}> = {
  jita:{stationId:60003760,regionId:10000002,systemId:30000142,name:'Jita'},
  amarr:{stationId:60008494,regionId:10000043,systemId:30002187,name:'Amarr'},
  dodixie:{stationId:60011866,regionId:10000032,systemId:30002659,name:'Dodixie'},
  rens:{stationId:60004588,regionId:10000030,systemId:30002510,name:'Rens'},
  hek:{stationId:60005686,regionId:10000042,systemId:30002053,name:'Hek'}
};
const extendedMarketRegions = [
 {regionId:10000016,name:'Lonetrek',systemId:0,security:'mixed'},
 {regionId:10000033,name:'The Citadel',systemId:0,security:'mixed'},
 {regionId:10000064,name:'Essence',systemId:0,security:'mixed'},
 {regionId:10000068,name:'Verge Vendor',systemId:0,security:'mixed'},
 {regionId:10000037,name:'Everyshore',systemId:0,security:'mixed'},
 {regionId:10000020,name:'Tash-Murkon',systemId:0,security:'mixed'}
];
const explorerDestinations=[...destinationConfig,...extendedMarketRegions];
const jitaStationId = 60003760;
const jitaSystemId = 30000142;
async function ensureCommonTypes() {
  const known = await query<SearchResult>('SELECT type_id as "typeId", name, group_id as "groupId", market_group_id as "marketGroupId" FROM item_types WHERE type_id = ANY($1::integer[])', [commonTypeIds]);
  if (commonTypeIds.every(id=>known.rows.some(t=>Number(t.typeId)===id))) return known.rows;
  const types = await Promise.all(commonTypeIds.map(async id => { try { return await staticType(id); } catch { return null; } }));
  await Promise.all(types.filter((t):t is NonNullable<typeof t>=>t!==null).map(t => query('INSERT INTO item_types(type_id,name,group_id,market_group_id) VALUES($1,$2,$3,$4) ON CONFLICT(type_id) DO UPDATE SET name=excluded.name,updated_at=now()', [t.type_id,t.name,t.group_id ?? null,t.market_group_id ?? null])));
  return (await query<SearchResult>('SELECT type_id as "typeId", name, group_id as "groupId", market_group_id as "marketGroupId" FROM item_types WHERE type_id = ANY($1::integer[])', [commonTypeIds])).rows;
}
// Broaden coverage from the nineteen demo IDs using real publicly visible Jita sell orders.
// This is a bounded scan, not a claim to cover the entire New Eden market.
async function profitableTypesFromSnapshots(
  sourceRegions:number[],sourceStations:number[],targetRegions:number[],
  tax:number,capital:number,capacity:number,limit=80
){
  if(!sourceRegions.length||!sourceStations.length||!targetRegions.length)return [];
  const r=await query<{typeId:number;name:string;profitUpperBound:number}>(`
    SELECT s.type_id AS "typeId",i.name,
      MAX(LEAST(s.ask_volume,t.bid_volume,
          FLOOR($5::numeric/s.best_ask),
          FLOOR($6::numeric/i.volume_m3)) *
        (t.best_bid*(1-$4::numeric)-s.best_ask))::float8 AS "profitUpperBound"
    FROM market_order_summary s
    JOIN market_order_summary t ON t.type_id=s.type_id AND t.region_id=ANY($3::integer[])
      AND t.location_id<>s.location_id AND t.best_bid IS NOT NULL
    JOIN item_types i ON i.type_id=s.type_id
    WHERE s.region_id=ANY($1::integer[]) AND s.location_id=ANY($2::bigint[])
      AND s.best_ask>0 AND s.best_ask<=$5 AND i.volume_m3>0 AND i.volume_m3<=$6
      AND s.ask_volume>0 AND t.bid_volume>0
      AND t.best_bid*(1-$4::numeric)>s.best_ask
    GROUP BY s.type_id,i.name
    HAVING MAX(LEAST(s.ask_volume,t.bid_volume,FLOOR($5::numeric/s.best_ask),
          FLOOR($6::numeric/i.volume_m3)) *
        (t.best_bid*(1-$4::numeric)-s.best_ask))>0
    ORDER BY "profitUpperBound" DESC LIMIT $7
  `,[sourceRegions,sourceStations,targetRegions,tax,capital,capacity,limit]);
  return r.rows;
}
type StationTradeCandidate={
 typeId:number;name:string;volume:number;targetRegionId:number;targetRegion:string;
 targetLocationId:string;targetSystemId:number;potential:number;
};
async function stationTradeCandidates(sourceRegionId:number,sourceLocationId:number,regionIds:number[],capital:number,capacity:number,tax:number,limit:number,maxSnapshotAgeMinutes:number,ranking:'profit'|'margin'|'jumps'|'investment'|'roi'='profit'){
  const perType=Math.max(24,Math.min(1024,Number(process.env.MARKET_TARGETS_PER_ITEM??128)||128));
  // Estimated cost and ROI are optimistic shortlist indicators only. All
  // proposed trades are checked later against real buy/sell order depth.
  const r=await query<StationTradeCandidate>(`
   WITH offers AS (
     SELECT s.type_id,s.location_id,s.system_id,s.best_ask,s.ask_volume,
       i.name,i.volume_m3
     FROM market_order_summary s JOIN item_types i ON i.type_id=s.type_id
     JOIN market_region_sync sr ON sr.region_id=s.region_id
       AND sr.last_success_at>now()-($9::int * interval '1 minute')
     WHERE s.region_id=$1 AND s.location_id=$2 AND s.best_ask>0 AND s.ask_volume>0
       AND s.best_ask<=$4 AND i.volume_m3>0 AND i.volume_m3<=$5
   ), candidates AS (
     SELECT o.type_id AS "typeId",o.name,o.volume_m3::float8 AS volume,
       t.region_id AS "targetRegionId",mr.name AS "targetRegion",
       t.location_id::text AS "targetLocationId",t.system_id AS "targetSystemId",
       t.potential::float8 AS potential,
       t.estimated_cost::float8 AS estimated_cost,
       (t.potential/NULLIF(t.estimated_cost,0))::float8 AS estimated_roi
     FROM offers o
     CROSS JOIN LATERAL (
       SELECT t.region_id,t.location_id,t.system_id,
         (LEAST(o.ask_volume,t.bid_volume,FLOOR($4::numeric/o.best_ask),
           FLOOR($5::numeric/o.volume_m3)) *
           (t.best_bid*(1-$6::numeric)-o.best_ask)) AS potential,
         (LEAST(o.ask_volume,t.bid_volume,FLOOR($4::numeric/o.best_ask),
           FLOOR($5::numeric/o.volume_m3)) * o.best_ask) AS estimated_cost
       FROM market_order_summary t
       JOIN market_region_sync tr ON tr.region_id=t.region_id
         AND tr.last_success_at>now()-($9::int * interval '1 minute')
       WHERE t.type_id=o.type_id AND t.region_id=ANY($3::integer[])
         AND t.location_id<>o.location_id AND t.location_id<1000000000
         AND t.best_bid>o.best_ask/(1-$6::numeric) AND t.bid_volume>0
       ORDER BY
         CASE WHEN $10::text='investment' THEN o.best_ask END ASC NULLS LAST,
         CASE WHEN $10::text IN ('roi','margin') THEN
           (t.best_bid*(1-$6::numeric)-o.best_ask)/NULLIF(o.best_ask,0)
         END DESC NULLS LAST,
         potential DESC
       LIMIT $8
     ) t JOIN market_regions mr ON mr.region_id=t.region_id
   )
   SELECT "typeId",name,volume,"targetRegionId","targetRegion",
     "targetLocationId","targetSystemId",potential FROM candidates
   WHERE potential>0
   ORDER BY
     CASE WHEN $10::text='investment' THEN estimated_cost END ASC NULLS LAST,
     CASE WHEN $10::text IN ('roi','margin') THEN estimated_roi END DESC NULLS LAST,
     potential DESC
   LIMIT $7
  `,[sourceRegionId,sourceLocationId,regionIds,capital,capacity,tax,limit+1,perType,maxSnapshotAgeMinutes,ranking]);
  return {candidates:r.rows.slice(0,limit),truncated:r.rows.length>limit,perType};
}
async function explorerTypes(originRegionId=10000002,originStationId=jitaStationId) {
  const seeds=await ensureCommonTypes();
  try{
    const ids=await cached(`market-discovery:${originRegionId}:${originStationId}`,async()=>{
      const counts=new Map<number,number>();
      for(let page=1;page<=8;page++){
        const r=await esi<any[]>(`/markets/${originRegionId}/orders/?order_type=sell&page=${page}`);
        for(const o of r.data)if(Number(o.location_id)===originStationId)counts.set(Number(o.type_id),(counts.get(Number(o.type_id))??0)+1);
        if(page>=Number(r.headers.get('x-pages')??1))break;
      }
      return [...counts].sort((a,b)=>b[1]-a[1]).map(([id])=>id).slice(0,40);
    },1_800_000);
    const missing=ids.filter(id=>!seeds.some(t=>Number(t.typeId)===id));
    const newTypes=await Promise.all(missing.map(async id=>{try{const t=await cached(`type:${id}`,()=>staticType(id),86_400_000);
      await query('INSERT INTO item_types(type_id,name,group_id,market_group_id) VALUES($1,$2,$3,$4) ON CONFLICT (type_id) DO UPDATE SET name=excluded.name',[id,t.name,t.group_id??null,t.market_group_id??null]);
      return {typeId:id,name:t.name}}catch{return null}}));
    return [...seeds,...newTypes.filter((x):x is {typeId:number;name:string}=>x!==null)].slice(0,60);
  }catch{return seeds}
}
// Resolve many NPC station / solar-system names with one ESI bulk request per
// 500 identifiers, then persist them. No per-result ESI requests during scans.
async function marketNames(stationIds:number[],systemIds:number[]){
  const stations=[...new Set(stationIds.filter(id=>id>0&&id<1_000_000_000))];
  const systems=[...new Set(systemIds.filter(id=>id>0))];
  const names=new Map<number,string>();
  const [a,b,c]=await Promise.all([
    query<{id:string;name:string}>('SELECT location_id::text AS id,name FROM market_location_names WHERE location_id=ANY($1::bigint[])',[stations]),
    query<{id:number;name:string}>('SELECT system_id AS id,name FROM market_system_names WHERE system_id=ANY($1::integer[])',[systems]),
    query<{id:number;name:string}>('SELECT system_id AS id,system_name AS name FROM eve_universe_systems WHERE system_id=ANY($1::integer[])',[systems])
  ]);
  for(const n of [...a.rows,...b.rows,...c.rows])names.set(Number(n.id),n.name);
  const missing=[...new Set([...stations,...systems])].filter(id=>!names.has(id));
  const base=process.env.ESI_BASE_URL??'https://esi.evetech.net/latest';
  for(let i=0;i<missing.length;i+=500){
    const chunk=missing.slice(i,i+500);
    try{
      const response=await fetch(`${base}/universe/names/`,{
        method:'POST',signal:AbortSignal.timeout(9000),
        headers:{'Content-Type':'application/json','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE??'2025-12-16',
          'User-Agent':process.env.ESI_USER_AGENT??'EVE-Market-Intelligence/1.0'},
        body:JSON.stringify(chunk)
      });
      if(!response.ok)continue;
      const received=await response.json() as Array<{id:number;name:string}>;
      const npc=received.filter(x=>x.id>=60_000_000&&x.id<1_000_000_000);
      const solar=received.filter(x=>systems.includes(x.id));
      for(const item of received)names.set(item.id,item.name);
      if(npc.length)await query(`INSERT INTO market_location_names(location_id,name)
        SELECT id,name FROM jsonb_to_recordset($1::jsonb) AS r(id bigint,name text)
        ON CONFLICT(location_id) DO NOTHING`,[JSON.stringify(npc)]);
      if(solar.length)await query(`INSERT INTO market_system_names(system_id,name)
        SELECT id,name FROM jsonb_to_recordset($1::jsonb) AS r(id integer,name text)
        ON CONFLICT(system_id) DO NOTHING`,[JSON.stringify(solar)]);
    }catch(e){app.log.warn({err:e},'Market name bulk lookup skipped')}
  }
  return names;
}
async function publicStationName(locationId: number | null) {
  if (!locationId || locationId >= 1_000_000_000) return null;
  return cached(`station:${locationId}`,async()=>{
    const found=await query<{name:string}>('SELECT name FROM market_location_names WHERE location_id=$1',[locationId]);
    if(found.rows[0])return found.rows[0].name;
    try{
      const name=await staticStationName(locationId);
      if(name)await query('INSERT INTO market_location_names(location_id,name) VALUES($1,$2) ON CONFLICT(location_id) DO NOTHING',[locationId,name]);
      return name;
    }catch{return null}
  },86_400_000);
}
async function typeVolume(typeId: number) {
  return cached(`volume:${typeId}`,async()=>{
    const found=await query<{volume:number|null}>('SELECT volume_m3 AS volume FROM item_types WHERE type_id=$1',[typeId]);
    if(found.rows[0]?.volume&&Number(found.rows[0].volume)>0)return Number(found.rows[0].volume);
    try{
      const info=await staticType(typeId);
      if(info.volume>0)await query('UPDATE item_types SET volume_m3=$2 WHERE type_id=$1',[typeId,info.volume]);
      return info.volume;
    }catch{return 0}
  },86_400_000);
}
async function routeJumps(destinationSystemId: number) {
  if (destinationSystemId === jitaSystemId) return 0;
  try { const route = await cached(`route:${jitaSystemId}:${destinationSystemId}`, () => esi<number[]>(`/route/${jitaSystemId}/${destinationSystemId}/?flag=shortest`), 86_400_000); return Math.max(0, route.data.length - 1); } catch { return null; }
}
async function highSecRoute(destinationSystemId: number) {
  if (destinationSystemId === jitaSystemId) return { jumps: 0, systems: [jitaSystemId], highSec: true };
  try {
    const route = await cached(`secure-route:${jitaSystemId}:${destinationSystemId}`, () => esi<number[]>(`/route/${jitaSystemId}/${destinationSystemId}/?flag=secure`), 86_400_000);
    const systems = route.data;
    const checks = await Promise.all(systems.map(async id => { try { return Number((await cached(`system:${id}`, () => staticSystem(id), 86_400_000)).security_status ?? 0); } catch { return 0; } }));
    return { jumps: Math.max(0, systems.length - 1), systems, highSec: checks.every(s => Math.round(s*10)/10 >= .5), minimumSecurity: Math.min(...checks) };
  } catch { return { jumps: 0, systems: [], highSec: false, minimumSecurity: 0 }; }
}
async function secureRouteBetween(fromSystemId:number, toSystemId:number, allowUnsafe=false) {
  // Prefer CCP's locally imported static stargate graph. A single BFS tree
  // covers every destination from the selected station, without route ESI calls.
  const local=await localHighSecRoute(fromSystemId,toSystemId);
  if(local&&(local.highSec||!allowUnsafe))return local;
  type Route={jumps:number;systems:number[];highSec:boolean;minimumSecurity:number};
  // A route is stable enough to cache for 24 hours. Keep only validated results.
  try{
    const found=await query<{jumps:number;systems:number[];highSec:boolean;minimumSecurity:number}>(`
      SELECT jumps,systems,high_sec AS "highSec",minimum_security AS "minimumSecurity"
      FROM market_secure_routes WHERE origin_system_id=$1 AND destination_system_id=$2
        AND checked_at>now()-interval '24 hours'`,[fromSystemId,toSystemId]);
    if(found.rows[0])return found.rows[0];
  }catch(e){app.log.warn({err:e},'Persistent route cache unavailable')}
  let result:Route;
  if(fromSystemId===toSystemId){
    try{
      const sec=Number((await cached(`system:${fromSystemId}`,()=>staticSystem(fromSystemId),86_400_000)).security_status??0);
      result={jumps:0,systems:[fromSystemId],highSec:Math.round(sec*10)/10>=.5,minimumSecurity:sec};
    }catch{return {jumps:0,systems:[fromSystemId],highSec:false,minimumSecurity:0}}
  }else{
    try{
      const route=await cached(`secure-route:${fromSystemId}:${toSystemId}`,
        ()=>esi<number[]>(`/route/${fromSystemId}/${toSystemId}/?flag=secure`),86_400_000);
      const systems=route.data;
      if(!systems.length||systems[0]!==fromSystemId||systems[systems.length-1]!==toSystemId)throw Error('Unexpected route');
      const security=await Promise.all(systems.map(async id=>{
        try{return Number((await cached(`system:${id}`,()=>staticSystem(id),86_400_000)).security_status??0)}
        catch{return 0}
      }));
      result={jumps:systems.length-1,systems,highSec:security.every(v=>Math.round(v*10)/10>=.5),minimumSecurity:Math.min(...security)};
    }catch{return {jumps:0,systems:[],highSec:false,minimumSecurity:0}}
  }
  // The cache is an optimization, not a prerequisite for serving results.
  try{
    await query(`INSERT INTO market_secure_routes(origin_system_id,destination_system_id,jumps,high_sec,minimum_security,systems,checked_at)
      VALUES($1,$2,$3,$4,$5,$6,now())
      ON CONFLICT(origin_system_id,destination_system_id) DO UPDATE SET
        jumps=excluded.jumps,high_sec=excluded.high_sec,minimum_security=excluded.minimum_security,
        systems=excluded.systems,checked_at=excluded.checked_at`,
      [fromSystemId,toSystemId,result.jumps,result.highSec,result.minimumSecurity,result.systems]);
  }catch(e){app.log.warn({err:e},'Unable to store checked route')}
  return result;
}
async function publicSystemName(systemId:number|null){if(!systemId)return null;try{return (await cached(`system:${systemId}`,()=>staticSystem(systemId),86_400_000)).name}catch{return null}}

type PlannerSegment = { typeId:number; name:string; quantity:number; buyPrice:number; sellPrice:number; investment:number; revenue:number; profit:number; volume:number; targetLocation:number; buyOrders:any[]; sellOrders:any[] };
async function plannerSegments(typeId:number, destinationRegion:number, targetLocation:number) {
  const [sourceOrders,destinationOrders,volume] = await Promise.all([
    cached(`orders:${10000002}:${typeId}`, async () => (await fetchOrders(10000002,typeId)).data),
    cached(`orders:${destinationRegion}:${typeId}`, async () => (await fetchOrders(destinationRegion,typeId)).data), typeVolume(typeId),
  ]);
  const asks = sourceOrders.filter((o:any)=>!o.is_buy_order&&Number(o.location_id)===jitaStationId).map((o:any)=>({...o})).sort((a:any,b:any)=>Number(a.price)-Number(b.price));
  const bids = destinationOrders.filter((o:any)=>o.is_buy_order&&Number(o.location_id)===targetLocation).map((o:any)=>({...o})).sort((a:any,b:any)=>Number(b.price)-Number(a.price));
  const segments:PlannerSegment[]=[]; let i=0,j=0;
  while(i<asks.length&&j<bids.length&&segments.length<100){
    const quantity=Math.min(Number(asks[i].volume_remain),Number(bids[j].volume_remain),10000); const buyPrice=Number(asks[i].price); const sellPrice=Number(bids[j].price); const investment=quantity*buyPrice; const revenue=quantity*sellPrice;
    segments.push({typeId,name:'',quantity,buyPrice,sellPrice,investment,revenue,profit:revenue-investment,volume:quantity*volume,targetLocation,buyOrders:[asks[i]],sellOrders:[bids[j]]});
    if(Number(asks[i].volume_remain)<=quantity)i++; else asks[i].volume_remain=Number(asks[i].volume_remain)-quantity;
    if(Number(bids[j].volume_remain)<=quantity)j++; else bids[j].volume_remain=Number(bids[j].volume_remain)-quantity;
  }
  const type=await query<any>('SELECT name FROM item_types WHERE type_id=$1',[typeId]); segments.forEach(s=>s.name=type.rows[0]?.name??`Type ${typeId}`); return segments.filter(s=>s.profit>0);
}
function optimizeSegments(segments:PlannerSegment[], capital:number, capacity:number) {
  const chosen:PlannerSegment[]=[]; let remainingCapital=capital, remainingVolume=capacity;
  const pool=[...segments].sort((a,b)=>{const sa=a.profit/(Math.max(1,a.investment/capital)+Math.max(1,a.volume/capacity));const sb=b.profit/(Math.max(1,b.investment/capital)+Math.max(1,b.volume/capacity));return sb-sa});
  for(const s of pool){const quantity=Math.min(s.quantity,Math.floor(remainingCapital/s.buyPrice),s.volume?Math.floor(remainingVolume/(s.volume/s.quantity)):s.quantity);if(quantity<=0)continue;const ratio=quantity/s.quantity;const picked={...s,quantity,investment:s.investment*ratio,revenue:s.revenue*ratio,profit:s.profit*ratio,volume:s.volume*ratio};chosen.push(picked);remainingCapital-=picked.investment;remainingVolume-=picked.volume;}
  return {chosen,remainingCapital,remainingVolume};
}
function matchDepth(source: any[], destination: any[], requestedUnits: number, capital: number) {
  let remaining = requestedUnits, cost = 0, revenue = 0, quantity = 0;
  for (const ask of source) {
    const affordable = Math.floor((capital - cost) / Number(ask.price));
    const take = Math.min(Number(ask.volume_remain), remaining, affordable);
    if (take <= 0) break;
    let sellRemaining = take;
    for (const bid of destination) {
      if (sellRemaining <= 0) break;
      const sold = Math.min(sellRemaining, Number(bid.volume_remain));
      revenue += sold * Number(bid.price); sellRemaining -= sold;
    }
    const consumed = take - sellRemaining;
    cost += consumed * Number(ask.price); quantity += consumed; remaining -= consumed;
    if (remaining <= 0) break;
  }
  return { quantity, cost, revenue };
}
async function buildOpportunity(typeId: number, destination: typeof destinationConfig[number], options: { capital:number; units:number; strategy:string; salesTax:number; brokerFee:number; transportPerM3:number }) {
  const [sourceOrders, destinationOrders, jumps, volume] = await Promise.all([
    cached(`orders:${10000002}:${typeId}`, async () => (await fetchOrders(10000002, typeId)).data),
    cached(`orders:${destination.regionId}:${typeId}`, async () => (await fetchOrders(destination.regionId, typeId)).data),
    routeJumps(destination.systemId), typeVolume(typeId),
  ]);
  if (jumps === null || (options.strategy !== 'immediate' && options.strategy !== 'order')) return null;
  const source = sourceOrders.filter((o:any) => !o.is_buy_order && Number(o.location_id) === jitaStationId).sort((a:any,b:any)=>Number(a.price)-Number(b.price));
  if (!source.length) return null;
  const destinationSells = destinationOrders.filter((o:any) => !o.is_buy_order).sort((a:any,b:any)=>Number(a.price)-Number(b.price));
  const destinationBuys = destinationOrders.filter((o:any) => o.is_buy_order).sort((a:any,b:any)=>Number(b.price)-Number(a.price));
  const target = options.strategy === 'immediate' ? destinationBuys[0] : destinationSells[0];
  if (!target || (destination.regionId === 10000002 && Number(target.location_id) === jitaStationId)) return null;
  const targetLocation = Number(target.location_id);
  const targetBook = (options.strategy === 'immediate' ? destinationBuys : destinationSells).filter((o:any) => Number(o.location_id) === targetLocation);
  const match = options.strategy === 'immediate'
    ? matchDepth(source, targetBook, options.units, options.capital)
    : matchDepth(source, targetBook.map((o:any)=>({ ...o, price: Number(o.price) })), options.units, options.capital);
  if (!match.quantity) return null;
  const unitVolume = volume || 0;
  const transport = match.quantity * unitVolume * options.transportPerM3 * jumps;
  const fees = options.strategy === 'immediate' ? match.revenue * options.salesTax : match.revenue * (options.salesTax + options.brokerFee);
  const netProfit = match.revenue - match.cost - fees - transport;
  const station = await publicStationName(targetLocation);
  return { typeId, name: (await query<any>('SELECT name FROM item_types WHERE type_id=$1',[typeId])).rows[0]?.name ?? `Type ${typeId}`, strategy:options.strategy, sourceStation:'Jita IV - Moon 4 - Caldari Navy Assembly Plant', sourceLocationId:jitaStationId, destinationStation:station ?? `Location ${targetLocation}`, destinationLocationId:targetLocation, destinationRegion:destination.name, buyPrice:match.cost/match.quantity, sellPrice:match.revenue/match.quantity, quantity:match.quantity, investment:match.cost, grossProfit:match.revenue-match.cost, fees, transportCost:transport, netProfit, margin:match.cost ? netProfit/match.cost*100 : 0, jumps, volumeM3:match.quantity*unitVolume, unitVolumeM3:unitVolume, security:destination.security, dataAgeSeconds:0, sourceOrderDepth:source.length, destinationOrderDepth:targetBook.length, liquidityVolume:0, note:options.strategy === 'order' ? 'Precio de salida: puede tardar en venderse; no es beneficio inmediato.' : 'Venta contra órdenes de compra existentes en la ubicación indicada.' };
}

app.get('/health', async () => ({ status: 'ok', service: 'api', time: new Date().toISOString() }));
type ExplorerScanStatus = {state:'running'|'complete'|'error'; stage:string; startedAt:string; updatedAt:string; finishedAt?:string; fetchedBooks:number; analyzedPairs:number; found:number; itemsPlanned:number; error?:string};
const explorerScans = new Map<string,ExplorerScanStatus>();
function updateScan(id:string, update:Partial<ExplorerScanStatus>) {
  const old=explorerScans.get(id);
  if(!old)return;
  explorerScans.set(id,{...old,...update,updatedAt:new Date().toISOString()});
}
app.get('/api/explorer/status',async req=>{
  const {scanId}=z.object({scanId:z.string().max(64).regex(/^[a-zA-Z0-9_-]+$/)}).parse(req.query);
  return explorerScans.get(scanId)??{state:'not-started',stage:'Esperando consulta',fetchedBooks:0,analyzedPairs:0,found:0,itemsPlanned:0};
});
app.get('/api/esi/status',async ()=>{
  try{
    const state=await cached('esi-live-status',async()=> {
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),8000);
      try{
        const resp=await fetch('https://esi.evetech.net/status',{signal:controller.signal,headers:{'User-Agent':process.env.ESI_USER_AGENT??'EVE-Market-Intelligence/0.1','X-Compatibility-Date':'2025-12-16'}});
        if(!resp.ok)return {state:'error',message:`ESI respondió HTTP ${resp.status}`};
        const data=await resp.json() as {players?:number;server_version?:string};
        return {state:'online',players:data.players??null,serverVersion:data.server_version??null};
      }finally{clearTimeout(timeout)}
    },90_000);
    return {checkedAt:new Date().toISOString(),...state};
  }catch(e){return {state:'error',checkedAt:new Date().toISOString(),message:e instanceof Error?e.message:'No se puede contactar ESI'}}
});

app.get('/api/sync/regions',async()=>{
 const result=await query<any>(`SELECT r.region_id AS "regionId",r.name,r.slug,
   s.status,s.last_success_at AS "lastSuccessAt",s.started_at AS "startedAt",
   s.next_sync_at AS "nextSyncAt",s.orders_count AS "ordersCount",
   s.page_count AS "pageCount",s.pages_done AS "pagesDone",
   s.last_error AS "error"
   FROM market_regions r JOIN market_region_sync s USING(region_id)
   ORDER BY CASE WHEN r.region_id=ANY($1::integer[]) THEN 0 ELSE 1 END,r.name`,
   [[10000002,10000043,10000032,10000030,10000042]]);
 return {regions:result.rows,generatedAt:new Date().toISOString()};
});
// Find market stations by exact solar-system name (via ESI IDs) or cached station name.
// Only stations with synchronized sell orders can be used as a trading origin.
app.get('/api/market/route-engine',async()=>{
 const result=await query<{updatedAt:string;systemCount:number;linkCount:number}>(`
 SELECT updated_at AS "updatedAt",system_count AS "systemCount",link_count AS "linkCount"
 FROM eve_universe_graph_status WHERE id=1`);
 return {mode:result.rows[0]?'local-sde':'esi-fallback',ready:Boolean(result.rows[0]),
   updatedAt:result.rows[0]?.updatedAt??null,
   systems:result.rows[0]?.systemCount??0,connections:result.rows[0]?.linkCount??0};
});
app.get('/api/market/origin-stations',async(req)=>{
 const {q}=z.object({q:z.string().trim().min(2).max(120)}).parse(req.query);
 const queryText=q.toLowerCase();
 let systemId:number|null=null;
 const localSystem=await query<{id:number}>(
   'SELECT system_id AS id FROM eve_universe_systems WHERE lower(system_name)=$1 LIMIT 1',
   [queryText]);
 systemId=localSystem.rows[0]?.id??null;
 // Before the first static-map import we still support exact system lookup.
 if(!systemId){
   const ready=await query<{exists:boolean}>('SELECT EXISTS(SELECT 1 FROM eve_universe_graph_status WHERE id=1) AS "exists"');
   if(!ready.rows[0]?.exists){
     try{
       const response=await fetch(`${process.env.ESI_BASE_URL??'https://esi.evetech.net/latest'}/universe/ids/`,{
         method:'POST',signal:AbortSignal.timeout(6000),
         headers:{'Content-Type':'application/json','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE??'2025-12-16',
           'User-Agent':process.env.ESI_USER_AGENT??'EVE-Market-Intelligence/1.0'},
         body:JSON.stringify([q])
       });
       if(response.ok){
         const data=await response.json() as {systems?:Array<{id:number;name:string}>};
         systemId=data.systems?.find(v=>v.name.toLowerCase()===queryText)?.id??null;
       }
     }catch(e){app.log.warn({err:e},'Fallback system lookup failed')}
   }
 }
 const found=await query<{stationId:string;systemId:number;regionId:number;regionName:string;ordersCount:number;name:string|null}>(`
 SELECT s.location_id::text AS "stationId",MAX(s.system_id)::int AS "systemId",
   s.region_id AS "regionId",MAX(r.name) AS "regionName",
   count(*)::int AS "ordersCount",MAX(n.name) AS name
 FROM market_order_summary s
 JOIN market_regions r ON r.region_id=s.region_id
 JOIN market_region_sync st ON st.region_id=s.region_id AND st.last_success_at IS NOT NULL
 LEFT JOIN market_location_names n ON n.location_id=s.location_id
 WHERE s.best_ask IS NOT NULL AND s.location_id<1000000000
   AND (($2::int IS NOT NULL AND s.system_id=$2)
     OR n.name ILIKE '%'||$1||'%')
 GROUP BY s.location_id,s.region_id
 ORDER BY CASE WHEN MAX(n.name) ILIKE $1||'%' THEN 0 ELSE 1 END,
   count(*) DESC LIMIT 35`,[q,systemId]);
 const named=await Promise.all(found.rows.map(async row=>{
   const name=row.name??await publicStationName(Number(row.stationId));
   return {...row,stationId:Number(row.stationId),name:name??`Station ${row.stationId}`};
 }));
 return {stations:named,systemMatched:systemId!==null,synchronizedOnly:true};
});
app.get('/api/market/categories',async(req)=>{
 const {parentId}=z.object({parentId:z.coerce.number().int().optional()}).parse(req.query);
 const result=await query<any>(`SELECT g.group_id AS "groupId",g.name,g.parent_group_id AS "parentGroupId",
   (SELECT count(*)::integer FROM item_types t WHERE t.market_group_id=g.group_id) AS "directItems"
   FROM market_groups g WHERE ($1::integer IS NULL AND g.parent_group_id IS NULL)
   OR (g.parent_group_id=$1::integer)
   ORDER BY g.name`,[parentId??null]);
 return {categories:result.rows};
});
// Market-group navigation for the trade guide, resolved from the synchronized SDE catalog.
app.get('/api/market/item-category/:typeId',async(req)=>{
 const typeId=z.coerce.number().int().positive().parse((req.params as {typeId:string}).typeId);
 const type=await query<{name:string;marketGroupId:number|null}>(`
   SELECT name,market_group_id AS "marketGroupId" FROM item_types WHERE type_id=$1`,[typeId]);
 const groupId=type.rows[0]?.marketGroupId;
 if(!groupId)return {typeId,name:type.rows[0]?.name??null,breadcrumb:[]};
 const found=await query<{groupId:number;name:string;parentGroupId:number|null;depth:number}>(`
   WITH RECURSIVE trail AS (
     SELECT group_id,name,parent_group_id,0 AS depth FROM market_groups WHERE group_id=$1
     UNION ALL
     SELECT g.group_id,g.name,g.parent_group_id,t.depth+1 FROM market_groups g
     JOIN trail t ON g.group_id=t.parent_group_id WHERE t.depth<15
   ) SELECT group_id AS "groupId",name,parent_group_id AS "parentGroupId",depth
     FROM trail ORDER BY depth DESC`,[groupId]);
 return {typeId,name:type.rows[0]?.name??null,breadcrumb:found.rows};
});
app.get('/api/market/catalog',async(req)=>{
 const p=z.object({groupId:z.coerce.number().int().optional(),q:z.string().trim().max(100).optional(),
   limit:z.coerce.number().int().min(1).max(100).default(40),offset:z.coerce.number().int().min(0).default(0)}).parse(req.query);
 const result=await query<any>(`SELECT type_id AS "typeId",name,market_group_id AS "marketGroupId",volume_m3 AS "volumeM3"
   FROM item_types WHERE ($1::integer IS NULL OR market_group_id=$1)
   AND ($2::text IS NULL OR name ILIKE '%'||$2||'%')
   ORDER BY name LIMIT $3 OFFSET $4`,[p.groupId??null,p.q??null,p.limit,p.offset]);
 return {items:result.rows,limit:p.limit,offset:p.offset};
});
app.get('/api/market/orders/local',async(req)=>{
 const p=z.object({typeId:z.coerce.number().int().positive(),regionId:z.coerce.number().int().min(0).default(0),
   regionIds:z.string().regex(/^\d+(,\d+)*$/).max(180).optional(),limit:z.coerce.number().int().min(1).max(500).default(200),originSystemId:z.coerce.number().int().positive().default(jitaSystemId),highSecOnly:z.coerce.boolean().default(false)}).parse(req.query);
 const chosenRegions=p.regionIds?p.regionIds.split(',').map(Number):p.regionId>0?[p.regionId]:null;
 if(chosenRegions&&chosenRegions.some(id=>!Number.isSafeInteger(id)||id<=0))throw app.httpErrors.badRequest('Invalid region IDs');
 const [buys,sells,sync]=await Promise.all([
  query<any>(`SELECT o.order_id AS "orderId",o.location_id AS "locationId",o.system_id AS "systemId",o.region_id AS "regionId",r.name AS "regionName",
    o.is_buy_order AS "isBuyOrder",o.price::float8 AS price,o.volume_remain::float8 AS "volumeRemain",o.issued,o.duration,o.order_range AS range
    FROM market_orders o JOIN market_regions r ON r.region_id=o.region_id JOIN market_region_sync st ON st.region_id=o.region_id AND st.last_success_at IS NOT NULL WHERE ($1::integer[] IS NULL OR o.region_id=ANY($1::integer[])) AND o.type_id=$2 AND o.is_buy_order=true
    ORDER BY o.price DESC LIMIT $3`,[chosenRegions,p.typeId,p.limit]),
  query<any>(`SELECT o.order_id AS "orderId",o.location_id AS "locationId",o.system_id AS "systemId",o.region_id AS "regionId",r.name AS "regionName",
    o.is_buy_order AS "isBuyOrder",o.price::float8 AS price,o.volume_remain::float8 AS "volumeRemain",o.issued,o.duration,o.order_range AS range
    FROM market_orders o JOIN market_regions r ON r.region_id=o.region_id JOIN market_region_sync st ON st.region_id=o.region_id AND st.last_success_at IS NOT NULL WHERE ($1::integer[] IS NULL OR o.region_id=ANY($1::integer[])) AND o.type_id=$2 AND o.is_buy_order=false
    ORDER BY o.price ASC LIMIT $3`,[chosenRegions,p.typeId,p.limit]),
  query<any>('SELECT status,last_success_at AS "lastSuccessAt",orders_count AS "ordersCount" FROM market_region_sync WHERE region_id=$1',[p.regionId])
 ]);
 const ids=[...new Set([...buys.rows,...sells.rows].map(o=>Number(o.locationId)).filter(id=>id>0&&id<1_000_000_000))];
 const names=await query<{locationId:number;name:string}>('SELECT location_id AS "locationId",name FROM market_location_names WHERE location_id=ANY($1::bigint[])',[ids]);
 const namesMap=new Map(names.rows.map(n=>[Number(n.locationId),n.name]));
 const missing=ids.filter(id=>!namesMap.has(id));
 if(missing.length){
   try{
     const response=await fetch(`${process.env.ESI_BASE_URL??'https://esi.evetech.net/latest'}/universe/names/`,{
       method:'POST',headers:{'Content-Type':'application/json','User-Agent':process.env.ESI_USER_AGENT??'EVE-Market-Intelligence/1.0','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE??'2025-12-16'},
       body:JSON.stringify(missing)
     });
     if(response.ok){
       const resolved=await response.json() as Array<{id:number;name:string}>;
       for(const v of resolved){
         namesMap.set(v.id,v.name);
         await query('INSERT INTO market_location_names(location_id,name) VALUES($1,$2) ON CONFLICT(location_id) DO UPDATE SET name=excluded.name,updated_at=now()',[v.id,v.name]);
       }
     }
   }catch(e){app.log.warn({err:e},'Station name resolution failed')}
 }
 const allRows=[...buys.rows,...sells.rows];const systemIds=[...new Set(allRows.map(o=>Number(o.systemId)).filter(Boolean))];const systems=new Map<number,any>();await Promise.all(systemIds.map(async id=>{try{systems.set(id,await cached(`system:${id}`,()=>staticSystem(id),86_400_000))}catch{}}));
 
 const annotate=async(rows:any[])=>Promise.all(rows.map(async o=>{const system=systems.get(Number(o.systemId));const security=Number(system?.security_status??0);const route=p.regionId!==0&&system?await secureRouteBetween(p.originSystemId,Number(o.systemId)):null;const locationId=Number(o.locationId);const issued=new Date(o.issued);const expires=o.duration?new Date(issued.getTime()+Number(o.duration)*86_400_000).toISOString():null;return {...o,locationName:namesMap.get(locationId)??(locationId>=1_000_000_000?`Player structure ${locationId}`:`Location ${locationId}`),systemName:system?.name??`System ${o.systemId}`,regionName:o.regionName,security,securityClass:security>=.5?'high-sec':security>0?'low-sec':'null-sec',range:o.range??null,expiresAt:expires,jumps:route?.jumps??null,routeHighSec:route?.highSec??false}}));
 const [annotatedBuys,annotatedSells]=await Promise.all([annotate(buys.rows),annotate(sells.rows)]);return {buys:p.highSecOnly?annotatedBuys.filter(o=>o.security>=.5):annotatedBuys,sells:p.highSecOnly?annotatedSells.filter(o=>o.security>=.5):annotatedSells,sync:sync.rows[0]??null,generatedAt:new Date().toISOString(),scope:chosenRegions===null?'all-synced-regions':chosenRegions.length===1?'one-region':'selected-regions',selectedRegionIds:chosenRegions,limitPerSide:p.limit};
});

app.get('/api/catalog/status',async()=>{const counts=await query<{count:string}>('SELECT COUNT(*)::text AS count FROM item_types WHERE market_group_id IS NOT NULL');return {...catalogStatus(),catalogSize:Number(counts.rows[0]?.count??0)};});
app.post('/api/catalog/sync',async()=>startCatalogSync());
app.get('/api/regions', async () => regions);
app.get('/api/items/search', async (req) => {
  const q = z.object({ q: z.string().trim().min(2).max(80) }).parse(req.query).q;
  const local = await query<SearchResult>('SELECT type_id as "typeId", name, group_id as "groupId", market_group_id as "marketGroupId" FROM item_types WHERE name ILIKE $1 ORDER BY name LIMIT 20', [`%${q}%`]);
  if(local.rowCount)return local.rows;
  if(catalogStatus().state==='idle')startCatalogSync();
  return (await ensureCommonTypes()).filter((t: any) => t.name.toLowerCase().includes(q.toLowerCase())).slice(0, 20);
});
app.get('/api/items/:typeId', async (req) => {
  const typeId=z.coerce.number().int().positive().parse((req.params as any).typeId);
  const type=(await cached(`type:${typeId}`,()=>esi<any>(`/universe/types/${typeId}/`),86_400_000)).data;
  let marketGroup:any=null;const chain:any[]=[];let groupId=type.market_group_id;
  while(groupId){try{marketGroup=(await cached(`market-group:${groupId}`,()=>esi<any>(`/markets/groups/${groupId}/`),86_400_000)).data;chain.unshift({id:groupId,name:marketGroup.name});groupId=marketGroup.parent_group_id}catch{break}}
  return {typeId:type.type_id,name:type.name,description:type.description,volumeM3:Number(type.volume??0),groupId:type.group_id,marketGroupId:type.market_group_id,marketGroup:marketGroup?.name??null,breadcrumb:chain,iconUrl:`https://images.evetech.net/types/${type.type_id}/icon?size=64`};
});
app.get('/api/market/book', async (req) => {
  const params=z.object({typeId:z.coerce.number().int().positive(),regionId:z.coerce.number().int().positive().default(10000002),originSystemId:z.coerce.number().int().positive().default(jitaSystemId),highSecOnly:z.coerce.boolean().default(false)}).parse(req.query);
  const raw=await cached(`orders:${params.regionId}:${params.typeId}`,async()=>(await fetchOrders(params.regionId,params.typeId)).data);const systemIds=[...new Set(raw.map((o:any)=>Number(o.system_id)).filter(Boolean))];const systemMap=new Map<number,any>();await Promise.all(systemIds.map(async id=>{try{const s=(await cached(`system:${id}`,()=>esi<any>(`/universe/systems/${id}/`),86_400_000)).data;systemMap.set(id,s)}catch{}}));
  const regionName=(await cached(`region:${params.regionId}`,()=>esi<any>(`/universe/regions/${params.regionId}/`),86_400_000).catch(()=>({data:{name:destinationConfig.find(d=>d.regionId===params.regionId)?.name??`Region ${params.regionId}`}}))).data.name;
  const rows=await Promise.all(raw.map(async(o:any)=>{const system=systemMap.get(Number(o.system_id));const security=Number(system?.security_status??0);const route=system?await secureRouteBetween(params.originSystemId,Number(o.system_id)):null;const locationId=Number(o.location_id);const station=await publicStationName(locationId);const issued=new Date(o.issued);const expires=new Date(issued.getTime()+Number(o.duration??0)*86_400_000);return {orderId:o.order_id,typeId:params.typeId,isBuyOrder:Boolean(o.is_buy_order),price:Number(o.price),quantity:Number(o.volume_remain),locationId,locationName:station??`Player structure ${locationId}`,systemId:Number(o.system_id),systemName:system?.name??`System ${o.system_id}`,regionId:params.regionId,regionName,security,securityClass:security>=.5?'high-sec':security>0?'low-sec':'null-sec',range:o.range??null,issued:o.issued,expiresAt:expires.toISOString(),jumps:route?.jumps??null,routeHighSec:route?.highSec??false}}));return {typeId:params.typeId,regionId:params.regionId,fetchedAt:new Date().toISOString(),orders:params.highSecOnly?rows.filter(r=>r.security>=.5):rows};
});
app.get('/api/market', async (req) => {
  const { typeId, regionId } = z.object({ typeId: z.coerce.number().int().positive(), regionId: z.coerce.number().int().positive() }).parse(req.query);
  const item = await query<any>('SELECT name FROM item_types WHERE type_id=$1', [typeId]);
  if (!item.rowCount) { try { const t = await staticType(typeId); await query('INSERT INTO item_types(type_id,name,group_id,market_group_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[typeId,t.name,t.group_id ?? null,t.market_group_id ?? null]); } catch {} }
  const orders = await cached(`orders:${regionId}:${typeId}`, async () => { const r = await fetchOrders(regionId,typeId); return r.data; });
  await query('DELETE FROM market_orders WHERE type_id=$1 AND region_id=$2',[typeId,regionId]);
  for (const o of orders) await query('INSERT INTO market_orders(order_id,type_id,region_id,system_id,location_id,is_buy_order,price,volume_remain,issued) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(order_id) DO UPDATE SET price=excluded.price,volume_remain=excluded.volume_remain,fetched_at=now()', [o.order_id,typeId,regionId,o.system_id,o.location_id,o.is_buy_order,o.price,o.volume_remain,o.issued]);
  const summary = await query<any>(`SELECT COALESCE(MAX(price) FILTER(WHERE is_buy_order),0)::float AS buy, COALESCE(MIN(price) FILTER(WHERE NOT is_buy_order),0)::float AS sell, COALESCE(SUM(volume_remain) FILTER(WHERE is_buy_order),0)::bigint AS "buyVolume", COALESCE(SUM(volume_remain) FILTER(WHERE NOT is_buy_order),0)::bigint AS "sellVolume", MAX(issued) FILTER(WHERE is_buy_order) AS "buyIssued", MIN(issued) FILTER(WHERE NOT is_buy_order) AS "sellIssued" FROM market_orders WHERE type_id=$1 AND region_id=$2`,[typeId,regionId]);
  const bestBuy = await query<any>('SELECT location_id FROM market_orders WHERE type_id=$1 AND region_id=$2 AND is_buy_order=true ORDER BY price DESC LIMIT 1',[typeId,regionId]);
  const bestSell = await query<any>('SELECT location_id FROM market_orders WHERE type_id=$1 AND region_id=$2 AND is_buy_order=false ORDER BY price ASC LIMIT 1',[typeId,regionId]);
  return { typeId, name: item.rows[0]?.name ?? 'Unknown type', regionId, regionName: regions.find(r=>r.id===regionId)?.name ?? 'Unknown', ...summary.rows[0], stationNames:{ buy:await publicStationName(bestBuy.rows[0]?.location_id ?? null),sell:await publicStationName(bestSell.rows[0]?.location_id ?? null) }, updatedAt:new Date().toISOString(), stale:false, orderCount:orders.length };
});
app.get('/api/opportunities', async (req) => {
  const params = z.object({
    capital: z.coerce.number().positive().default(1_000_000_000),
    minProfit: z.coerce.number().default(0), minMargin: z.coerce.number().default(0),
    maxJumps: z.coerce.number().int().nonnegative().default(30), maxVolume: z.coerce.number().positive().default(1000),
    units: z.coerce.number().int().positive().default(1_000_000), strategy: z.enum(['immediate','order']).default('immediate'),
    security: z.enum(['all','high-sec','low-sec','null-sec']).default('all'),
    destinations: z.string().default('amarr,dodixie,rens,hek'),
    salesTax: z.coerce.number().min(0).max(.5).default(.036), brokerFee: z.coerce.number().min(0).max(.5).default(.03), transportPerM3: z.coerce.number().min(0).default(.1),
  }).parse(req.query);
  const destinationNames = new Set(params.destinations.split(',').map(s=>s.trim().toLowerCase()));
  const destinations = destinationConfig.filter(d => d.name !== 'Jita' && destinationNames.has(d.name.toLowerCase()) && (params.security === 'all' || params.security === d.security));
  const types = await ensureCommonTypes();
  const opportunities = (await Promise.all(types.slice(0, 19).flatMap(t => destinations.map(d => buildOpportunity(Number(t.typeId), d, params))))).filter(Boolean) as any[];
  return { generatedAt:new Date().toISOString(), source:{ regionId:10000002, systemId:jitaSystemId, stationId:jitaStationId, station:'Jita IV - Moon 4 - Caldari Navy Assembly Plant' }, filters:params, opportunities:opportunities.filter(o=>o.netProfit>=params.minProfit&&o.margin>=params.minMargin&&o.jumps<=params.maxJumps&&o.volumeM3<=params.maxVolume).sort((a,b)=>b.netProfit-a.netProfit), warnings:['Los precios son datos públicos de ESI y pueden cambiar antes de ejecutar una operación.','El transporte es una estimación editable; no se garantiza el tiempo de venta de órdenes creadas.'] };
});
app.get('/api/explorer', async (req) => {
  const params=z.object({mode:z.enum(['jita','global','hub','station']).default('hub'),originStationId:z.coerce.number().int().positive().optional(),origin:z.enum(['jita','amarr','dodixie','rens','hek']).default('jita'),capital:z.coerce.number().positive().default(1_000_000),capacity:z.coerce.number().positive().default(5000),minProfit:z.coerce.number().default(0),minMargin:z.coerce.number().default(0),strategy:z.enum(['immediate','order']).default('immediate'),includeLosses:z.coerce.boolean().default(true),destinations:z.string().default('amarr,dodixie,rens,hek'),salesTax:z.coerce.number().min(0).max(.5).default(.075),brokerFee:z.coerce.number().min(0).max(.5).default(.03),transportPerJump:z.coerce.number().min(0).default(0),security:z.enum(['high-sec','all']).default('high-sec'),itemId:z.coerce.number().int().positive().optional(),ranking:z.enum(['profit','margin','jumps','investment','roi']).default('profit'),scanId:z.string().max(64).regex(/^[a-zA-Z0-9_-]+$/).optional()}).parse(req.query);
  const scanId=params.scanId??'local';
  // Use a bounded cache for local status polling, without retaining stale scan records indefinitely.
  if(explorerScans.size>50){for(const [id,v] of explorerScans){if(Date.now()-Date.parse(v.updatedAt)>3_600_000)explorerScans.delete(id)}}
  explorerScans.set(scanId,{state:'running',stage:'Preparando catálogo de EVE',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),fetchedBooks:0,analyzedPairs:0,found:0,itemsPlanned:0});
  try{
  const requested=new Set(params.destinations.split(',').map(x=>x.trim().toLowerCase()));
  let originHub: {stationId:number;regionId:number;systemId:number;name:string}=tradeHubs[params.mode==='jita'?'jita':params.origin];
  if(params.mode==='station'){
    if(!params.originStationId)throw app.httpErrors.badRequest('Selecciona una estación de origen');
    const stations=await query<{regionId:number;systemId:number}>(`
      SELECT s.region_id AS "regionId",MAX(s.system_id)::int AS "systemId"
      FROM market_order_summary s JOIN market_region_sync st USING(region_id)
      WHERE s.location_id=$1 AND s.best_ask IS NOT NULL AND st.last_success_at IS NOT NULL
      GROUP BY s.region_id ORDER BY COUNT(*) DESC LIMIT 1`,[params.originStationId]);
    const station=stations.rows[0];
    if(!station)throw app.httpErrors.badRequest('Esta estación no tiene órdenes de venta sincronizadas');
    originHub={stationId:params.originStationId,systemId:station.systemId,regionId:station.regionId,name:await publicStationName(params.originStationId)??`Station ${params.originStationId}`};
  }
  const regions=explorerDestinations.filter(d=>(requested.has('all')||requested.has(d.name.toLowerCase()))&&(params.mode==='station'||d.name.toLowerCase()!==originHub.name.toLowerCase()));
  const allRegions=params.mode==='global'?destinationConfig:destinationConfig.filter(d=>d.name==='Jita'||requested.has(d.name.toLowerCase()));const types=params.mode==='station'?[]:params.itemId?[await (async()=>{const r=await query<SearchResult>('SELECT type_id AS "typeId",name FROM item_types WHERE type_id=$1',[params.itemId]);if(r.rows[0])return r.rows[0];const t=await staticType(params.itemId!);await query('INSERT INTO item_types(type_id,name,group_id,market_group_id) VALUES($1,$2,$3,$4) ON CONFLICT(type_id) DO NOTHING',[params.itemId,t.name,t.group_id,t.market_group_id]);return {typeId:params.itemId,name:t.name}})()]:await profitableTypesFromSnapshots(
    params.mode==='global'?destinationConfig.map(d=>d.regionId):[originHub.regionId],
    params.mode==='global'?Object.values(tradeHubs).map(h=>h.stationId):[originHub.stationId],
    (params.mode==='global'?destinationConfig:regions).map(d=>d.regionId),
    params.salesTax,params.capital,params.capacity,80
  );updateScan(scanId,{stage:'Consultando resúmenes de órdenes en PostgreSQL',itemsPlanned:types.length});const results:any[]=[];const diagnostics={itemsAnalyzed:types.length,pairsAnalyzed:0,positive:0,returned:0,excluded:{noSourceOrders:0,noTargetOrders:0,noDepth:0,negative:0,security:0,filters:0,other:0},notes:[] as string[]};
  if(params.mode==='station'){
    // The key includes the LAST COMPLETE market snapshots, not the scanId or timestamps
    // from in-progress downloads. A region publication automatically invalidates the key.
    const generations=await query<{regionId:number;updatedAt:string}>(`
      SELECT region_id AS "regionId",last_success_at::text AS "updatedAt" FROM market_region_sync
      WHERE last_success_at IS NOT NULL AND region_id=ANY($1::integer[])
      ORDER BY region_id`,[[originHub.regionId,...regions.map(r=>r.regionId)]]);
    const snapshotToken=createHash('sha256').update(JSON.stringify(generations.rows)).digest('hex').slice(0,20);
    const keyParams={station:originHub.stationId,capital:params.capital,capacity:params.capacity,
      tax:params.salesTax,ranking:params.ranking,minProfit:params.minProfit,minMargin:params.minMargin,
      security:params.security,transportPerJump:params.transportPerJump,
      regionIds:regions.map(r=>r.regionId).sort((a,b)=>a-b),
      candidates:process.env.MARKET_SCAN_CANDIDATES??'6000',
      perType:process.env.MARKET_TARGETS_PER_ITEM??'128',
      maxResults:process.env.MARKET_MAX_RESULTS??'750',
      maxAge:process.env.MARKET_MAX_SNAPSHOT_AGE_MINUTES??'180'};
    const cacheKey='evemi:scan:v3:'+snapshotToken+':'+
      createHash('sha256').update(JSON.stringify(keyParams)).digest('hex');
    const cacheHit=await readCache<any>(cacheKey);
    if(cacheHit){
      updateScan(scanId,{state:'complete',stage:'Resultado reutilizado de los últimos datos sincronizados',
        analyzedPairs:cacheHit.diagnostics?.pairsAnalyzed??0,found:cacheHit.opportunities?.length??0,
        itemsPlanned:cacheHit.coverage?.candidatePairs??0,finishedAt:new Date().toISOString()});
      return {...cacheHit,cache:{hit:true,snapshot:snapshotToken}};
    }
    const candidateLimit=Math.max(100,Math.min(20000,Number(process.env.MARKET_SCAN_CANDIDATES??6000)||6000));
    const regionIds=regions.map(r=>r.regionId);
    const maxSnapshotAgeMinutes=Math.max(30,Math.min(1440,Number(process.env.MARKET_MAX_SNAPSHOT_AGE_MINUTES??180)||180));
    const shortlisted=await stationTradeCandidates(originHub.regionId,originHub.stationId,regionIds,params.capital,params.capacity,params.salesTax,candidateLimit,maxSnapshotAgeMinutes,params.ranking);
    const candidates=shortlisted.candidates;
    diagnostics.itemsAnalyzed=new Set(candidates.map(c=>c.typeId)).size;
    updateScan(scanId,{stage:`Evaluando ${candidates.length} combinaciones de estaciones`,itemsPlanned:candidates.length});
    const sourceName=await query<{name:string}>('SELECT name FROM market_regions WHERE region_id=$1',[originHub.regionId]);
    const sourceRegionName=sourceName.rows[0]?.name??'Región de origen';
    const routePromises=new Map<number,ReturnType<typeof secureRouteBetween>>();
    const resolveRoute=(systemId:number)=>{if(!routePromises.has(systemId))routePromises.set(systemId,secureRouteBetween(originHub.systemId,systemId,params.security==='all'));return routePromises.get(systemId)!};
    const batchSize=90;
    const sqlColumns=`o.order_id,o.type_id,o.region_id,o.system_id,o.location_id,o.is_buy_order,
      o.price::float8 AS price,o.volume_remain::float8 AS volume_remain,
      o.min_volume,o.issued`;
    for(let start=0;start<candidates.length;start+=batchSize){
      const batch=candidates.slice(start,start+batchSize);
      const ids=[...new Set(batch.map(c=>c.typeId))];
      const wanted=batch.map(c=>({type_id:c.typeId,region_id:c.targetRegionId,location_id:c.targetLocationId}));
      const [sourceRows,targetRows]=await Promise.all([
        query<any>(`SELECT ${sqlColumns} FROM market_orders o
          WHERE o.region_id=$1 AND o.location_id=$2 AND o.is_buy_order=false
          AND o.type_id=ANY($3::integer[])
          AND (o.duration IS NULL OR o.issued + o.duration * interval '1 day'>now())`,[originHub.regionId,originHub.stationId,ids]),
        query<any>(`SELECT ${sqlColumns} FROM
          jsonb_to_recordset($1::jsonb) AS w(type_id integer,region_id integer,location_id bigint)
          JOIN market_orders o ON o.type_id=w.type_id AND o.region_id=w.region_id
          AND o.location_id=w.location_id WHERE o.is_buy_order=true
          AND (o.duration IS NULL OR o.issued + o.duration * interval '1 day'>now())`,
          [JSON.stringify(wanted)])
      ]);
      const asks=new Map<number,any[]>();
      for(const order of sourceRows.rows){const id=Number(order.type_id);if(!asks.has(id))asks.set(id,[]);asks.get(id)!.push(order)}
      const bids=new Map<string,any[]>();
      for(const order of targetRows.rows){const key=`${order.type_id}:${order.region_id}:${order.location_id}`;if(!bids.has(key))bids.set(key,[]);bids.get(key)!.push(order)}
      const evaluate=async(c:StationTradeCandidate)=>{
        const destId=Number(c.targetLocationId);
        diagnostics.pairsAnalyzed++;
        const sourceOrders=asks.get(c.typeId)??[];
        const targetOrders=bids.get(`${c.typeId}:${c.targetRegionId}:${c.targetLocationId}`)??[];
        if(!sourceOrders.length||!targetOrders.length){diagnostics.excluded.noDepth++;return}
        // Check actual price levels and buyer minimum quantities before external route lookups.
        const trade=tradeDepth(c.typeId,c.name,sourceOrders,targetOrders,originHub.stationId,destId,{
          capital:params.capital,units:1_000_000_000,strategy:'immediate',tax:params.salesTax,
          broker:0,transportPerJump:0,jumps:0,volume:Number(c.volume),capacity:params.capacity
        });
        if(!trade){diagnostics.excluded.noDepth++;return}
        if(trade.netProfit<=0||trade.netProfit<params.minProfit||trade.margin<params.minMargin){diagnostics.excluded.filters++;return}
        const route=await resolveRoute(c.targetSystemId);
        if(params.security==='high-sec'&&!route.highSec){diagnostics.excluded.security++;return}
        const transportCost=route.jumps*params.transportPerJump;
        const netProfit=trade.netProfit-transportCost;
        const margin=trade.investment?netProfit/trade.investment*100:0;
        if(netProfit<=0||netProfit<params.minProfit||margin<params.minMargin){diagnostics.excluded.filters++;return}
        diagnostics.positive++;
        results.push({...trade,jumps:route.jumps,transportCost,netProfit,margin,route,
          sourceRegion:sourceRegionName,targetRegion:c.targetRegion,
          sourceStation:originHub.name,sourceSystem:`System ${originHub.systemId}`,
          targetStation:`Location ${destId}`,targetSystem:`System ${c.targetSystemId}`,
          targetSystemId:c.targetSystemId,
          routeUpdatedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
          strategy:'immediate',realizable:true,
          note:'Oferta de venta de la estación de origen y órdenes de compra de la estación de destino; verifica disponibilidad y volumen mínimo antes de viajar.'});
      };
      // Limit simultaneous route requests to avoid overwhelming ESI.
      for(let i=0;i<batch.length;i+=6)await Promise.all(batch.slice(i,i+6).map(evaluate));
      updateScan(scanId,{stage:`Comparadas ${Math.min(start+batchSize,candidates.length)} de ${candidates.length} combinaciones`,
        analyzedPairs:diagnostics.pairsAnalyzed,found:results.length,fetchedBooks:(Math.floor(start/batchSize)+1)*2});
    }
    diagnostics.returned=results.length;
    // Evaluate all candidates, but only transmit the best results to the browser.
    const maxResults=Math.max(100,Math.min(2000,Number(process.env.MARKET_MAX_RESULTS??750)||750));
    // Ranking is applied on all verified routes, before the result cap.
    const ranked=results.sort((a,b)=>
      params.ranking==='investment'?a.investment-b.investment||b.netProfit-a.netProfit:
      params.ranking==='roi'||params.ranking==='margin'?b.margin-a.margin||b.netProfit-a.netProfit:
      params.ranking==='jumps'?a.jumps-b.jumps||b.netProfit-a.netProfit:
      b.netProfit-a.netProfit).slice(0,maxResults);
    const names=await marketNames(ranked.map(v=>Number(v.targetLocation)),[
      originHub.systemId,...ranked.map(v=>Number(v.targetSystemId))
    ]);
    for(const trade of ranked){
      trade.sourceSystem=names.get(originHub.systemId)??trade.sourceSystem;
      trade.targetStation=names.get(Number(trade.targetLocation))??trade.targetStation;
      trade.targetSystem=names.get(Number(trade.targetSystemId))??trade.targetSystem;
      delete trade.targetSystemId;
    }
    diagnostics.notes.push(`Se muestran ${ranked.length} operaciones ordenadas por ${params.ranking} de ${results.length} detectadas.`);
    diagnostics.notes.push(`Preselección SQL: ${candidates.length} pares de órdenes de estaciones, ${diagnostics.itemsAnalyzed} artículos distintos.`);
    diagnostics.notes.push(`Se analizaron hasta ${shortlisted.perType} estaciones compradoras por producto; pueden existir más.`);
    if(shortlisted.truncated)diagnostics.notes.push(`El análisis alcanzó el límite configurable de ${candidateLimit} combinaciones; pueden existir más.`);
    diagnostics.notes.push('Los mercados con más de '+maxSnapshotAgeMinutes+' minutos sin una sincronización completa quedan excluidos para evitar oportunidades obsoletas.');
    diagnostics.notes.push('Las órdenes se extraen de la última sincronización completa de cada región, sin actualizar ESI al pulsar Buscar.');
    updateScan(scanId,{state:'complete',stage:'Análisis amplio completado',analyzedPairs:diagnostics.pairsAnalyzed,found:results.length,finishedAt:new Date().toISOString()});
    const response={generatedAt:new Date().toISOString(),
      source:{stationId:originHub.stationId,station:originHub.name},filters:params,
      opportunities:ranked,diagnostics,
      coverage:{candidatePairs:candidates.length,uniqueItems:diagnostics.itemsAnalyzed,truncated:shortlisted.truncated,limit:candidateLimit,found:results.length,returned:ranked.length,maxResults,snapshotChanged:false},
      warnings:['Los datos provienen del último lote regional sincronizado; consulta las órdenes en el juego antes de operar.',
        'No incluye el transporte si el coste por salto está configurado en cero.']};
    const endGenerations=await query<{regionId:number;updatedAt:string}>(`
      SELECT region_id AS "regionId",last_success_at::text AS "updatedAt" FROM market_region_sync
      WHERE last_success_at IS NOT NULL AND region_id=ANY($1::integer[])
      ORDER BY region_id`,[[originHub.regionId,...regions.map(r=>r.regionId)]]);
    response.coverage.snapshotChanged=JSON.stringify(endGenerations.rows)!==JSON.stringify(generations.rows);
    if(response.coverage.snapshotChanged){
      response.warnings.unshift('Una o más regiones se actualizaron durante el análisis. Los precios pueden mezclar dos instantáneas; vuelve a buscar antes de operar.');
    }else{
      await writeCache(cacheKey,response,120);
    }
    return {...response,cache:{hit:false,snapshot:snapshotToken}};
  }
  const orderCache=new Map<string,any[]>();const getOrders=async(regionId:number,typeId:number)=>{
    const key=`${regionId}:${typeId}`;
    if(!orderCache.has(key)){
      const result=await query<any>(`SELECT order_id,type_id,system_id,location_id,is_buy_order,
        price::float8 AS price,volume_remain::float8 AS volume_remain,min_volume,issued
        FROM market_orders WHERE region_id=$1 AND type_id=$2`,[regionId,typeId]);
      orderCache.set(key,result.rows);
      updateScan(scanId,{fetchedBooks:orderCache.size,stage:`Consultados ${orderCache.size} libros de órdenes en PostgreSQL`});
    }
    return orderCache.get(key)!;
  };
  const locations=(orders:any[],buy:boolean)=>{const grouped=new Map<number,any[]>();for(const o of orders.filter(x=>Boolean(x.is_buy_order)===buy)){const id=Number(o.location_id);if(!grouped.has(id))grouped.set(id,[]);grouped.get(id)!.push(o)}return [...grouped.entries()]};
  const addCandidate=async(type:any,sourceRegion:any,targetRegion:any,sourceOrders:any[],targetOrders:any,sourceLocation:number,targetLocation:number,sourceSystem:number,targetSystem:number)=>{
    if(sourceLocation===targetLocation)return;
    diagnostics.pairsAnalyzed++;
    if(params.strategy==='immediate'){
      const minAsk=Math.min(...sourceOrders.filter((o:any)=>!o.is_buy_order&&Number(o.location_id)===sourceLocation).map((o:any)=>Number(o.price)));
      const maxBid=Math.max(...targetOrders.filter((o:any)=>o.is_buy_order&&Number(o.location_id)===targetLocation).map((o:any)=>Number(o.price)));
      if(!Number.isFinite(minAsk)||!Number.isFinite(maxBid)||maxBid*(1-params.salesTax)<=minAsk){diagnostics.excluded.filters++;return;}
    }
    if(diagnostics.pairsAnalyzed%4===0)updateScan(scanId,{analyzedPairs:diagnostics.pairsAnalyzed,found:results.length,stage:'Evaluando precios y seguridad de rutas'});const route=await secureRouteBetween(sourceSystem,targetSystem,params.security==='all');if(params.security==='high-sec'&&!route.highSec){diagnostics.excluded.security++;return}const trade=tradeDepth(Number(type.typeId),type.name,sourceOrders,targetOrders,sourceLocation,targetLocation,{capital:params.capital,units:1_000_000_000,strategy:params.strategy,tax:params.salesTax,broker:params.brokerFee,transportPerJump:params.transportPerJump,jumps:route.jumps,volume:await typeVolume(Number(type.typeId)),capacity:params.capacity});if(!trade){diagnostics.excluded.noDepth++;return}if(trade.netProfit>0)diagnostics.positive++;else diagnostics.excluded.negative++;if(!params.includeLosses&&(trade.netProfit<=0||trade.netProfit<params.minProfit||trade.margin<params.minMargin)) {diagnostics.excluded.filters++;return}const sourceStation=await publicStationName(sourceLocation);const targetStation=await publicStationName(targetLocation);const sourceSystemName=await publicSystemName(sourceSystem);const targetSystemName=await publicSystemName(targetSystem);results.push({...trade,sourceRegion:sourceRegion.name,targetRegion:targetRegion.name,sourceStation:sourceStation??`Location ${sourceLocation}`,sourceSystem:sourceSystemName??`System ${sourceSystem}`,targetStation:targetStation??`Location ${targetLocation}`,targetSystem:targetSystemName??`System ${targetSystem}`,route,updatedAt:new Date().toISOString(),strategy:params.strategy,realizable:params.strategy==='immediate',note:params.strategy==='immediate'?'Venta contra órdenes de compra actuales y ubicación exacta.':'Beneficio potencial: requiere publicar una orden y encontrar comprador.'});
  };
  if(params.mode!=='global'){
    const source={regionId:originHub.regionId,name:originHub.name,systemId:originHub.systemId};for(const type of types){const sourceOrders=await getOrders(source.regionId,Number(type.typeId));const sourceAsks=sourceOrders.filter(o=>!o.is_buy_order&&Number(o.location_id)===originHub.stationId);if(!sourceAsks.length){diagnostics.excluded.noSourceOrders++;continue}for(const target of regions){if(target.name===source.name)continue;const targetOrders=await getOrders(target.regionId,Number(type.typeId));const targetGroups=locations(targetOrders,params.strategy==='immediate');if(!targetGroups.length){diagnostics.excluded.noTargetOrders++;continue}targetGroups.sort((a,b)=>{const av=Math.max(...a[1].map(o=>Number(o.price))),bv=Math.max(...b[1].map(o=>Number(o.price)));return params.strategy==='immediate'?bv-av:av-bv});for(const [location,orders] of targetGroups.slice(0,8)){if(location===originHub.stationId)continue;const targetSystem=Number(orders[0].system_id??target.systemId);await addCandidate(type,source,target,sourceOrders,targetOrders,originHub.stationId,location,originHub.systemId,targetSystem)}}}
  } else {
    const allOrders=new Map<string,any[]>();for(const region of allRegions)for(const type of types)allOrders.set(`${region.regionId}:${type.typeId}`,await getOrders(region.regionId,Number(type.typeId)));
    for(const type of types)for(const source of allRegions)for(const target of allRegions){if(source.regionId===target.regionId)continue;const sourceOrders=allOrders.get(`${source.regionId}:${type.typeId}`)??[];const targetOrders=allOrders.get(`${target.regionId}:${type.typeId}`)??[];const sourceGroups=locations(sourceOrders,false),targetGroups=locations(targetOrders,params.strategy==='immediate');if(!sourceGroups.length){diagnostics.excluded.noSourceOrders++;continue}if(!targetGroups.length){diagnostics.excluded.noTargetOrders++;continue}sourceGroups.sort((a,b)=>Math.min(...a[1].map(o=>Number(o.price)))-Math.min(...b[1].map(o=>Number(o.price))));targetGroups.sort((a,b)=>Math.max(...b[1].map(o=>Number(o.price)))-Math.max(...a[1].map(o=>Number(o.price))));for(const [sourceLocation,sourceAt] of sourceGroups.slice(0,5))for(const [targetLocation,targetAt] of targetGroups.slice(0,10)){await addCandidate(type,source,target,sourceOrders,targetOrders,sourceLocation,targetLocation,Number(sourceAt[0].system_id??source.systemId),Number(targetAt[0].system_id??target.systemId))}}
  }
  diagnostics.returned=results.length;diagnostics.notes.push(params.mode!=='global'?`Origen: ${originHub.name}. Solo se consideran órdenes de venta de esa estación, con destinos de las regiones seleccionadas.`:'Global parcial: comparación entre cinco regiones comerciales, no todo New Eden.');if(!results.length){if(!diagnostics.positive)diagnostics.notes.push('No se encontró una diferencia positiva después de impuestos, transporte y profundidad disponible.');if(diagnostics.excluded.security)diagnostics.notes.push(`${diagnostics.excluded.security} pares excluidos por seguridad de ruta.`);if(diagnostics.excluded.noDepth)diagnostics.notes.push(`${diagnostics.excluded.noDepth} pares sin profundidad suficiente para ejecutar la operación.`)}updateScan(scanId,{state:'complete',stage:'Análisis completado',analyzedPairs:diagnostics.pairsAnalyzed,found:results.length,finishedAt:new Date().toISOString()});return {generatedAt:new Date().toISOString(),source:params.mode==='global'?{scope:'five-regions',stationId:null,station:'Varias ubicaciones'}:{stationId:originHub.stationId,station:originHub.name},filters:params,opportunities:results.sort((a,b)=>b.netProfit-a.netProfit),diagnostics,warnings:['Datos reales de ESI; una orden puede cambiar antes de ejecutar la operación.','El transporte no está incluido cuando su coste por salto es 0; el usuario puede introducir su coste real.','Los sistemas y estaciones se resuelven desde endpoints públicos de ESI.']};
  }catch(e){const message=e instanceof Error?e.message:String(e);app.log.error({err:e,scanId},'Explorer market query failed');updateScan(scanId,{state:'error',stage:'Falló la consulta de mercado',error:message,finishedAt:new Date().toISOString()});throw e}
});
app.get('/api/load-planner', async (req) => {
  const params=z.object({capital:z.coerce.number().positive().default(100_000_000),capacity:z.coerce.number().positive().default(5000),minProfit:z.coerce.number().default(0),minMargin:z.coerce.number().default(0),security:z.enum(['high-sec','all']).default('high-sec'),destinations:z.string().default('amarr,dodixie,rens,hek'),salesTax:z.coerce.number().min(0).max(.5).default(.036),brokerFee:z.coerce.number().min(0).max(.5).default(.03),transportPerJump:z.coerce.number().min(0).default(100_000),strategy:z.enum(['immediate','order']).default('immediate')}).parse(req.query);
  if(params.strategy!=='immediate') return {generatedAt:new Date().toISOString(),plans:[],message:'El planificador v0.3 optimiza primero la venta inmediata contra órdenes de compra existentes. La modalidad de órdenes de venta permanece separada en Opportunities.'};
  const selectedNames=new Set(params.destinations.split(',').map(x=>x.trim().toLowerCase())); const destinations=destinationConfig.filter(d=>d.name!=='Jita'&&selectedNames.has(d.name.toLowerCase())); const types=await ensureCommonTypes(); const plans:any[]=[];
  for(const d of destinations){const route=await highSecRoute(d.systemId);if(params.security==='high-sec'&&!route.highSec){plans.push({destination:d.name,excluded:true,reason:'La ruta más corta contiene un sistema por debajo de 0.5 de seguridad.',route});continue}
    const ordersByLocation=new Map<number,any[]>();
    for(const t of types.slice(0,19)){const all=await cached(`orders:${d.regionId}:${Number(t.typeId)}`,async()=> (await fetchOrders(d.regionId,Number(t.typeId))).data);for(const o of all.filter((x:any)=>x.is_buy_order)){const loc=Number(o.location_id);if(!ordersByLocation.has(loc))ordersByLocation.set(loc,[]);ordersByLocation.get(loc)!.push({typeId:Number(t.typeId),name:t.name})}}
    let best:any=null;
    for(const location of ordersByLocation.keys()){
      const segments=(await Promise.all(types.slice(0,19).map(t=>plannerSegments(Number(t.typeId),d.regionId,location)))).flat(); const optimized=optimizeSegments(segments,params.capital,params.capacity); if(!optimized.chosen.length)continue;
      const station=await publicStationName(location);
      const investment=optimized.chosen.reduce((n,s)=>n+s.investment,0);
      const revenue=optimized.chosen.reduce((n,s)=>n+s.revenue,0);
      const gross=revenue-investment; const fees=revenue*params.salesTax; const transport=route.jumps*params.transportPerJump; const net=gross-fees-transport;
      const plan={destination:d.name,destinationStation:station??`Location ${location}`,destinationLocationId:location,excluded:false,route,investment,revenue,grossProfit:gross,fees,transportCost:transport,netProfit:net,roi:investment ? net/investment*100 : 0,volumeUsed:optimized.chosen.reduce((n,s)=>n+s.volume,0),capacityRemaining:optimized.remainingVolume,capitalRemaining:optimized.remainingCapital,jumps:route.jumps,security:d.security,dataFreshness:new Date().toISOString(),strategy:params.strategy,items:optimized.chosen.map(s=>({...s,netProfitBeforeFixedTransport:s.profit,margin:s.investment ? s.profit/s.investment*100 : 0,ordersUsed:{buy:s.buyOrders.map((o:any)=>({orderId:o.order_id,price:o.price,quantity:o.volume_remain,locationId:o.location_id})),sell:s.sellOrders.map((o:any)=>({orderId:o.order_id,price:o.price,quantity:o.volume_remain,locationId:o.location_id}))}})),algorithm:'Heurística de mochila entera por segmentos de órdenes, ordenada por beneficio combinado de capital y volumen; resultado aproximado.'};
      if(!best||plan.netProfit>best.netProfit)best=plan;
    }
    if(best&&best.netProfit>=params.minProfit&&best.roi>=params.minMargin)plans.push(best);else if(best)plans.push({...best,excluded:true,reason:'No supera los filtros de beneficio o margen.'});
  }
  const valid=plans.filter(p=>!p.excluded).sort((a,b)=>b.netProfit-a.netProfit); return {generatedAt:new Date().toISOString(),source:{regionId:10000002,systemId:jitaSystemId,stationId:jitaStationId,station:'Jita IV - Moon 4 - Caldari Navy Assembly Plant'},filters:params,plans, recommended:valid[0]??null, comparison:plans.map(p=>({destination:p.destination,netProfit:p.netProfit??0,excluded:!!p.excluded,reason:p.reason??null})),warnings:['Datos reales de ESI; precios y cantidades pueden cambiar antes de ejecutar la operación.','El transporte es un coste fijo estimado por viaje y no se reparte artificialmente por unidad.','El resultado es aproximado: el optimizador trabaja con segmentos de profundidad y un límite de 100 segmentos por tipo.']};
});
app.get('/api/history', async (req) => {
  const { typeId, regionId } = z.object({ typeId:z.coerce.number(), regionId:z.coerce.number() }).parse(req.query);
  try { const r = await esi<any[]>(`/markets/${regionId}/history/?type_id=${typeId}`); const points = r.data.slice(-90); for (const p of points) await query('INSERT INTO market_history(type_id,region_id,date,average,highest,lowest,volume,order_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(type_id,region_id,date) DO UPDATE SET average=excluded.average,highest=excluded.highest,lowest=excluded.lowest,volume=excluded.volume,order_count=excluded.order_count,fetched_at=now()', [typeId,regionId,p.date,p.average,p.highest,p.lowest,p.volume,p.order_count]); return points; } catch { const r=await query('SELECT date,average,highest,lowest,volume,order_count AS "orderCount" FROM market_history WHERE type_id=$1 AND region_id=$2 ORDER BY date DESC LIMIT 90',[typeId,regionId]); return r.rows.reverse(); }
});
app.get('/api/sync-status', async (req) => { const { typeId, regionId } = z.object({typeId:z.coerce.number(),regionId:z.coerce.number()}).parse(req.query); const r=await query('SELECT * FROM sync_status WHERE type_id=$1 AND region_id=$2',[typeId,regionId]); return r.rows; });

registerProductRoutes(app,{secureRouteBetween:(from,to)=>secureRouteBetween(from,to),marketNames});
registerMarketIntelligence(app,{secureRouteBetween:(from,to)=>secureRouteBetween(from,to),marketNames});
ensureSchema().then(() => app.listen({ port:Number(process.env.API_PORT ?? 3001), host:'0.0.0.0' })).catch(err=>{ app.log.error(err); process.exit(1); });
