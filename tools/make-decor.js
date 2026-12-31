"use strict";
// Draws Decor.png / Decor_n.png (doors, windows, trapdoors and furniture) with the Studio's block generator, one render
// per material stacked by depth, as the tables are made. The pieces are in decor-boxes.json, in the cell order
// Data/Tiles/decor.json uses; boxes there are 0..1 in the art's frame (x toward the lower right, z toward the lower left).
//
//   node tools/make-decor.js <carpeta del proyecto Aura>
const path=require("path"),fs=require("fs");
const project=process.argv[2];
if(!project){console.error("uso: node tools/make-decor.js <proyecto Aura>");process.exit(1);}
const L=require("./block-lib.js");
const data=JSON.parse(fs.readFileSync(path.join(__dirname,"decor-boxes.json")));
// Surfaces come from the game's own Materials.png; only the ones it has no cell for are drawn here.
const M=L.materials(project);
const cloth=(d,l,s)=>L.faces(i=>L.speckle(d,l,{seed:s*10+i,spread:0.28}));
const TEX={
  oak:M(8,4), birch:M(5,4), pine:M(7,5), stone:M(2,2), rock:M(0,2), iron:M(0,6),
  red:M(3,0), blue:M(4,0), white:M(2,5), green:M(5,0), brown:M(6,0), clay:M(1,6), straw:M(2,1), glass:M(11,7),
  moss:L.faces(i=>L.speckle("#3e5a20","#86a640",{seed:i*7,spread:2})),
  petal:cloth("#c4507a","#f092b0",11), yellow:cloth("#c89a24","#f4d456",12),
  leaf:L.faces(i=>L.speckle("#244a18","#6c9c38",{seed:i*13,spread:2.6})),
};
const u=v=>Math.round(v*16*4)/4;
const COL=data.cols,N=data.sprites.length,rows=Math.ceil(N/COL);
const colorPx=new Uint8ClampedArray(COL*64*rows*64*4),normPx=new Uint8ClampedArray(colorPx.length);
data.sprites.forEach((boxes,n)=>{
  const byMat=new Map();
  for(const [[[x0,x1],[y0,y1],[z0,z1]],m] of boxes){
    if(!byMat.has(m))byMat.set(m,[]);
    // Engine z runs front-to-back, the other way from the art's Z.
    byMat.get(m).push({min:[u(x0),u(y0),u(1-z1)],max:[u(x1),u(y1),u(1-z0)]});
  }
  const layers=[...byMat].map(([m,b])=>{ if(!TEX[m])throw new Error("material "+m); return L.layer(b,TEX[m]); });
  const r=L.stack(layers);
  for(let y=0;y<64;y++){const at=((Math.floor(n/COL)*64+y)*COL*64+(n%COL)*64)*4;
    colorPx.set(r.color.subarray(y*256,y*256+256),at); normPx.set(r.normal.subarray(y*256,y*256+256),at);}
});
const tiles=path.join(project,"App","Content","Assets","Tiles");
fs.writeFileSync(path.join(tiles,"Decor.png"),L.encodePNG(colorPx,COL*64,rows*64));
fs.writeFileSync(path.join(tiles,"Decor_n.png"),L.encodePNG(normPx,COL*64,rows*64));
console.log(N,"sprites");
