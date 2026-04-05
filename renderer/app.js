const vc=document.getElementById('vizC'),vx=vc.getContext('2d');

const LS_KEY='wavePlayer.v1';
let savePosTimer=0,lastSavedPosAt=0;

function loadPersisted(){
  try{
    const raw=localStorage.getItem(LS_KEY);
    if(!raw)return null;
    const o=JSON.parse(raw);
    const m=typeof o.mode==='number'?Math.round(o.mode):0;
    return{
      lastPath:typeof o.lastPath==='string'?o.lastPath:'',
      positionSec:typeof o.positionSec==='number'&&o.positionSec>=0?o.positionSec:0,
      mode:m>=0&&m<=7?m:0,
      volume:typeof o.volume==='number'&&o.volume>=0&&o.volume<=100?o.volume:80,
      plScroll:typeof o.plScroll==='number'&&o.plScroll>=0?o.plScroll:0,
      compact:typeof o.compact==='boolean'?o.compact:false,
    };
  }catch(_){return null}
}

function savePersisted(extra){
  try{
    const pl=document.getElementById('pl');
    const base={
      lastPath:tracks[ci]?.path||'',
      positionSec:getCurrentSec(),
      mode,
      volume:Number(document.getElementById('vs').value)||80,
      plScroll:pl?pl.scrollTop:0,
      compact:document.body.classList.contains('compact'),
      savedAt:Date.now(),
    };
    localStorage.setItem(LS_KEY,JSON.stringify({...base,...extra}));
  }catch(e){console.warn('savePersisted',e)}
}

function getCurrentSec(){
  if(!tracks[ci]?.dec)return off;
  const d=tracks[ci].dec.duration;
  if(playing&&actx&&src)return Math.min(Math.max(0,actx.currentTime-t0),d);
  return Math.min(Math.max(0,off),d);
}

function applyCompact(on,opts={}){
  const skipSave=!!opts.skipSave;
  document.body.classList.toggle('compact',on);
  const btn=document.getElementById('compactToggle');
  if(btn){
    btn.setAttribute('aria-pressed',on?'true':'false');
    btn.title=on?'Expandir':'Modo compacto';
    btn.textContent=on?'▲':'▼';
  }
  if(window.api?.setWindowCompact)void window.api.setWindowCompact(on);
  if(!skipSave)savePersisted();
}

function scheduleSavePosition(){
  clearTimeout(savePosTimer);
  savePosTimer=setTimeout(()=>{
    savePosTimer=0;
    const now=Date.now();
    if(now-lastSavedPosAt<800)return;
    lastSavedPosAt=now;
    savePersisted();
  },400);
}

// Evita menu de contexto do sistema (frameless) que no Linux deixa foco/ponteiro presos.
document.addEventListener(
  'contextmenu',
  (e) => {
    e.preventDefault()
  },
  { capture: true }
)
let actx,anal,src,gain;
let tracks=[],ci=0,playing=false;
let t0=0,off=0,raf,bgraf;
let mode=0,hue=0,tick=0;

/** decode em curso por índice — partilhado entre load e prefetch */
const decodingInFlight=new Map();
let prefetchRunId=0;
const PREFETCH_RADIUS=4;

function initA(){
  if(actx)return;
  actx=new(window.AudioContext||window.webkitAudioContext)();
  anal=actx.createAnalyser();
  anal.fftSize=2048;
  gain=actx.createGain();
  gain.gain.value=0.8;
  gain.connect(anal);
  anal.connect(actx.destination);
}

function fmt(s){s=Math.floor(s);return`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`}

function getWD(){
  if(!anal)return new Uint8Array(2048).fill(128);
  const d=new Uint8Array(anal.fftSize);
  anal.getByteTimeDomainData(d);
  return d;
}
function getFD(){
  if(!anal)return new Uint8Array(1024).fill(0);
  const d=new Uint8Array(anal.frequencyBinCount);
  anal.getByteFrequencyData(d);
  return d;
}
function energy(d){return d.reduce((a,b)=>a+b,0)/d.length/128}

function applyPausedAtOffset(dec){
  initA();
  const d=dec.duration;
  off=Math.max(0,Math.min(off,d-1e-4));
  document.getElementById('pb').value=(off/d)*1000;
  document.getElementById('pb').style.setProperty('--p',((off/d)*100)+'%');
  document.getElementById('tc').textContent=fmt(off);
  if(gain)gain.gain.value=(Number(document.getElementById('vs').value)||80)/100;
  playing=false;
  document.getElementById('pb2').textContent='▶';
  document.getElementById('pb2').classList.remove('on');
}

