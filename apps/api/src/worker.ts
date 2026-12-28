import { randomUUID } from 'node:crypto';
import { pool, query } from './db.js';
import { ensureSchema, MARKET_REGIONS } from './schema.js';
import { startCatalogSync } from './catalog.js';
import { refreshUniverseGraphIfDue } from './universe-import.js';

const BASE=process.env.ESI_BASE_URL??'https://esi.evetech.net/latest';
const COMPAT=process.env.ESI_COMPATIBILITY_DATE??'2025-12-16';
const USER_AGENT=process.env.ESI_USER_AGENT??'EVE-Market-Intelligence/1.0 (market sync)';
const SYNC_MS=Math.max(300_000,Number(process.env.MARKET_SYNC_INTERVAL_MS??'600000'));
const SECONDARY_MS=Math.max(SYNC_MS,Number(process.env.MARKET_SECONDARY_INTERVAL_MS??'1800000'));
const TIMEOUT_MS=30_000;
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
type EsiOrder={order_id:number;type_id:number;system_id:number;location_id:number;is_buy_order:boolean;price:number;volume_remain:number;issued:string;duration?:number;range?:string;min_volume?:number};
let stopping=false;

async function page(regionId:number,pageNumber:number):Promise<{orders:EsiOrder[];pages:number;retryAt?:number}>{
  const target=`${BASE}/markets/${regionId}/orders/?order_type=all&page=${pageNumber}`;
  for(let attempt=0;attempt<6&&!stopping;attempt++){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),TIMEOUT_MS);
    try {
      const response=await fetch(target,{headers:{'User-Agent':USER_AGENT,'X-Compatibility-Date':COMPAT},signal:controller.signal});
      const retry=Number(response.headers.get('retry-after')??0);
      const remaining=Number(response.headers.get('x-ratelimit-remaining')??response.headers.get('x-esi-error-limit-remain')??1000);
      if(response.status===420||response.status===429||response.status===502||response.status===503||response.status===504||response.status>=500){
        await pause(retry>0?Math.min(retry*1000,300_000):Math.min(2000*2**attempt,60_000));
        continue;
      }
      if(!response.ok)throw new Error(`ESI region ${regionId} page ${pageNumber}: HTTP ${response.status} ${(await response.text()).slice(0,200)}`);
      const orders=await response.json() as EsiOrder[];
      if(!Array.isArray(orders))throw new Error('ESI market response is not an array');
      if(remaining<20)await pause(8000);
      return {orders,pages:Math.max(1,Number(response.headers.get('x-pages')??1))};
    }catch(err){
      if(attempt>=5)throw err;
      await pause(Math.min(2000*2**attempt,60_000));
    }finally{clearTimeout(timer)}
  }
  throw new Error('Market request interrupted');
}

async function stage(runId:string,regionId:number,orders:EsiOrder[]){
  const valid=orders.filter(o=>Number.isSafeInteger(o.order_id)&&Number.isSafeInteger(o.type_id)&&Number.isSafeInteger(o.system_id)&&Number.isSafeInteger(o.location_id)&&Number(o.price)>0&&Number(o.volume_remain)>0&&Number.isFinite(Date.parse(o.issued)));
  for(let i=0;i<valid.length;i+=400){
    const batch=valid.slice(i,i+400).map(o=>({order_id:o.order_id,type_id:o.type_id,system_id:o.system_id,location_id:o.location_id,is_buy_order:o.is_buy_order,price:o.price,volume_remain:o.volume_remain,issued:o.issued,duration:o.duration??null,order_range:o.range??null,min_volume:Math.max(1,Number(o.min_volume??1))}));
    await query(`INSERT INTO market_order_stage(run_id,region_id,order_id,type_id,system_id,location_id,is_buy_order,price,volume_remain,issued,duration,order_range,min_volume)
      SELECT $1::uuid,$2::integer,t.order_id,t.type_id,t.system_id,t.location_id,t.is_buy_order,t.price,t.volume_remain,t.issued,t.duration,t.order_range,t.min_volume
      FROM jsonb_to_recordset($3::jsonb) AS t(order_id bigint,type_id integer,system_id integer,location_id bigint,is_buy_order boolean,price numeric,volume_remain bigint,issued timestamptz,duration integer,order_range text,min_volume integer)
      ON CONFLICT(run_id,order_id) DO UPDATE SET volume_remain=excluded.volume_remain,price=excluded.price`,[runId,regionId,JSON.stringify(batch)]);
  }
  return valid.length;
}

