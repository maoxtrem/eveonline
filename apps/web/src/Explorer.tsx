import { useEffect, useMemo, useState } from 'react';
import { Copy, Filter, LoaderCircle, RefreshCw, Route, X, BrainCircuit } from 'lucide-react';
import { marketCategorySpanish } from './market-category-es';
import './explorer.css';
const API=import.meta.env.VITE_API_URL??'http://localhost:3001'; const fmt=(n:number|undefined|null)=>n==null?'—':new Intl.NumberFormat('en-US',{maximumFractionDigits:0}).format(Number(n));
const fmtVolume=(n:number|undefined|null)=>n==null||!Number.isFinite(Number(n))?'—':new Intl.NumberFormat('es-CO',{minimumFractionDigits:0,maximumFractionDigits:5}).format(Number(n));
export default function Explorer(){
 const [capital,setCapital]=useState('1000000');
 const [capacity,setCapacity]=useState('50');
 const [accountingLevel,setAccountingLevel]=useState('0');
 const [sort,setSort]=useState('profit');
 const [data,setData]=useState<any>(null);
 const [aiAnalysis,setAiAnalysis]=useState<any>(null);
 const [aiLoading,setAiLoading]=useState(false);
 const [aiError,setAiError]=useState('');
 const [selected,setSelected]=useState<any>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [apiState,setApiState]=useState<'checking'|'online'|'error'>('checking');
 const [esiState,setEsiState]=useState<'checking'|'online'|'error'>('checking');
 const [esiMessage,setEsiMessage]=useState('');
 const [scan,setScan]=useState<any>(null);
 const [regionSync,setRegionSync]=useState<any[]>([]);
 const [routeEngine,setRouteEngine]=useState<{ready:boolean;systems:number;connections:number;updatedAt:string|null}|null>(null);
 const [stationQuery,setStationQuery]=useState('');
 const [stationOptions,setStationOptions]=useState<Array<{stationId:number;name:string;systemId:number;regionId:number;regionName:string;ordersCount:number}>>([]);
 const [stationSelected,setStationSelected]=useState<{stationId:number;name:string;systemId:number;regionName:string}|null>(null);
 const [stationSearching,setStationSearching]=useState(false);
 const [category,setCategory]=useState<Array<{name:string;groupId:number}>>([]);
 const [categoryLoading,setCategoryLoading]=useState(false);
 useEffect(()=>{
   const check=()=>fetch(`${API}/api/sync/regions`).then(r=>r.ok?r.json():{regions:[]}).then(d=>setRegionSync(d.regions??[])).catch(()=>{});
   void check();const timer=setInterval(()=>void check(),15000);
   return()=>clearInterval(timer);
 },[]);
 useEffect(()=>{
   const update=()=>fetch(`${API}/api/market/route-engine`)
     .then(r=>r.ok?r.json():null).then(setRouteEngine).catch(()=>{});
   void update();const timer=setInterval(()=>void update(),60000);
   return()=>clearInterval(timer);
 },[]);
 useEffect(()=>{
   if(stationSelected||stationQuery.trim().length<2){setStationOptions([]);setStationSearching(false);return}
   const controller=new AbortController();setStationSearching(true);
   const timer=setTimeout(()=>{
     fetch(`${API}/api/market/origin-stations?q=${encodeURIComponent(stationQuery.trim())}`,{signal:controller.signal})
       .then(async r=>{if(!r.ok)throw Error(`HTTP ${r.status}`);return r.json()})
       .then(d=>setStationOptions(d.stations??[]))
       .catch(()=>setStationOptions([]))
       .finally(()=>{if(!controller.signal.aborted)setStationSearching(false)});
   },400);
   return()=>{clearTimeout(timer);controller.abort()};
 },[stationQuery,stationSelected]);
 useEffect(()=>{
   setCategory([]);
   if(!selected?.typeId){setCategoryLoading(false);return}
   const controller=new AbortController();
   setCategoryLoading(true);
   fetch(`${API}/api/market/item-category/${selected.typeId}`,{signal:controller.signal})
      .then(async r=>r.ok?r.json():{breadcrumb:[]})
      .then(data=>setCategory(Array.isArray(data.breadcrumb)?data.breadcrumb:[]))
      .catch(()=>{if(!controller.signal.aborted)setCategory([])})
      .finally(()=>{if(!controller.signal.aborted)setCategoryLoading(false)});
   return()=>controller.abort();
 },[selected?.typeId]);
 const checkConnections=async()=>{
   try{const r=await fetch(`${API}/health`);setApiState(r.ok?'online':'error')}catch{setApiState('error')}
   try{const r=await fetch(`${API}/api/esi/status`);if(!r.ok)throw Error(`HTTP ${r.status}`);const info=await r.json();setEsiState(info.state==='online'?'online':'error');setEsiMessage(info.message??'')}catch(e){setEsiState('error');setEsiMessage(e instanceof Error?e.message:'Sin respuesta')}
 };
 useEffect(()=>{void checkConnections();const timer=setInterval(()=>{void checkConnections()},30000);return()=>clearInterval(timer)},[]);
 const run=async()=>{
   if(!stationSelected){setError('Selecciona una estación de origen de la lista antes de buscar oportunidades.');return}
   setLoading(true);setError('');setScan(null);setAiAnalysis(null);setAiError('');
   const scanId=`market-${Date.now()}-${Math.floor(Math.random()*100000)}`;
   let timer:ReturnType<typeof setInterval>|undefined;
   const poll=async()=>{try{const response=await fetch(`${API}/api/explorer/status?scanId=${encodeURIComponent(scanId)}`);if(response.ok)setScan(await response.json())}catch{}};
   try{
     const p=new URLSearchParams({mode:'station',originStationId:String(stationSelected!.stationId),capital,capacity,salesTax:String(0.075*(1-0.11*Number(accountingLevel))),minProfit:'0',minMargin:'0',strategy:'immediate',destinations:'all',includeLosses:'false',transportPerJump:'0',security:'high-sec',ranking:sort,scanId});
     timer=setInterval(()=>{void poll()},1200);
     const r=await fetch(`${API}/api/explorer?${p}`);
     if(!r.ok){let message=`Error HTTP ${r.status} al consultar el mercado`;try{const body=await r.json();if(typeof body.message==='string'){if(body.message.includes('Invalid enum value')&&body.message.includes('hub'))message='El backend está ejecutando una versión antigua que no admite el origen hub. Actualiza main y recrea el contenedor API con docker compose up -d --force-recreate api';else message+=`: ${body.message}`}}catch{}throw Error(message)}
     const next=await r.json();
     setData(next);setSelected(next.opportunities?.find((o:any)=>o.netProfit>0)??null);
     await poll();
   }catch(e){setError(e instanceof Error?e.message:'Error inesperado');setData(null);setSelected(null);await poll()}
   finally{if(timer)clearInterval(timer);setLoading(false);void checkConnections()}
 };
 const rows=useMemo(()=>[...(data?.opportunities??[])].filter(o=>o.netProfit>0)
  .sort((a,b)=>sort==='investment'?a.investment-b.investment||b.netProfit-a.netProfit:
    sort==='roi'||sort==='margin'?b.margin-a.margin||b.netProfit-a.netProfit:
    sort==='jumps'?a.jumps-b.jumps||b.netProfit-a.netProfit:b.netProfit-a.netProfit),[data,sort]);
 const analyzeWithAI=async()=>{
  if(!stationSelected||!rows.length)return;
  setAiLoading(true);setAiError('');setAiAnalysis(null);
  try{
   const tax=.075*(1-.11*Number(accountingLevel));
   const best=rows.slice(0,12).map((o:any)=>({
    typeId:Number(o.typeId),name:String(o.name),
    sourceLocation:Number(o.sourceLocation),targetLocation:Number(o.targetLocation),
    quantity:Number(o.quantity),investment:Number(o.investment),
    netProfit:Number(o.netProfit),fees:Number(o.fees??0),margin:Number(o.margin),
    jumps:Number(o.jumps),sourceStation:String(o.sourceStation),
    targetStation:String(o.targetStation),targetSystem:String(o.targetSystem)
   }));
   const response=await fetch(`${API}/api/intelligence/analyze`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({originSystemId:stationSelected.systemId,salesTax:tax,
      snapshot:String(data?.generatedAt??''),opportunities:best})
   });
   const result=await response.json();
   if(!response.ok)throw Error(result.message??'No fue posible analizar las oportunidades');
   setAiAnalysis(result);
  }catch(e){setAiError(e instanceof Error?e.message:String(e))}
  finally{setAiLoading(false)}
 };
 const copy=()=>selected&&navigator.clipboard?.writeText(`COMPRA Y VENTA: ${selected.name}\nVOLUMEN POR UNIDAD: ${fmtVolume(Number(selected.volumeM3)/Number(selected.quantity))} m³\nVOLUMEN TOTAL: ${fmtVolume(selected.volumeM3)} m³ para ${fmt(selected.quantity)} unidades\nCATEGORÍA: ${category.map(c=>marketCategorySpanish(c.name)).join(' > ')||'No disponible'}\n1. COMPRA ${fmt(selected.quantity)} unidades en ${selected.sourceStation} (${selected.sourceSystem}) a ${fmt(selected.buyPrice)} ISK/unidad. Inversión: ${fmt(selected.investment)} ISK.\n2. TRANSPORTA hasta ${selected.targetStation} (${selected.targetSystem}), ${selected.jumps} saltos.\n3. ${selected.strategy==='order'?'PUBLICA ORDEN DE VENTA':'VENDE A COMPRADORES'} a ${fmt(selected.sellPrice)} ISK/unidad. Ingresos: ${fmt(selected.revenue)} ISK.\nRESULTADO ESTIMADO: ${fmt(selected.netProfit)} ISK después de impuestos y del transporte configurado.\n${Number(selected.transportCost)===0?'Transporte no incluido.':''} Los precios pueden cambiar.`);
 return <div className="explorer"><div className="explorer-top"><div><p className="eyebrow">BUSCADOR DE OPORTUNIDADES / EVE ONLINE</p><h1>¿Qué puedo comprar aquí y vender con ganancia?</h1><p className="subhead">Indica la estación donde estás y EVEMI buscará compradores rentables en los mercados sincronizados.</p></div><button className="sync" onClick={run} disabled={loading}><RefreshCw size={15}/>{loading?'BUSCANDO...':'ACTUALIZAR ANÁLISIS'}</button></div>
 <div className="market-origin-station market-origin-primary">
   <div className="market-station-entry">
     <label htmlFor="station-source-query">ESTACIÓN ACTUAL — COMPRAR AQUÍ</label>
     <input id="station-source-query" placeholder="Escribe el sistema o la estación, por ejemplo Lanngisi" value={stationQuery} onChange={e=>{setStationQuery(e.target.value);setStationSelected(null);setData(null);setSelected(null)}}/>
     {stationSearching&&<small>Buscando estaciones con órdenes de venta sincronizadas…</small>}
     {stationSelected?<div className="market-station-current"><b>Estación seleccionada: {stationSelected.name}</b><span>{stationSelected.regionName}</span><button onClick={()=>{setStationSelected(null);setStationQuery('');setData(null);setSelected(null)}}>Cambiar</button></div>
     :stationOptions.length>0?<div className="market-station-results">{stationOptions.map(o=><button type="button" key={o.stationId} onClick={()=>{setStationSelected(o);setStationQuery(o.name);setStationOptions([]);setError('')}}><strong>{o.name}</strong><small>{o.regionName} · {o.ordersCount} artículos con órdenes</small></button>)}</div>
     :!stationSearching&&stationQuery.trim().length>=2&&<small>Si no aparece, prueba con el nombre del sistema o de otra estación sincronizada.</small>}
   </div>
   <p>El destino será cualquier estación con compradores dentro de las regiones sincronizadas. Solo se mostrarán operaciones con ganancia estimada positiva.</p>
 </div>
 <div className="explorer-filters explorer-filters-simple">
   <label>CAPITAL DISPONIBLE (ISK)<input type="number" min="1" value={capital} onChange={e=>setCapital(e.target.value)}/></label>
   <label>BODEGA GENERAL DISPONIBLE (m³)<input type="number" min="1" value={capacity} onChange={e=>setCapacity(e.target.value)}/><small>Venture: 50 m³ base. No incluyas la bodega minera para mercancías normales.</small></label>
   <label>CONTABILIDAD (ACCOUNTING)<select value={accountingLevel} onChange={e=>setAccountingLevel(e.target.value)}>{[0,1,2,3,4,5].map(level=><option key={level} value={level}>Nivel {level} · {(7.5*(1-0.11*level)).toFixed(3)}% impuesto</option>)}</select><small>Selecciona tu nivel real; 0 es el cálculo conservador.</small></label>
   <label>ORDENAR<select value={sort} onChange={e=>setSort(e.target.value)}><option value="profit">Máxima ganancia neta (ISK)</option><option value="investment">Menor inversión necesaria (ISK)</option><option value="roi">Máxima ganancia respecto a inversión (%)</option><option value="margin">Mayor margen (%)</option><option value="jumps">Menos saltos</option></select></label>
   <button className="filter-run" onClick={run} disabled={loading||!stationSelected}><Filter size={14}/> BUSCAR GANANCIAS</button>
 </div>
