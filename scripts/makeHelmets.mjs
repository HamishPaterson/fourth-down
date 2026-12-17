// Draws each NFL team's helmet, turned a little towards you: shell, stripe and face mask colours only, from the
// owner's 2026 helmet photos. No team, league or maker logos on purpose: keep it that way. Teams whose real helmet is
// plain once the logo is off have a stripe in their second colour, so they can be told apart.
// Run after a change: node scripts/makeHelmets.mjs    writes public/helmets/<team>.svg, and none.svg for no team.
import { mkdirSync, writeFileSync } from "node:fs";
const SHELL="M362 154C362 112 344 78 312 50 280 26 234 16 188 18 140 21 94 46 60 88 30 126 14 168 16 208 18 256 34 304 50 350 100 358 180 376 258 398L268 392C254 384 250 376 252 362 254 344 262 334 274 328L288 312C268 296 250 288 246 268 244 244 250 220 258 202 266 186 280 176 300 172 322 166 344 160 362 154Z";
const R='stroke-linejoin="round" stroke-linecap="round"';
const st=(d,c,w,x="")=>`<path d="${d}" stroke="${c}" stroke-width="${w}" fill="none" ${R} ${x}/>`;
const stop=(a,c,o)=>`<stop offset="${a}" stop-color="${c}" stop-opacity="${o}"/>`;
const part=(h,i)=>parseInt(h.slice(i,i+2),16);
const light=(h)=>part(h,1)*.3+part(h,3)*.59+part(h,5)*.11;
const shade=(h,k)=>"#"+[1,3,5].map(i=>Math.round(k<0?part(h,i)*(1+k):part(h,i)+(255-part(h,i))*k).toString(16).padStart(2,"0")).join("");
// The stripe runs over the crown and widens towards the front.
const MID=[[40,118],[92,56],[146,33],[204,30],[258,43],[302,72],[331,108],[346,158]],HALF=[1,4,7,10,13,15,17,18];
function stripe(share){
 const pts=[];for(let i=0;i<MID.length-1;i++)for(let s=0;s<10;s++){const t=s/10,g=(k,q)=>{const a=(MID[i-1]??MID[i])[q],b=MID[i][q],c=MID[i+1][q],d=(MID[i+2]??MID[i+1])[q];return .5*(2*b+(c-a)*t+(2*a-5*b+4*c-d)*t*t+(3*b-a-3*c+d)*t**3)};pts.push([g(0,0),g(0,1),HALF[i]+(HALF[i+1]-HALF[i])*t])}
 pts.push([...MID.at(-1),HALF.at(-1)]);
 const side=(k)=>pts.map(([x,y,h],i)=>{const a=pts[Math.max(0,i-1)],b=pts[Math.min(pts.length-1,i+1)],dx=b[0]-a[0],dy=b[1]-a[1],n=Math.hypot(dx,dy);return [(x-dy/n*h*share*k).toFixed(1),(y+dx/n*h*share*k).toFixed(1)].join(" ")});
 return "M"+[...side(1),...side(-1).reverse()].join("L")+"Z"}
// Face mask, back bars first.
const MASK=[["M389 184C391 210 394 234 399 256",8],["M336 264C372 262 430 250 474 247",10],["M320 199C323 230 330 270 346 310 354 344 362 376 372 404",12],["M346 311C372 306 392 294 416 286 440 280 462 280 485 290",11],
 ["M318 197C350 190 396 178 424 168 440 160 432 140 412 141 376 150 336 162 300 173 272 178 262 190 256 208 248 234 244 250 246 268 250 286 270 292 285 310 300 320 328 316 346 311",13],
 ["M356 327C334 336 300 336 272 328 258 336 253 348 251 366 250 380 262 388 282 394 322 406 380 411 438 405 462 402 472 390 480 360 490 318 492 250 474 247",13]];
