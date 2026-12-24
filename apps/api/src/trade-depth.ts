// Pure, deterministic depth matcher for immediately executable market orders.
export function tradeDepth(typeId:number,name:string,sourceOrders:any[],targetOrders:any[],sourceLocation:number,targetLocation:number,options:{capital:number;units:number;strategy:string;tax:number;broker:number;transportPerJump:number;jumps:number;volume:number;capacity:number}){
  const asks=sourceOrders.filter(o=>!o.is_buy_order&&Number(o.location_id)===sourceLocation)
    .map(o=>({...o,left:Number(o.volume_remain)}))
    .filter(o=>o.left>0&&Number(o.price)>0).sort((a,b)=>Number(a.price)-Number(b.price));
  const targets=targetOrders.filter(o=>(options.strategy==='immediate'?o.is_buy_order:!o.is_buy_order)&&Number(o.location_id)===targetLocation)
    .map(o=>({...o,left:Number(o.volume_remain),filled:0}))
    .filter(o=>o.left>0&&Number(o.price)>0)
    .sort((a,b)=>options.strategy==='immediate'?Number(b.price)-Number(a.price):Number(a.price)-Number(b.price));
  if(!asks.length||!targets.length||options.volume<=0)return null;
  const maxUnits=Math.min(options.units,Math.floor(options.capacity/options.volume));
  if(maxUnits<1)return null;
  let i=0,j=0,cost=0,revenue=0,quantity=0;
  const buyUses:any[]=[],sellUses:any[]=[];
  let best:any=null;
  const consider=()=>{
    if(quantity<1)return;
    const fees=revenue*(options.strategy==='immediate'?options.tax:options.tax+options.broker);
    const transport=options.jumps*options.transportPerJump;
    const net=revenue-cost-fees-transport;
    if(!best||net>best.netProfit)best={
      typeId,name,sourceLocation,targetLocation,quantity,buyPrice:cost/quantity,sellPrice:revenue/quantity,
      investment:cost,revenue,grossProfit:revenue-cost,fees,transportCost:transport,netProfit:net,
      margin:cost?net/cost*100:0,jumps:options.jumps,volumeM3:quantity*options.volume,
      buyOrders:buyUses.map(x=>({...x})),sellOrders:sellUses.map(x=>({...x}))
    };
  };
  // Some buy orders require a minimum purchase. It can be satisfied using several
  // different sell orders, not necessarily one sell order at a single price.
  const canSatisfy=(bid:any,minUnits:number)=>{
    let funds=options.capital-cost,remaining=Math.min(bid.left,maxUnits-quantity);
    let units=0;
    for(let k=i;k<asks.length&&remaining>0;k++){
      const ask=asks[k],price=Number(ask.price);
      if(price>funds)break;
      const take=Math.min(ask.left,remaining,Math.floor(funds/price));
      if(take<=0)continue;
      units+=take;remaining-=take;funds-=take*price;
      if(units>=minUnits)return true;
    }
    return false;
  };
  while(i<asks.length&&j<targets.length&&quantity<maxUnits){
    const ask=asks[i],bid=targets[j];
    if(ask.left<=0){i++;continue}
    if(bid.left<=0){j++;continue}
    const minimum=options.strategy==='immediate'?Math.max(1,Math.min(Number(bid.min_volume??1),Number(bid.volume_remain))):1;
    const missing=Math.max(0,minimum-bid.filled);
    if(missing>0&&!canSatisfy(bid,missing)){j++;continue}
    const affordable=Math.floor((options.capital-cost)/Number(ask.price));
    const available=Math.min(ask.left,bid.left,maxUnits-quantity,affordable);
    if(available<=0){
      // Source asks are sorted from cheap to expensive. Nothing further is affordable.
      if(ask.left<=0){i++;continue}
      break;
    }
    cost+=available*Number(ask.price);
    revenue+=available*Number(bid.price);
    quantity+=available;
    ask.left-=available;bid.left-=available;bid.filled+=available;
    buyUses.push({orderId:ask.order_id,price:Number(ask.price),quantity:available,locationId:sourceLocation});
    sellUses.push({orderId:bid.order_id,price:Number(bid.price),quantity:available,locationId:targetLocation});
    if(bid.filled>=minimum||options.strategy!=='immediate')consider();
    if(ask.left<=0)i++;
    if(bid.left<=0)j++;
  }
  return best;
}