<div className="market-region-summary">
  <b>Base de datos comercial</b>
  <span>{regionSync.filter(r=>r.lastSuccessAt).length} de {regionSync.length||11} regiones con datos descargados</span>
  {regionSync.filter(r=>r.status==='running').map(r=><span key={r.regionId}>Actualizando {r.name}: {r.pagesDone}/{r.pageCount} páginas</span>)}
  {regionSync.filter(r=>r.status==='error').slice(0,2).map(r=><span className="market-sync-error" key={r.regionId}>Error en {r.name}: {r.error}</span>)}
  <small>Las oportunidades se calculan con el último lote regional completo. Si aún no hay datos, el worker está preparando los mercados.</small>
  <small>Rutas: {routeEngine?.ready?`mapa oficial SDE local (${fmt(routeEngine.systems)} sistemas y ${fmt(routeEngine.connections)} conexiones)`:'esperando el mapa SDE; respaldo ESI temporal'}.</small>
</div>
<div className="market-connection-status">
 <span className={apiState==='online'?'market-online':apiState==='error'?'market-offline':'market-checking'}>API local: {apiState==='online'?'conectada':apiState==='error'?'sin conexión':'comprobando...'}</span>
 <span className={esiState==='online'?'market-online':esiState==='error'?'market-offline':'market-checking'}>EVE ESI: {esiState==='online'?'conectada':esiState==='error'?'no disponible':'comprobando...'}</span>
 <button className="market-test-button" onClick={()=>{void checkConnections()}}>Verificar conexión</button>
 {esiState==='error'&&esiMessage&&<small>{esiMessage}</small>}
 </div>
 {(loading||scan)&&<div className="market-scan-status" role="status" aria-live="polite">
 <span>{loading?'Analizando mercado...':scan?.state==='error'?'Análisis interrumpido':'Último análisis'}</span>
 <b>{scan?.stage??'Iniciando consulta...'}</b>
 <small>Consultas por lotes: {scan?.fetchedBooks??0} · Combinaciones evaluadas: {scan?.analyzedPairs??0} · Operaciones rentables: {scan?.found??0}</small>
 {scan?.state==='error'&&scan?.error&&<small className="market-offline">Causa: {scan.error}</small>}
 </div>}
 {error&&<div className="opp-error"><b>No se pudo completar la búsqueda:</b> {error}. Comprueba ESI o los registros del contenedor API.</div>}{data?.coverage&&<div className="market-search-coverage">
  <strong><Route size={14}/> Cobertura de búsqueda ampliada</strong>
  {data.cache&&<span>{data.cache.hit?'⚡ Resultado reutilizado desde Redis':'Análisis nuevo sobre PostgreSQL'}</span>}
  <span>{data.coverage.uniqueItems} productos candidatos · {data.coverage.candidatePairs} comparaciones preseleccionadas · {data.diagnostics?.pairsAnalyzed??0} verificadas con órdenes reales</span>
  {data.coverage.truncated&&<small>El mercado ofrece más posibilidades que las {data.coverage.limit} combinaciones preseleccionadas. Se prioriza el criterio seleccionado, pero no se garantiza encontrar todas las oportunidades.</small>}
 </div>}
 <div className="explorer-state">{loading?<><LoaderCircle className="spin"/>Consultando PostgreSQL y comprobando rutas high-sec…</>:<><span className="live-dot"/> {data?.diagnostics?.itemsAnalyzed??0} artículos · {data?.diagnostics?.pairsAnalyzed??0} pares analizados · {rows.length} oportunidades mostradas</>}</div>{selected&&<Detail item={selected} copy={copy} close={()=>setSelected(null)} category={category} categoryLoading={categoryLoading}/>}
