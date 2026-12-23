import { useEffect, useState } from 'react';
import { ArrowLeft, Folder, RefreshCw, Search } from 'lucide-react';
import './market-browser.css';

const API=import.meta.env.VITE_API_URL??'http://localhost:3001';
const number=(n:number|undefined|null)=>n==null?'—':new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(Number(n));
type Category={groupId:number;name:string;parentGroupId:number|null;directItems:number};
type Item={typeId:number;name:string;marketGroupId:number|null;volumeM3:number|null};
type Order={orderId:number;locationId:number;locationName:string;isBuyOrder:boolean;price:number;volumeRemain:number;issued:string};
type Region={regionId:number;name:string;slug:string;status:string;lastSuccessAt:string|null;ordersCount:number;pageCount:number;pagesDone:number;error:string|null};
async function json<T>(url:string):Promise<T>{const r=await fetch(url);if(!r.ok)throw Error(`API HTTP ${r.status}`);return r.json() as Promise<T>}
export default function MarketBrowser(){
 const [categories,setCategories]=useState<Category[]>([]);
 const [parent,setParent]=useState<number|null>(null);
 const [path,setPath]=useState<Array<{id:number|null;name:string}>>([{id:null,name:'Todas las categorías'}]);
 const [items,setItems]=useState<Item[]>([]);
 const [term,setTerm]=useState('');
 const [region,setRegion]=useState(10000002);
 const [regions,setRegions]=useState<Region[]>([]);
 const [selected,setSelected]=useState<Item|null>(null);
 const [books,setBooks]=useState<{buys:Order[];sells:Order[];sync:Region|null}|null>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [offset,setOffset]=useState(0);
 useEffect(()=>{
  let valid=true;
  const load=()=>json<{regions:Region[]}>(`${API}/api/sync/regions`).then(d=>{if(valid)setRegions(d.regions)}).catch(()=>{});
  void load();const t=setInterval(()=>void load(),15000);
  return()=>{valid=false;clearInterval(t)};
 },[]);
 useEffect(()=>{
  let valid=true;
  void json<{categories:Category[]}>(`${API}/api/market/categories${parent==null?'':`?parentId=${parent}`}`).then(r=>{if(valid)setCategories(r.categories)}).catch(()=>{if(valid)setCategories([])});
  return()=>{valid=false};
 },[parent]);
 useEffect(()=>{
  let valid=true;setLoading(true);setError('');
  const params=new URLSearchParams({limit:'40',offset:String(offset)});
  if(term.trim())params.set('q',term.trim());
  else if(parent!=null)params.set('groupId',String(parent));
  void json<{items:Item[]}>(`${API}/api/market/catalog?${params}`).then(d=>{if(valid)setItems(d.items)}).catch(e=>{if(valid)setError(String(e))}).finally(()=>{if(valid)setLoading(false)});
  return()=>{valid=false};
 },[parent,term,offset]);
 useEffect(()=>{
  let valid=true;setBooks(null);
  if(!selected)return;
  void json<{buys:Order[];sells:Order[];sync:Region|null}>(`${API}/api/market/orders/local?typeId=${selected.typeId}&regionId=${region}`)
    .then(d=>{if(valid)setBooks(d)}).catch(e=>{if(valid)setError(String(e))});
  return()=>{valid=false};
 },[selected,region]);
 const choose=(cat:Category)=>{setParent(cat.groupId);setPath(p=>[...p,{id:cat.groupId,name:cat.name}]);setOffset(0);setSelected(null);setTerm('')};
 const back=()=>{if(path.length<2)return;setPath(p=>p.slice(0,-1));setParent(path[path.length-2].id);setOffset(0);setSelected(null)};
 const current=regions.find(r=>r.regionId===region);
 const formatAge=(date:string|null|undefined)=>date?new Date(date).toLocaleString('es-CO'):'Todavía sin sincronizar';
 return <div className="market-browser">
  <div className="market-browser-header"><div><p className="eyebrow">MERCADO / DATOS ALMACENADOS</p><h1>Explorar mercado EVE</h1><p>Búsqueda manual por categorías: primero revisa dónde comprar y después dónde vender. Los datos vienen de PostgreSQL.</p></div></div>
  <div className="market-browser-toolbar">
   <label><Search size={16}/><input placeholder="Buscar naves, módulos, minerales..." value={term} onChange={e=>{setTerm(e.target.value);setOffset(0)}}/></label>
   <label>Mercado <select value={region} onChange={e=>setRegion(Number(e.target.value))}>{regions.map(r=><option key={r.regionId} value={r.regionId}>{r.name}</option>)}</select></label>
   <span className={current?.lastSuccessAt?'mb-ready':'mb-wait'}>{current?.status==='running'?'Sincronizando...':current?.lastSuccessAt?'Datos almacenados':'Sin datos aún'}</span>
  </div>
  <p className="market-browser-date">Última sincronización: {formatAge(current?.lastSuccessAt)}. {current?.ordersCount??0} órdenes · {current?.pagesDone??0}/{current?.pageCount??0} páginas. {current?.error&&<span>Último error: {current.error}</span>}</p>
  <div className="market-browser-panels">
    <aside className="mb-categories">
      <button className="mb-back" disabled={path.length<2} onClick={back}><ArrowLeft size={14}/> {path.at(-1)?.name??'Categorías'}</button>
      {categories.length===0&&<small>Sin subcategorías. Selecciona un producto de la lista.</small>}
      {categories.map(c=><button key={c.groupId} onClick={()=>choose(c)}><Folder size={14}/><span>{c.name}</span><small>{c.directItems||''}</small></button>)}
    </aside>
    <section className="mb-products">
      <h2>{term?'Resultados de búsqueda':path.at(-1)?.name}</h2>
      {loading?<p>Buscando productos…</p>:items.map(item=><button key={item.typeId} className={selected?.typeId===item.typeId?'mb-current':''} onClick={()=>setSelected(item)}>
        <img alt="" src={`https://images.evetech.net/types/${item.typeId}/icon?size=32`}/><span>{item.name}<small>#{item.typeId} · {item.volumeM3==null?'Volumen no disponible':`${number(item.volumeM3)} m³`}</small></span>
      </button>)}
      {!loading&&!items.length&&<p>No hay artículos con esos criterios.</p>}
      <div className="mb-pagination"><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-40))}>Anterior</button><span>{offset+1}–{offset+items.length}</span><button disabled={items.length<40} onClick={()=>setOffset(offset+40)}>Siguiente</button></div>
    </section>
    <section className="mb-orderbook">
      {error&&<p className="mb-error">{error}</p>}
      {!selected?<div className="mb-placeholder">Selecciona un artículo para consultar sus órdenes en la región elegida.</div>:<>
        <div className="mb-selected"><img alt="" src={`https://images.evetech.net/types/${selected.typeId}/icon?size=64`}/><div><small>ARTÍCULO SELECCIONADO</small><h2>{selected.name}</h2><span>{current?.name??'Región'} · órdenes públicas</span></div></div>
        {!books?<p>Cargando órdenes almacenadas…</p>:<div className="mb-book-columns">
          <OrderBook title="Vendedores · dónde comprar" orders={books.sells} kind="sell"/>
          <OrderBook title="Compradores · dónde vender" orders={books.buys} kind="buy"/>
        </div>}
        <p className="mb-note">Órdenes públicas del último lote completo sincronizado. Los precios pueden cambiar antes de operar. Las estructuras privadas no están incluidas.</p>
      </>}
    </section>
  </div>
  <div className="mb-sync-panel"><h2><RefreshCw size={17}/> Sincronización regional</h2><div>{regions.map(r=><div key={r.regionId} className="mb-sync-row"><span>{r.name}</span><strong className={r.lastSuccessAt?'mb-ready':'mb-wait'}>{r.status==='running'?`Descargando ${r.pagesDone}/${r.pageCount}`:r.lastSuccessAt?'Último lote disponible':'Pendiente'}</strong><small>{formatAge(r.lastSuccessAt)}</small></div>)}</div></div>
 </div>;
}
function OrderBook({title,orders,kind}:{title:string;orders:Order[];kind:'buy'|'sell'}){
 return <div className="mb-book"><h3 className={kind==='buy'?'mb-buy':'mb-sell'}>{title} ({orders.length})</h3>
   <div className="mb-book-head"><span>Precio ISK</span><span>Cantidad</span><span>Estación</span></div>
   {orders.map(o=><div className="mb-book-row" key={o.orderId}><span className={kind==='buy'?'mb-buy':'mb-sell'}>{number(o.price)}</span><span>{number(o.volumeRemain)}</span><span title={o.locationName}>{o.locationName}</span></div>)}
   {!orders.length&&<p>No hay órdenes públicas registradas.</p>}
 </div>;
}
