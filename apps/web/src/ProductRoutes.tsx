import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, MapPin, Package, Route, Search, ShieldCheck, LoaderCircle, CheckCheck, RefreshCw } from 'lucide-react';
import { marketCategorySpanish } from './market-category-es';
import './product-routes.css';

const API=import.meta.env.VITE_API_URL??'http://localhost:3001';
type Category={groupId:number;name:string;directItems:number};
type Product={typeId:number;name:string;volumeM3:number|null;packagedVolumeVerified?:boolean};
type Location={systemId:number;stationId?:string;name:string;kind:'system'|'station'};
type Opportunity={
 sourceLocation:number;targetLocation:number;sourceRegionId:number;targetRegionId:number;sourceStation:string;targetStation:string;
 sourceSystem:string;targetSystem:string;pickupJumps:number;deliveryJumps:number;
 totalJumps:number;minimumSecurity:number;quantity:number;volumeM3:number;
 investment:number;buyPrice:number;sellPrice:number;fees:number;netProfit:number;
 margin:number;profitPerJump:number;pickupRoute:number[];deliveryRoute:number[];pickupRouteNames:string[];deliveryRouteNames:string[];
};
type Answer={item:{name:string;volume:number};origin:{name:string};
 opportunities:Opportunity[];evaluated:number;totalCandidates:number;totalProfitable:number;
 truncated:boolean;cacheHit:boolean;warnings:string[];coverage?:{mode:string;rank:string;limit:number;perSource:number;localRouting:boolean;reachablePickupSystems:number|null};performance?:{elapsedMs:number;shortlistMs:number;bookQueries:number;uniqueSourceBooks:number;uniqueDestinationBooks:number}};
const money=(n:number)=>new Intl.NumberFormat('es-CO',{maximumFractionDigits:0}).format(n);
const vol=(n:number)=>new Intl.NumberFormat('es-CO',{maximumFractionDigits:4}).format(n);
async function json<T>(url:string,signal?:AbortSignal):Promise<T>{
 const response=await fetch(url,{signal});
 if(!response.ok){let message='HTTP '+response.status;try{const body=await response.json();message=body.message??message}catch{}throw new Error(message)}
 return response.json() as Promise<T>;
}

function CategoryBranch({category,level,onSelect,selectedId}:{category:Category;level:number;onSelect:(item:Product)=>void;selectedId:number|null}){
 const [open,setOpen]=useState(false);
 const [groups,setGroups]=useState<Category[]>([]);
 const [items,setItems]=useState<Product[]>([]);
 const [offset,setOffset]=useState(0);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();
  setLoading(true);setError('');
  Promise.all([
   json<{categories:Category[]}>(`${API}/api/market/categories?parentId=${category.groupId}`,controller.signal),
   json<{items:Product[]}>(`${API}/api/market/catalog?groupId=${category.groupId}&limit=100&offset=${offset}`,controller.signal)
  ]).then(([a,b])=>{if(!controller.signal.aborted){setGroups(a.categories);setItems(current=>offset===0?b.items:[...current,...b.items])}})
    .catch(e=>{if(!controller.signal.aborted)setError(String(e))})
    .finally(()=>{if(!controller.signal.aborted)setLoading(false)});
  return()=>controller.abort();
 },[open,offset,category.groupId]);
 return <div className="pr-branch" style={{paddingLeft:level*10}}>
  <button className="pr-category" type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
   {open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}<Folder size={14}/>{marketCategorySpanish(category.name)}
   {category.directItems>0&&<small>{category.directItems}</small>}
  </button>
  {open&&<div>
   {error&&<small className="pr-alert">{error}</small>}
   {groups.map(group=><CategoryBranch key={group.groupId} category={group} level={level+1} onSelect={onSelect} selectedId={selectedId}/>)}
   {items.map(item=><button type="button" key={item.typeId} className={selectedId===item.typeId?'pr-item chosen':'pr-item'} onClick={()=>onSelect(item)}>
    <img src={`https://images.evetech.net/types/${item.typeId}/icon?size=32`} alt=""/>{item.name}
   </button>)}
   {items.length>=offset+100&&<button type="button" className="pr-more" onClick={()=>setOffset(v=>v+100)}>Ver más artículos</button>}
   {loading&&<small>Cargando catálogo…</small>}
  </div>}
 </div>;
}

