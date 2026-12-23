import { TrendingUp, Sparkles, ShieldCheck } from 'lucide-react';
import Explorer from './Explorer';
import './styles.css';

export default function App() {
  return <div className="app">
    <aside>
      <div className="brand"><div className="brand-mark"><Sparkles size={18}/></div><div><strong>EVE<span>MI</span></strong><small>MARKET INTELLIGENCE</small></div></div>
      <div className="workspace"><span>COMERCIO EN NEW EDEN</span></div>
      <nav><button className="nav active"><TrendingUp size={18}/><span>Comprar y vender</span><i/></button></nav>
      <div className="side-bottom"><div className="system"><ShieldCheck size={16}/><div><b>Precios ESI</b><small>Mercado público · no garantizados</small></div></div></div>
    </aside>
    <main>
      <header><div><p className="eyebrow">EVE MARKET / <span>NEW EDEN</span></p><h1>Comercio rentable</h1></div></header>
      <Explorer/>
      <footer>EVEMI · Precios indicativos obtenidos de órdenes públicas de EVE ESI</footer>
    </main>
  </div>;
}
