import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { ChevronDown, ChevronRight, Folder, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import './market-browser.css';

const API=import.meta.env.VITE_API_URL??'http://localhost:3001';
const number=(n:number|undefined|null)=>n==null?'—':new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(Number(n));
type Category={groupId:number;name:string;parentGroupId:number|null;directItems:number};
type Item={typeId:number;name:string;marketGroupId:number|null;volumeM3:number|null};
type Order={orderId:number;locationId:number;locationName:string;systemName:string;systemId:number;regionName:string;isBuyOrder:boolean;price:number;volumeRemain:number;issued:string;range:string|null;securityClass:string;expiresAt:string|null;jumps:number|null};
type Region={regionId:number;name:string;slug:string;status:string;lastSuccessAt:string|null;ordersCount:number;pageCount:number;pagesDone:number;error:string|null};
async function json<T>(url:string):Promise<T>{const r=await fetch(url);if(!r.ok)throw Error(`API HTTP ${r.status}`);return r.json() as Promise<T>}
export default function MarketBrowser(){
 const [categories,setCategories]=useState<Category[]>([]);
 const [parent,setParent]=useState<number|null>(null);
 const [items,setItems]=useState<Item[]>([]);
 const [term,setTerm]=useState('');
 const [selectedRegionIds,setSelectedRegionIds]=useState<number[]|null>(null);
 const [regionsOpen,setRegionsOpen]=useState(false);
 const [regions,setRegions]=useState<Region[]>([]);
 const [selected,setSelected]=useState<Item|null>(null); const [detail,setDetail]=useState<any>(null); const [highSecOnly,setHighSecOnly]=useState(false);
 const [books,setBooks]=useState<{buys:Order[];sells:Order[];sync:Region|null}|null>(null);
 const [booksLoading,setBooksLoading]=useState(false);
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
  void json<{categories:Category[]}>(`${API}/api/market/categories`).then(r=>{if(valid)setCategories(r.categories)}).catch(()=>{if(valid)setCategories([])});
  return()=>{valid=false};
 },[]);
 useEffect(()=>{
  let valid=true;setLoading(true);setError('');
  const params=new URLSearchParams({limit:'40',offset:String(offset)});
  if(term.trim())params.set('q',term.trim());
  else if(parent!=null)params.set('groupId',String(parent));
  void json<{items:Item[]}>(`${API}/api/market/catalog?${params}`).then(d=>{if(valid)setItems(d.items)}).catch(e=>{if(valid)setError(String(e))}).finally(()=>{if(valid)setLoading(false)});
  return()=>{valid=false};
 },[parent,term,offset]);
 useEffect(()=>{
  let valid=true;setBooks(null);setError('');
  if(!selected||selectedRegionIds?.length===0){setBooksLoading(false);return}
  setBooksLoading(true);
  const regionParams=selectedRegionIds===null?'regionId=0':`regionIds=${selectedRegionIds.join(',')}`;
  void Promise.all([json<any>(`${API}/api/items/${selected.typeId}`),json<{buys:Order[];sells:Order[];sync:Region|null}>(`${API}/api/market/orders/local?typeId=${selected.typeId}&${regionParams}&highSecOnly=${highSecOnly}`)])
    .then(([d,b])=>{if(valid){setDetail(d);setBooks(b)}})
    .catch(e=>{if(valid)setError(String(e))})
    .finally(()=>{if(valid)setBooksLoading(false)});
  return()=>{valid=false};
 },[selected,selectedRegionIds,highSecOnly]);
 const pickItem=(item:Item)=>{setSelected(item)};
 const synced=regions.filter(r=>r.lastSuccessAt);
 const checkedIds=selectedRegionIds??regions.map(r=>r.regionId);
 const chosen=regions.filter(r=>checkedIds.includes(r.regionId));
 const chosenSynced=chosen.filter(r=>r.lastSuccessAt);
 const toggleRegion=(id:number)=>{
  setSelectedRegionIds(current=>{
   const all=current??regions.map(r=>r.regionId);
   return all.includes(id)?all.filter(v=>v!==id):[...all,id];
  });
 };
 const selectionLabel=selectedRegionIds===null?'Todas las regiones':`${chosen.length} de ${regions.length} regiones`;

 const formatAge=(date:string|null|undefined)=>date?new Date(date).toLocaleString('es-CO'):'Todavía sin sincronizar';
 return <div className="market-browser">
  <div className="market-browser-header"><div><p className="eyebrow">MERCADO / DATOS ALMACENADOS</p><h1>Explorar mercado EVE</h1><p>Búsqueda manual por categorías: primero revisa dónde comprar y después dónde vender. Los datos vienen de PostgreSQL.</p></div></div>
  <div className="market-browser-toolbar">
    <div className="mb-region-filter">
      <button type="button" className="mb-region-trigger" aria-expanded={regionsOpen} onClick={()=>setRegionsOpen(v=>!v)}>
        <span>Regiones: <strong>{selectionLabel}</strong></span>{regionsOpen?<ChevronDown size={15}/>:<ChevronRight size={15}/>}
      </button>
      {regionsOpen&&<div className="mb-region-menu">
        <div className="mb-region-actions">
          <button type="button" onClick={()=>setSelectedRegionIds(null)}>Marcar todas</button>
          <button type="button" onClick={()=>setSelectedRegionIds([])}>Desmarcar todas</button>
        </div>
        <div className="mb-region-options">
          {regions.map(r=><label key={r.regionId}>
            <input type="checkbox" checked={checkedIds.includes(r.regionId)} onChange={()=>toggleRegion(r.regionId)}/>
            <span>{r.name}</span>
            <small className={r.lastSuccessAt?'mb-ready':'mb-wait'}>{r.lastSuccessAt?'Con datos':'Pendiente'}</small>
          </label>)}
        </div>
        <button type="button" className="mb-region-close" onClick={()=>setRegionsOpen(false)}>Listo</button>
      </div>}
    </div>
    <label className="mb-highsec"><input type="checkbox" checked={highSecOnly} onChange={e=>setHighSecOnly(e.target.checked)}/><ShieldCheck size={14}/> High-sec only</label>
    <span className={chosenSynced.length?'mb-ready':'mb-wait'}>{chosenSynced.length} regiones seleccionadas con datos</span>
  </div>
  <p className="market-browser-date">{selectedRegionIds?.length===0?'Selecciona al menos una región para ver órdenes.':`Comparando ${chosenSynced.length} regiones sincronizadas de ${chosen.length} seleccionadas. Las órdenes se ordenan por precio entre esos mercados.`}</p>
  <div className="market-browser-panels">
    <aside className="mb-categories">
      <div className="mb-aside-heading">CATÁLOGO DE EVE</div>
      <label className="mb-aside-search"><Search size={14}/><input placeholder="Buscar producto..." value={term} onChange={e=>{setTerm(e.target.value);setOffset(0);setParent(null)}}/></label>
      {term.trim().length>0
        ? <div className="mb-tree-search">
          <span className="mb-tree-label">RESULTADOS</span>
          {loading?<p>Buscando artículos…</p>:items.map(item=><button key={item.typeId} className={selected?.typeId===item.typeId?'mb-selected-item':''} onClick={()=>pickItem(item)}><img src={`https://images.evetech.net/types/${item.typeId}/icon?size=32`} alt=""/><span>{item.name}</span></button>)}
          {!loading&&!items.length&&<p>Sin resultados.</p>}
          <div className="mb-pagination"><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-40))}>Anterior</button><small>{offset+1}–{offset+items.length}</small><button disabled={items.length<40} onClick={()=>setOffset(offset+40)}>Siguiente</button></div>
        </div>
        : <div className="mb-tree" role="tree" aria-label="Categorías de productos de EVE">
          {categories.map(c=><CategoryNode key={c.groupId} category={c} level={0} selectedId={selected?.typeId??null} onPick={pickItem}/>)}
          {!categories.length&&<p>Esperando categorías del SDE…</p>}
        </div>}
    </aside>
    <section className="mb-orderbook">
      {error&&<p className="mb-error">{error}</p>}
      {!selected?<div className="mb-placeholder">Selecciona un artículo para ver vendedores y compradores de las regiones marcadas.</div>:<>
        <div className="mb-selected"><img alt="" src={`https://images.evetech.net/types/${selected.typeId}/icon?size=64`}/><div><small>{detail?.breadcrumb?.map((x:any)=>x.name).join(' / ')||'ARTÍCULO SELECCIONADO'}</small><h2>{detail?.name??selected.name}</h2><span>{selectionLabel} · {detail?.volumeM3??selected.volumeM3??'—'} m³ · órdenes públicas</span></div></div>
        {selectedRegionIds?.length===0?<p>Marca una o más regiones para consultar el mercado.</p>:booksLoading?<p>Cargando órdenes almacenadas…</p>:!books?<p>No hay órdenes disponibles para mostrar.</p>:<div className="mb-book-columns">
          <OrderBook title="Vendedores · dónde comprar" orders={books.sells} kind="sell"/>
          <OrderBook title="Compradores · dónde vender" orders={books.buys} kind="buy"/>
        </div>}
        <p className="mb-note">Se muestran hasta 200 órdenes de menor precio de venta y 200 de mayor precio de compra, únicamente entre las regiones marcadas y sincronizadas. Los precios pueden cambiar antes de operar. Las estructuras privadas no están incluidas.</p>
      </>}
    </section>
  </div>
  <div className="mb-sync-panel"><h2><RefreshCw size={17}/> Sincronización regional</h2><div>{regions.map(r=><div key={r.regionId} className="mb-sync-row"><span>{r.name}</span><strong className={r.lastSuccessAt?'mb-ready':'mb-wait'}>{r.status==='running'?`Descargando ${r.pagesDone}/${r.pageCount}`:r.lastSuccessAt?'Último lote disponible':'Pendiente'}</strong><small>{formatAge(r.lastSuccessAt)}</small></div>)}</div></div>
 </div>;
}
function CategoryNode({category,level,selectedId,onPick}:{category:Category;level:number;selectedId:number|null;onPick:(item:Item)=>void}){
 const [open,setOpen]=useState(false);
 const [children,setChildren]=useState<Category[]|null>(null);
 const [products,setProducts]=useState<Item[]>([]);
 const [offset,setOffset]=useState(0);
 const [busy,setBusy]=useState(false);
 const [failure,setFailure]=useState(false);
 useEffect(()=>{
  if(!open)return;
  let alive=true;
  setBusy(true);setFailure(false);
  Promise.all([
   json<{categories:Category[]}>(`${API}/api/market/categories?parentId=${category.groupId}`),
   json<{items:Item[]}>(`${API}/api/market/catalog?groupId=${category.groupId}&limit=100&offset=${offset}`)
  ]).then(([c,i])=>{if(alive){setChildren(c.categories);setProducts(i.items)}}).catch(()=>{if(alive)setFailure(true)}).finally(()=>{if(alive)setBusy(false)});
  return()=>{alive=false};
 },[open,category.groupId,offset]);
 return <div className="mb-tree-node" role="treeitem" aria-expanded={open} style={{'--tree-depth':level} as CSSProperties}>
  <button className="mb-tree-category" onClick={()=>setOpen(v=>!v)} aria-label={`${open?'Contraer':'Expandir'} ${category.name}`}>
    {open?<ChevronDown size={13}/>:<ChevronRight size={13}/>}<Folder size={14}/><span>{category.name}</span>
    {category.directItems>0&&<small>{category.directItems}</small>}
  </button>
  {open&&<div className="mb-tree-children" role="group">
    {busy&&<p>Abriendo…</p>}
    {failure&&<p>No se pudieron cargar los artículos.</p>}
    {children?.map(c=><CategoryNode key={c.groupId} category={c} level={level+1} selectedId={selectedId} onPick={onPick}/>)}
    {products.map(item=><button className={`mb-tree-product ${selectedId===item.typeId?'mb-selected-item':''}`} key={item.typeId} onClick={()=>onPick(item)}><img src={`https://images.evetech.net/types/${item.typeId}/icon?size=32`} alt=""/><span>{item.name}</span></button>)}
    {products.length===100&&<button className="mb-tree-more" onClick={()=>setOffset(v=>v+100)}>Ver más productos</button>}
    {!busy&&!failure&&children?.length===0&&products.length===0&&<small className="mb-tree-empty">Sin artículos catalogados</small>}
  </div>}
 </div>;
}

