"use strict";
// Draws the medieval pieces (furniture, doors, windows, stick walls, storage, stone pieces, torches) into Furniture.png /
// Furniture_n.png, below its hand-drawn rows, with the Studio's block generator: one render per material stacked by depth.
// The pieces are in medieval-boxes.json, in the cell order Data/Tiles/furniture.json uses from row BASE_ROWS down;
// boxes there are 0..1 in the art's frame (x toward the lower right, z toward the lower left).
//
//   node tools/make-medieval.js <carpeta del proyecto Aura>
const path=require("path"),fs=require("fs");
const project=process.argv[2];
if(!project){console.error("uso: node tools/make-medieval.js <proyecto Aura>");process.exit(1);}
const L=require("./block-lib.js");
const data=JSON.parse(fs.readFileSync(path.join(__dirname,"medieval-boxes.json")));
// Every surface is a cell of the game's own Materials.png, so furniture reads as the same stuff as the world around it.
const M=L.materials(project);
const CELLS={
  oak:[8,4], oak_d:[9,2], birch:[5,4], birch_d:[10,2], pine:[7,5], pine_d:[11,2], willow:[11,5], willow_d:[2,3],
  fungal:[3,3], fungal_d:[4,3], oak_bark:[0,4], birch_bark:[3,4], pine_bark:[6,3], willow_bark:[7,3], fungal_bark:[5,3],
  iron:[0,6], gold:[2,6], rope:[1,5], red:[3,0], blue:[4,0], green:[5,0], brown:[6,0], violet:[7,0], white:[2,5],
  clay:[1,6], straw:[2,1], ember:[3,1], rock:[0,2], rock_d:[8,3],
  stone:[0,2], stone_d:[8,3], marble:[9,3], marble_d:[10,3], granite:[11,3], granite_d:[6,6],
  basalt:[7,6], basalt_d:[8,6], sandstone:[9,6], sandstone_d:[10,6],
};
const TEX=Object.fromEntries(Object.entries(CELLS).map(([k,[c,r]])=>[k,M(c,r)]));
const u=v=>Math.round(v*16*4)/4;
const COL=data.cols,N=data.sprites.length,rows=Math.ceil(N/COL);
const colorPx=new Uint8ClampedArray(COL*64*rows*64*4),normPx=new Uint8ClampedArray(colorPx.length);
data.sprites.forEach((boxes,n)=>{
  const byMat=new Map();
  for(const [[[x0,x1],[y0,y1],[z0,z1]],m] of boxes){
    const b={min:[u(x0),u(y0),u(1-z1)],max:[u(x1),u(y1),u(1-z0)]};   // engine z runs the other way from the art's Z
    if(b.max.some((v,i)=>v<=b.min[i]))continue;
    if(!byMat.has(m))byMat.set(m,[]);
    byMat.get(m).push(b);
  }
  if(!byMat.size)return;
  const layers=[...byMat].map(([m,b])=>{ if(!TEX[m])throw new Error("material "+m); return L.layer(b,TEX[m]); });
  const r=L.stack(layers);
  for(let y=0;y<64;y++){const at=((Math.floor(n/COL)*64+y)*COL*64+(n%COL)*64)*4;
    colorPx.set(r.color.subarray(y*256,y*256+256),at); normPx.set(r.normal.subarray(y*256,y*256+256),at);}
});
const tiles=path.join(project,"App","Content","Assets","Tiles");
// The hand-drawn rows above are kept as they are, so running this again never stacks a second copy.
const BASE_ROWS=6;
function write(name,px){
  const file=path.join(tiles,name),old=L.decodePNG(file);
  // Rows below the medieval block hold other furniture (doors, rugs, mine cart) and are kept as well.
  const height=Math.max((BASE_ROWS+rows)*64,old.height);
  const out=new Uint8ClampedArray(COL*64*height*4);
  const w=Math.min(old.width,COL*64);
  const keep=y=>out.set(old.rgba.subarray(y*old.width*4,(y*old.width+w)*4),y*COL*64*4);
  for(let y=0;y<BASE_ROWS*64;y++)keep(y);
  out.set(px,BASE_ROWS*64*COL*64*4);
  for(let y=(BASE_ROWS+rows)*64;y<old.height;y++)keep(y);
  fs.writeFileSync(file,L.encodePNG(out,COL*64,height));
}
write("Furniture.png",colorPx);
write("Furniture_n.png",normPx);
console.log(N,"sprites");
