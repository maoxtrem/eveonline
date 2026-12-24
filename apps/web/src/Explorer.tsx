import { useEffect, useMemo, useState } from 'react';
import { Clipboard, Copy, Filter, LoaderCircle, Map, RefreshCw, Route, ShieldCheck, X } from 'lucide-react';
import './explorer.css';
const API=import.meta.env.VITE_API_URL??'http://localhost:3001'; const fmt=(n:number|undefined|null)=>n==null?'—':new Intl.NumberFormat('en-US',{maximumFractionDigits:0}).format(Number(n));
export default function Explorer(){
 const [mode,setMode]=useState<'hub'|'global'|'station'>('hub');const [origin,setOrigin]=useState('jita');const [strategy,setStrategy]=useState<'immediate'|'order'>('immediate');const [capital,setCapital]=useState('1000000');const [capacity,setCapacity]=useState('5000');const [minProfit,setMinProfit]=useState('0');const [minMargin,setMinMargin]=useState('5');const [transportPerJump,setTransportPerJump]=useState('0');const [destination,setDestination]=useState('all');const [sort,setSort]=useState('profit');const [onlyProfitable,setOnlyProfitable]=useState(true);const [data,setData]=useState<any>(null);const [selected,setSelected]=useState<any>(null);const [loading,setLoading]=useState(false);const [error,setError]=useState('');const [apiState,setApiState]=useState<'checking'|'online'|'error'>('checking');const [esiState,setEsiState]=useState<'checking'|'online'|'error'>('checking');const [esiMessage,setEsiMessage]=useState('');const [scan,setScan]=useState<any>(null);const [itemQuery,setItemQuery]=useState('');const [itemMatches,setItemMatches]=useState<Array<{typeId:number;name:string}>>([]);const [selectedType,setSelectedType]=useState<{typeId:number;name:string}|null>(null);const [catalog,setCatalog]=useState<any>(null);const [regionSync,setRegionSync]=useState<any[]>([]);const [stationQuery,setStationQuery]=useState('');const [stationOptions,setStationOptions]=useState<Array<{stationId:number;name:string;systemId:number;regionId:number;regionName:string;ordersCount:number}>>([]);const [stationSelected,setStationSelected]=useState<{stationId:number;name:string;systemId:number;regionName:string}|null>(null);const [stationSearching,setStationSearching]=useState(false);
 useEffect(()=>{
   const controller=new AbortController();
   if(itemQuery.trim().length<2){setItemMatches([]);return()=>controller.abort()}
   if(selectedType&&itemQuery===selectedType.name){setItemMatches([]);return()=>controller.abort()}
   const timer=setTimeout(()=>{fetch(`${API}/api/items/search?q=${encodeURIComponent(itemQuery.trim())}`,{signal:controller.signal}).then(r=>r.ok?r.json():[]).then(v=>setItemMatches(Array.isArray(v)?v:[])).catch(()=>{})},350);
   return()=>{clearTimeout(timer);controller.abort()}
 },[itemQuery,selectedType]);
 useEffect(()=>{
   const refresh=()=>fetch(`${API}/api/catalog/status`).then(r=>r.ok?r.json():null).then(setCatalog).catch(()=>{});
   void refresh();const timer=setInterval(()=>void refresh(),8000);
   return()=>clearInterval(timer);
 },[]);
 useEffect(()=>{
   const check=()=>fetch(`${API}/api/sync/regions`).then(r=>r.ok?r.json():{regions:[]}).then(d=>setRegionSync(d.regions??[])).catch(()=>{});
   void check();const timer=setInterval(()=>void check(),15000);
   return()=>clearInterval(timer);
 },[]);
 useEffect(()=>{
   if(mode!=='station'||stationSelected||stationQuery.trim().length<2){setStationOptions([]);setStationSearching(false);return}
   const controller=new AbortController();setStationSearching(true);
   const timer=setTimeout(()=>{
     fetch(`${API}/api/market/origin-stations?q=${encodeURIComponent(stationQuery.trim())}`,{signal:controller.signal})
       .then(async r=>{if(!r.ok)throw Error(`HTTP ${r.status}`);return r.json()})
       .then(d=>setStationOptions(d.stations??[]))
       .catch(()=>setStationOptions([]))
       .finally(()=>setStationSearching(false));
   },400);
   return()=>{clearTimeout(timer);controller.abort()};
 },[mode,stationQuery,stationSelected]);
 const checkConnections=async()=>{
   try{const r=await fetch(`${API}/health`);setApiState(r.ok?'online':'error')}catch{setApiState('error')}
   try{const r=await fetch(`${API}/api/esi/status`);if(!r.ok)throw Error(`HTTP ${r.status}`);const info=await r.json();setEsiState(info.state==='online'?'online':'error');setEsiMessage(info.message??'')}catch(e){setEsiState('error');setEsiMessage(e instanceof Error?e.message:'Sin respuesta')}
 };
 useEffect(()=>{void checkConnections();const timer=setInterval(()=>{void checkConnections()},30000);return()=>clearInterval(timer)},[]);
 const run=async()=>{
   if(mode==='station'&&!stationSelected){setError('Selecciona una estación de origen de la lista antes de buscar oportunidades.');return}
   setLoading(true);setError('');setScan(null);
   const scanId=`market-${Date.now()}-${Math.floor(Math.random()*100000)}`;
   let timer:ReturnType<typeof setInterval>|undefined;
   const poll=async()=>{try{const response=await fetch(`${API}/api/explorer/status?scanId=${encodeURIComponent(scanId)}`);if(response.ok)setScan(await response.json())}catch{}};
   try{
     const p=new URLSearchParams({mode,origin,capital,capacity,minProfit,minMargin,strategy,destinations:destination==='all'?(mode==='station'?'all':'jita,amarr,dodixie,rens,hek'):destination,...(mode==='station'&&stationSelected?{originStationId:String(stationSelected.stationId)}:{}),includeLosses:'false',transportPerJump,scanId,...(selectedType?{itemId:String(selectedType.typeId)}:{})});
     timer=setInterval(()=>{void poll()},1200);
     const r=await fetch(`${API}/api/explorer?${p}`);
     if(!r.ok){let message=`Error HTTP ${r.status} al consultar el mercado`;try{const body=await r.json();if(typeof body.message==='string'){if(body.message.includes('Invalid enum value')&&body.message.includes('hub'))message='El backend está ejecutando una versión antigua que no admite el origen hub. Actualiza main y recrea el contenedor API con docker compose up -d --force-recreate api';else message+=`: ${body.message}`}}catch{}throw Error(message)}
     const next=await r.json();
     setData(next);setSelected(next.opportunities?.find((o:any)=>o.netProfit>0&&o.margin>=Number(minMargin))??null);
     await poll();
   }catch(e){setError(e instanceof Error?e.message:'Error inesperado');setData(null);setSelected(null);await poll()}
   finally{if(timer)clearInterval(timer);setLoading(false);void checkConnections()}
 };
 useEffect(()=>{if(mode!=='station')void run()},[mode,origin,strategy]);
 const rows=useMemo(()=>[...(data?.opportunities??[])].filter(o=>!onlyProfitable||o.netProfit>0).sort((a,b)=>sort==='margin'?b.margin-a.margin:sort==='jumps'?a.jumps-b.jumps:b.netProfit-a.netProfit),[data,sort,onlyProfitable]);
 const copy=()=>selected&&navigator.clipboard?.writeText(`COMPRA Y VENTA: ${selected.name}\n1. COMPRA ${fmt(selected.quantity)} unidades en ${selected.sourceStation} (${selected.sourceSystem}) a ${fmt(selected.buyPrice)} ISK/unidad. Inversión: ${fmt(selected.investment)} ISK.\n2. TRANSPORTA hasta ${selected.targetStation} (${selected.targetSystem}), ${selected.jumps} saltos.\n3. ${selected.strategy==='order'?'PUBLICA ORDEN DE VENTA':'VENDE A COMPRADORES'} a ${fmt(selected.sellPrice)} ISK/unidad. Ingresos: ${fmt(selected.revenue)} ISK.\nRESULTADO ESTIMADO: ${fmt(selected.netProfit)} ISK después de impuestos y del transporte configurado.\n${Number(selected.transportCost)===0?'Transporte no incluido.':''} Los precios pueden cambiar.`);
 return <div className="explorer"><div className="explorer-top"><div><p className="eyebrow">TRADE FINDER / REAL ESI ORDERS</p><h1>Dónde comprar y vender</h1><p className="subhead">Busca qué comprar en la estación donde estás y dónde venderlo con ganancia. También puedes comparar los centros comerciales principales.</p></div><button className="sync" onClick={run}><RefreshCw size={15}/>{loading?'SCANNING':'REFRESH MARKET'}</button></div><div className="market-catalog-panel">
  <div className="market-item-search"><label htmlFor="market-item-search">BUSCAR PRODUCTO EN EL CATÁLOGO</label>
    <input id="market-item-search" placeholder="Escribe un objeto (por ejemplo, Tritanium o Rifter)" value={itemQuery} onChange={e=>{setItemQuery(e.target.value);setSelectedType(null)}}/>
    {itemMatches.length>0&&<div className="market-item-results">{itemMatches.map(t=><button type="button" key={t.typeId} onClick={()=>{setSelectedType(t);setItemQuery(t.name);setItemMatches([])}}>{t.name}<small>#{t.typeId}</small></button>)}</div>}
  </div>
  {selectedType&&<button className="market-clear-item" onClick={()=>{setSelectedType(null);setItemQuery('');setItemMatches([])}}>Quitar filtro: {selectedType.name} ×</button>}
  <div className="market-catalog-info">
    <b>Catálogo EVE: {catalog?.catalogSize??0} artículos indexados</b>
    <span>{catalog?.state==='running'? `Sincronizando catálogo SDE: ${catalog.processed??0} registros procesados`:catalog?.state==='complete'?'Catálogo SDE sincronizado':catalog?.state==='error'? `Error SDE: ${catalog.error??'desconocido'}`:'Catálogo local disponible; se ampliará mediante SDE'}</span>
    <button onClick={async()=>{try{await fetch(`${API}/api/catalog/sync`,{method:'POST'});}catch{}}}>Actualizar catálogo</button>
  </div>
</div>
<div className="explorer-filters">
  <label>COMPRAR EN<select value={mode==='station'?'custom':origin} onChange={e=>{if(e.target.value==='custom'){setMode('station')}else{setOrigin(e.target.value);setMode('hub')}}} disabled={mode==='global'}><option value="custom">Mi estación actual (buscar)</option><option value="jita">Jita IV-4</option><option value="amarr">Amarr VIII</option><option value="dodixie">Dodixie IX-20</option><option value="rens">Rens VI-8</option><option value="hek">Hek VIII-12</option></select></label>
  <label>DESTINO<select value={destination} onChange={e=>setDestination(e.target.value)}><option value="all">Todos los mercados consultados</option><option value="jita">Jita — The Forge</option><option value="dodixie">Dodixie</option><option value="amarr">Amarr</option><option value="rens">Rens</option><option value="hek">Hek</option><option value="lonetrek">Lonetrek</option><option value="the citadel">The Citadel</option><option value="essence">Essence</option><option value="verge vendor">Verge Vendor</option><option value="everyshore">Everyshore</option><option value="tash-murkon">Tash-Murkon</option></select></label>
  <label>CAPITAL ISK<input value={capital} onChange={e=>setCapital(e.target.value)}/></label>
  <label>BODEGA m³<input value={capacity} onChange={e=>setCapacity(e.target.value)}/></label>
  <label>ORDENAR<select value={sort} onChange={e=>setSort(e.target.value)}><option value="profit">Mayor ganancia</option><option value="margin">Mayor margen</option><option value="jumps">Menos saltos</option></select></label>
  <label style={{display:"flex",alignItems:"center",gap:8,whiteSpace:"nowrap"}}><input type="checkbox" checked={onlyProfitable} onChange={e=>setOnlyProfitable(e.target.checked)}/>Solo ganancias</label><button className="filter-run" onClick={run}><Filter size={14}/> BUSCAR PRODUCTOS</button>
</div>
{mode==='station'&&<div className="market-origin-station">
  <div className="market-station-entry">
    <label htmlFor="station-source-query">ESTACIÓN EN LA QUE ESTÁS</label>
    <input id="station-source-query" placeholder="Escribe el sistema o estación, por ejemplo Lanngisi" value={stationQuery} onChange={e=>{setStationQuery(e.target.value);setStationSelected(null)}}/>
    {stationSearching&&<small>Buscando estaciones con órdenes de venta sincronizadas…</small>}
    {stationSelected?<div className="market-station-current"><b>Origen seleccionado: {stationSelected.name}</b><span>Región: {stationSelected.regionName} · ID: {stationSelected.stationId}</span><button onClick={()=>{setStationSelected(null);setStationQuery('')}}>Cambiar estación</button></div>
    :stationOptions.length>0?<div className="market-station-results">{stationOptions.map(o=><button key={o.stationId} onClick={()=>{setStationSelected(o);setStationQuery(o.name);setStationOptions([])}}><strong>{o.name}</strong><small>{o.regionName} · {o.ordersCount} artículos con órdenes</small></button>)}</div>
    :!stationSearching&&stationQuery.trim().length>=2&&<small>Sin coincidencias entre las estaciones con datos sincronizados. Escribe el nombre exacto del sistema o parte del nombre de la estación.</small>}
  </div>
  <p>Se comprarán productos solo en esta estación y se buscarán compradores en los mercados sincronizados. No necesitas comenzar en Jita.</p>
</div>}
<details className="explorer-advanced"><summary>Opciones avanzadas de mercado</summary><div className="explorer-filters">
  <label>COBERTURA<select value={mode} onChange={e=>setMode(e.target.value as 'hub'|'global'|'station')}><option value="hub">Centro comercial elegido</option><option value="station">Mi estación actual</option><option value="global">Comparar estaciones de los 5 mercados (global parcial)</option></select></label>
  <label>ESTRATEGIA<select value={strategy} onChange={e=>setStrategy(e.target.value as 'immediate'|'order')}><option value="immediate">Vender a compradores existentes</option><option value="order">Publicar orden de venta (estimado)</option></select></label>
  <label>TRANSPORTE (ISK POR SALTO)<input type="number" min="0" value={transportPerJump} onChange={e=>setTransportPerJump(e.target.value)}/><small>0 = coste no incluido</small></label><label>BENEFICIO MÍNIMO<input value={minProfit} onChange={e=>setMinProfit(e.target.value)}/></label><label>MARGEN MÍNIMO (%)<input type="number" min="0" value={minMargin} onChange={e=>setMinMargin(e.target.value)}/></label>
  <button className="filter-run" onClick={run}>APLICAR</button>
</div></details><div className="market-region-summary">
  <b>Base de datos comercial</b>
  <span>{regionSync.filter(r=>r.lastSuccessAt).length} de {regionSync.length||11} regiones con datos descargados</span>
  {regionSync.filter(r=>r.status==='running').map(r=><span key={r.regionId}>Actualizando {r.name}: {r.pagesDone}/{r.pageCount} páginas</span>)}
  {regionSync.filter(r=>r.status==='error').slice(0,2).map(r=><span className="market-sync-error" key={r.regionId}>Error en {r.name}: {r.error}</span>)}
  <small>Las oportunidades se calculan con el último lote regional completo. Si aún no hay datos, el worker está preparando los mercados.</small>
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
 <small>Conjuntos de órdenes consultados: {scan?.fetchedBooks??0} · Pares evaluados: {scan?.analyzedPairs??0} · Operaciones detectadas: {scan?.found??0}</small>
 {scan?.state==='error'&&scan?.error&&<small className="market-offline">Causa: {scan.error}</small>}
 </div>}
 {error&&<div className="opp-error"><b>No se pudo completar la búsqueda:</b> {error}. Comprueba ESI o los registros del contenedor API.</div>}<div className="explorer-state">{loading?<><LoaderCircle className="spin"/>Consultando PostgreSQL y comprobando rutas high-sec…</>:<><span className="live-dot"/> {data?.diagnostics?.itemsAnalyzed??0} artículos · {data?.diagnostics?.pairsAnalyzed??0} pares analizados · {rows.length} oportunidades mostradas</>}</div>{selected&&<Detail item={selected} copy={copy} close={()=>setSelected(null)}/>}
<div className="explorer-table"><div className="explorer-row explorer-head"><span>PRODUCTO</span><span>COMPRAR EN</span><span>PRECIO</span><span>VENDER EN</span><span>PRECIO</span><span>CANTIDAD</span><span>GANANCIA NETA</span><span>MARGEN</span><span>SALTOS</span></div>{loading?<div className="explorer-empty"><LoaderCircle className="spin"/>Consultando datos sincronizados…</div>:rows.map((o:any)=><button className={`explorer-row ${selected===o?'selected':''}`} key={`${o.typeId}-${o.sourceLocation}-${o.targetLocation}`} onClick={()=>setSelected(o)}><span className="product"><img src={`https://images.evetech.net/types/${o.typeId}/icon?size=32`} onError={e=>(e.currentTarget.style.visibility='hidden')} /><b>{o.name}</b></span><span><b>{o.sourceStation}</b><small>{o.sourceSystem}</small></span><span>{fmt(o.buyPrice)}</span><span><b>{o.targetStation}</b><small>{o.targetSystem}</small></span><span>{fmt(o.sellPrice)}</span><span>{fmt(o.quantity)}</span><span className={o.netProfit>=0?'profit':'loss'}>{fmt(o.netProfit)}<small>ISK</small></span><span className={o.margin>=0?'profit':'loss'}>{o.margin.toFixed(1)}%</span><span className="jump"><Route size={13}/>{o.jumps}</span></button>)}{!loading&&!rows.length&&!error&&<div className="explorer-empty"><p>No se encontraron operaciones con los filtros actuales. Desmarca «Solo ganancias» para incluir operaciones con pérdida y revisar los precios reales.</p><small>{data?.diagnostics?.notes?.join(' ')}</small></div>}</div>{data?.diagnostics&&!rows.length&&<Diagnostic d={data.diagnostics}/>} </div>
}
function Diagnostic({d}:{d:any}){return <div className="diagnostic"><b>Diagnóstico del análisis</b><span>Artículos: {d.itemsAnalyzed}</span><span>Pares: {d.pairsAnalyzed}</span><span>Sin origen: {d.excluded.noSourceOrders}</span><span>Sin destino: {d.excluded.noTargetOrders}</span><span>Sin profundidad: {d.excluded.noDepth}</span><span>Por seguridad: {d.excluded.security}</span><span>Por filtros: {d.excluded.filters}</span><span>Operaciones negativas: {d.excluded.negative}</span></div>}
function Detail({item,copy,close}:{item:any;copy:()=>void;close:()=>void}){
 const profit=Number(item.netProfit)||0;
 const jumps=Number(item.jumps)||0;
 const perJump=jumps>0?profit/jumps:null;
 const roi=Number(item.margin)||0;
 const positive=profit>0;
 const estimatedOrder=item.strategy==='order'||item.realizable===false;
 const verdict=!positive?'No conviene con estos precios':jumps===0?'Oportunidad local: revisa las órdenes':perJump!==null&&perJump<50000?'Ganancia baja para la distancia':'Ganancia potencial: revisa el tiempo y el riesgo';
 return <section className="explorer-detail">
   <div className="detail-head"><div><span className="eyebrow">GUÍA DE COMPRA Y VENTA</span><h2><img src={`https://images.evetech.net/types/${item.typeId}/icon?size=48`} alt=""/>{item.name}</h2></div><button onClick={close} aria-label="Cerrar detalle"><X size={16}/></button></div>
   <div className={`trade-verdict ${positive?'trade-verdict-positive':'trade-verdict-negative'}`}>
     <div><small>RESULTADO ESTIMADO</small><strong>{profit>0?'+':''}{fmt(profit)} ISK</strong><span>{verdict}</span></div>
     <div className="trade-verdict-metrics"><span>Retorno: <b>{roi.toFixed(1)}%</b></span><span>Distancia: <b>{jumps} saltos</b></span><span>Por salto: <b>{perJump===null?'Mismo sistema':`${fmt(perJump)} ISK`}</b></span></div>
   </div>
   <div className="trade-instructions">
     <div className="trade-step"><span className="trade-step-number">1</span><div><small>COMPRA</small><h3>{fmt(item.quantity)} unidades de {item.name}</h3><p>En <b>{item.sourceStation}</b> ({item.sourceSystem}).</p><p>Precio medio: <strong>{fmt(item.buyPrice)} ISK por unidad</strong>. Inversión: <strong>{fmt(item.investment)} ISK</strong>.</p></div></div>
     <div className="trade-step"><span className="trade-step-number">2</span><div><small>TRANSPORTA</small><h3>Viaja a {item.targetSystem}</h3><p>Destino: <b>{item.targetStation}</b>.</p><p>Distancia de la ruta calculada: <strong>{jumps} saltos</strong>.</p></div></div>
     <div className="trade-step"><span className="trade-step-number">3</span><div><small>VENDE</small><h3>{estimatedOrder?'Publica una orden de venta':'Vende a las órdenes de compra existentes'}</h3><p>En <b>{item.targetStation}</b> ({item.targetSystem}).</p><p>Precio medio estimado: <strong>{fmt(item.sellPrice)} ISK por unidad</strong>. Ingreso total: <strong>{fmt(item.revenue)} ISK</strong>.</p></div></div>
   </div>
   <p className="trade-disclaimer">{estimatedOrder?'La venta requiere encontrar compradores; no hay garantía de tiempo ni de precio.':'Las órdenes de compra pueden cambiar o desaparecer antes de que llegues.'} {Number(item.transportCost)===0?'El cálculo NO incluye coste de transporte.':'El cálculo incluye un coste estimado de transporte.'} Una ruta high-sec no elimina el riesgo de ataques.</p>
   <details className="trade-calculations"><summary>Ver desglose de precios, impuestos y órdenes</summary><div className="detail-numbers"><Num label="Cantidad" value={fmt(item.quantity)}/><Num label="Inversión" value={`${fmt(item.investment)} ISK`}/><Num label="Ingresos" value={`${fmt(item.revenue)} ISK`}/><Num label="Impuestos y comisiones" value={`−${fmt(item.fees)} ISK`}/><Num label={Number(item.transportCost)>0?'Transporte estimado':'Transporte no incluido'} value={Number(item.transportCost)>0?`−${fmt(item.transportCost)} ISK`:'0 ISK (sin estimar)'}/><Num label="Ganancia estimada" value={`${fmt(profit)} ISK`} good={positive}/></div><div className="orders-used"><b>Órdenes utilizadas</b><span>Compra: {item.buyOrders?.length??0} nivel(es) · Venta: {item.sellOrders?.length??0} nivel(es)</span><small>Consulta: {item.updatedAt?new Date(item.updatedAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'No disponible'}</small></div></details>
   <button className="copy-plan" onClick={copy}><Copy size={15}/> COPIAR INSTRUCCIONES</button>
 </section>
}
function Num({label,value,good}:{label:string;value:string;good?:boolean}){return <div><small>{label}</small><b className={good?'profit':''}>{value}</b></div>}