async function ensureTrackDecoded(idx){
  const t=tracks[idx];
  if(!t||t.dec)return;
  const pending=decodingInFlight.get(idx);
  if(pending)return pending;

  const p=(async()=>{
    try{
      initA();
      const buffer=await window.api.readAudio(t.path);
      const ab=buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength);
      const copy=ab.slice(0);
      await new Promise((resolve,reject)=>{
        actx.decodeAudioData(copy,dec=>{
          t.dec=dec;
          t.dur=dec.duration;
          resolve();
        },reject);
      });
      renderPL();
      if(tracks.indexOf(t)===ci){
        document.getElementById('tn').textContent=t.name;
        document.getElementById('tt').textContent=fmt(t.dur);
      }
    }finally{
      decodingInFlight.delete(idx);
    }
  })();

  decodingInFlight.set(idx,p);
  return p;
}

function schedulePrefetch(centerIdx){
  prefetchRunId++;
  const run=prefetchRunId;
  setTimeout(()=>{
    if(run!==prefetchRunId)return;
    void runPrefetch(centerIdx,run);
  },120);
}

async function runPrefetch(centerIdx,run){
  const n=tracks.length;
  if(n<=1)return;
  const order=[];
  for(let d=1;d<=PREFETCH_RADIUS&&d<n;d++){
    order.push((centerIdx+d)%n);
    order.push((centerIdx-d+n)%n);
  }
  for(const idx of order){
    if(run!==prefetchRunId)return;
    const t=tracks[idx];
    if(!t||t.dec||decodingInFlight.has(idx))continue;
    try{
      await ensureTrackDecoded(idx);
    }catch(_){/* prefetch: ignora falhas */}
  }
}

let albumBgGen=0;
async function applyAlbumBgFromTrackName(name){
  const el=document.getElementById('bgAlbum');
  if(!el)return;
  const q=typeof name==='string'?name.trim():'';
  if(!q){
    el.style.backgroundImage='';
    return;
  }
  if(!window.api?.resolveAlbumCover)return;
  const gen=++albumBgGen;
  try{
    const {dataUrl}=await window.api.resolveAlbumCover(q);
    if(gen!==albumBgGen)return;
    if(dataUrl)el.style.backgroundImage=`url(${JSON.stringify(dataUrl)})`;
    else el.style.backgroundImage='';
  }catch(e){
    if(gen===albumBgGen)el.style.backgroundImage='';
    console.warn('applyAlbumBgFromTrackName',e);
  }
}

async function loadTrack(idx,opts={}){
  const autoplay=opts.autoplay!==false;
  const preserveOff=!!opts.preserveOff;
  if(!tracks[idx])return;
  if(preserveOff)stopA({keepPosition:true});
  else stopA();
  ci=idx;
  const t=tracks[idx];
  void applyAlbumBgFromTrackName(t?.name);
  // document.getElementById('ta').textContent=t.art||'áudio local';
  if(t.dec){
    document.getElementById('tn').textContent=t.name;
    document.getElementById('tt').textContent=fmt(t.dur);
  }else{
    document.getElementById('tn').textContent='… '+t.name;
    document.getElementById('tt').textContent='—:—';
  }
  renderPL();
  if(t.dec){
    if(autoplay)startPlay(t.dec);
    else applyPausedAtOffset(t.dec);
    savePersisted();
    schedulePrefetch(idx);
    return;
  }
  try{
    await ensureTrackDecoded(idx);
    const t2=tracks[idx];
    if(ci===idx&&t2?.dec){
      if(autoplay)startPlay(t2.dec);
      else applyPausedAtOffset(t2.dec);
    }
    renderPL();
    savePersisted();
    schedulePrefetch(idx);
  }catch(e){
    console.error(e);
    document.getElementById('tn').textContent=t.name+' (erro ao ler)';
    savePersisted();
  }
}

