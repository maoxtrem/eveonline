import assert from 'node:assert/strict';
import test from 'node:test';
import { createUniverseGraph,routeFromUniverseGraph } from './universe-routes.js';
const graph=()=>createUniverseGraph([
 {id:1,name:'Origin',security:0.9},
 {id:2,name:'Secure A',security:0.5},
 {id:3,name:'Low-sec',security:0.2},
 {id:4,name:'Secure B',security:0.8},
 {id:5,name:'Destination',security:0.7},
 {id:6,name:'Disconnected',security:0.6}
],[
 {origin:1,destination:2},{origin:2,destination:1},
 {origin:2,destination:4},{origin:4,destination:2},
 {origin:4,destination:5},{origin:5,destination:4},
 {origin:1,destination:3},{origin:3,destination:1},
 {origin:3,destination:5},{origin:5,destination:3}
]);
test('high-sec route avoids the shorter low-security shortcut',()=>{
 const route=routeFromUniverseGraph(graph(),1,5);
 assert.deepEqual(route.systems,[1,2,4,5]);
 assert.equal(route.jumps,3);
 assert.equal(route.highSec,true);
 assert.equal(route.minimumSecurity,0.5);
});
test('routes from the same source do not need additional graph traversal',()=>{
 const g=graph();
 assert.deepEqual(routeFromUniverseGraph(g,1,2).systems,[1,2]);
 assert.deepEqual(routeFromUniverseGraph(g,1,5).systems,[1,2,4,5]);
 assert.deepEqual(routeFromUniverseGraph(g,1,1).systems,[1]);
});
test('never invents a route to an unreachable system',()=>{
 const result=routeFromUniverseGraph(graph(),1,6);
 assert.equal(result.highSec,false);
 assert.deepEqual(result.systems,[]);
});
test('rejects low-security origin and destination',()=>{
 const g=graph();
 assert.equal(routeFromUniverseGraph(g,3,5).highSec,false);
 assert.equal(routeFromUniverseGraph(g,1,3).highSec,false);
});
