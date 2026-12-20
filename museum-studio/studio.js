'use strict';
const $=id=>document.getElementById(id),canvas=$('canvas'),ctx=canvas.getContext('2d');
let token=location.hash.slice(1),state=null,geo=null,floor='F1',selected='',draft={},angle=-.8,tilt=.95,zoom=1,cut=true,photoCache=new Map(),hit=[],loading=false,applying=false,refreshVersion=0;
if(token){history.replaceState(null,'',location.pathname);$('token').value=token;}
const floorName=f=>f==='F1'?'Ground floor':f.startsWith('B')?'Basement '+f.slice(1):'Upper floor '+(Number(f.slice(1))-1);
function el(tag,txt,cls){const e=document.createElement(tag);if(txt!==null&&txt!==undefined)e.textContent=txt;if(cls)e.className=cls;return e}
async function api(path,opt={}){const r=await fetch('/museum'+path,{...opt,headers:{Authorization:'Bearer '+token,...(opt.headers||{})},cache:'no-store'});if(!r.ok){let err;try{err=(await r.json()).error}catch{}throw Error(err||'HTTP '+r.status)}return r}
async function json(path,opt){return (await api(path,opt)).json()}
let toastTimer;function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4500)}
async function connect(){token=$('token').value.trim();$('loginError').textContent='';try{await refresh(false);$('login').hidden=true;$('workspace').hidden=false;$('connection').textContent='Connected';$('connection').classList.add('online');await loadFloor(floor)}catch(e){$('loginError').textContent=e.message}}
async function refresh(load=true){let next=await json('/api/state');if(state&&next.scanId!==state.scanId){draft={};selected=''}state=next;update();if(load)await loadFloor(floor)}
async function loadFloor(f){floor=f;selected='';geo=null;update();draw();if(!state.scanned){message('Run /museum scan inside Minecraft, then refresh.');return}const v=++refreshVersion;message('Reading scanned floor…');try{let g=await json('/api/geometry?floor='+f);if(v!==refreshVersion)return;geo=g;message('');draw()}catch(e){message(e.message)}}
function message(t){$('sceneMessage').hidden=!t;$('sceneMessage').textContent=t}
function displayPhoto(s){return Object.prototype.hasOwnProperty.call(draft,s.id)?draft[s.id]:s.photo}
function slotOf(id){return state?.slots?.find(s=>s.id===id)}
function floorSlots(){return (state?.slots||[]).filter(s=>s.floor===floor)}
function setDraft(id,name){const s=slotOf(id);if(!s)return;if(name===s.photo&&!(name===''&&s.installed))delete draft[id];else draft[id]=name;selected=id;update();draw()}
function select(id){selected=id;update();draw()}
function selectPhoto(name){if(!selected){toast('Select a display first.');return}setDraft(selected,name)}
function update(){
 if(!state)return;
 const fs=$('floors');fs.replaceChildren();for(const f of [...state.floors].reverse()){let b=el('button',f,'floor'+(floor===f?' active':''));let n=(state.slots||[]).filter(s=>s.floor===f&&displayPhoto(s)).length;b.append(el('small',n+' photos'));b.onclick=()=>loadFloor(f);fs.append(b)}
 $('floorTitle').textContent=floor+' · '+floorName(floor);
 const slots=floorSlots();$('floorInfo').textContent=slots.length+' available · '+slots.filter(s=>s.installed).length+' installed · limit '+state.cap;
 const list=$('displayList');list.replaceChildren();for(let s of slots.filter(s=>s.id.toLowerCase().includes($('filter').value.toLowerCase()))){let b=el('button',s.id,'slot'+(s.id===selected?' active':'')+(Object.hasOwn(draft,s.id)?' changed':''));let name=displayPhoto(s);b.append(el('small',name|| (s.installed?'Empty':'Available')));b.onclick=()=>select(s.id);list.append(b)}
 $('picked').textContent=selected?selected+' · '+(displayPhoto(slotOf(selected))||'Empty'):'Select a display';
 $('remove').disabled=!selected||applying;$('discard').disabled=!Object.keys(draft).length||applying;$('fill').disabled=!(state.photos?.length&&slots.length)||applying;
 $('changeCount').textContent=Object.keys(draft).length;$('apply').disabled=!Object.keys(draft).length||applying||state.busy;
 renderPhotos();
}
function renderPhotos(){let p=$('photos');const names=state.photos||[];if(p.dataset.names===JSON.stringify(names))return;p.dataset.names=JSON.stringify(names);p.replaceChildren();for(const name of names){let b=el('button',null,'photo');let im=el('img');im.alt=name;b.append(im,el('span',name));b.onclick=()=>selectPhoto(name);b.draggable=true;b.ondragstart=e=>e.dataTransfer.setData('text/plain',name);p.append(b);loadPhoto(name).then(pic=>{if(pic)im.src=pic.src})}}
let photoJobs=0;const photoQueue=[];function photoTurn(){return new Promise(resolve=>{photoQueue.push(resolve);pumpPhotos()})}function pumpPhotos(){while(photoJobs<3&&photoQueue.length){photoJobs++;photoQueue.shift()()}}
async function loadPhoto(name){if(!name)return null;if(photoCache.has(name))return photoCache.get(name);let task=(async()=>{await photoTurn();try{const b=await (await api('/api/photo?name='+encodeURIComponent(name))).blob();const im=new Image();im.src=URL.createObjectURL(b);await im.decode();requestAnimationFrame(draw);return im}catch{return null}finally{photoJobs--;pumpPhotos()}})();photoCache.set(name,task);return task}
const loaded=new Map();function imageFor(name){if(!name)return null;if(!loaded.has(name)){loaded.set(name,null);loadPhoto(name).then(im=>{loaded.set(name,im);draw()})}return loaded.get(name)}
// Build a genuine 3-D model of scanned blocks. Canvas projects XYZ faces using an orbit camera.
const material={BLACK_CONCRETE:'#36383e',SMOOTH_QUARTZ:'#dedbd3',GOLD_BLOCK:'#c7a04c',GLASS:'#7fabb6',SEA_LANTERN:'#cce7df',POLISHED_BLACKSTONE_BRICKS:'#54555c',SMOOTH_QUARTZ_STAIRS:'#c7c6be'};
const normals=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
function shade(hex,f){const v=parseInt(hex.slice(1),16);return 'rgb('+[v>>16,(v>>8)&255,v&255].map(n=>Math.round(n*f)).join(',')+')'}
function faceVertices(x,y,z,i){switch(i){case 0:return [[x+1,y,z],[x+1,y,z+1],[x+1,y+1,z+1],[x+1,y+1,z]];case 1:return [[x,y,z+1],[x,y,z],[x,y+1,z],[x,y+1,z+1]];case 2:return [[x,y+1,z],[x+1,y+1,z],[x+1,y+1,z+1],[x,y+1,z+1]];case 3:return [[x,y,z+1],[x+1,y,z+1],[x+1,y,z],[x,y,z]];case 4:return [[x+1,y,z+1],[x,y,z+1],[x,y+1,z+1],[x+1,y+1,z+1]];default:return [[x,y,z],[x+1,y,z],[x+1,y+1,z],[x,y+1,z]]}}
let scheduled=false;function draw(){if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;render()})}
function render(){
 const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;let d=Math.min(2,devicePixelRatio||1);if(canvas.width!==Math.round(w*d)||canvas.height!==Math.round(h*d)){canvas.width=Math.round(w*d);canvas.height=Math.round(h*d)}
 ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);hit=[];if(!geo)return;
 const W=geo.width,D=geo.depth,ca=Math.cos(angle),sa=Math.sin(angle),ct=Math.cos(tilt),st=Math.sin(tilt);
 const extentX=Math.abs(ca)*W+Math.abs(sa)*D,extentY=st*(Math.abs(sa)*W+Math.abs(ca)*D)+ct*7;
 const scale=Math.min(w/extentX,h/extentY)*zoom*.88;
 // Camera faces center from positive look direction (sin yaw, cos yaw).
 function project(p){let x=p[0]-W/2,z=p[2]-D/2,y=p[1]-2.8,rx=x*ca-z*sa,rz=x*sa+z*ca;return [w/2+rx*scale,h/2+(rz*st-y*ct)*scale,rz*ct+y*st]}
 const vox=new Int16Array(W*7*D);vox.fill(-1);const idx=(x,y,z)=>(y*D+z)*W+x;
 function hidden(x,y,z){return y>0&&cut&&((sa>.25&&x===W-1)||(sa<-.25&&x===0)||(ca>.25&&z===D-1)||(ca<-.25&&z===0))}
 for(const [x,y,z,len,id] of geo.runs)for(let xx=x;xx<x+len;xx++)if(!hidden(xx,y,z))vox[idx(xx,y,z)]=id;
 const get=(x,y,z)=>x<0||y<0||z<0||x>=W||y>=7||z>=D?-1:vox[idx(x,y,z)];
 const faces=[];
 for(let y=0;y<7;y++)for(let z=0;z<D;z++)for(let x=0;x<W;x++){const id=get(x,y,z);if(id<0)continue;const col=material[geo.palette[id]]||'#777b80';for(let i=0;i<6;i++){const n=normals[i];if(n[0]*sa*ct+n[1]*st+n[2]*ca*ct<=.001||get(x+n[0],y+n[1],z+n[2])>=0)continue;let p=faceVertices(x,y,z,i).map(project);faces.push({p,z:p.reduce((a,b)=>a+b[2],0)/4,color:shade(col,[.76,.67,1,.55,.86,.78][i])})}}
 for(const s of floorSlots()){
   let fa={NORTH:[0,-1],SOUTH:[0,1],EAST:[1,0],WEST:[-1,0]}[s.face];
   if(!fa||fa[0]*sa+fa[1]*ca<.001)continue;
   let bx=s.x-fa[0],bz=s.z-fa[1];if(hidden(bx,1,bz))continue;
   let x=s.x+.5-.5*s.dx-.46*fa[0],z=s.z+.5-.5*s.dz-.46*fa[1],y=s.y-geo.base+1;
   let name=displayPhoto(s),im=imageFor(name);
   // Render each tile at its own depth so the wall cannot incorrectly cover a large panel.
   for(let row=0;row<4;row++)for(let col=0;col<4;col++){
     let xx=x+col*s.dx,zz=z+col*s.dz,yy=y-row;
     let p=[[xx,yy,zz],[xx+s.dx,yy,zz+s.dz],[xx+s.dx,yy-1,zz+s.dz],[xx,yy-1,zz]].map(project);
     faces.push({p,z:p.reduce((a,b)=>a+b[2],0)/4+.02,color:(row+col)%2?'#61543c':'#695b42',slot:s.id,image:im,tile:[col,row],changed:Object.hasOwn(draft,s.id),label:row===1&&col===1?s.id:''});
   }
 }
 faces.sort((a,b)=>a.z-b.z);
 for(const f of faces){
   poly(f.p);ctx.fillStyle=f.color;ctx.fill();
   if(f.slot){if(f.image){drawTexture(f.image,f.p,f.tile)}else{ctx.strokeStyle='#c7a86e';ctx.lineWidth=1;ctx.stroke();ctx.fillStyle='#dbca9b';ctx.font='10px system-ui';const mid=f.p.reduce((a,v)=>[a[0]+v[0]/4,a[1]+v[1]/4],[0,0]);ctx.textAlign='center';if(f.label)ctx.fillText(f.label,mid[0],mid[1]+3)}
    poly(f.p);ctx.strokeStyle=f.slot===selected?'#fff2ad':f.changed?'#ffe27e':'#c2a066';ctx.lineWidth=f.slot===selected?3:1.1;ctx.stroke();}
   hit.push(f);
 }
}
function poly(p){ctx.beginPath();ctx.moveTo(p[0][0],p[0][1]);for(let i=1;i<p.length;i++)ctx.lineTo(p[i][0],p[i][1]);ctx.closePath()}
function drawTexture(img,p,tile){ctx.save();poly(p);ctx.clip();let a=p[0],b=p[1],d=p[3],tw=img.width/4,th=img.height/4;ctx.transform((b[0]-a[0])/tw,(b[1]-a[1])/tw,(d[0]-a[0])/th,(d[1]-a[1])/th,a[0],a[1]);ctx.drawImage(img,tile[0]*tw,tile[1]*th,tw,th,0,0,tw,th);ctx.restore()}
function contains(p,x,y){let inside=false;for(let i=0,j=p.length-1;i<p.length;j=i++){if((p[i][1]>y)!==(p[j][1]>y)&&x<(p[j][0]-p[i][0])*(y-p[i][1])/(p[j][1]-p[i][1])+p[i][0])inside=!inside}return inside}
function pick(e){const b=canvas.getBoundingClientRect(),x=e.clientX-b.left,y=e.clientY-b.top;for(let i=hit.length-1;i>=0;i--)if(contains(hit[i].p,x,y))return hit[i].slot||'';return ''}
let down=null;canvas.onpointerdown=e=>{down={x:e.clientX,y:e.clientY,a:angle,t:tilt,moved:false};canvas.setPointerCapture(e.pointerId)};canvas.onpointermove=e=>{if(!down)return;let dx=e.clientX-down.x,dy=e.clientY-down.y;if(Math.abs(dx)+Math.abs(dy)>4)down.moved=true;if(down.moved){angle=down.a+dx*.008;tilt=Math.max(.25,Math.min(1.52,down.t+dy*.006));draw()}};canvas.onpointerup=e=>{if(down&&!down.moved){let id=pick(e);if(id)select(id)}down=null};canvas.onpointercancel=()=>down=null;canvas.addEventListener('wheel',e=>{e.preventDefault();zoom=Math.max(.45,Math.min(3,zoom*Math.exp(-e.deltaY*.001)));draw()},{passive:false});canvas.ondragover=e=>e.preventDefault();canvas.ondrop=e=>{e.preventDefault();let id=pick(e),name=e.dataTransfer.getData('text/plain');if(id&&state.photos.includes(name))setDraft(id,name);else toast('Drop onto a visible photo panel.')};
$('rotate').onclick=()=>{angle+=Math.PI/2;draw()};$('reset').onclick=()=>{angle=-.8;tilt=.95;zoom=1;draw()};$('cut').onclick=()=>{cut=!cut;$('cut').setAttribute('aria-pressed',cut);draw()};
$('filter').oninput=()=>update();$('remove').onclick=()=>selected&&setDraft(selected,'');$('discard').onclick=()=>{draft={};update();draw()};
$('connect').onclick=connect;$('token').onkeydown=e=>{if(e.key==='Enter')connect()};$('refresh').onclick=()=>refresh().catch(e=>toast(e.message));
$('files').onchange=async e=>{if(loading)return;loading=true;let files=[...e.target.files];for(const f of files){try{await json('/api/upload?name='+encodeURIComponent(f.name),{method:'POST',body:f});toast('Uploaded '+f.name)}catch(err){toast(f.name+': '+err.message)}}loading=false;e.target.value='';await refresh(false)};
$('fill').onclick=()=>{let slots=floorSlots().filter(s=>!displayPhoto(s));let installed=floorSlots().filter(s=>s.installed||displayPhoto(s)).length;let available=Math.max(0,state.cap-installed),names=state.photos.filter(n=>!floorSlots().some(s=>displayPhoto(s)===n));for(const s of slots){if(!names.length)break;if(!s.installed&&available<=0)continue;draft[s.id]=names.shift();if(!s.installed)available--}update();draw()};
$('apply').onclick=async()=>{applying=true;update();try{let changes={...draft};const result=await json('/api/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scanId:state.scanId,changes})});let fails=[];for(const r of result.results){if(r.status==='ok')delete draft[r.id];else fails.push(r.id+': '+r.message)}await refresh(false);toast(fails.length?fails.join('; '):'Applied '+result.results.length+' display changes to Minecraft.');draw()}catch(e){toast(e.message)}finally{applying=false;update()}};
new ResizeObserver(draw).observe(canvas);if(token)connect();
