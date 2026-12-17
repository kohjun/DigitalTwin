import type { Conditions } from "./session.ts";

// Same arrival window, triangular mean and turnover as edt_api/joinus.py.
// Unbounded waiting counts people outside too. It is not the simulated indoor queue.
export function arrivalLoad({guests,interval,desks=2}: Conditions) {
  const seconds=Math.ceil(guests*interval/60)*60;
  const service=(15+25+45)/3+3;
  const starts:number[]=[];
  let peak=0,head=0;
  for(let i=0;i<guests;i++){
    const arrival=i*seconds/guests;
    starts.push(Math.max(arrival,i<desks?0:starts[i-desks]+service));
    while(head<=i && starts[head]<=arrival+1e-8)head++;
    peak=Math.max(peak,i+1-head);
  }
  return {peak,minutes:seconds/60};
}
