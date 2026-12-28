import { query } from './db.js';

export type UniverseSystem={id:number;name:string;security:number};
export type UniverseLink={origin:number;destination:number};
export type SafeRoute={jumps:number;systems:number[];highSec:boolean;minimumSecurity:number};

type Graph={
 systems:Map<number,UniverseSystem>;
 neighbors:Map<number,number[]>;
 trees:Map<number,Map<number,number|null>>;
};
let cachedGraph:Graph|null=null;
let graphExpires=0;
let loading:Promise<Graph|null>|null=null;
const isHighSec=(security:number)=>Math.round(security*10)/10>=.5;

export function createUniverseGraph(systems:UniverseSystem[],links:UniverseLink[]):Graph{
 const known=new Map(systems.map(s=>[s.id,s]));
 const neighbors=new Map<number,number[]>();
 for(const link of links){
  if(!known.has(link.origin)||!known.has(link.destination))continue;
  if(!neighbors.has(link.origin))neighbors.set(link.origin,[]);
  neighbors.get(link.origin)!.push(link.destination);
 }
 return {systems:known,neighbors,trees:new Map()};
}

export function routeFromUniverseGraph(graph:Graph,from:number,to:number):SafeRoute{
 const source=graph.systems.get(from),target=graph.systems.get(to);
 if(!source||!target||!isHighSec(source.security)||!isHighSec(target.security)){
  return {jumps:0,systems:[],highSec:false,minimumSecurity:0};
 }
 let parents=graph.trees.get(from);
 if(!parents){
  parents=new Map<number,number|null>([[from,null]]);
  const queue=[from];
  // A single BFS from origin is reused for every destination on the same search.
  for(let head=0;head<queue.length;head++){
   const system=queue[head];
   for(const next of graph.neighbors.get(system)??[]){
    if(parents.has(next))continue;
    const entry=graph.systems.get(next);
    if(!entry||!isHighSec(entry.security))continue;
    parents.set(next,system);queue.push(next);
   }
  }
  graph.trees.set(from,parents);
 }
 if(!parents.has(to))return {jumps:0,systems:[],highSec:false,minimumSecurity:0};
 const path:number[]=[];
 for(let id:number|null=to;id!==null;id=parents.get(id)??null)path.push(id);
 path.reverse();
 return {systems:path,jumps:path.length-1,highSec:true,
  minimumSecurity:Math.min(...path.map(id=>graph.systems.get(id)!.security))};
}

async function loadGraph():Promise<Graph|null>{
 const count=await query<{systemCount:number;linkCount:number}>(`
   SELECT system_count AS "systemCount",link_count AS "linkCount"
   FROM eve_universe_graph_status WHERE id=1`);
 if(Number(count.rows[0]?.systemCount??0)<5000||Number(count.rows[0]?.linkCount??0)<8000)return null;
 const [s,l]=await Promise.all([
  query<{id:number;name:string;security:number}>(`
    SELECT system_id AS id,system_name AS name,security FROM eve_universe_systems`),
  query<{origin:number;destination:number}>(`
    SELECT origin_system_id AS origin,destination_system_id AS destination FROM eve_universe_links`)
 ]);
 return createUniverseGraph(s.rows,l.rows);
}

// Returns undefined only when the local graph hasn't yet been imported.
// A non-highsec or unreachable destination returns highSec:false, never a
// fabricated zero-jump route.
export async function localHighSecRoute(from:number,to:number):Promise<SafeRoute|undefined>{
 if(Date.now()>graphExpires){
  if(!loading)loading=loadGraph().catch(()=>null).finally(()=>{loading=null});
  cachedGraph=await loading;
  graphExpires=Date.now()+(cachedGraph?3_600_000:30_000);
 }
 if(!cachedGraph)return undefined;
 return routeFromUniverseGraph(cachedGraph,from,to);
}

// All high-security distances from one origin using the same cached BFS as
// localHighSecRoute. Useful to filter/rank market pickup stations in SQL.
export async function localHighSecDistances(origin:number):Promise<Map<number,number>|null>{
 const ready=await localHighSecRoute(origin,origin);
 if(ready===undefined||!cachedGraph)return null;
 if(!ready.highSec)return new Map();
 const parents=cachedGraph.trees.get(origin);
 if(!parents)return new Map();
 const distances=new Map<number,number>([[origin,0]]);
 // Parent pointers are guaranteed to point towards the BFS root.
 const depth=(id:number):number=>{
  const value=distances.get(id);if(value!==undefined)return value;
  const parent=parents.get(id);
  if(parent==null)return 0;
  const result=depth(parent)+1;distances.set(id,result);return result;
 };
 for(const id of parents.keys())depth(id);
 return distances;
}
