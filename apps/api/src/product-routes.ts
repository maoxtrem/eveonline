import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { query } from './db.js';
import { tradeDepth } from './trade-depth.js';
import { readCache, writeCache } from './redis-cache.js';
import { localHighSecDistances } from './universe-routes.js';

type Route={jumps:number;systems:number[];highSec:boolean;minimumSecurity:number};
type Dependencies={
  secureRouteBetween:(from:number,to:number)=>Promise<Route>;
  marketNames:(stationIds:number[],systemIds:number[])=>Promise<Map<number,string>>;
};
type Candidate={
  sourceRegionId:number;sourceStationId:string;sourceSystemId:number;
  targetRegionId:number;targetStationId:string;targetSystemId:number;
  potential:number;
};

export function registerProductRoutes(app:FastifyInstance,deps:Dependencies){
  // Dedicated ship catalog: same SDE data and market-group tree as the normal
  // product browser. No additional ESI requests or worker are required.
  app.get('/api/ships/catalog',async(req)=>{
    const p=z.object({
      q:z.string().trim().max(100).default(''),
      limit:z.coerce.number().int().min(1).max(100).default(50),
      offset:z.coerce.number().int().min(0).default(0)
    }).parse(req.query);
    const rows=await query<{typeId:number;name:string;volumeM3:number;packagedVolumeVerified:boolean}>(`
      WITH RECURSIVE ship_groups AS (
        SELECT group_id FROM market_groups
        WHERE parent_group_id IS NULL AND lower(name) IN ('ships','naves')
        UNION ALL
        SELECT g.group_id FROM market_groups g
        JOIN ship_groups sg ON g.parent_group_id=sg.group_id
      )
      SELECT t.type_id AS "typeId",t.name,t.volume_m3 AS "volumeM3",
        t.packaged_volume_verified AS "packagedVolumeVerified"
      FROM item_types t WHERE t.market_group_id IN (SELECT group_id FROM ship_groups)
        AND ($1::text='' OR t.name ILIKE '%'||$1||'%')
      ORDER BY t.name LIMIT $2 OFFSET $3
    `,[p.q,p.limit,p.offset]);
    return {items:rows.rows,limit:p.limit,offset:p.offset};
  });

  app.post('/api/product-routes/refresh',async(req,reply)=>{
    const p=z.object({
      typeId:z.number().int().positive(),
      sourceRegionId:z.number().int().positive(),
      targetRegionId:z.number().int().positive()
    }).parse(req.body);
    const valid=await query<{id:number}>(`
      SELECT region_id AS id FROM market_regions
      WHERE region_id=ANY($1::integer[])`,[[p.sourceRegionId,p.targetRegionId]]);
    const expected=new Set([p.sourceRegionId,p.targetRegionId]);
    if(valid.rows.length!==expected.size)throw app.httpErrors.badRequest('Regiones no sincronizadas');
    const item=await query('SELECT 1 FROM item_types WHERE type_id=$1',[p.typeId]);
    if(!item.rows.length)throw app.httpErrors.badRequest('Producto desconocido');
    // ESI may cache type-specific order books for several minutes; prevent
    // accidental repeated refreshes from consuming the shared ESI budget.
    const recent=await query<{id:string;status:string;requestedAt:string}>(`
      SELECT id,status,requested_at AS "requestedAt"
      FROM market_product_refresh_jobs
      WHERE type_id=$1 AND source_region_id=$2 AND target_region_id=$3
        AND (status IN ('queued','running') OR requested_at>now()-interval '90 seconds')
      ORDER BY requested_at DESC LIMIT 1`,
      [p.typeId,p.sourceRegionId,p.targetRegionId]);
    if(recent.rows[0]){
      reply.code(202);return {id:recent.rows[0].id,status:recent.rows[0].status,reused:true};
    }
    const id=randomUUID();
    const inserted=await query<{id:string}>(`
      INSERT INTO market_product_refresh_jobs(id,type_id,source_region_id,target_region_id)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,
      [id,p.typeId,p.sourceRegionId,p.targetRegionId]);
    if(!inserted.rows[0]){
      const active=await query<{id:string;status:string}>(`
        SELECT id,status FROM market_product_refresh_jobs WHERE type_id=$1
        AND source_region_id=$2 AND target_region_id=$3
        AND status IN ('queued','running') ORDER BY requested_at DESC LIMIT 1`,
        [p.typeId,p.sourceRegionId,p.targetRegionId]);
      reply.code(202);return {id:active.rows[0]?.id,status:active.rows[0]?.status??'queued',reused:true};
    }
    reply.code(202);
    return {id,status:'queued',reused:false};
  });

  app.get('/api/product-routes/refresh/:id',async(req)=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params);
    const found=await query<{id:string;status:string;requestedAt:string;startedAt:string|null;completedAt:string|null;sourceOrders:number|null;targetOrders:number|null;error:string|null}>(`
      SELECT id,status,requested_at AS "requestedAt",started_at AS "startedAt",
        completed_at AS "completedAt",source_orders AS "sourceOrders",
        target_orders AS "targetOrders",error
      FROM market_product_refresh_jobs WHERE id=$1`,[id]);
    if(!found.rows[0])throw app.httpErrors.notFound('Solicitud no encontrada');
    return found.rows[0];
  });

  // Location is a *solar system*, not necessarily a station selling merchandise.
  // Exact station matches also work and resolve to the system of that station.
  app.get('/api/product-routes/locations',async(req)=>{
    const {q}=z.object({q:z.string().trim().min(2).max(100)}).parse(req.query);
    const pattern='%'+q.replace(/[\\%_]/g,'\\$&')+'%';
    const [systems,stations]=await Promise.all([
      query<{systemId:number;name:string}>(`
        SELECT system_id AS "systemId",system_name AS name FROM eve_universe_systems
        WHERE system_name ILIKE $1 ESCAPE '\\'
        ORDER BY CASE WHEN lower(system_name)=lower($2) THEN 0
          WHEN lower(system_name) LIKE lower($2)||'%' THEN 1 ELSE 2 END,system_name LIMIT 15`,[pattern,q]),
      query<{systemId:number;name:string;stationId:string}>(`
        SELECT DISTINCT ON(n.location_id) s.system_id AS "systemId",n.name,
          n.location_id::text AS "stationId"
        FROM market_location_names n JOIN market_order_summary s ON s.location_id=n.location_id
        WHERE n.name ILIKE $1 ESCAPE '\\' AND n.location_id<1000000000
        ORDER BY n.location_id LIMIT 15`,[pattern])
    ]);
    return {locations:[
      ...systems.rows.map(x=>({...x,kind:'system' as const})),
      ...stations.rows.map(x=>({...x,kind:'station' as const}))
    ]};
  });

  app.get('/api/product-routes/search',async(req)=>{
    const p=z.object({
      typeId:z.coerce.number().int().positive(),
      originSystemId:z.coerce.number().int().positive(),
      capital:z.coerce.number().positive().finite().max(1e15).default(1_000_000),
      capacity:z.coerce.number().positive().finite().max(1e10).default(50),
      salesTax:z.coerce.number().min(0).max(.5).default(.075),
      transportPerJump:z.coerce.number().min(0).finite().default(0),
      limit:z.coerce.number().int().min(1).max(100).default(30),
      depth:z.enum(['quick','wide','deep']).default('wide'),
      ranking:z.enum(['profit','jumps','perJump','security','roi','investment']).default('profit'),
      shipOnly:z.enum(['1']).optional()
    }).parse(req.query);

    const startedAt=performance.now();
    const item=await query<{typeId:number;name:string;volume:number}>(`
      SELECT type_id AS "typeId",name,volume_m3 AS volume FROM item_types WHERE type_id=$1`,[p.typeId]);
    const selected=item.rows[0];
    if(!selected)throw app.httpErrors.notFound('Producto no encontrado en el catálogo');
    if(p.shipOnly){
      const ship=await query<{verified:boolean}>(`
        WITH RECURSIVE ancestors AS (
          SELECT g.group_id,g.name,g.parent_group_id
          FROM market_groups g JOIN item_types t ON t.market_group_id=g.group_id
          WHERE t.type_id=$1
          UNION ALL
          SELECT g.group_id,g.name,g.parent_group_id
          FROM market_groups g JOIN ancestors a ON g.group_id=a.parent_group_id
        )
        SELECT t.packaged_volume_verified AS verified FROM item_types t
        WHERE t.type_id=$1 AND EXISTS (
          SELECT 1 FROM ancestors WHERE parent_group_id IS NULL
            AND lower(name) IN ('ships','naves'))`,[p.typeId]);
      if(!ship.rows.length)throw app.httpErrors.badRequest('El artículo seleccionado no es una nave del catálogo');
      if(!ship.rows[0].verified){
        return {item:selected,opportunities:[],evaluated:0,totalCandidates:0,
          warnings:['No se verificó el volumen de esta nave empaquetada en el SDE. La búsqueda se bloquea para evitar una carga imposible. Espera la próxima sincronización del catálogo.']};
      }
    }
    const unitVolume=Number(selected.volume);
    if(!Number.isFinite(unitVolume)||unitVolume<=0)
      return {item:selected,opportunities:[],evaluated:0,totalCandidates:0,
        warnings:['Este artículo no tiene volumen válido en el catálogo. No se puede verificar la capacidad de bodega.']};

    // Every query is tied to completed regional snapshots and user parameters.
    const gens=await query<{regionId:number;generation:string}>(`
      SELECT r.region_id AS "regionId",
        r.last_success_at::text AS generation,
        r.updated_at::text AS "updatedAt",
        ps.refreshed_at::text AS "productUpdatedAt"
      FROM market_region_sync r
      LEFT JOIN market_product_sync ps ON ps.region_id=r.region_id AND ps.type_id=$1
      WHERE r.last_success_at IS NOT NULL ORDER BY r.region_id`,[p.typeId]);
    const hash=createHash('sha256').update(JSON.stringify({p,gens:gens.rows})).digest('hex');
    const cacheKey='evemi:product-route:v2:'+hash;
    const stored=await readCache<any>(cacheKey);
    if(stored)return {...stored,cacheHit:true};

    const graphReady=await query<{ready:boolean}>(`
      SELECT EXISTS(SELECT 1 FROM eve_universe_graph_status WHERE id=1
        AND system_count>=5000 AND link_count>=8000) AS ready`);
    const highsecDistances=graphReady.rows[0]?.ready
      ?await localHighSecDistances(p.originSystemId):null;
    const requested=highsecDistances===null
      ?100
      :p.depth==='deep'?12000:p.depth==='wide'?5000:1200;
    const perSource=p.depth==='deep'?128:p.depth==='wide'?64:24;
    const distanceIds=[...(highsecDistances?.keys()??[])];
    const distanceJumps=distanceIds.map(id=>highsecDistances!.get(id)!);
    // Local SDE graph eliminates unreachable pickup stations before loading
    // order depth. Proximity ranking preserves candidates closer to the pilot.
    const shortlist=await query<Candidate>(`
      WITH pickup_distances AS (
        SELECT * FROM unnest($7::integer[],$8::integer[]) AS p(system_id,jumps)
      ), sources AS (
        SELECT s.region_id,s.location_id,s.system_id,s.type_id,s.best_ask,s.ask_volume,
          pd.jumps AS pickup_jumps
        FROM market_order_summary s
        JOIN market_region_sync r ON r.region_id=s.region_id
          AND (r.last_success_at>now()-interval '180 minutes'
          OR EXISTS(SELECT 1 FROM market_product_sync ps
            WHERE ps.region_id=r.region_id AND ps.type_id=$1
              AND ps.refreshed_at>now()-interval '180 minutes'))
        LEFT JOIN pickup_distances pd ON pd.system_id=s.system_id
        WHERE s.type_id=$1 AND s.best_ask>0 AND s.best_ask<=$2 AND s.ask_volume>0
          AND s.location_id BETWEEN 60000000 AND 999999999
          AND ($9::boolean=false OR pd.system_id IS NOT NULL)
      ), possible AS (
        SELECT a.region_id AS "sourceRegionId",a.location_id::text AS "sourceStationId",
          a.system_id AS "sourceSystemId",a.pickup_jumps AS "pickupJumps",
          b.region_id AS "targetRegionId",b.location_id::text AS "targetStationId",
          b.system_id AS "targetSystemId",b.potential::float8 AS potential,
          b.estimated_investment::float8 AS "estimatedInvestment"
        FROM sources a
        CROSS JOIN LATERAL (
          SELECT t.region_id,t.location_id,t.system_id,
            (LEAST(a.ask_volume,t.bid_volume,FLOOR($2::numeric/a.best_ask),
            FLOOR($3::numeric/$5::numeric))*
            (t.best_bid*(1-$4::numeric)-a.best_ask)) AS potential,
            (LEAST(a.ask_volume,t.bid_volume,FLOOR($2::numeric/a.best_ask),
            FLOOR($3::numeric/$5::numeric))*a.best_ask) AS estimated_investment
          FROM market_order_summary t JOIN market_region_sync r
            ON r.region_id=t.region_id AND (r.last_success_at>now()-interval '180 minutes'
          OR EXISTS(SELECT 1 FROM market_product_sync ps
            WHERE ps.region_id=r.region_id AND ps.type_id=$1
              AND ps.refreshed_at>now()-interval '180 minutes'))
          WHERE t.type_id=a.type_id AND t.best_bid>a.best_ask/(1-$4::numeric)
            AND t.bid_volume>0 AND t.location_id<>a.location_id
            AND ($9::boolean=false OR t.system_id=ANY($7::integer[]))
            AND t.location_id BETWEEN 60000000 AND 999999999
          ORDER BY potential DESC LIMIT $10
        ) b
      )
      SELECT "sourceRegionId","sourceStationId","sourceSystemId",
        "targetRegionId","targetStationId","targetSystemId",potential,"estimatedInvestment"
      FROM possible WHERE potential>0
      ORDER BY
        CASE WHEN $11::text='investment' THEN "estimatedInvestment" END ASC NULLS LAST,
        CASE WHEN $11::text='jumps' THEN "pickupJumps" END ASC NULLS LAST,
        CASE WHEN $11::text='roi'
          THEN potential/NULLIF("estimatedInvestment",0) END DESC NULLS LAST,
        CASE WHEN $11::text='perJump'
          THEN potential/(1+COALESCE("pickupJumps",0)) END DESC NULLS LAST,
        potential DESC
      LIMIT $6
    `,[p.typeId,p.capital,p.capacity,p.salesTax,unitVolume,requested+1,
       distanceIds,distanceJumps,highsecDistances!==null,perSource,p.ranking]);

    const shortlistMs=Math.round(performance.now()-startedAt);
    const candidates=shortlist.rows.slice(0,requested);
    const origins=new Map<number,Promise<Route>>();
    const deliveries=new Map<string,Promise<Route>>();
    const pickup=(system:number)=>{
      if(!origins.has(system))origins.set(system,deps.secureRouteBetween(p.originSystemId,system));
      return origins.get(system)!;
    };
    const delivery=(from:number,to:number)=>{
      const key=from+':'+to;
      if(!deliveries.has(key))deliveries.set(key,deps.secureRouteBetween(from,to));
      return deliveries.get(key)!;
    };
    // First validate actual executable order depths in grouped PostgreSQL reads.
    // This avoids routes for unprofitable pairs and never calls ESI for order books.
    const found:any[]=[];
    let evaluated=0,rejectedDepth=0,rejectedSecurity=0;
    const fields=`o.order_id,o.location_id,o.is_buy_order,o.price::float8 AS price,
      o.volume_remain::float8 AS volume_remain,o.min_volume`;
    const askByStation=new Map<string,any[]>(),bidByStation=new Map<string,any[]>();
    let bookQueries=0;
    // Orders for the same station appear in many pairs. Read each station
    // book once per scan rather than once per batch of candidates.
    for(let start=0;start<candidates.length;start+=120){
      const batch=candidates.slice(start,start+120);
      const sources=[...new Set(batch.map(c=>c.sourceStationId))]
        .filter(id=>!askByStation.has(id));
      const wanted=[...new Map(batch.map(c=>[
        c.targetRegionId+':'+c.targetStationId,
        {region_id:c.targetRegionId,location_id:c.targetStationId}
      ])).values()].filter(x=>!bidByStation.has(String(x.location_id)));
      for(const sourceId of sources)askByStation.set(sourceId,[]);
      for(const target of wanted)bidByStation.set(String(target.location_id),[]);
      const [askResult,bidResult]=await Promise.all([
        sources.length?query<any>(`SELECT ${fields} FROM market_orders o
          WHERE o.type_id=$1 AND o.is_buy_order=false AND o.location_id=ANY($2::bigint[])
          AND (o.duration IS NULL OR o.issued+o.duration*interval '1 day'>now())`,
          [p.typeId,sources]):Promise.resolve({rows:[]}),
        wanted.length?query<any>(`SELECT ${fields} FROM market_orders o
          JOIN (SELECT DISTINCT region_id,location_id FROM jsonb_to_recordset($2::jsonb)
             AS v(region_id integer,location_id bigint)) v
             ON v.region_id=o.region_id AND v.location_id=o.location_id
          WHERE o.type_id=$1 AND o.is_buy_order=true
          AND (o.duration IS NULL OR o.issued+o.duration*interval '1 day'>now())`,
          [p.typeId,JSON.stringify(wanted)]):Promise.resolve({rows:[]})
      ]);
      bookQueries+=(sources.length?1:0)+(wanted.length?1:0);
      for(const order of askResult.rows)askByStation.get(String(order.location_id))?.push(order);
      for(const order of bidResult.rows)bidByStation.get(String(order.location_id))?.push(order);
      for(const c of batch){
        evaluated++;
        const source=Number(c.sourceStationId),target=Number(c.targetStationId);
        const match=tradeDepth(p.typeId,selected.name,
          askByStation.get(c.sourceStationId)??[],bidByStation.get(c.targetStationId)??[],
          source,target,{capital:p.capital,units:1_000_000_000,
            strategy:'immediate',tax:p.salesTax,broker:0,
            transportPerJump:0,jumps:0,volume:unitVolume,capacity:p.capacity});
        if(!match||match.netProfit<=0){rejectedDepth++;continue}
        const [first,second]=await Promise.all([
          pickup(c.sourceSystemId),delivery(c.sourceSystemId,c.targetSystemId)
        ]);
        if(!first.highSec||!second.highSec){rejectedSecurity++;continue}
        const totalJumps=first.jumps+second.jumps;
        const transportCost=totalJumps*p.transportPerJump;
        const netProfit=match.netProfit-transportCost;
        if(netProfit<=0)continue;
        found.push({...match,netProfit,transportCost,
          margin:match.investment?100*netProfit/match.investment:0,
          sourceRegionId:c.sourceRegionId,targetRegionId:c.targetRegionId,
          sourceSystemId:c.sourceSystemId,targetSystemId:c.targetSystemId,
          pickupJumps:first.jumps,deliveryJumps:second.jumps,totalJumps,
          pickupRoute:first.systems,deliveryRoute:second.systems,
          minimumSecurity:Math.min(first.minimumSecurity,second.minimumSecurity),
          profitPerJump:netProfit/Math.max(1,totalJumps)});
      }
    }

    // Ranking incorporates the whole trip, not only the price difference.
    found.sort((a,b)=>
      p.ranking==='jumps'?a.totalJumps-b.totalJumps||b.netProfit-a.netProfit:
      p.ranking==='perJump'?b.profitPerJump-a.profitPerJump||b.netProfit-a.netProfit:
      p.ranking==='security'?b.minimumSecurity-a.minimumSecurity||a.totalJumps-b.totalJumps:
      p.ranking==='investment'?a.investment-b.investment||b.netProfit-a.netProfit:
      p.ranking==='roi'?b.margin-a.margin||b.netProfit-a.netProfit:
      b.netProfit-a.netProfit||a.totalJumps-b.totalJumps);
    const best=found.slice(0,p.limit);
    const names=await deps.marketNames([
      ...best.map(x=>x.sourceLocation),...best.map(x=>x.targetLocation)
    ],[p.originSystemId,...best.flatMap(x=>[x.sourceSystemId,x.targetSystemId])]);
    const pathIds=[...new Set(best.flatMap(x=>[...x.pickupRoute,...x.deliveryRoute]))];
    const pathNames=await query<{systemId:number;name:string}>(`
      SELECT system_id AS "systemId",system_name AS name
      FROM eve_universe_systems WHERE system_id=ANY($1::integer[])`,[pathIds]);
    const pathMap=new Map(pathNames.rows.map(row=>[Number(row.systemId),row.name]));
    const opportunities=best.map(x=>({
      ...x,sourceStation:names.get(x.sourceLocation)??'Estación '+x.sourceLocation,
      targetStation:names.get(x.targetLocation)??'Estación '+x.targetLocation,
      sourceSystem:names.get(x.sourceSystemId)??'Sistema '+x.sourceSystemId,
      targetSystem:names.get(x.targetSystemId)??'Sistema '+x.targetSystemId,
      pickupRouteNames:x.pickupRoute.map((id:number)=>pathMap.get(id)??'Sistema '+id),
      deliveryRouteNames:x.deliveryRoute.map((id:number)=>pathMap.get(id)??'Sistema '+id)
    }));
    const result={item:{...selected,volume:unitVolume},
      origin:{systemId:p.originSystemId,name:names.get(p.originSystemId)??'Sistema '+p.originSystemId},
      opportunities,evaluated,totalCandidates:candidates.length,
      totalProfitable:found.length,truncated:shortlist.rows.length>requested,
      coverage:{mode:p.depth,rank:p.ranking,limit:requested,perSource,localRouting:highsecDistances!==null,reachablePickupSystems:highsecDistances?.size??null},
      excluded:{depth:rejectedDepth,security:rejectedSecurity},
      performance:{elapsedMs:Math.round(performance.now()-startedAt),shortlistMs,bookQueries,uniqueSourceBooks:askByStation.size,uniqueDestinationBooks:bidByStation.size},
      snapshotAt:new Date().toISOString(),
      warnings:[
        ...(!highsecDistances?['El mapa local SDE aún no está disponible: búsqueda limitada a 100 parejas para proteger ESI.']:[]),
        'Órdenes públicas de estaciones únicamente; estructuras privadas y rangos de compra regionales no están incluidos.',
        'La ruta high-sec cubre tanto la recogida como la entrega; high-sec no significa riesgo cero.',
        'Precio y disponibilidad pueden variar. No se incluye el coste real de combustible, tiempo ni riesgo salvo el coste por salto configurado.',
        'Los resultados son una preselección limitada, no el óptimo global garantizado.'
      ]};
    // Do not persist a mixed snapshot if the worker updated a region mid-scan.
    const end=await query<{regionId:number;generation:string}>(`
      SELECT r.region_id AS "regionId",
        r.last_success_at::text AS generation,
        r.updated_at::text AS "updatedAt",
        ps.refreshed_at::text AS "productUpdatedAt"
      FROM market_region_sync r
      LEFT JOIN market_product_sync ps ON ps.region_id=r.region_id AND ps.type_id=$1
      WHERE r.last_success_at IS NOT NULL ORDER BY r.region_id`,[p.typeId]);
    if(JSON.stringify(end.rows)===JSON.stringify(gens.rows))
      await writeCache(cacheKey,result,90);
    else result.warnings.unshift('Un mercado cambió durante el cálculo: verifica las órdenes antes de operar.');
    return {...result,cacheHit:false};
  });
}