<div className="evemi-ai">
 <div className="evemi-ai-header">
  <div><b><BrainCircuit size={18}/> Análisis inteligente de oportunidades</b>
   <small>Compara hasta 12 resultados y comprueba otros compradores en PostgreSQL, sin consultar ESI.</small></div>
  <button type="button" disabled={loading||aiLoading||!rows.length||!stationSelected}
    onClick={()=>void analyzeWithAI()}>{aiLoading?<LoaderCircle className="spin" size={16}/>:<BrainCircuit size={16}/>}
    {aiLoading?'Evaluando compradores y modelo 7B…':'Analizar con IA'}</button>
 </div>
 {aiError&&<p className="pr-alert">{aiError}</p>}
 {aiAnalysis&&<div className="evemi-ai-result">
  <div className="evemi-ai-topline"><strong>Recomendación: {aiAnalysis.findings?.find((x:any)=>x.opportunity.typeId===aiAnalysis.interpretation?.recommendedTypeId)?.opportunity.name??'Revisar oportunidades'}</strong>
   <small>{aiAnalysis.provider==='ollama'?'Ollama · '+aiAnalysis.model:'Análisis matemático (IA no disponible)'}</small></div>
  <p>{aiAnalysis.interpretation?.reason}</p>
  <div className="evemi-ai-facts">{aiAnalysis.interpretation?.tradeoffs?.map((t:string,i:number)=><span key={i}>{t}</span>)}</div>
  <p className="evemi-ai-caution">{aiAnalysis.interpretation?.caution}</p>
  <details><summary>Ver compradores alternativos y cálculos</summary>
   {aiAnalysis.findings?.map((f:any,i:number)=><div className="evemi-ai-alternative" key={i}>
    <b>{f.opportunity.name} · {fmt(f.opportunity.quantity)} unidad(es) · {fmt(f.opportunity.netProfit)} ISK de utilidad prevista</b>
    <small>{f.fullQuantityAlternatives} estaciones alternativas rentables para toda la cantidad · Puntuación comparativa {f.score}</small>
    {f.alternatives?.length?f.alternatives.map((a:any,j:number)=><span key={j}>{a.station} ({a.system}) · {a.jumps} saltos desde origen · {fmt(a.estimatedProfit)} ISK de utilidad alternativa estimada</span>)
      :<span>No se encontró otra estación high-sec con demanda suficiente para vender toda la cantidad.</span>}
   </div>)}
   {aiAnalysis.warnings?.map((w:string,i:number)=><small key={i}>{w}</small>)}
  </details>
 </div>}
 </div>