function startPlay(dec){
  if(src){
    src.onended=null;
    try{src.stop();src.disconnect()}catch(e){}
  }
  if(gain)gain.gain.value=(Number(document.getElementById('vs').value)||80)/100;

  const kick=()=>{
    const dur=dec.duration;
    const startOff=Math.max(0,Math.min(off,dur-1e-4));
    src=actx.createBufferSource();
    src.buffer=dec;
    src.connect(gain);
    src.start(0,startOff);
    off=startOff;
    t0=actx.currentTime-startOff;
    playing=true;
    document.getElementById('pb2').textContent='⏸';
    document.getElementById('pb2').classList.add('on');
    src.onended=()=>{if(playing){off=0;nextT()}};
    startViz();
  };

  if(actx.state==='suspended')actx.resume().then(kick).catch(kick);
  else kick();
}

function stopA(opts={}){
  playing=false;
  if(!opts.keepPosition)off=0;
  if(src){
    src.onended=null;
    try{src.stop();src.disconnect()}catch(e){}
    src=null;
  }
  document.getElementById('pb2').textContent='▶';
  document.getElementById('pb2').classList.remove('on');
}

function togglePlay(){
  if(!tracks.length)return;
  initA();
  if(playing){
    off=actx.currentTime-t0;
    if(src){src.onended=null;try{src.stop()}catch(e){}}
    playing=false;
    document.getElementById('pb2').textContent='▶';
    document.getElementById('pb2').classList.remove('on');
    savePersisted();
  } else {
    if(!tracks[ci]?.dec)return;
    startPlay(tracks[ci].dec);
  }
}

function nextT(){off=0;ci=(ci+1)%tracks.length;loadTrack(ci)}
function seekBy(sec){
  if(!tracks[ci]?.dec)return;
  const d=tracks[ci].dec.duration;
  let pos=playing?Math.min(actx.currentTime-t0,d):off;
  pos=Math.max(0,Math.min(pos+sec,d-1e-4));
  off=pos;
  if(playing)startPlay(tracks[ci].dec);
  else{
    document.getElementById('pb').value=(off/d)*1000;
    document.getElementById('pb').style.setProperty('--p',((off/d)*100)+'%');
    document.getElementById('tc').textContent=fmt(off);
  }
  savePersisted();
}

document.getElementById('pb2').onclick=togglePlay;
document.getElementById('nextB').onclick=function(){seekBy(10)};
document.getElementById('prevB').onclick=function(){seekBy(-10)};

document.getElementById('vs').oninput=function(){
  document.getElementById('vn').textContent=this.value;
  if(gain)gain.gain.value=this.value/100;
  savePersisted();
};

document.getElementById('pb').oninput=function(){
  if(!tracks[ci]?.dec)return;
  const p=this.value/1000;
  off=p*tracks[ci].dec.duration;
  this.style.setProperty('--p',p*100+'%');
  if(playing){playing=false;startPlay(tracks[ci].dec);}
  savePersisted();
};

function renderPL(){
  const pl=document.getElementById('pl');
  const prevTop=pl.scrollTop;
  pl.innerHTML='';
  tracks.forEach((t,i)=>{
    const d=document.createElement('div');
    d.className='pi'+(i===ci?' act':'');
    d.innerHTML=`<span class="pn">${i+1}</span><span class="pm">${t.name}</span><span class="pd">${fmt(t.dur)}</span>`;
    d.onclick=()=>{off=0;loadTrack(i)};
    pl.appendChild(d);
  });
  pl.scrollTop=prevTop;
}

function setMode(m){
  mode=m;
  for(let i=0;i<8;i++)document.getElementById('m'+i).classList.remove('on');
  document.getElementById('m'+m).classList.add('on');
  savePersisted();
}

function updProg(){
  if(!playing||!tracks[ci]?.dec)return;
  const el=actx.currentTime-t0;
  const dur=tracks[ci].dec.duration;
  const p=Math.min(el/dur,1);
  document.getElementById('pb').value=p*1000;
  document.getElementById('pb').style.setProperty('--p',(p*100)+'%');
  document.getElementById('tc').textContent=fmt(el);
  scheduleSavePosition();
}

function startViz(){if(raf)cancelAnimationFrame(raf);loop()}