const bar=([d,w],c)=>st(d,shade(c,-.55),w)+`<g transform="translate(-.7 -1.3)">${st(d,c,w*.7)}</g><g transform="translate(-1.4 -3)">${st(d,shade(c,.55),w*.17,'opacity=".8"')}</g>`;
const tiger=["M120 40C80 80 62 140 66 200 68 230 74 250 84 268 60 250 48 220 46 190 44 140 62 90 96 50Z","M170 18C125 70 108 130 114 190 118 240 134 275 160 300 124 282 100 250 94 200 88 140 104 80 146 22Z","M222 18C176 66 158 120 164 176 168 222 186 258 214 290 176 270 150 236 144 186 138 130 156 74 198 16Z","M274 30C230 76 212 118 214 160 216 192 226 216 244 240 214 224 196 196 194 164 190 118 210 72 250 22Z","M320 60C282 96 262 124 260 152 260 164 262 172 268 182 248 172 240 160 240 144 242 116 266 84 302 46Z","M354 100C318 122 300 136 294 170 286 140 298 110 338 78Z","M34 290C50 310 90 330 140 340 110 344 70 340 44 330Z"].map(d=>`<path d="${d}" fill="#17181C"/>`).join("");
function helmet([shell,mask,stripes,extra]){
 const l=light(shell),white=l>200;
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 8 488 412"><defs><clipPath id="s"><path d="${SHELL}"/></clipPath>
<radialGradient id="a" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(222 92) rotate(-6) scale(175 120)">${stop(0,"#FFF",white?0:l<50?.36:.46)}${stop(.45,"#FFF",white?0:.15)}${stop(1,"#FFF",0)}</radialGradient>
<linearGradient id="o" x1="0" y1="0" x2="0" y2="1">${stop(.4,"#000",0)}${stop(1,"#000",white?.28:.44)}</linearGradient>
<radialGradient id="e" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(215 195) scale(212 205)">${stop(.64,"#000",0)}${stop(1,"#000",white?.3:.42)}</radialGradient>
<linearGradient id="g" x1="0" y1="1" x2="1" y2="0">${stop(0,"#FFF",.05)}${stop(1,"#FFF",.75)}</linearGradient>
<linearGradient id="i" x1="0" y1="0" x2="1" y2="0">${stop(0,"#0B0C10",1)}${stop(.6,"#22242C",1)}${stop(1,"#3A3D48",1)}</linearGradient></defs>
<path d="M262 186L352 154 378 162C390 210 382 270 356 312 352 346 342 378 322 398L262 396Z" fill="url(#i)"/>
<path d="M276 204C288 192 304 190 314 196 318 232 326 270 338 300 316 308 298 306 286 296 268 282 262 264 264 244Z" fill="#555964"/><path d="M276 204C288 192 304 190 314 196L318 224C300 222 280 232 266 250L264 244Z" fill="#7B808C" opacity=".7"/>
<path d="M272 338C290 342 312 342 326 338 324 360 314 380 298 390 280 388 262 382 260 368 260 354 264 344 272 338Z" fill="${shade(shell,-.25)}"/>
<path d="M50 346C100 356 180 374 262 396L256 412C186 398 110 378 58 368Z" fill="#ECEDF1"/><path d="M55 360C110 372 186 392 258 407L256 412C186 398 110 378 58 368Z" fill="#AEB2BD"/>
<path d="M356 112L392 102C400 112 404 124 404 136L362 152Z" fill="#E4E6EB"/><path d="M360 134L403 124 404 136 362 152Z" fill="#B4B8C2"/>
<g clip-path="url(#s)"><path d="${SHELL}" fill="${shell}"/>${extra??""}${stripes.map(([c,w])=>`<path d="${stripe(w)}" fill="${c}"/>`).join("")}
<path d="M236 236C196 220 130 214 22 236" fill="none" stroke="#000" stroke-width="2.4" opacity=".16"/><path d="M236 239C196 223 130 217 22 239" fill="none" stroke="#FFF" stroke-width="1.6" opacity=".16"/>
<path d="${SHELL}" fill="url(#a)"/><path d="${SHELL}" fill="url(#o)"/><path d="${SHELL}" fill="url(#e)"/>
<path d="M44 152C58 104 94 64 142 46 156 42 160 50 148 58 108 80 80 110 64 154 56 172 38 170 44 152Z" fill="url(#g)" opacity="${white?.9:.6}"/>
${l<70?st(SHELL,"#D9DCE6",8,'opacity=".5"'):""}</g>
<path d="M132 288C142 280 158 284 172 296L190 314C196 324 188 330 176 326L150 316C136 310 126 296 132 288Z" fill="#08090C" opacity=".85"/><path d="M150 317L177 327C186 329 192 326 191 319" fill="none" stroke="#FFF" stroke-width="2.4" opacity=".4" stroke-linecap="round"/>
<path d="M176 60C190 54 208 56 220 64 206 68 190 67 176 60Z" fill="#08090C" opacity=".6"/>
${MASK.map(b=>bar(b,mask)).join("")}
${[[268,206],[262,352]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="7" fill="#C9CCD4"/><circle cx="${x}" cy="${y}" r="3" fill="#4A4D57"/>`).join("")}</svg>\n`}
const W="#FFFFFF",WH="#F3F4F6",BK="#17181C",GY="#A0A6AE",BM="#34363F",one=(c)=>[[c,.8]],two=(a,b)=>[[a,1],[b,.5]],three=(a,b,c=a)=>[[a,1.1],[b,.72],[c,.3]];
// shell, face mask, stripes
const TEAMS={
 none:[BK,"#FF6B1A",one("#FF6B1A")],
 ARI:[WH,GY,one("#A3213F")], ATL:[BK,"#C3C7CD",one("#C0142F")], BAL:[BK,BM,one("#4B2BB0")], BUF:[WH,WH,three("#C60C30",W,"#0B3F94")],
 CAR:["#B4B9BE",BM,two(BK,"#0F8FD6")], CHI:["#0D1A33","#1F2E4F",one("#E8521A")], CIN:["#F4431A",BM,[],tiger], CLE:["#FF3F0D",WH,three("#3A2108",W)],
 DAL:["#A9B3BE",GY,three("#0A2A5E",W)], DEN:["#0C2146","#20345E",one("#FB5A1C")], DET:["#B7BDC3","#1273C8",three("#1273C8",W)], GB:["#FDB515","#22332C",three("#1C4A3B",W)],
 HOU:["#0A1A30","#1F2E48",one("#C8203C")], IND:[WH,GY,one("#0B3A82")], JAX:[BK,BM,two("#D7A22A","#0B7F92")], KC:["#E01B2F",WH,one("#FDB515")],
 LAC:[WH,"#FDB81E",two("#1488D4","#FDB81E")], LAR:["#0B3FA8","#1448B8",one("#FFC81A")], LV:["#B4B9BE",GY,one(BK)], MIA:[WH,WH,two("#0A929B","#F4641E")],
 MIN:["#4B2590",BM,one("#FFC62F")], NE:["#AEB4BA","#C8142F",two("#0C2548","#C8142F")], NO:["#C9AE78",BM,three(BK,W)], NYG:["#16307F",GY,one("#C01C36")],
 NYJ:["#0F5A3C",WH,one(W)], PHI:["#07505A",BM,two("#B4BBC1",BK)], PIT:[BK,BM,one("#FFB81C")], SEA:["#0C2146","#20345E",one("#69BE28")],
 SF:["#BD9C5E",GY,three("#B3131B",W)], TB:["#4A443F",BM,two("#D5161B","#F27A1D")], TEN:[WH,WH,three("#4B92DB","#C8142F","#4B92DB")], WSH:["#5E1618","#FFB81C",three("#FFB81C",W)],
};
const folder=new URL("../public/helmets/",import.meta.url);
mkdirSync(folder,{recursive:true});
for(const [code,team] of Object.entries(TEAMS))writeFileSync(new URL(`${code}.svg`,folder),helmet(team));
console.log(`${Object.keys(TEAMS).length} helmets drawn`);
