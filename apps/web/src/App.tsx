import { useState } from 'react';
import { TrendingUp, Sparkles, ShieldCheck, ChartNoAxesCombined, MapPinned } from 'lucide-react';
import Explorer from './Explorer';
import MarketBrowser from './MarketBrowser';
import ProductRoutes from './ProductRoutes';
import './styles.css';

export default function App(){
 const [section,setSection]=useState<'market'|'opportunities'|'product-routes'>('market');
 return <div className="app">
  <aside>
   <div className="brand"><div className="brand-mark"><Sparkles size={18}/></div><div><strong>EVE<span>MI</span></strong><small>MARKET INTELLIGENCE</small></div></div>
   <div className="workspace"><span>COMERCIO EN NEW EDEN</span></div>
   <nav>
    <button className={`nav ${section==='market'?'active':''}`} onClick={()=>setSection('market')}><ChartNoAxesCombined size={18}/><span>Explorar mercado</span>{section==='market'&&<i/>}</button>
    <button className={`nav ${section==='opportunities'?'active':''}`} onClick={()=>setSection('opportunities')}><TrendingUp size={18}/><span>Buscar ganancias</span>{section==='opportunities'&&<i/>}</button>
    <button className={`nav ${section==='product-routes'?'active':''}`} onClick={()=>setSection('product-routes')}><MapPinned size={18}/><span>Rutas por producto</span>{section==='product-routes'&&<i/>}</button>
   </nav>
   <div className="side-bottom"><div className="system"><ShieldCheck size={16}/><div><b>Precios sincronizados</b><small>Último lote completo de ESI</small></div></div></div>
  </aside>
  <main>
   <header><div><p className="eyebrow">EVE MARKET / <span>NEW EDEN</span></p><h1>{section==='market'?'Mercados de New Eden':section==='product-routes'?'Rutas rentables por producto':'Comercio rentable'}</h1></div></header>
   {section==='market'?<MarketBrowser/>:section==='product-routes'?<ProductRoutes/>:<Explorer/>}
   <footer>EVEMI · Órdenes públicas de EVE ESI · Comprueba la fecha de sincronización antes de comerciar</footer>
  </main>
 </div>;
}