function loop(){
  raf=requestAnimationFrame(loop);
  updProg();
  tick++; hue=(hue+0.4)%360;
  const W=vc.width=vc.offsetWidth||580;
  const H=vc.height=vc.offsetHeight||200;
  vx.clearRect(0,0,W,H);
  vx.fillStyle='#000';
  vx.fillRect(0,0,W,H);

  const wd=getWD();
  const fd=getFD();
  const en=energy(wd);

  const draws=[wave0,wave1,wave2,wave3,wave4,wave5,wave6,wave7];
  draws[mode](wd,fd,W,H,en);
}

function wavePath(wd,W,H,cy,scaleY,ctx,offsetX=0,flip=false){
  ctx.beginPath();
  for(let i=0;i<wd.length;i++){
    const x=offsetX+(i/wd.length)*W;
    const v=(wd[i]/128-1)*scaleY*(flip?-1:1);
    i===0?ctx.moveTo(x,cy+v):ctx.lineTo(x,cy+v);
  }
}

function wave0(wd,fd,W,H,en){
  const layers=5;
  for(let l=0;l<layers;l++){
    const lh=(hue+l*72)%360;
    const alpha=0.9-l*0.12;
    const sy=(H/2.5)*(0.5+l*0.12)*(0.7+en*0.8);
    const shift=l*6;
    vx.save();
    vx.translate(Math.sin(tick*0.01+l)*shift,0);
    wavePath(wd,W,H,H/2,sy,vx);
    vx.strokeStyle=`hsla(${lh},100%,${55+l*5}%,${alpha})`;
    vx.lineWidth=2.5-l*0.3;
    vx.shadowColor=`hsl(${lh},100%,55%)`;
    vx.shadowBlur=8*en+3;
    vx.stroke();
    vx.restore();
    vx.shadowBlur=0;
  }
}

function wave1(wd,fd,W,H,en){
  const cy=H/2;
  const layers=4;
  for(let l=0;l<layers;l++){
    const lh=(hue+l*90)%360;
    const sy=(H*0.38)*(0.6+en*0.7);
    vx.shadowColor=`hsl(${lh},100%,60%)`;
    vx.shadowBlur=10*en+4;
    wavePath(wd,W,H,cy,sy,vx,0,false);
    vx.strokeStyle=`hsla(${lh},100%,60%,${0.85-l*0.15})`;
    vx.lineWidth=2-l*0.3;
    vx.stroke();
    wavePath(wd,W,H,cy,sy,vx,0,true);
    vx.stroke();
    vx.shadowBlur=0;
  }
  vx.strokeStyle=`hsla(${hue},100%,80%,0.15)`;
  vx.lineWidth=0.5;
  vx.beginPath();vx.moveTo(0,cy);vx.lineTo(W,cy);vx.stroke();
}

function wave2(wd,fd,W,H,en){
  const layers=3;
  for(let l=0;l<layers;l++){
    const lh=(hue+l*120)%360;
    const sy=(H*0.42)*(0.5+en*0.9);
    const cy2=H/2+Math.sin(tick*0.015+l)*8*en;
    vx.beginPath();
    for(let i=0;i<wd.length;i++){
      const x=(i/wd.length)*W;
      const v=(wd[i]/128-1)*sy;
      i===0?vx.moveTo(x,cy2+v):vx.lineTo(x,cy2+v);
    }
    vx.lineTo(W,H);vx.lineTo(0,H);vx.closePath();
    vx.fillStyle=`hsla(${lh},100%,${40+l*8}%,${0.22-l*0.05})`;
    vx.fill();
    vx.strokeStyle=`hsla(${lh},100%,65%,0.8)`;
    vx.lineWidth=1.5;
    vx.shadowColor=`hsl(${lh},100%,55%)`;
    vx.shadowBlur=6*en+2;
    vx.beginPath();
    for(let i=0;i<wd.length;i++){
      const x=(i/wd.length)*W;
      const v=(wd[i]/128-1)*sy;
      i===0?vx.moveTo(x,cy2+v):vx.lineTo(x,cy2+v);
    }
    vx.stroke();
    vx.shadowBlur=0;
  }
}

