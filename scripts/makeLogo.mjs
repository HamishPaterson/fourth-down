// Draws the Fourth Down logo: a 4 and half a football, which also reads as 4D.
// node scripts/makeLogo.mjs <folder> writes public/logo.svg, and the icon drawings to <folder> for exporting to PNG.
import fs from "node:fs";
const O="#FF6B1A",L="#FF9248",D="#C9460F",C="#FFF4E2",K="#14100C",BG="#15171C",B1="#9C4A1C",B2="#6B2E12",BH="#BC6430";
const J='stroke-linejoin="round" stroke-linecap="round"';
const p=(d,f,x="")=>`<path d="${d}" fill="${f}" ${x}/>`;
const ln=(d,c,w,x="")=>`<path d="${d}" stroke="${c}" stroke-width="${w}" fill="none" ${J} ${x}/>`;
const F="M35 0H59V90H38V61H0V44Z", H="M38 19.500 18.500 44H38Z";
const B="M64.500 0C93 0 112 21 119 45 112 69 93 90 64.500 90Z";
// the join is filled in, so the outside edge is one smooth line
const ALL=`<path d="${F}"/><path d="${B}"/><path d="M50 0H64.500V90H50Z"/>`;
const grp=(a,c,w)=>`<g fill="${c}" stroke="${c}" stroke-width="${w}" ${J}>${a}</g>`;
const sk=g=>`<g transform="translate(8 0) skewX(-10)">${g}</g>`;
let n=0;const clip=(d,a)=>{const id="f"+(++n);return `<clipPath id="${id}"><path d="${d}" clip-rule="evenodd"/></clipPath><g clip-path="url(#${id})">${a}</g>`};
const STRIPE="M96-4C105 26 105 64 96 94";
const laces=(c,w,h,x=[75.500,82,88.500])=>ln(`M${x[0]-5} 45H${x[2]+5}`+x.map(v=>`M${v} ${45-h}V${45+h}`).join(""),c,w);
const art=sk(grp(ALL,C,12.500)+grp(ALL,K,6)
 +clip(F+H,p("M-5-5H65V95H-5Z",D)+`<g transform="translate(-4.500 -5.500)">${p("M35-9H59V90H38V61H-9V44Z",O)}</g>`+ln("M60 1.200H35.600L.8 44.500",L,4.500))
 +clip(B,p("M60-5H125V95H60Z",B2)+p("M60-5H119V45C110 60 90 74 60 77Z",B1)+ln("M70 6.500C80 8 88 11.500 94 16.500",BH,3.200)+ln("M60 45H122",B2,2.200)+ln(STRIPE,C,7.500))
 +laces(C,3.600,7.500));
const tile=sk(p(F+H,K,'fill-rule="evenodd"')+`<mask id="tm"><path d="${B}" fill="#fff"/><g>${ln(STRIPE,"#000",5)}${laces("#000",4.200,8)}</g></mask><path d="${B}" fill="${K}" mask="url(#tm)"/>`);
// browser-tab size: fewer, thicker parts
const tiny=sk(grp(ALL,C,10)+grp(ALL,K,5)+p(F+H,O,'fill-rule="evenodd"')+p(B,B1)+clip(B,ln(STRIPE,C,9))+ln("M72 45H91M77.500 36V54M85.500 36V54",C,4.500));

// `size` is how much of the square the logo fills.
const icon=(a,size,bg)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${bg}"/><g transform="translate(50 50) scale(${size}) translate(-58.500 -45)">${a}</g></svg>`;
fs.writeFileSync(new URL("../public/logo.svg",import.meta.url),`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -7 137 104">${art}</svg>\n`);
const out=process.argv[2];
if(out)for(const [name,svg] of Object.entries({icon:icon(tile,.69,O),maskable:icon(tile,.5,O),tab:icon(tiny,.76,BG)}))fs.writeFileSync(`${out}/${name}.svg`,svg);
