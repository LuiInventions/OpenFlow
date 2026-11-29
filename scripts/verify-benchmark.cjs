"use strict";
// Production scheduler + public settings IPC + renderer. No microphone/network.
const {app,BrowserWindow}=require("electron");
const fs=require("node:fs"),path=require("node:path"),Module=require("node:module"),assert=require("node:assert/strict");
const {result:measuredResult}=require("../test/helpers/speed-result.cjs");
const root=path.resolve(__dirname,".."),evidence=path.join(root,".cache/benchmark-verification");
fs.mkdirSync(evidence,{recursive:true});
app.setPath("userData",fs.mkdtempSync(path.join(evidence,"profile-")));
process.env.OPENFLOW_SMOKE="1";
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.whenReady().then(async()=>{
 let win,api;
 try {
  const filename=path.join(root,"electron/main.cjs"),loaded=new Module(filename,module);
  loaded.filename=filename;loaded.paths=Module._nodeModulePaths(path.dirname(filename));
  loaded._compile(fs.readFileSync(filename,"utf8").split("const gotLock = app.requestSingleInstanceLock();")[0]+`
   store=createStore(":memory:");store.updateSettings({onboardingDone:true,aiFeaturesOnboardingDone:true});
   cachedApiKey="";apiKeyStatus={ready:()=>false,status:()=>({state:"missing"})};textCompletion={usable:()=>false};
   module.exports={actions,store,setWindow:win=>mainWindow=win,setBusy:value=>dictating=value,
    start:()=>{delete process.env.OPENFLOW_SMOKE;setupSpeedChecks();process.env.OPENFLOW_SMOKE="1";},
    interrupt:()=>preemptSpeedCheck(),stop:()=>speedBenchmark.dispose(),
    syncEngine:()=>{delete process.env.OPENFLOW_SMOKE;syncSttEngine();process.env.OPENFLOW_SMOKE="1";}};`,filename);
  api=loaded.exports;
  const parakeet=require("../src/parakeet"),gpu=require("../src/gpu");
  let installed=false,device="cpu",pending,backgroundStarts=0;
  const calls=[];
  gpu.status=()=>({available:true,installed,checked:true,device:{name:"Test GPU",build:"cuda11"}});
  gpu.detect=async()=>gpu.status();gpu.install=async()=>{installed=true;};
  parakeet.getStatus=()=>({installed:true,state:"ready",device,benchmarking:Boolean(pending)});
  parakeet.startBackground=async()=>{backgroundStarts++;};
  parakeet.isModelInstalled=()=>true;parakeet.speedIdentity=target=>`${target}-fixed-hardware`;
  parakeet.switchDevice=async target=>{device=target;};
  parakeet.measureSpeed=target=>new Promise((resolve,reject)=>{calls.push(target);pending={target,resolve,reject};});
  parakeet.cancelBenchmark=async()=>{pending?.reject(new Error("Interrupted by user"));pending=null;};
  win=new BrowserWindow({show:false,width:820,height:900,webPreferences:{preload:path.join(root,"electron/preload.cjs"),contextIsolation:true,backgroundThrottling:false}});
  api.setWindow(win);await win.loadFile(path.join(root,"renderer/index.html"));
  const js=code=>win.webContents.executeJavaScript(code);
  const until=async(code,seconds=25)=>{for(let n=0;n<seconds*50;n++){if(await js(code))return;await pause(20);}throw new Error(`Timed out: ${code}`);};
  await until("Boolean(state.desk)");
  await js("state.view='settings';state.sttInfoParakeet=true;state.sttInfoOpenai=true;load()");
  assert.match(await js("document.querySelector('[data-processing-speeds]').textContent"),/CPU.*5–35×.*GPU.*50–100×/);
  assert.match(await js("document.querySelector('[data-stt-select=parakeet] .engine-info-view').textContent"),/95%.*WER.*5,1%/);
  assert.match(await js("document.querySelector('[data-stt-select=openai] .engine-info-view').textContent"),/96%.*WER.*3,6%/);
  assert.deepEqual(await js("(()=>{const bar=document.querySelector('[data-stt-select=parakeet] .engine-metric-row:last-child .engine-bar-fill');return {range:bar.classList.contains('is-range'),width:bar.style.width,start:bar.style.marginLeft};})()"),{range:true,width:"30%",start:"5%"});
  await js("document.querySelector('#api-key').value='unsaved-benchmark-input';true");
  api.start();
  // The actual startup timer fires without dictation or a manual measurement action.
  await until("state.desk.settings.parakeet.speeds?.cpu?.state==='measuring'");
  assert.deepEqual(calls,["cpu"]);
  api.syncEngine();assert.equal(backgroundStarts,0,"scheduled engine warm-up must not cancel the immediate benchmark");
  assert.match(await js("document.querySelector('[data-processing-speeds]').textContent"),/Measuring/);
  api.setBusy(true);api.interrupt();
  await until("state.desk.settings.parakeet.speeds?.cpu?.state==='pending'");
  assert.equal(fs.existsSync(path.join(app.getPath("userData"),"speech-speed.json")),false);
  api.setBusy(false);
  await until("state.desk.settings.parakeet.speeds?.cpu?.state==='measuring'");
  const complete=()=>{
   const factor=pending.target==="gpu"?10:1;
   const finish=pending.resolve;pending=null;finish(measuredResult([factor,factor]));
  };
  complete();await until("state.desk.settings.parakeet.speeds?.cpu?.state==='measured'");
  assert.match(await js("document.querySelector('[data-processing-speeds]').textContent"),/CPU.*10,0×.*GPU.*50–100×/);
  assert.match(await js("document.querySelector('[data-stt-select=parakeet] .engine-info-view').textContent"),/10,0×/);
  assert.equal(await js("document.querySelector('[data-stt-select=parakeet] .engine-metric-row:last-child .engine-bar-fill').style.width"),"10%");
  assert.equal(await js("document.querySelector('#api-key').value"),"unsaved-benchmark-input");
  await js("window.__verifiedModel=state.desk.settings.parakeet;paintModelProgress({...__verifiedModel,speeds:{...__verifiedModel.speeds,cpu:{state:'provisional',estimated:true,speedX:20,previousSpeedX:10}}})");
  assert.match(await js("document.querySelector('[data-processing-speeds]').textContent"),/CPU.*10,0×/);
  assert.doesNotMatch(await js("document.querySelector('[data-stt-select=parakeet] .engine-info-view').textContent"),/20,0×/);
  assert.match(await js("document.querySelector('[data-stt-select=parakeet] .engine-metric-row:last-child strong').title"),/Previous verified/);
  await js("paintModelProgress({...__verifiedModel,speeds:{...__verifiedModel.speeds,cpu:{state:'provisional',estimated:true,speedX:12}}})");
  assert.match(await js("document.querySelector('[data-processing-speeds]').textContent"),/CPU.*≈12,0×/);
  assert.match(await js("document.querySelector('[data-stt-select=parakeet] .engine-metric-row:last-child strong').title"),/Provisional/);
  await js("paintModelProgress(__verifiedModel);delete window.__verifiedModel");
  await api.actions["parakeet.device.switch"]({device:"gpu",confirmed:true,install:true});
  await js("load()");await until("state.desk.settings.parakeet.speeds?.gpu?.state==='measuring'");
  complete();await until("state.desk.settings.parakeet.speeds?.gpu?.state==='measured'");
  assert.match(await js("document.querySelector('[data-processing-speeds]').textContent"),/CPU.*10,0×.*GPU.*100,0×/);
  assert.match(await js("document.querySelector('[data-stt-select=parakeet] .engine-info-view').textContent"),/100,0×/);
  assert.equal(await js("document.querySelector('[data-stt-select=parakeet] .engine-metric-row:last-child .engine-bar-fill').style.width"),"100%");
  assert.equal(api.store.snapshot().history.length,0);
  assert.equal(api.store.getSettings().parakeetDevice,"gpu");
  const cache=JSON.parse(fs.readFileSync(path.join(app.getPath("userData"),"speech-speed.json"),"utf8"));
  assert.equal(cache.cpu.result.speedX,10);assert.equal(cache.gpu.result.speedX,100);
  for(const width of [820,720])for(const theme of ["dark","light"]){
   win.setContentSize(width,900);
   await js(`document.documentElement.dataset.theme='${theme}';render();document.querySelector('main').scrollTop=0;new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
   const boxes=await js("[...document.querySelectorAll('.engine-info-view')].map(el=>({overflow:el.scrollHeight>el.clientHeight+1,width:el.getBoundingClientRect().width}))");
   assert.ok(boxes.every(box=>!box.overflow));
   const label=await js("(()=>{const label=document.querySelector('.processing-speed-label'),gpu=document.querySelectorAll('.processing-speed')[1],row=label.parentElement;return {text:label.textContent,color:getComputedStyle(label).color,multilingual:getComputedStyle(document.querySelector('.engine-multilingual')).color,sameLine:Math.abs(label.getBoundingClientRect().top-gpu.getBoundingClientRect().top)<3,overflow:row.scrollWidth>row.clientWidth+1};})()");
   assert.equal(label.text,"(Speed)");assert.equal(label.color,label.multilingual);assert.equal(label.sameLine,true);assert.equal(label.overflow,false);
   fs.writeFileSync(path.join(evidence,`measured-${theme}-${width}.png`),(await win.webContents.capturePage()).toPNG());
   const tooltip=await js("(()=>{const box=document.querySelector('.gpu-switch-row'),button=box.querySelector('.gpu-model-info button'),tip=box.querySelector('[role=tooltip]'),before=box.getBoundingClientRect().height,hidden=getComputedStyle(tip).visibility==='hidden',device=document.querySelector('[data-gpu-toggle]').getAttribute('aria-checked');button.focus();return {hidden,visible:getComputedStyle(tip).visibility==='visible',text:tip.textContent,font:parseFloat(getComputedStyle(tip).fontSize),sameHeight:before===box.getBoundingClientRect().height,sameDevice:device===document.querySelector('[data-gpu-toggle]').getAttribute('aria-checked'),right:tip.getBoundingClientRect().right,left:tip.getBoundingClientRect().left,description:button.getAttribute('aria-describedby')===tip.id};})()");
   assert.equal(tooltip.hidden,true);assert.equal(tooltip.visible,true);assert.equal(tooltip.text,"A compatible NVIDIA graphics card is required to run Parakeet on your GPU.");assert.ok(tooltip.font<=11);assert.equal(tooltip.sameHeight,true);assert.equal(tooltip.sameDevice,true);assert.equal(tooltip.description,true);assert.ok(tooltip.left>=0&&tooltip.right<=width);
   await js("document.querySelector('#api-key').focus()");
   assert.equal(await js("getComputedStyle(document.querySelector('.gpu-model-tooltip')).visibility"),"hidden");
   const infoPosition=await js("(()=>{const r=document.querySelector('.gpu-model-info button').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()");
   win.webContents.sendInputEvent({type:"mouseMove",...infoPosition});await pause(100);
   assert.equal(await js("getComputedStyle(document.querySelector('.gpu-model-tooltip')).visibility"),"visible");
   fs.writeFileSync(path.join(evidence,`gpu-tooltip-${theme}-${width}.png`),(await win.webContents.capturePage()).toPNG());
   win.webContents.sendInputEvent({type:"mouseMove",x:5,y:5});win.webContents.sendInputEvent({type:"mouseLeave",x:5,y:5});await pause(100);
   assert.equal(await js("getComputedStyle(document.querySelector('.gpu-model-tooltip')).visibility"),"hidden");
  }
  await api.stop();win.destroy();
  console.log(JSON.stringify({verified:true,automaticStartup:true,interruptedForUser:true,cpuAndGpuMedian:true,installationTrigger:true,cache:true,noHistory:true,unsavedInputPreserved:true,calls}));
  app.exit(0);
 }catch(error){console.error(error);await api?.stop();if(win&&!win.isDestroyed())win.destroy();app.exit(1);}
});
