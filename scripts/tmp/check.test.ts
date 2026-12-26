import { it } from "vitest";
import { solveLineup } from "../../src/lib/optimizer";
import { projectAll, bestWithPlayers, candidatesFor } from "../../src/lib/plan";
import { assumeStarters } from "../../src/lib/scoring";
import { pickStyles } from "../../src/lib/hit";
const P=["Goalkeeper","Defender","Midfielder","Forward"] as const;
const k:any={slots:[["Goalkeeper"],["Defender"],["Midfielder"],["Forward"],["Defender","Midfielder","Forward"]],cap:null,minInSeason:0,captainBonus:0.5};
it("random",()=>{let bad=0,inexact=0,maxNodes=0,n0=0;const E=[1,1,1.05,1.1,1.15,1.2,1.25,1.3];const t=Date.now();
while(Date.now()-t<30000){n0++;const c:any[]=[];for(let i=0;i<300;i++){const s=30+Math.random()*45;const pos=P[Math.random()<.1?0:1+Math.floor(Math.random()*3)];const m=1+Math.floor(Math.random()*4);for(let j=0;j<m;j++)c.push({id:i+"-"+j,player:"p"+i,positions:[pos],score:s,value:s*E[Math.floor(Math.random()*8)],cost:0,inSeason:true});}
const big=solveLineup(c,k,200),one=solveLineup(c,k,1),sub=solveLineup(c.filter(x=>+x.player.slice(1)<45),k,200);
if(!big.stats.exact||!one.stats.exact)inexact++;maxNodes=Math.max(maxNodes,big.stats.nodes);
if((sub.solutions[0]?.total??0)>big.solutions[0].total+1e-6||Math.abs(one.solutions[0].total-big.solutions[0].total)>1e-6)bad++;}
console.log("RANDOM",{n0,bad,inexact,maxNodes});},60000);
it.runIf(!!process.env.LIVE)("live",async()=>{
 const r=await fetch("https://sorare-lineup-builder-five.vercel.app/api/week?slug=football-1-5-jan-2027&u=nic-cariglia");
 const w:any=await r.json(); if(!w?.players){console.log("NO DATA",r.status,JSON.stringify(w).slice(0,200));return;}
 const g={...w,cards:w.cards.filter((c:any)=>c.rarity==="common")};
 const lb=w.leaderboards.find((l:any)=>l.rarityType==="common");
 const proj=assumeStarters(projectAll(g),g.players); const step=g.stepTargets?.set;
 console.log("LIVE step",step,"cards",g.cards.length);
 const inG=(f:(gm:any,p:any)=>boolean)=>new Set<string>(Object.values(g.players).filter((p:any)=>p.games.some((gm:any)=>lb.competitions.includes(gm.competitionSlug)&&f(gm,p))).map((p:any)=>p.slug));
 const day=(d:string)=>gm=>gm.date.startsWith(d) as any;
 const big3=/^(atletico-madrid|real-madrid|barcelona-barcelona)/;
 const show=(n:string,s:Set<string>)=>{const t=Date.now();const sols=bestWithPlayers(lb,g,proj,s,200);if(!sols){console.log(n,"none");return;}const st=pickStyles(sols,proj,lb.captainBonus,g.players,step)!;console.log(n,"max",sols[0].total.toFixed(1),"aggr",st.aggressive.mean.toFixed(1),(st.aggressive.chance*100).toFixed(0)+"%",sols[0].picks.map(c=>`${g.players[c.player].name} (${g.players[c.player].clubSlug.split("-")[0]} ${g.players[c.player].games[0].date.slice(8,10)}) ${c.value.toFixed(0)}`).join(", "),Date.now()-t,"ms");};
 for(const d of ["2027-01-01","2027-01-02","2027-01-03","2027-01-04"])show(d,inG((gm)=>gm.date.startsWith(d)));
 show("BIG3 matches",inG((gm,p)=>big3.test(p.clubSlug)||big3.test(gm.opponentSlug)));
 show("BIG3 Saturday only",inG((gm,p)=>gm.date.startsWith("2027-01-02")&&(big3.test(p.clubSlug)||big3.test(gm.opponentSlug))));
 show("WHOLE GW",inG(()=>true));
 const c=candidatesFor(lb,g.cards,g.players,proj,new Set());const s=solveLineup(c,{slots:lb.slots,cap:lb.cap,minInSeason:lb.minInSeason,captainBonus:lb.captainBonus},1);console.log("Tutta la GW view",s.solutions[0]?.total.toFixed(1),s.stats);
},320000);
