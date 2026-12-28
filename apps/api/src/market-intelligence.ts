import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {query} from './db.js';

type Route={jumps:number;highSec:boolean;minimumSecurity:number};
type Opportunity={typeId:number;name:string;sourceLocation:number;targetLocation:number;
  quantity:number;investment:number;netProfit:number;fees:number;
  margin:number;jumps:number;sourceStation:string;targetStation:string;targetSystem:string;};
type Alternate={stationId:string;station:string;system:string;quantity:number;demand:number;
  jumps:number;revenueAfterTax:number;estimatedProfit:number;minimumSecurity:number};
type Evaluated={opportunity:Opportunity;alternatives:Alternate[];fullQuantityAlternatives:number;
  bestBackupProfit:number|null;bestBackupStation:string|null;buyerStations:number;
  warning:string|null;score:number};
const finite=z.number().finite();
const opportunitySchema=z.object({
  typeId:z.number().int().positive(),name:z.string().min(1).max(200),
  sourceLocation:z.number().int().positive(),targetLocation:z.number().int().positive(),
  quantity:z.number().int().positive(),
  investment:finite.nonnegative(),netProfit:finite,fees:finite.nonnegative(),
  margin:finite,jumps:z.number().int().nonnegative(),
  sourceStation:z.string().max(240),targetStation:z.string().max(240),
  targetSystem:z.string().max(150)
});
const inputSchema=z.object({
  opportunities:z.array(opportunitySchema).min(1).max(12),
  salesTax:z.number().min(0).max(.5).default(.075),
  originSystemId:z.number().int().positive(),
  snapshot:z.string().max(100).optional()
});
const num=(v:unknown)=>Number(v);
export function saleAfterTax(orders:Array<{price:number;volume:number;minimum:number}>,quantity:number,tax:number){
  let remaining=quantity,revenue=0;
  for(const bid of [...orders].sort((a,b)=>b.price-a.price)){
    if(remaining===0)break;
    const take=Math.min(remaining,bid.volume);
    // An order with a minimum quantity cannot be partially fulfilled below that minimum.
    if(take<bid.minimum)continue;
    remaining-=take;revenue+=take*bid.price;
  }
  return remaining===0?revenue*(1-tax):null;
}
export function scoreTrade(x:{netProfit:number;investment:number;jumps:number;quantity:number},
  alternatives:number,bestBackupProfit:number|null){
  // Deterministic bounded score, NOT a calibrated probability.
  const roi=x.investment>0?Math.max(-1,x.netProfit/x.investment):0;
  const perJump=x.netProfit/Math.max(1,x.jumps);
  const capitalEfficiency=Math.log1p(Math.max(0,roi))*32;
  const absoluteProfit=Math.log1p(Math.max(0,x.netProfit)/100_000)*9;
  const travelEfficiency=Math.log1p(Math.max(0,perJump)/20_000)*12;
  const backup=bestBackupProfit===null?0:bestBackupProfit>0?12:4;
  const diversity=Math.min(18,alternatives*6);
  return Math.round((capitalEfficiency+absoluteProfit+travelEfficiency+backup+diversity)*10)/10;
}
const aiUrl=(process.env.OLLAMA_URL??'http://ollama:11434').replace(/\/$/,'');
const model=process.env.OLLAMA_MODEL??'qwen2.5:7b';
export function registerMarketIntelligence(app:FastifyInstance,deps:{
  secureRouteBetween:(from:number,to:number)=>Promise<Route>;
  marketNames:(stationIds:number[],systemIds:number[])=>Promise<Map<number,string>>;
}){
  app.get('/api/intelligence/status',async()=>{
    try{
      const resp=await fetch(aiUrl+'/api/tags',{signal:AbortSignal.timeout(1800)});
      if(!resp.ok)return {available:false,model,reason:'Ollama no responde'};
      const data=await resp.json() as {models?:Array<{name:string}>};
      const installed=(data.models??[]).some(m=>m.name===model||m.name.startsWith(model+':'));
      return {available:installed,model,reason:installed?null:'Modelo no descargado en Ollama'};
    }catch{return {available:false,model,reason:'Servicio de IA desconectado'};}
  });
  app.post('/api/intelligence/analyze',async(req)=>{
    const p=inputSchema.parse(req.body);
    // Demand, alternatives, prices and routes are read ONLY from existing local snapshots.
    // No ESI calls, no market sync job and no changes to orders.
    const findings:Evaluated[]=[];
    // Reuse the same route for stations appearing across different products.
    const routeCache=new Map<number,Promise<Route>>();
    const getRoute=(systemId:number)=>{
      let current=routeCache.get(systemId);
      if(!current){current=deps.secureRouteBetween(p.originSystemId,systemId);routeCache.set(systemId,current);}
      return current;
    };
    for(const o of p.opportunities){
      const candidates=await query<{locationId:string;systemId:number;regionId:number;bidVolume:string}>(`
        SELECT s.location_id::text AS "locationId",s.system_id AS "systemId",
          s.region_id AS "regionId",s.bid_volume::text AS "bidVolume"
        FROM market_order_summary s JOIN market_region_sync r ON r.region_id=s.region_id
        WHERE s.type_id=$1 AND s.best_bid IS NOT NULL AND s.bid_volume>0
          AND s.location_id<>$2 AND s.location_id BETWEEN 60000000 AND 999999999
          AND r.last_success_at>now()-interval '180 minutes'
        ORDER BY s.best_bid DESC LIMIT 16
      `,[o.typeId,o.targetLocation]);
      if(!candidates.rows.length){
        findings.push({opportunity:o,alternatives:[],fullQuantityAlternatives:0,bestBackupProfit:null,
          bestBackupStation:null,buyerStations:0,warning:'Sin otros compradores en los mercados sincronizados',score:scoreTrade(o,0,null)});
        continue;
      }
      const ids=candidates.rows.map(v=>v.locationId);
      const orders=await query<{locationId:string;price:number;volume:number;minimum:number}>(`
        SELECT o.location_id::text AS "locationId",o.price::float8 AS price,
          o.volume_remain::float8 AS volume,o.min_volume AS minimum
        FROM market_orders o WHERE o.type_id=$1 AND o.is_buy_order=true
          AND o.location_id=ANY($2::bigint[])
          AND (o.duration IS NULL OR o.issued+o.duration*interval '1 day'>now())
      `,[o.typeId,ids]);
      const byStation=new Map<string,Array<{price:number;volume:number;minimum:number}>>();
      for(const row of orders.rows){
        const arr=byStation.get(row.locationId)??[];
        arr.push({price:num(row.price),volume:num(row.volume),minimum:num(row.minimum)});
        byStation.set(row.locationId,arr);
      }
      const checked=await Promise.all(candidates.rows.map(async c=>{
        const revenue=saleAfterTax(byStation.get(c.locationId)??[],o.quantity,p.salesTax);
        if(revenue===null)return null;
        const route=await getRoute(Number(c.systemId));
        if(!route.highSec||!Number.isFinite(route.jumps))return null;
        return {stationId:c.locationId,system:String(c.systemId),station:c.locationId,
          quantity:o.quantity,demand:num(c.bidVolume),jumps:route.jumps,
          revenueAfterTax:revenue,estimatedProfit:revenue-o.investment,
          minimumSecurity:route.minimumSecurity};
      }));
      const accepted=checked.filter((x):x is NonNullable<typeof x>=>x!==null)
        .sort((a,b)=>b.estimatedProfit-a.estimatedProfit||a.jumps-b.jumps);
      const top=accepted.slice(0,5);
      const names=top.length?await deps.marketNames(top.map(x=>num(x.stationId)),top.map(x=>num(x.system))):new Map<number,string>();
      const alternatives=top.map(x=>({...x,station:names.get(num(x.stationId))??x.stationId,
        system:names.get(num(x.system))??x.system}));
      const best=alternatives[0];
      const profitable=accepted.filter(a=>a.estimatedProfit>0).length;
      findings.push({opportunity:o,alternatives,fullQuantityAlternatives:profitable,
        bestBackupProfit:best?.estimatedProfit??null,bestBackupStation:alternatives[0]?.station??null,
        buyerStations:candidates.rows.length,
        warning:accepted.length===0?'Sin otra estación high-sec que compre toda la cantidad':null,
        score:scoreTrade(o,profitable,best?.estimatedProfit??null)});
    }
    findings.sort((a,b)=>b.score-a.score||b.opportunity.netProfit-a.opportunity.netProfit);
    const recommended=findings[0];
    let interpretation:null|{recommendedTypeId:number;reason:string;tradeoffs:string[];caution:string}=null;
    let provider:'ollama'|'rules'='rules';
    let aiWarning:string|null=null;
    // Only send a compact facts-only summary, never the entire order book.
    try{
      const summary=findings.slice(0,10).map(f=>({
        typeId:f.opportunity.typeId,name:f.opportunity.name,
        investment:f.opportunity.investment,profit:f.opportunity.netProfit,
        roi:f.opportunity.margin,quantity:f.opportunity.quantity,jumps:f.opportunity.jumps,
        score:f.score,alternatives:f.fullQuantityAlternatives,
        backupProfit:f.bestBackupProfit,backupStation:f.bestBackupStation
      }));
      const prompt='Eres analista de comercio en EVE Online. Solo usa los datos JSON adjuntos. '+ 
        'Compara inversión, utilidad neta, ROI, saltos, cantidad y compradores alternativos. '+ 
        'No inventes compradores ni probabilidades; una sola unidad no garantiza liquidez. '+ 
        'Elige un typeId de la lista. Devuelve SOLO JSON válido en español con claves '+ 
        'recommendedTypeId (número), reason (texto), tradeoffs (arreglo de 2 a 3 textos), caution (texto).\n'+
        JSON.stringify(summary);
      const response=await fetch(aiUrl+'/api/generate',{
        method:'POST',headers:{'Content-Type':'application/json'},
        signal:AbortSignal.timeout(90_000),
        body:JSON.stringify({model,prompt,stream:false,format:'json',options:{temperature:0.15,num_predict:350}})
      });
      if(!response.ok)throw new Error('Ollama HTTP '+response.status);
      const body=await response.json() as {response?:string};
      const parsed=z.object({recommendedTypeId:z.number().int(),reason:z.string().max(1200),
        tradeoffs:z.array(z.string().max(300)).max(4),caution:z.string().max(500)}).parse(JSON.parse(body.response??''));
      if(!findings.some(f=>f.opportunity.typeId===parsed.recommendedTypeId))
        throw new Error('La IA eligió un producto ajeno a los resultados');
      interpretation=parsed;provider='ollama';
    }catch(e){
      aiWarning=e instanceof Error?e.message:String(e);
      interpretation={
        recommendedTypeId:recommended.opportunity.typeId,
        reason:'Mejor equilibrio estimado entre ganancia, inversión, distancia y alternativas de venta verificadas.',
        tradeoffs:[`Ganancia estimada: ${Math.round(recommended.opportunity.netProfit)} ISK; inversión: ${Math.round(recommended.opportunity.investment)} ISK.`,
          `Compradores alternativos rentables para toda la carga: ${recommended.fullQuantityAlternatives}.`],
        caution:'Evaluación determinista: sin IA disponible. Confirma precios y órdenes antes de comprar.'
      };
    }
    return {provider,model:provider==='ollama'?model:null,aiWarning,interpretation,
      findings,generatedAt:new Date().toISOString(),
      warnings:['Alternativas dentro de regiones sincronizadas; no incluyen estructuras privadas ni órdenes remotas por rango.',
        'Ganancias alternativas suponen mantener toda la carga y vender de inmediato, impuestos aplicados; no incluyen transporte adicional ni garantía de disponibilidad.',
        'El puntaje es una heurística de comparación, no una probabilidad de venta.']};
  });
}