function OrderBook({title,orders,kind}:{title:string;orders:Order[];kind:'buy'|'sell'}){
 const [sort,setSort]=useState<'price'|'quantity'|'jumps'>('price');const sorted=[...orders].sort((a,b)=>{const av=sort==='price'?a.price:sort==='quantity'?a.volumeRemain:(a.jumps??999);const bv=sort==='price'?b.price:sort==='quantity'?b.volumeRemain:(b.jumps??999);return kind==='buy'?bv-av:av-bv});
 return <div className="mb-book"><div className="mb-book-title"><h3 className={kind==='buy'?'mb-buy':'mb-sell'}>{title} ({orders.length})</h3><label>Ordenar <select value={sort} onChange={e=>setSort(e.target.value as any)}><option value="price">Precio</option><option value="quantity">Cantidad</option><option value="jumps">Saltos</option></select></label></div>
   <div className="mb-book-head"><span>Precio ISK</span><span>Cantidad</span><span>Estación / estructura</span><span>Sistema</span><span>Región</span><span>Seguridad</span><span>Expira</span><span>Saltos</span>{kind==='buy'&&<span>Rango</span>}</div>
   {sorted.map(o=><div className="mb-book-row" key={o.orderId}><span className={kind==='buy'?'mb-buy':'mb-sell'}>{number(o.price)}</span><span>{number(o.volumeRemain)}</span><span title={o.locationName}>{o.locationName}</span><span>{o.systemName}</span><span>{o.regionName}</span><span className={o.securityClass==='high-sec'?'mb-buy':o.securityClass==='low-sec'?'mb-range':'mb-error'}>{o.securityClass}</span><span>{o.expiresAt?new Date(o.expiresAt).toLocaleDateString('es-CO'):'No disponible'}</span><span>{o.jumps??'—'}</span>{kind==='buy'&&<span>{o.range??'—'}</span>}</div>)}
   {!orders.length&&<p>No hay órdenes públicas registradas.</p>}
 </div>;
}