<div className="explorer-table"><div className="explorer-row explorer-head"><span>PRODUCTO</span><span>COMPRAR EN</span><span>PRECIO</span><span>VENDER EN</span><span>PRECIO</span><span>CANTIDAD</span><span>GANANCIA NETA</span><span>MARGEN</span><span>SALTOS</span></div>{loading?<div className="explorer-empty"><LoaderCircle className="spin"/>Consultando datos sincronizados…</div>:rows.map((o:any)=><button className={`explorer-row ${selected===o?'selected':''}`} key={`${o.typeId}-${o.sourceLocation}-${o.targetLocation}`} onClick={()=>setSelected(o)}><span className="product"><img src={`https://images.evetech.net/types/${o.typeId}/icon?size=32`} onError={e=>(e.currentTarget.style.visibility='hidden')} /><b>{o.name}</b></span><span><b>{o.sourceStation}</b><small>{o.sourceSystem}</small></span><span>{fmt(o.buyPrice)}</span><span><b>{o.targetStation}</b><small>{o.targetSystem}</small></span><span>{fmt(o.sellPrice)}</span><span>{fmt(o.quantity)}</span><span className={o.netProfit>=0?'profit':'loss'}>{fmt(o.netProfit)}<small>ISK</small></span><span className={o.margin>=0?'profit':'loss'}>{o.margin.toFixed(1)}%</span><span className="jump"><Route size={13}/>{o.jumps}</span></button>)}{!loading&&!rows.length&&!error&&<div className="explorer-empty"><p>No se encontraron operaciones rentables entre las combinaciones analizadas. Prueba con más capital, mayor capacidad de bodega o una estación con más órdenes.</p><small>{data?.diagnostics?.notes?.join(' ')}</small></div>}</div>{data?.diagnostics&&!rows.length&&<Diagnostic d={data.diagnostics}/>} </div>
}
function Diagnostic({d}:{d:any}){return <div className="diagnostic"><b>Diagnóstico del análisis</b><span>Artículos: {d.itemsAnalyzed}</span><span>Pares: {d.pairsAnalyzed}</span><span>Sin origen: {d.excluded.noSourceOrders}</span><span>Sin destino: {d.excluded.noTargetOrders}</span><span>Sin profundidad: {d.excluded.noDepth}</span><span>Por seguridad: {d.excluded.security}</span><span>Por filtros: {d.excluded.filters}</span><span>Operaciones negativas: {d.excluded.negative}</span></div>}
function Detail({item,copy,close,category,categoryLoading}:{item:any;copy:()=>void;close:()=>void;category:Array<{name:string;groupId:number}>;categoryLoading:boolean}){
 const profit=Number(item.netProfit)||0;
 const jumps=Number(item.jumps)||0;
 const perJump=jumps>0?profit/jumps:null;
 const roi=Number(item.margin)||0;
 const totalVolume=Number(item.volumeM3);
 const unitVolume=Number(item.quantity)>0?totalVolume/Number(item.quantity):NaN;
 const knownVolume=Number.isFinite(totalVolume)&&totalVolume>0&&Number.isFinite(unitVolume);
 const positive=profit>0;
 const estimatedOrder=item.strategy==='order'||item.realizable===false;
 const verdict=!positive?'No conviene con estos precios':jumps===0?'Oportunidad local: revisa las órdenes':perJump!==null&&perJump<50000?'Ganancia baja para la distancia':'Ganancia potencial: revisa el tiempo y el riesgo';
 return <section className="explorer-detail">
   <div className="detail-head"><div><span className="eyebrow">GUÍA DE COMPRA Y VENTA</span><h2><img src={`https://images.evetech.net/types/${item.typeId}/icon?size=48`} alt=""/>{item.name}</h2></div><button onClick={close} aria-label="Cerrar detalle"><X size={16}/></button></div>
   <div className="trade-category-guide"><b><Route size={14}/> Dónde encontrarlo en el mercado de EVE (categorías en español)</b>
      {categoryLoading?<span>Buscando la ruta del catálogo…</span>:category.length>0?<span>{category.map(c=>marketCategorySpanish(c.name)).join('  ›  ')}</span>:<span>No hay una categoría disponible en el catálogo sincronizado.</span>}
      {category.some(c=>marketCategorySpanish(c.name)===c.name)&&<small>Algunos nombres se conservan en inglés cuando no hay traducción registrada.</small>}
   </div>
   <div className={`trade-verdict ${positive?'trade-verdict-positive':'trade-verdict-negative'}`}>
     <div><small>RESULTADO ESTIMADO</small><strong>{profit>0?'+':''}{fmt(profit)} ISK</strong><span>{verdict}</span></div>
     <div className="trade-verdict-metrics"><span>Retorno: <b>{roi.toFixed(1)}%</b></span><span>Distancia: <b>{jumps} saltos</b></span><span>Por salto: <b>{perJump===null?'Mismo sistema':`${fmt(perJump)} ISK`}</b></span></div>
   </div>
   <div className="trade-cargo-summary">
     <div><small>VOLUMEN POR UNIDAD</small><strong>{knownVolume?`${fmtVolume(unitVolume)} m³`:'No disponible'}</strong></div>
     <div><small>VOLUMEN TOTAL DE LA COMPRA</small><strong>{knownVolume?`${fmtVolume(totalVolume)} m³`:'No disponible'}</strong><span>{fmt(item.quantity)} unidades × {knownVolume?fmtVolume(unitVolume):'—'} m³</span></div>
   </div>
   <div className="trade-instructions">
     <div className="trade-step"><span className="trade-step-number">1</span><div><small>COMPRA</small><h3>{fmt(item.quantity)} unidades de {item.name}</h3><p>En <b>{item.sourceStation}</b> ({item.sourceSystem}).</p><p>Precio medio: <strong>{fmt(item.buyPrice)} ISK por unidad</strong>. Inversión: <strong>{fmt(item.investment)} ISK</strong>.</p>{knownVolume&&<p>Espacio necesario en bodega: <strong>{fmtVolume(totalVolume)} m³</strong> ({fmtVolume(unitVolume)} m³ por unidad).</p>}</div></div>
     <div className="trade-step"><span className="trade-step-number">2</span><div><small>TRANSPORTA</small><h3>Viaja a {item.targetSystem}</h3><p>Destino: <b>{item.targetStation}</b>.</p><p>Distancia de la ruta calculada: <strong>{jumps} saltos</strong>.</p></div></div>
     <div className="trade-step"><span className="trade-step-number">3</span><div><small>VENDE</small><h3>{estimatedOrder?'Publica una orden de venta':'Vende a las órdenes de compra existentes'}</h3><p>En <b>{item.targetStation}</b> ({item.targetSystem}).</p><p>Precio medio estimado: <strong>{fmt(item.sellPrice)} ISK por unidad</strong>. Ingreso total: <strong>{fmt(item.revenue)} ISK</strong>.</p></div></div>
   </div>
   <p className="trade-disclaimer">{estimatedOrder?'La venta requiere encontrar compradores; no hay garantía de tiempo ni de precio.':'Las órdenes de compra pueden cambiar o desaparecer antes de que llegues.'} {Number(item.transportCost)===0?'El cálculo NO incluye coste de transporte.':'El cálculo incluye un coste estimado de transporte.'} Una ruta high-sec no elimina el riesgo de ataques.</p>
   <details className="trade-calculations"><summary>Ver desglose de precios, impuestos y órdenes</summary><div className="detail-numbers"><Num label="Cantidad" value={fmt(item.quantity)}/><Num label="Inversión" value={`${fmt(item.investment)} ISK`}/><Num label="Ingresos" value={`${fmt(item.revenue)} ISK`}/><Num label="Impuestos y comisiones" value={`−${fmt(item.fees)} ISK`}/><Num label={Number(item.transportCost)>0?'Transporte estimado':'Transporte no incluido'} value={Number(item.transportCost)>0?`−${fmt(item.transportCost)} ISK`:'0 ISK (sin estimar)'}/><Num label="Ganancia estimada" value={`${fmt(profit)} ISK`} good={positive}/></div><div className="orders-used"><b>Órdenes utilizadas</b><span>Compra: {item.buyOrders?.length??0} nivel(es) · Venta: {item.sellOrders?.length??0} nivel(es)</span><small>Consulta: {item.updatedAt?new Date(item.updatedAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'No disponible'}</small></div></details>
   <button className="copy-plan" onClick={copy}><Copy size={15}/> COPIAR INSTRUCCIONES</button>
 </section>
}
function Num({label,value,good}:{label:string;value:string;good?:boolean}){return <div><small>{label}</small><b className={good?'profit':''}>{value}</b></div>}