function wave3(wd,fd,W,H,en){
  const step=Math.max(1,Math.floor(wd.length/W));
  const pts=[];
  for(let i=0;i<wd.length;i+=step){
    const x=(i/wd.length)*W;
    const v=(wd[i]/128-1)*(H*0.42)*(0.6+en*0.9);
    pts.push([x,H/2+v]);
  }
  for(let d=0;d<6;d++){
    const lh=(hue+d*40)%360;
    vx.beginPath();
    pts.forEach(([x,y],i)=>{
      i===0?vx.moveTo(x,y):vx.lineTo(x,y);
    });
    vx.strokeStyle=`hsla(${lh},100%,55%,${0.6-d*0.08})`;
    vx.lineWidth=1.5;
    vx.shadowColor=`hsl(${lh},100%,60%)`;
    vx.shadowBlur=d*4+2;
    vx.stroke();
    vx.shadowBlur=0;
    for(let j=0;j<pts.length;j+=8){
      const [px,py]=pts[j];
      const drop=d*12*(en+0.3);
      vx.strokeStyle=`hsla(${lh},100%,65%,${0.4-d*0.05})`;
      vx.lineWidth=0.8;
      vx.shadowBlur=0;
      vx.beginPath();vx.moveTo(px,py);vx.lineTo(px,py+drop);vx.stroke();
    }
  }
}

function wave4(wd,fd,W,H,en){
  const cx=W/2,cy=H/2;
  const layers=4;
  for(let l=0;l<layers;l++){
    const lh=(hue+l*85+tick*0.5)%360;
    const r=(H*0.35)*(0.7+en*0.5)+l*6;
    vx.beginPath();
    for(let i=0;i<=wd.length;i++){
      const t2=((i/wd.length)*Math.PI*2)-Math.PI/2;
      const wi=wd[i%wd.length];
      const rv=r+(wi/128-1)*(H*0.18)*(0.5+en*0.8);
      const x=cx+Math.cos(t2)*rv;
      const y=cy+Math.sin(t2)*rv*(0.6+en*0.2);
      i===0?vx.moveTo(x,y):vx.lineTo(x,y);
    }
    vx.closePath();
    vx.strokeStyle=`hsla(${lh},100%,${55+l*5}%,${0.85-l*0.15})`;
    vx.lineWidth=2-l*0.3;
    vx.shadowColor=`hsl(${lh},100%,60%)`;
    vx.shadowBlur=8*en+3;
    vx.stroke();
    vx.shadowBlur=0;
  }
}

function wave5(wd,fd,W,H,en){
  const rows=8;
  const rowH=H/rows;
  for(let r=0;r<rows;r++){
    const lh=(hue+r*45)%360;
    const cy2=(r+0.5)*rowH;
    const sy=rowH*0.45*(0.4+en*0.9);
    const phase=r*0.6+tick*0.008;
    vx.beginPath();
    for(let i=0;i<wd.length;i++){
      const x=(i/wd.length)*W;
      const v=(wd[i]/128-1)*sy+Math.sin(i*0.04+phase)*3*en;
      i===0?vx.moveTo(x,cy2+v):vx.lineTo(x,cy2+v);
    }
    vx.strokeStyle=`hsla(${lh},100%,60%,0.75)`;
    vx.lineWidth=1.2;
    vx.shadowColor=`hsl(${lh},100%,55%)`;
    vx.shadowBlur=5*en+1;
    vx.stroke();
    vx.shadowBlur=0;
  }
  for(let i=1;i<rows;i++){
    vx.strokeStyle=`hsla(${hue},100%,20%,0.3)`;
    vx.lineWidth=0.5;
    vx.beginPath();vx.moveTo(0,i*rowH);vx.lineTo(W,i*rowH);vx.stroke();
  }
}

function wave6(wd,fd,W,H,en){
  const cx=W/2,cy=H/2;
  for(let orbit=0;orbit<2;orbit++){
    const sign=orbit===0?1:-1;
    const lh=(hue+orbit*180)%360;
    vx.beginPath();
    for(let i=0;i<=wd.length;i++){
      const a=((i/wd.length)*Math.PI*2)-Math.PI/2+sign*tick*0.02;
      const wi=wd[i%wd.length];
      const base=(H*0.28)+orbit*20;
      const rv=base+(wi/128-1)*(H*0.15)*(0.5+en*0.9);
      const stretch=1+en*0.3;
      const x=cx+Math.cos(a)*rv*stretch;
      const y=cy+Math.sin(a)*rv*0.55;
      i===0?vx.moveTo(x,y):vx.lineTo(x,y);
    }
    vx.closePath();
    vx.strokeStyle=`hsla(${lh},100%,60%,0.9)`;
    vx.lineWidth=2;
    vx.shadowColor=`hsl(${lh},100%,55%)`;
    vx.shadowBlur=10*en+4;
    vx.stroke();
    const grad=vx.createLinearGradient(cx-W/2,0,cx+W/2,0);
    grad.addColorStop(0,`hsla(${lh},100%,40%,0.05)`);
    grad.addColorStop(0.5,`hsla(${lh},100%,50%,0.12)`);
    grad.addColorStop(1,`hsla(${lh},100%,40%,0.05)`);
    vx.fillStyle=grad;
    vx.fill();
    vx.shadowBlur=0;
  }
}

