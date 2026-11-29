"use strict";
// Actual overlay start/stop/finalization code; synthetic capture and IPC only.
const {app,BrowserWindow}=require("electron"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{pathToFileURL}=require("node:url");
const root=path.resolve(__dirname,".."),cache=path.join(root,".cache/overlay-priority");fs.mkdirSync(cache,{recursive:true});
app.setPath("userData",fs.mkdtempSync(path.join(cache,"profile-")));
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
 try{
  const mock=`<base href="${pathToFileURL(path.join(root,"renderer")+path.sep).href}"><script>
   window.__events=[];window.__listeners={};window.__tokens=0;
   window.openflow={on:(name,fn)=>{__listeners[name]=fn;return ()=>{};},pack:async()=>({audible:true,slices:[new Uint8Array(400)]}),dispatch:async(name,payload)=>{
    __events.push({name,payload});if(name==='speech.session')return {token:'synthetic-'+(++__tokens)};
    if(name==='speech.finish')return new Promise(resolve=>window.__finishRelease=()=>resolve({empty:true}));return true;
   }};
  </script>`;
  const html=path.join(cache,"overlay.html");fs.writeFileSync(html,fs.readFileSync(path.join(root,"renderer/overlay.html"),"utf8").replace("<head>","<head>"+mock));
  await win.loadFile(html);
  const js=code=>win.webContents.executeJavaScript(code),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const until=async code=>{for(let n=0;n<200;n++){if(await js(code))return;await pause(10);}throw Error(`Overlay lifecycle timed out: ${code}`);};
  await js(`__listeners['bar-command']({type:'config',sounds:false});
   window.__tracksStopped=0;window.__micFailure=false;
   ensureCapture=async()=>{if(window.__ensureWait)await __ensureWait;if(__micFailure)throw Error('Synthetic microphone failure');
    capture={rate:16000,meter:0,context:{state:'running',close(){}},stream:{getTracks:()=>[{readyState:'live',stop:()=>__tracksStopped++}]}};return capture;};
   connectGraph=()=>{};disconnectGraph=()=>{};startRecorder=()=>{};true;`);
  const start=async id=>{await js(`__listeners['bar-command']({type:'start',source:'chord',captureId:${id}})`);await until(`activeBucket?.captureId===${id}`);};
  const stop=()=>js("__listeners['bar-command']({type:'stop',source:'chord'})");
  const done=id=>`__events.some(e=>e.name==='speech.capture.done'&&e.payload.captureId===${id})`;
  await start(11);await js("activeBucket.frames=[new Float32Array(1600).fill(.1)]");await stop();await until("Boolean(window.__finishRelease)");
  assert.equal(await js(done(11)),false,"key release must not release benchmark pause before finalization");
  await js("__finishRelease();__finishRelease=null");await until(done(11));
  assert.deepEqual(await js("__events.filter(e=>e.name.startsWith('speech.')).map(e=>e.name)"),["speech.session","speech.part","speech.finish","speech.capture.done"]);
  await start(12);await stop();await until(done(12));
  await start(13);await js("activeBucket.token='synthetic-failed';activeBucket.error=Error('Synthetic transcription failure');true");await stop();await until(done(13));
  assert.equal(await js("__events.some(e=>e.name==='speech.cancel'&&e.payload.token==='synthetic-failed')"),true);
  assert.equal(await js("__events.find(e=>e.name==='speech.capture.done'&&e.payload.captureId===13).payload.failed"),true);
  await js("__micFailure=true;__listeners['bar-command']({type:'start',captureId:14})");await until(done(14));await until("!armed");await js("__micFailure=false");
  assert.equal(await js("__events.find(e=>e.name==='speech.capture.done'&&e.payload.captureId===14).payload.failed"),true);
  await js("window.__ensureWait=new Promise(resolve=>window.__ensureRelease=resolve);__listeners['bar-command']({type:'start',captureId:15})");await until("armed");await stop();
  assert.equal(await js(done(15)),false);await js("__ensureRelease();__ensureWait=null");await until(done(15));
  await start(16);await js("activeBucket.frames=[new Float32Array(1600).fill(.1)]");await stop();await until("Boolean(window.__finishRelease)");
  await start(17);await js("__finishRelease();__finishRelease=null");await until(done(16));
  assert.equal(await js("armed&&activeBucket.captureId===17"),true);assert.equal(await js(done(17)),false);
  await stop();await until(done(17));
  await js("releaseCapture()");assert.equal(await js("capture===null&&__tracksStopped>0"),true,"microphone release function remains independent of benchmark-hold completion");
  console.log(JSON.stringify({verified:true,normal:true,empty:true,errorCleanup:true,microphoneFailure:true,quickStop:true,overlappingCaptureIds:true,keyReleaseGapHeld:true,noMicrophone:true,noNetwork:true}));
  win.destroy();app.exit(0);
 }catch(error){console.error(error);win.destroy();app.exit(1);}
});