export default function ProductRoutes({shipOnly=false}:{shipOnly?:boolean}={}){
 const [categories,setCategories]=useState<Category[]>([]);
 const [term,setTerm]=useState('');
 const [products,setProducts]=useState<Product[]>([]);
 const [selected,setSelected]=useState<Product|null>(null);
 const [locationText,setLocationText]=useState('');
 const [locations,setLocations]=useState<Location[]>([]);
 const [location,setLocation]=useState<Location|null>(null);
 const [capital,setCapital]=useState('1000000');
 const [capacity,setCapacity]=useState('50');
 const [accounting,setAccounting]=useState('0');
 const [costPerJump,setCostPerJump]=useState('0');
 const [sort,setSort]=useState('profit');
 const [depth,setDepth]=useState<'quick'|'wide'|'deep'>('wide');
 const [refreshJob,setRefreshJob]=useState<{id:string;typeId:number;sourceRegionId:number;targetRegionId:number;status:string;error?:string|null}|null>(null);
 const [answer,setAnswer]=useState<Answer|null>(null);
 const [pending,setPending]=useState(false);
 const [error,setError]=useState('');
 useEffect(()=>{
  void json<{categories:Category[]}>(`${API}/api/market/categories`)
   .then(d=>setCategories(shipOnly?d.categories.filter(c=>/^(ships|naves)$/i.test(c.name)):d.categories)).catch(e=>setError(String(e)));
 },[shipOnly]);
 useEffect(()=>{
  if(!term.trim()){setProducts([]);return}
  const controller=new AbortController();
  const timeout=setTimeout(()=>{
   void json<{items:Product[]}>(`${API}/${shipOnly?'ships/catalog':'market/catalog'}?q=${encodeURIComponent(term)}&limit=100`,controller.signal)
    .then(d=>setProducts(d.items)).catch(()=>{if(!controller.signal.aborted)setProducts([])});
  },300);
  return()=>{clearTimeout(timeout);controller.abort()};
 },[term,shipOnly]);
 useEffect(()=>{
  if(location||locationText.trim().length<2){setLocations([]);return}
  const controller=new AbortController();
  const timeout=setTimeout(()=>{
   void json<{locations:Location[]}>(`${API}/api/product-routes/locations?q=${encodeURIComponent(locationText)}`,controller.signal)
    .then(d=>setLocations(d.locations)).catch(()=>{if(!controller.signal.aborted)setLocations([])});
  },300);
  return()=>{clearTimeout(timeout);controller.abort()};
 },[locationText,location]);

 const choose=(item:Product)=>{setSelected(item);setAnswer(null);setError('')};
 const completeRoute=async(o:Opportunity)=>{
  if(!selected||refreshJob&&['queued','running'].includes(refreshJob.status))return;
  try{
   const response=await fetch(`${API}/api/product-routes/refresh`,{
     method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({typeId:selected.typeId,sourceRegionId:o.sourceRegionId,targetRegionId:o.targetRegionId})
   });
   const data=await response.json();
   if(!response.ok)throw new Error(data.message??'No se pudo solicitar la sincronización');
   setRefreshJob({id:data.id,status:data.status,typeId:selected.typeId,
     sourceRegionId:o.sourceRegionId,targetRegionId:o.targetRegionId});
  }catch(e){setError(e instanceof Error?e.message:String(e))}
 };
 useEffect(()=>{
  if(!refreshJob||!['queued','running'].includes(refreshJob.status))return;
  let active=true;
  const poll=async()=>{
   try{
    const data=await json<{status:string;error?:string|null}>(`${API}/api/product-routes/refresh/${refreshJob.id}`);
    if(!active)return;
    setRefreshJob(old=>old?.id===refreshJob.id?{...old,status:data.status,error:data.error}:old);
   }catch(e){if(active)setError(e instanceof Error?e.message:String(e))}
  };
  void poll();const timer=setInterval(()=>void poll(),2500);
  return()=>{active=false;clearInterval(timer)};
 },[refreshJob?.id,refreshJob?.status]);
 useEffect(()=>{
  if(refreshJob?.status!=='completed'&&refreshJob?.status!=='failed')return;
  if(refreshJob.status==='completed')void search();
  else setError(refreshJob.error??'No se pudo actualizar el producto');
  const timer=setTimeout(()=>setRefreshJob(null),4500);
  return()=>clearTimeout(timer);
 // Only react to terminal job status; do not retrigger when filters change.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[refreshJob?.id,refreshJob?.status]);
 const search=async()=>{
  if(!selected||!location)return;
  if(!(Number(capital)>0&&Number(capacity)>0&&Number(costPerJump)>=0)){
   setError('Introduce capital, capacidad y coste por salto válidos.');return;
  }
  setPending(true);setError('');setAnswer(null);
  try{
   const args=new URLSearchParams({
    typeId:String(selected.typeId),originSystemId:String(location.systemId),
    capital,capacity,salesTax:String(.075*(1-.11*Number(accounting))),
    transportPerJump:costPerJump,limit:'50',depth,ranking:sort,...(shipOnly?{shipOnly:'1'}:{})
   });
   setAnswer(await json<Answer>(`${API}/api/product-routes/search?${args}`));
  }catch(e){setError(e instanceof Error?e.message:String(e))}
  finally{setPending(false)}
 };
 // Selecting an item or a current location starts the analysis automatically.
 // A manual search button remains available after changing capital or cargo.
 useEffect(()=>{
  if(selected&&location&&Number(capital)>0&&Number(capacity)>0)void search();
 // Intentionally re-run only for a new item/location, not on every keystroke.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[selected?.typeId,location?.systemId]);
 const sorted=[...(answer?.opportunities??[])].sort((a,b)=>
  sort==='jumps'?a.totalJumps-b.totalJumps||b.netProfit-a.netProfit:
  sort==='perJump'?b.profitPerJump-a.profitPerJump:
  sort==='security'?b.minimumSecurity-a.minimumSecurity||a.totalJumps-b.totalJumps:b.netProfit-a.netProfit);
 return <div className="product-routes">
  <div className="pr-intro"><p className="eyebrow">COMERCIO / RUTAS POR PRODUCTO</p>
   <h1>{shipOnly?'Transporte y comercio de naves':'¿Dónde comprarlo y dónde venderlo?'}</h1>
   <p>{shipOnly?'Compara naves empaquetadas, verifica qué cabe en tu bodega y encuentra dónde comprarlas y revenderlas por rutas high-sec. Se utilizan los mismos datos y el mismo motor de EVEMI.':'Selecciona un producto y tu ubicación actual. EVEMI calculará el viaje de ida a recogerlo y el trayecto hasta el comprador, usando rutas completamente high-sec.'}</p>
  </div>
  <div className="pr-layout">
   <section className="pr-catalog">
    <h2><Package size={17}/> {shipOnly?'Naves por categorías':'Catálogo por categorías'}</h2>
    <label className="pr-search"><Search size={15}/><input value={term} placeholder="Buscar por nombre..." onChange={e=>setTerm(e.target.value)}/></label>
    <div className="pr-tree">
     {term.trim()?products.map(item=><button className={selected?.typeId===item.typeId?'pr-item chosen':'pr-item'} type="button" key={item.typeId} onClick={()=>choose(item)}><img alt="" src={`https://images.evetech.net/types/${item.typeId}/icon?size=32`}/>{item.name}</button>)
       :categories.map(c=><CategoryBranch key={c.groupId} category={c} level={0} onSelect={choose} selectedId={selected?.typeId??null}/>)}
     {term.trim()&&!products.length&&<small>No se encontraron {shipOnly?'naves':'productos'} en el catálogo sincronizado.</small>}
    </div>
   </section>
   <section className="pr-content">
    {shipOnly&&<p className="pr-ship-notice">Solo naves empaquetadas. La venta requiere una orden compradora vigente; no se incluyen naves ensambladas ni transporte en bahías de mantenimiento.</p>}
    <div className="pr-selected">
     {selected?<><img src={`https://images.evetech.net/types/${selected.typeId}/icon?size=64`} alt=""/><div><small>ARTÍCULO SELECCIONADO</small><h2>{selected.name}</h2><span>{shipOnly?'Volumen empaquetado registrado':'Volumen unitario'}: {selected.volumeM3?vol(Number(selected.volumeM3))+' m³':'Desconocido'}</span></div></>
       :<div><h2>Selecciona un artículo del catálogo</h2><p>La búsqueda utiliza las órdenes públicas ya sincronizadas en PostgreSQL.</p></div>}
    </div>
    <div className="pr-filters">
     <label className="pr-place">¿DÓNDE ESTÁS AHORA?
      <input value={locationText} placeholder="Sistema o estación (ej. Rens)" onChange={e=>{setLocationText(e.target.value);setLocation(null);setAnswer(null)}}/>
      {location&&<small className="pr-valid"><MapPin size={12}/> {location.kind==='station'?'Estación':'Sistema'} seleccionado: {location.name}</small>}
      {!location&&locations.length>0&&<div className="pr-location-results">{locations.map((x,i)=><button type="button" key={x.kind+String(x.systemId)+String(x.stationId??i)} onClick={()=>{setLocation(x);setLocationText(x.name);setLocations([])}}><MapPin size={13}/>{x.name}<small>{x.kind==='station'?'Estación':'Sistema'}</small></button>)}</div>}
     </label>
     <label>CAPITAL (ISK)<input type="number" min="1" value={capital} onChange={e=>setCapital(e.target.value)}/></label>
     <label>{shipOnly?'BODEGA PARA NAVES EMPAQUETADAS (m³)':'BODEGA (m³)'}<input type="number" min="0.001" step="any" value={capacity} onChange={e=>setCapacity(e.target.value)}/></label>
     <label>ACCOUNTING<select value={accounting} onChange={e=>setAccounting(e.target.value)}>{[0,1,2,3,4,5].map(x=><option key={x} value={x}>Nivel {x} · {(7.5*(1-.11*x)).toFixed(3)} %</option>)}</select></label>
     <label>COSTE POR SALTO (ISK)<input type="number" min="0" value={costPerJump} onChange={e=>setCostPerJump(e.target.value)}/></label>
     <label>ALCANCE DE BÚSQUEDA<select value={depth} onChange={e=>{setDepth(e.target.value as 'quick'|'wide'|'deep');setAnswer(null)}}><option value="quick">Rápida · hasta 1.200 parejas</option><option value="wide">Amplia · hasta 5.000 parejas</option><option value="deep">Profunda · hasta 12.000 parejas</option></select></label>
    </div>
    <div className="pr-actions"><div><ShieldCheck size={16}/> Solo rutas high-sec · Recogida + entrega</div><button type="button" disabled={!selected||!location||pending} onClick={()=>void search()}>{pending?<LoaderCircle size={16} className="spin"/>:<Route size={16}/>} Buscar rutas rentables</button></div>
    {error&&<p className="pr-alert">{error}</p>}
    {pending&&<div className="pr-empty">Calculando compras, ventas y saltos con órdenes reales…</div>}
    {!pending&&answer&&<>
     <div className="pr-summary"><strong>{answer.opportunities.length} rutas mostradas</strong><span>{answer.evaluated} parejas evaluadas · {answer.totalProfitable} rentables y seguras</span><span>{answer.cacheHit?'Caché de mercado':'Cálculo nuevo'}</span>{answer.performance&&<span>{(answer.performance.elapsedMs/1000).toFixed(1)} s calculados · {answer.performance.bookQueries} consultas a libros de órdenes</span>}</div>
     {answer.truncated&&<p className="pr-alert">La búsqueda {depth==='deep'?'profunda':depth==='wide'?'amplia':'rápida'} llegó a su límite de {money(answer.coverage?.limit??answer.totalCandidates)} parejas. Se muestran las mejores oportunidades evaluadas según el orden elegido; puedes aumentar el alcance para explorar más estaciones. No se garantiza cobertura exhaustiva.</p>}
     {answer.coverage&&<p className="pr-coverage">Preselección: hasta {answer.coverage.perSource} compradores por estación vendedora · {answer.coverage.localRouting?'Rutas calculadas localmente desde el mapa SDE':'Respaldo ESI (alcance reducido)'} · {answer.coverage.reachablePickupSystems??'—'} sistemas high-sec alcanzables.</p>}
     <div className="pr-sort"><label>Priorizar en la búsqueda <select value={sort} onChange={e=>{setSort(e.target.value);setAnswer(null)}}><option value="profit">Mayor ganancia neta</option><option value="jumps">Menos saltos en total</option><option value="perJump">Mayor ISK por salto</option><option value="security">Mayor seguridad mínima</option></select></label></div>
     {!sorted.length&&<div className="pr-empty">No se encontraron operaciones rentables con esas condiciones y rutas high-sec. Comprueba que el producto tenga órdenes y que la capacidad permita transportarlo.</div>}
     {sorted.map((o,i)=><article key={o.sourceLocation+'-'+o.targetLocation} className="pr-result">
      <div className="pr-result-top"><strong>Ruta {i+1}</strong><b>+{money(o.netProfit)} ISK</b><span>{o.totalJumps} saltos · {money(o.profitPerJump)} ISK/salto</span></div>
      {shipOnly&&<p className="pr-ship-result">{money(o.quantity)} nave(s) empaquetada(s) · {vol(o.volumeM3)} m³ · {money(o.netProfit/Math.max(1,o.volumeM3))} ISK/m³ · comprobar volumen y precio antes de viajar.</p>}
      <div className="pr-complete-action">
       <button type="button" disabled={Boolean(refreshJob&&['queued','running'].includes(refreshJob.status))}
        onClick={()=>void completeRoute(o)}>
        {refreshJob?.sourceRegionId===o.sourceRegionId&&refreshJob?.targetRegionId===o.targetRegionId
          ?refreshJob.status==='completed'?<CheckCheck size={15}/>:<RefreshCw size={15}/>
          :<CheckCheck size={15}/>}
        {refreshJob?.sourceRegionId===o.sourceRegionId&&refreshJob?.targetRegionId===o.targetRegionId
         ?refreshJob.status==='queued'?'Actualización pendiente'
          :refreshJob.status==='running'?'Sincronizando producto…'
          :refreshJob.status==='completed'?'Actualizado'
          :refreshJob.status==='failed'?'Error al actualizar':'Ruta terminada'
         :'Ruta terminada'}
       </button>
       <small>Actualiza únicamente este producto en las regiones de compra y venta.</small>
      </div>
      <div className="pr-route-legs">
       <div><small>0 · UBICACIÓN ACTUAL</small><strong>{location?.name??answer.origin.name}</strong></div>
       <div className="pr-leg"><Route size={15}/><b>{o.pickupJumps} saltos para recoger</b><small>High-sec</small></div>
       <div><small>1 · COMPRA EN</small><strong>{o.sourceStation}</strong><span>{o.sourceSystem}</span></div>
       <div className="pr-leg"><Route size={15}/><b>{o.deliveryJumps} saltos para entregar</b><small>High-sec</small></div>
       <div><small>2 · VENTA EN</small><strong>{o.targetStation}</strong><span>{o.targetSystem}</span></div>
      </div>
      <div className="pr-metrics">
       <span>Comprar <b>{money(o.quantity)} unidades</b> a <b>{money(o.buyPrice)} ISK/u</b></span>
       <span>Vender a <b>{money(o.sellPrice)} ISK/u</b></span>
       <span>Inversión <b>{money(o.investment)} ISK</b></span>
       <span>Carga <b>{vol(o.volumeM3)} m³</b></span>
       <span>Margen neto <b>{o.margin.toFixed(1)} %</b></span>
       <span>Seguridad mínima <b>{o.minimumSecurity.toFixed(1)}</b></span>
      </div>
      <details><summary>Ver recorrido por sistemas</summary>
       <p>Recogida: {o.pickupRouteNames.join(' → ')}</p>
       <p>Entrega: {o.deliveryRouteNames.join(' → ')}</p>
       <small>Rutas calculadas con conexiones high-sec; no eliminan el riesgo de ataques.</small>
      </details>
     </article>)}
     <div className="pr-notes">{answer.warnings.map((w,i)=><p key={i}>{w}</p>)}</div>
    </>}
   </section>
  </div>
 </div>;
}