function wave7(wd,fd,W,H,en){
  const lines=6;
  for(let l=0;l<lines;l++){
    const lh=(hue+l*60)%360;
    const yBase=H*0.15+l*(H*0.12);
    const sy=(H*0.08)*(0.4+en*1.2);
    const phase=l*1.1+tick*(0.005+l*0.002);
    vx.beginPath();
    for(let i=0;i<wd.length;i++){
      const x=(i/wd.length)*W;
      const v=(wd[i]/128-1)*sy;
      const shake=Math.sin(i*0.06+phase)*4*en;
      i===0?vx.moveTo(x,yBase+v+shake):vx.lineTo(x,yBase+v+shake);
    }
    vx.strokeStyle=`hsla(${lh},100%,${50+l*5}%,0.85)`;
    vx.lineWidth=1.8;
    vx.shadowColor=`hsl(${lh},100%,60%)`;
    vx.shadowBlur=en>0.15?12*en:0;
    vx.stroke();
    vx.shadowBlur=0;
    if(en>0.2){
      const peakX=findPeak(wd,W);
      vx.strokeStyle=`hsla(${lh},100%,80%,${(en-0.2)*1.5})`;
      vx.lineWidth=0.5;
      vx.setLineDash([2,6]);
      vx.beginPath();vx.moveTo(peakX,0);vx.lineTo(peakX,H);vx.stroke();
      vx.setLineDash([]);
    }
  }
}

function findPeak(wd,W){
  let mi=0,mv=0;
  for(let i=0;i<wd.length;i++){
    const v=Math.abs(wd[i]-128);
    if(v>mv){mv=v;mi=i;}
  }
  return (mi/wd.length)*W;
}

async function loadFromFolder() {
  const persisted=loadPersisted();
  if(persisted){
    setMode(persisted.mode);
    const vsEl=document.getElementById('vs');
    vsEl.value=String(persisted.volume);
    document.getElementById('vn').textContent=String(persisted.volume);
  }
  const files = await window.api.getMusic()
  tracks = files.map(f => ({
    name: f.name.replace(/\.[^.]+$/, ''),
    path: f.path,
    art: '',
    dur: 0,
    dec: null
  }))
  renderPL();
  const pl=document.getElementById('pl');
  if(persisted&&pl)pl.scrollTop=persisted.plScroll;
  if(!tracks.length){
    const bg=document.getElementById('bgAlbum');
    if(bg)bg.style.backgroundImage='';
    return;
  }
  let startIdx=0;
  let restore=false;
  if(persisted?.lastPath){
    const j=tracks.findIndex(t=>t.path===persisted.lastPath);
    if(j>=0){
      startIdx=j;
      restore=true;
      off=Math.max(0,persisted.positionSec||0);
    }
  }
  if(restore)await loadTrack(startIdx,{autoplay:true,preserveOff:true});
  else await loadTrack(0);
  savePersisted();
}

for (let i = 0; i < 8; i++) {
  document.getElementById('m' + i).addEventListener('click', () => setMode(i))
}

document.getElementById('pl')?.addEventListener('scroll',()=>{
  scheduleSavePosition();
},{passive:true});

window.addEventListener('beforeunload',()=>{savePersisted()});
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden')savePersisted();
});

document.getElementById('closeWin').addEventListener('click', () => {
  window.api.closeWindow()
})

document.getElementById('compactToggle').addEventListener('click', () => {
  applyCompact(!document.body.classList.contains('compact'));
});

;(function syncCompactFromStorage(){
  try{
    const raw=localStorage.getItem(LS_KEY);
    if(!raw)return;
    const o=JSON.parse(raw);
    if(o.compact!==true)return;
    applyCompact(true,{skipSave:true});
  }catch(_){}
})();

loadFromFolder()
// bgLoop()
startViz()