async function syncRegion(regionId:number,period:number){
  const runId=randomUUID();
  const began=Date.now();
  await query(`UPDATE market_region_sync SET status='running',started_at=now(),pages_done=0,
    page_count=0,last_error=null,updated_at=now() WHERE region_id=$1`,[regionId]);
  let count=0,pages=0;
  try{
    const first=await page(regionId,1);pages=first.pages;
    if(pages>3000)throw new Error(`Unexpected page count: ${pages}`);
    await query('UPDATE market_region_sync SET page_count=$2 WHERE region_id=$1',[regionId,pages]);
    count+=await stage(runId,regionId,first.orders);
    await query('UPDATE market_region_sync SET pages_done=1 WHERE region_id=$1',[regionId]);
    for(let n=2;n<=pages;n++){
      if(stopping)throw new Error('Worker stopped before snapshot completed');
      const next=await page(regionId,n);
      if(next.pages!==pages)throw new Error('ESI market page count changed during download; retry next cycle');
      count+=await stage(runId,regionId,next.orders);
      if(n%5===0||n===pages)await query('UPDATE market_region_sync SET pages_done=$2 WHERE region_id=$1',[regionId,n]);
      await pause(120);
    }
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query(`INSERT INTO item_types(type_id,name)
        SELECT DISTINCT s.type_id,'Type '||s.type_id::text
        FROM market_order_stage s LEFT JOIN item_types t ON t.type_id=s.type_id
        WHERE s.run_id=$1 AND t.type_id IS NULL ON CONFLICT DO NOTHING`,[runId]);
      await client.query('DELETE FROM market_orders WHERE region_id=$1',[regionId]);
      await client.query(`INSERT INTO market_orders(order_id,type_id,region_id,system_id,location_id,is_buy_order,price,volume_remain,issued,duration,order_range,min_volume,fetched_at)
        SELECT order_id,type_id,region_id,system_id,location_id,is_buy_order,price,volume_remain,issued,duration,order_range,min_volume,now()
        FROM market_order_stage WHERE run_id=$1`,[runId]);
      await client.query('DELETE FROM market_order_summary WHERE region_id=$1',[regionId]);
      await client.query(`INSERT INTO market_order_summary(region_id,type_id,location_id,system_id,best_ask,best_bid,ask_volume,bid_volume,updated_at)
        SELECT region_id,type_id,location_id,MAX(system_id),
          MIN(price) FILTER (WHERE NOT is_buy_order),
          MAX(price) FILTER (WHERE is_buy_order),
          COALESCE(SUM(volume_remain) FILTER (WHERE NOT is_buy_order),0),
          COALESCE(SUM(volume_remain) FILTER (WHERE is_buy_order),0),now()
        FROM market_orders WHERE region_id=$1
        GROUP BY region_id,type_id,location_id`,[regionId]);
      await client.query(`UPDATE market_region_sync SET status='ready',last_success_at=now(),next_sync_at=now()+($2::integer*interval '1 millisecond'),
        orders_count=$3,page_count=$4,pages_done=$4,last_error=null,updated_at=now() WHERE region_id=$1`,[regionId,period,count,pages]);
      await client.query('COMMIT');
    }catch(err){await client.query('ROLLBACK');throw err}
    finally{client.release()}
    console.log(JSON.stringify({event:'region-ready',regionId,orders:count,pages,elapsedSeconds:Math.round((Date.now()-began)/1000)}));
  }catch(err){
    const message=err instanceof Error?err.message:String(err);
    await query(`UPDATE market_region_sync SET status='error',last_error=$2,
      next_sync_at=now()+interval '2 minutes',updated_at=now() WHERE region_id=$1`,[regionId,message.slice(0,500)]);
    console.error(JSON.stringify({event:'region-sync-error',regionId,message}));
  }finally{
    await query('DELETE FROM market_order_stage WHERE run_id=$1',[runId]);
  }
}

// Refresh only the market orders for one product in one region. The worker
// serializes these jobs with full-region publication, so neither transaction
// can overwrite the other. A failed ESI request leaves the old data intact.
async function syncProduct(regionId:number,typeId:number):Promise<number>{
  const runId=randomUUID();
  let count=0;
  try{
    const response=await fetch(`${BASE}/markets/${regionId}/orders/?order_type=all&type_id=${typeId}`,{
      headers:{'User-Agent':USER_AGENT,'X-Compatibility-Date':COMPAT},
      signal:AbortSignal.timeout(TIMEOUT_MS)
    });
    if(!response.ok)throw new Error(`ESI targeted market ${regionId}/${typeId}: HTTP ${response.status}`);
    const orders=await response.json() as EsiOrder[];
    if(!Array.isArray(orders))throw new Error('Invalid targeted market payload');
    // Some ESI versions return one page for type_id; never partially publish
    // if the result indicates there are more pages.
    const pages=Number(response.headers.get('x-pages')??1);
    if(pages>1)throw new Error('Targeted market response has multiple pages; refusing incomplete snapshot');
    if(orders.some(o=>Number(o.type_id)!==typeId))
      throw new Error('Targeted market response contains another product');
    count=await stage(runId,regionId,orders);
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query('DELETE FROM market_orders WHERE region_id=$1 AND type_id=$2',[regionId,typeId]);
      await client.query(`INSERT INTO market_orders(order_id,type_id,region_id,system_id,location_id,is_buy_order,
        price,volume_remain,issued,duration,order_range,min_volume,fetched_at)
        SELECT order_id,type_id,region_id,system_id,location_id,is_buy_order,
          price,volume_remain,issued,duration,order_range,min_volume,now()
        FROM market_order_stage WHERE run_id=$1`,[runId]);
      await client.query('DELETE FROM market_order_summary WHERE region_id=$1 AND type_id=$2',[regionId,typeId]);
      await client.query(`INSERT INTO market_order_summary
        (region_id,type_id,location_id,system_id,best_ask,best_bid,ask_volume,bid_volume,updated_at)
        SELECT region_id,type_id,location_id,MAX(system_id),
          MIN(price) FILTER (WHERE NOT is_buy_order),
          MAX(price) FILTER (WHERE is_buy_order),
          COALESCE(SUM(volume_remain) FILTER (WHERE NOT is_buy_order),0),
          COALESCE(SUM(volume_remain) FILTER (WHERE is_buy_order),0),now()
        FROM market_orders WHERE region_id=$1 AND type_id=$2
        GROUP BY region_id,type_id,location_id`,[regionId,typeId]);
      await client.query(`INSERT INTO market_product_sync(region_id,type_id,refreshed_at,orders_count)
        VALUES($1,$2,now(),$3) ON CONFLICT(region_id,type_id)
        DO UPDATE SET refreshed_at=excluded.refreshed_at,orders_count=excluded.orders_count`,[regionId,typeId,count]);
      // Bump region update generation for caches; DON'T change last_success_at:
      // this was NOT a complete regional refresh.
      await client.query('UPDATE market_region_sync SET updated_at=now() WHERE region_id=$1',[regionId]);
      await client.query('COMMIT');
    }catch(e){await client.query('ROLLBACK');throw e}
    finally{client.release()}
    return count;
  }finally{
    await query('DELETE FROM market_order_stage WHERE run_id=$1',[runId]);
  }
}

