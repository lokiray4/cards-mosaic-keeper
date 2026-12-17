'use strict';
const match = require('./matcher.cjs');
const clamp = (x,lo,hi) => Math.max(lo,Math.min(hi,x));

// Global brightness, two color differences, then a two-by-three local contrast map.
function describe({data,info}, x=0,y=0,w=info.width,h=info.height) {
  const blocks = [], mean = [0,0,0];
  for (let r=0;r<3;r++) for(let c=0;c<2;c++) {
    let red=0, green=0, blue=0;
    for (let j=0;j<12;j++) for (let i=0;i<12;i++) {
      const col = x+Math.floor((c+(i+.5)/12)*w/2);
      const row = y+Math.floor((r+(j+.5)/12)*h/3);
      const p = 3*(row*info.width+col);
      red+=data[p]; green+=data[p+1]; blue+=data[p+2];
    }
    red/=144; green/=144; blue/=144;
    const block = [.27*red+.62*green+.11*blue,.73*(red-green),.73*((red+green)/2-blue)];
    for (let k=0;k<3;k++) mean[k]+=block[k]/6;
    blocks.push(...block);
  }
  return mean.concat(blocks.map((v,k)=>(v-mean[k%3])*(k%3===0 ? .22 : .10)));
}

// Each occupied row spans the entire canvas. Landscape images receive wider cells.
// Varying the last few row counts also handles a prime number of originals.
function arrange(tiles,photo) {
  const {width,height} = photo.info;
  const groups = [[],[],[]];
  for (const t of tiles) groups[t.aspect<.86 ? 0 : t.aspect>1.16 ? 2 : 1].push(t);
  const weights = groups.map(group => {
    const sorted=group.map(t=>t.aspect).sort((a,b)=>a-b);
    return clamp(sorted[Math.floor(sorted.length/2)] || 1, .35, 2.8);
  });
  const sum = groups.reduce((s,a,k)=>s+a.length*weights[k],0);
  const n = clamp(Math.round(Math.sqrt(sum*height/width)),1,tiles.length);
  const rows = Array.from({length:n},()=>({load:0,slots:[]}));
  for (const k of [2,1,0]) {
    // Spread the rarer orientations along the full height, even in a sparse grid.
    const count = groups[k].length;
    const offset = Math.floor(n*.38*k);
    const order = Array.from({length:n},(_,i)=>i);
    if (count<n) {
      const chosen = new Set(Array.from({length:count},(_,j)=>(Math.floor((j+.5)*n/count)+offset)%n));
      order.sort((a,b)=>Number(chosen.has(b))-Number(chosen.has(a)));
    }
    for (let i=0;i<count;i++) {
      let row=rows[order[0]];
      for(const j of order) if(rows[j].load<row.load-1e-8)row=rows[j];
      row.slots.push(k);
      row.load+=weights[k];
    }
  }
  const cells=[], bands=rows.map(r=>Math.pow(r.load,-.65));
  const total=bands.reduce((s,v)=>s+v,0);
  let accumulated=0,y=0;
  rows.forEach((row,r)=>{
    accumulated+=bands[r];
    const bottom=Math.round(height*accumulated/total);
    // Interleave wider cells. Their horizontal position shifts from row to row.
    const counts=[0,0,0];
    for(const k of row.slots) counts[k]++;
    const used=[0,0,0];
    const order=row.slots.map(k=>({k,key:(((used[k]++) + .5)/counts[k]+k*r*.381966)%1}));
    order.sort((a,b)=>a.key-b.key);
    let span=0,x=0;
    for (const {k} of order) {
      span+=weights[k];
      const right=Math.round(width*span/row.load);
      const w=right-x,h=bottom-y;
      if (w<4 || h<4) throw Error('Cells too small. Increase --long-edge.');
      const ft=describe(photo,x,y,w,h);
      ft[0]=119+(ft[0]-123)*.73;
      ft[1]*=.85; ft[2]*=.9;
      cells.push({x,y,w,h,k,ft});
      x=right;
    }
    y=bottom;
  });
  groups.forEach((tiles,k)=>{
    if(!tiles.length) return;
    const subset=cells.filter(g=>g.k===k);
    const ids=match(subset,tiles);
    subset.forEach((g,i)=>{g.tile=tiles[ids[i]];});
  });
  return cells;
}

function strength(regions,x,y) {
  let effect=0;
  for (let i=0;i<regions.length;i++) {
    const zone=regions[i];
    const d2=((x-zone[0])/zone[2])**2+((y-zone[1])/zone[3])**2;
    if(d2>=1)continue;
    const t=Math.min(1,(1-Math.sqrt(d2))/.48);
    effect=Math.max(effect,zone[4]*t*t*(3-2*t));
  }
  return effect;
}

async function render(cells,photo,regions,getTile) {
  const {width,height}=photo.info, portrait=photo.data;
  const raw=Buffer.alloc(width*height*3,13);
  const density=clamp((Math.sqrt(cells.length)-10)/21,0,1);
  for(const {x,y,w,h,tile} of cells) {
    const bounds={width:Math.floor(w*.944),height:Math.floor(h*.955),fit:'inside'};
    const {data,info}=await getTile(tile,bounds);
    const tx=x+Math.floor((w-info.width)/2), ty=y+Math.floor((h-info.height)/2);
    if (tx<x || ty<y || info.channels!==3) throw Error('Invalid tile bounds for '+tile.name);
    const stride=info.width*3;
    for(let row=0;row<info.height;row++)
      data.copy(raw,((ty+row)*width+tx)*3,row*stride,(row+1)*stride);

    const [l,a,b]=tile.ft;
    const green=l-.27*a/.73-.11*(a*.5-b)/.73;
    const rgb=[green+a/.73,green,green+(a*.5-b)/.73];
    for(let j=y;j<y+h;j++) for(let i=x;i<x+w;i++) {
      const idx=3*(j*width+i);
      const focus=strength(regions,(i+.5)/width,(j+.5)/height);
      const border=i<tx || j<ty || i>=tx+info.width || j>=ty+info.height;
      // Keep some tile texture even on the face. Roll off extreme tones smoothly.
      const detailWeight=(.48+.11*density)*(1-.72*focus)*(border ? .82 : 1);
      const colorWeight=(.31+.15*density)*(1-.8*focus);
      const light=.27*portrait[idx]+.62*portrait[idx+1]+.11*portrait[idx+2];
      const card=.27*raw[idx]+.62*raw[idx+1]+.11*raw[idx+2];
      for(let k=0;k<3;k++) {
        const target=light*.923+10+(portrait[idx+k]-light)*.89+focus*3;
        const color=l+(rgb[k]-l)*(.80-.29*focus);
        const contrast=card-l+.86*((raw[idx+k]-card)-(rgb[k]-l));
        let value=target+(color-target)*colorWeight+contrast*detailWeight;
        if(value<38)value=38*Math.exp((value-38)/38);
        if(value>222)value=254-32*Math.exp((222-value)/32);
        raw[idx+k]=Math.round(value);
      }
    }
  }
  return raw;
}
module.exports = {describe,arrange,render};