async function runProductRefresh(id:string,typeId:number,sourceRegionId:number,targetRegionId:number){
  try{
    const source=await syncProduct(sourceRegionId,typeId);
    const target=targetRegionId===sourceRegionId?source:await syncProduct(targetRegionId,typeId);
    await query(`UPDATE market_product_refresh_jobs
      SET status='completed',completed_at=now(),source_orders=$2,target_orders=$3,error=null
      WHERE id=$1`,[id,source,target]);
    console.log(JSON.stringify({event:'product-refresh-completed',id,typeId,sourceRegionId,targetRegionId,source,target}));
  }catch(err){
    const message=err instanceof Error?err.message:String(err);
    await query(`UPDATE market_product_refresh_jobs
      SET status='failed',completed_at=now(),error=$2 WHERE id=$1`,[id,message.slice(0,450)]);
    console.error(JSON.stringify({event:'product-refresh-failed',id,typeId,message}));
  }
}

async function main(){
  process.on('SIGTERM',()=>{stopping=true});
  process.on('SIGINT',()=>{stopping=true});
  await ensureSchema();
  // A restarted worker cannot resume a partial ESI snapshot safely; discard staged pages.
  await query('TRUNCATE market_order_stage');
  await query(`UPDATE market_region_sync SET status='pending',pages_done=0,
    next_sync_at=now(),last_error='Previous download interrupted'
    WHERE status='running'`);
  await query(`UPDATE market_product_refresh_jobs
    SET status='queued',started_at=null WHERE status='running'`);
  console.log('Market worker started');
  let lastCatalogCheck=0;
  let lastGraphCheck=0;
  let graphBusy=false;
  while(!stopping){
    if(!graphBusy&&Date.now()-lastGraphCheck>6*60*60_000){
      lastGraphCheck=Date.now();
      graphBusy=true;
      void refreshUniverseGraphIfDue()
        .catch(err=>console.error('SDE universe graph import:',err))
        .finally(()=>{graphBusy=false});
    }
    if(Date.now()-lastCatalogCheck>24*60*60_000){
      lastCatalogCheck=Date.now();
      try{
        startCatalogSync();
      }catch(err){console.error('Catalog sync startup:',err)}
    }
    const pending=await query<{id:string;typeId:number;sourceRegionId:number;targetRegionId:number}>(`
      UPDATE market_product_refresh_jobs SET status='running',started_at=now(),error=null
      WHERE id=(SELECT id FROM market_product_refresh_jobs WHERE status='queued'
        ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id,type_id AS "typeId",source_region_id AS "sourceRegionId",
        target_region_id AS "targetRegionId"`);
    if(pending.rows[0]){
      const job=pending.rows[0];
      await runProductRefresh(job.id,job.typeId,job.sourceRegionId,job.targetRegionId);
      continue;
    }
    const next=await query<{region_id:number}>(`SELECT region_id FROM market_region_sync
      WHERE next_sync_at IS NULL OR next_sync_at<=now()
      ORDER BY CASE WHEN region_id=ANY($1::integer[]) THEN 0 ELSE 1 END,
      COALESCE(last_success_at,'1970-01-01'::timestamptz) ASC LIMIT 1`,
      [MARKET_REGIONS.filter(r=>r.priority===1).map(r=>r.id)]);
    if(next.rows[0]){
      const id=next.rows[0].region_id;
      const region=MARKET_REGIONS.find(r=>r.id===id);
      await syncRegion(id,region?.priority===1?SYNC_MS:SECONDARY_MS);
    }else await pause(10_000);
  }
  await pool.end();
}
main().catch(e=>{console.error(e);process.exitCode=1});
