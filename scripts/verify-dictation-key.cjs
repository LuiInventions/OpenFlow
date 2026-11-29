"use strict";
// Production settings IPC, key persistence, cleanup and renderer; synthetic key,
// mocked provider responses and speech hardware. No network/audio/desktop paste.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const root = path.resolve(__dirname,".."), evidence = path.join(root,".cache","dictation-key-verification");
fs.mkdirSync(evidence,{recursive:true});
app.setPath("userData",fs.mkdtempSync(path.join(evidence,"profile-")));
process.env.OPENFLOW_SMOKE="1";
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.whenReady().then(async()=>{
  let win;
  try {
    let checks=0, improvements=0, responseStatus=200;
    global.__openflowTestFetch=async(_url,init)=>{
      const body=JSON.parse(init.body);await pause(30);
      const cleaning=body.response_format?.json_schema?.name==="dictation_cleanup";
      if(cleaning)improvements++;else checks++;
      return {ok:responseStatus===200,status:responseStatus,json:async()=>({choices:[{message:{content:cleaning?JSON.stringify({text:"Hallo Welt."}):"OK"}}],usage:{prompt_tokens:20,completion_tokens:5}})};
    };
    const filename=path.join(root,"electron/main.cjs"),loaded=new Module(filename,module);
    loaded.filename=filename;loaded.paths=Module._nodeModulePaths(path.dirname(filename));
    const source=fs.readFileSync(filename,"utf8").split("const gotLock = app.requestSingleInstanceLock();")[0]
      .replace("const apiFetch = (...args) => electronNet.fetch(...args);","const apiFetch = (...args) => global.__openflowTestFetch(...args);");
    loaded._compile(source+`
      store=createStore(path.join(app.getPath("userData"),"openflow.json"));
      store.updateSettings({onboardingDone:true,aiFeaturesOnboardingDone:true,noteImproveOnboardingDone:true,noteImproveOnboardingRelease:"1.5.6"});
      cachedApiKey="";
      const pasted=[],configs=[],keyWrites=[];let rejectNextKeyWrite=false;
      pasteText=async(text,target)=>pasted.push({text,target});
      const saveSettings=actions["settings.save"];
      actions["settings.save"]=payload=>{if(Object.hasOwn(payload||{},"apiKey")){if(rejectNextKeyWrite){rejectNextKeyWrite=false;throw new Error("Synthetic key persistence failure");}keyWrites.push(Boolean(payload.apiKey));}return saveSettings(payload);};
      overlayWindow={isDestroyed:()=>false,isVisible:()=>true,setOpacity(){},setIgnoreMouseEvents(){},webContents:{isLoading:()=>false,send:(_event,value)=>configs.push(value)}};
      module.exports={actions,store,readKey,keyPath,commitTranscript,pasted,configs,keyWrites,setWindow:win=>mainWindow=win,failNextKeyChange:()=>rejectNextKeyWrite=true,setLegacyKey:writeKey,rejectKey:key=>ensureApiKeyStatus().reject(key)};`,filename);
    const api=loaded.exports,gpu=require("../src/gpu"),parakeet=require("../src/parakeet");let device="cpu";
    gpu.status=()=>({available:true,installed:true,checked:true,device:{name:"Test GPU",build:"cuda11"}});gpu.detect=async()=>gpu.status();
    parakeet.getStatus=()=>({installed:true,state:"ready",device});parakeet.isModelInstalled=()=>true;parakeet.switchDevice=async next=>{device=next;};
    win=new BrowserWindow({show:false,width:820,height:900,webPreferences:{preload:path.join(root,"electron/preload.cjs"),contextIsolation:true,backgroundThrottling:false}});
    api.setWindow(win);await win.loadFile(path.join(root,"renderer/index.html"));
    const js=async code=>{try{return await win.webContents.executeJavaScript(code);}catch(error){throw new Error(`Renderer check failed: ${code}`,{cause:error});}};
    const until=async code=>{for(let i=0;i<200;i++){if(await js(code))return;await pause(15);}throw new Error(`Timed out: ${code}`);};
    await until("Boolean(state.desk)");await js("state.view='settings';render()");
    const cardDisabled = "document.querySelector('[data-stt-select=openai]').getAttribute('aria-disabled')==='true'";
    assert.equal(await js(cardDisabled),true);
    assert.equal(await js("document.querySelector('[data-stt-select=openai]').tabIndex"),-1);
    assert.equal(await js("document.querySelector('[data-stt-select=openai]').inert"),false);
    assert.equal(await js("getComputedStyle(document.querySelector('[data-stt-select=openai]')).opacity"),"1");
    await js("document.querySelector('[data-stt-select=openai]').click();document.querySelector('[data-stt-select=openai]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
    assert.equal(await js("state.confirmSttEngine"),null);
    const inspectWithoutKey=async function inspectWithoutKey(scope, disabled = true) {
  const details = `getComputedStyle(document.querySelector('${scope} [data-stt-select=openai] .engine-info-view')).visibility`;
  for (let cycle = 0; cycle < 3; cycle++) {
    win.webContents.sendInputEvent({type:"mouseMove",x:5,y:5});
    const position=await js(`(()=>{const button=document.querySelector('${scope} .gpt-info-toggle');button.scrollIntoView({block:'center'});window.__gptInfoButton=button;const r=button.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
    win.webContents.sendInputEvent({type:"mouseMove",...position});
    await until(`${details}==='visible'`);
    const appearance=await js(`(()=>{const button=document.querySelector('${scope} .gpt-info-toggle'),card=button.closest('.engine-option'),r=button.getBoundingClientRect();return {same:button===window.__gptInfoButton,count:card.querySelectorAll('[data-stt-info=openai]').length,x:r.x+r.width/2,y:r.y+r.height/2,cardOpacity:getComputedStyle(card).opacity,contentOpacity:getComputedStyle(card.querySelector('.engine-info-view')).opacity,buttonOpacity:Number(getComputedStyle(button).opacity),disabled:card.getAttribute('aria-disabled'),filter:getComputedStyle(card).filter};})()`);
    assert.equal(appearance.same,true);assert.equal(appearance.count,1);assert.ok(Math.abs(appearance.x-position.x)<=.6&&Math.abs(appearance.y-position.y)<=.6,JSON.stringify({scope,cycle,position,appearance}));
    assert.equal(appearance.cardOpacity,"1");assert.equal(appearance.filter,"none");assert.equal(appearance.contentOpacity,disabled?"0.4":"1");assert.ok(appearance.buttonOpacity>=.8);assert.equal(appearance.disabled,String(disabled));
    assert.match(await js(`document.querySelector('${scope} [data-stt-select=openai] .engine-info-view').textContent`),/96%.*WER.*3,6%.*26,0×/);
    win.webContents.sendInputEvent({type:"mouseDown",button:"left",clickCount:1,...position});
    win.webContents.sendInputEvent({type:"mouseUp",button:"left",clickCount:1,...position});
    assert.equal(api.store.getSettings().sttEngine,"parakeet");assert.equal(await js("state.confirmSttEngine"),null);
    if(cycle===0){await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");fs.writeFileSync(path.join(evidence,`gpt-info-${disabled?'no-key':'verified-key'}-${scope==='#view'?'settings':'onboarding'}.png`),(await win.webContents.capturePage()).toPNG());}
    const leave=cycle===1?await js(`(()=>{const r=document.querySelector('${scope} [data-stt-select=openai]').getBoundingClientRect();return {x:Math.round(r.left+15),y:Math.round(r.top+60)};})()`):{x:5,y:5};
    win.webContents.sendInputEvent({type:"mouseMove",...leave});
    await until(`${details}==='hidden'`);
    assert.equal(await js(`document.querySelector('${scope} [data-stt-select=openai]').classList.contains('is-pinned')`),false);
  }
};
    await inspectWithoutKey("#view");
    await assert.rejects(api.actions["settings.save"]({sttEngine:"openai"}),/valid API key/);
    assert.equal(api.store.getSettings().sttEngine,"parakeet");
    await js("state.onboardingStep='ai-features';paintOnboarding();document.querySelector('#onboarding [data-stt-select=openai]').click()");
    assert.equal(api.store.getSettings().sttEngine,"parakeet","Onboarding cannot select GPT without a saved key");
    await inspectWithoutKey("#onboarding");
    await js("state.onboardingStep=null;render()");
    assert.equal(await js("document.querySelector('#save-key').disabled"),true);
    await js("document.querySelector('#api-key').value='sk-openflow-synthetic-a';document.querySelector('#api-key').dispatchEvent(new Event('input'));document.querySelector('#api-key').dispatchEvent(new Event('change'))");
    await pause(60);assert.equal(api.keyWrites.length,0,"Typing/blur must not save without Save Key or Enter");
    assert.equal(await js(cardDisabled),true,"An unsaved key does not enable GPT");
    for(const rejectedStatus of [401,403,404,429,503]){
      responseStatus=rejectedStatus;
      await js("document.querySelector('#save-key').click()");
      assert.equal(fs.existsSync(api.keyPath()),false,"Checking must never persist a draft");
      await until("!state.apiKeyBusy && Boolean(state.apiKeyError)");
      assert.equal(api.readKey(),"");assert.equal(fs.existsSync(api.keyPath()),false);
      assert.equal(await js(cardDisabled),true);
      assert.equal(await js("!document.querySelector('#api-key').readOnly && document.querySelector('#api-key').value==='sk-openflow-synthetic-a' && document.querySelector('#save-key').textContent==='Save Key' && !document.querySelector('#save-key').disabled && document.querySelector('#remove-key').hidden && document.querySelector('[data-note-improve-enabled]').disabled && document.querySelector('[data-dictation-cleanup-enabled]').disabled"),true);
      await assert.rejects(api.actions["settings.save"]({sttEngine:"openai"}),/valid API key/);
    }
    api.setLegacyKey("sk-legacy-rejected");await js("load()");
    assert.equal(await js("state.desk.settings.hasKey && !state.desk.settings.hasWorkingKey"),true);
    assert.equal(await js(cardDisabled),true,"Stored but unchecked legacy keys cannot enable GPT");
    await assert.rejects(api.actions["settings.save"]({sttEngine:"openai"}),/valid API key/);
    responseStatus=401;await api.actions["settings.verifyKey"]();await js("load()");
    assert.equal(api.readKey(),"");assert.equal(fs.existsSync(api.keyPath()),false,"Rejected legacy keys are removed");
    responseStatus=200;checks=0;api.keyWrites.length=0;
    await js("document.querySelector('#api-key').value='sk-openflow-synthetic-a';document.querySelector('#api-key').dispatchEvent(new Event('input'))");
    api.failNextKeyChange();await js("document.querySelector('#save-key').click()");
    await until("!state.apiKeyBusy && Boolean(state.apiKeyError) && !document.querySelector('#save-key').disabled");
    assert.equal(fs.existsSync(api.keyPath()),false);
    assert.equal(await js("!document.querySelector('#save-key').disabled && document.querySelector('#api-key').value==='sk-openflow-synthetic-a'"),true);
    await js("document.querySelector('#save-key').click();saveApiKey()");
    await until("!state.apiKeyBusy && document.querySelector('#save-key')?.textContent==='Saved'");
    assert.equal(checks,1);assert.deepEqual(api.keyWrites,[true]);assert.equal(fs.existsSync(api.keyPath()),true);
    assert.equal(await js(cardDisabled),false,"Saving enables GPT without a restart");
    await inspectWithoutKey("#view", false);
    await js("document.querySelector('[data-stt-select=openai]').click()");
    assert.equal(await js("state.confirmSttEngine"),"openai");
    await js("state.confirmSttEngine=null;paintConfirmModal()");
    assert.equal(await js("document.querySelector('#save-key').disabled && !document.querySelector('#remove-key').hidden && document.querySelector('#api-key').readOnly && document.querySelector('#api-key').value===''") ,true);
    await js("document.querySelector('#save-key').click();saveApiKey();load()");assert.equal(checks,1);

    await api.actions["settings.save"]({dictationCleanupEnabled:true,dictationCleanupMode:"polished"});
    for(const target of ["cpu","gpu"]){
      await api.actions["settings.save"]({sttEngine:"openai"});
      await api.actions["settings.save"]({sttEngine:"parakeet"});
      await api.actions["parakeet.device.switch"]({device:target,confirmed:true});
      await js("load()");
      assert.equal(await js("!document.querySelector('[data-dictation-cleanup-enabled]').disabled && document.querySelector('[data-dictation-cleanup-enabled]').getAttribute('aria-checked')==='true'"),true);
      assert.equal(api.configs.at(-1).dictationCleanupEnabled,true,"Bubble supports local STT");
      for(const mode of ["compact","polished"]){
        await api.actions["settings.save"]({dictationCleanupMode:mode});
        const result=await api.commitTranscript("Ähm, hallo Welt.",{text:"Ähm, hallo Welt.",usedPhrases:[],followUps:[]},{paste:true,sttEngine:"parakeet",targetHwnd:123});
        assert.equal(result.text,"Hallo Welt.");assert.equal(result.history.stt_engine,"parakeet");assert.equal(result.history.cleanup_status,"cleaned");assert.equal(result.history.cleanup_provider,"openai");assert.equal(result.history.cleanup_mode,mode);
      }
    }
    assert.equal(improvements,4);assert.equal(api.pasted.length,4);
    assert.equal(require("../src/store").createStore(path.join(app.getPath("userData"),"openflow.json")).getSettings().dictationCleanupEnabled,true);
    for(const width of [820,720])for(const theme of ["dark","light"]){
      win.setContentSize(width,900);await js(`document.documentElement.dataset.theme='${theme}';render();document.querySelector('.api-key-block').scrollIntoView({block:'center'})`);
      assert.equal(await js("(()=>{const r=document.querySelector('.key-row').getBoundingClientRect();return [...document.querySelector('.key-row').children].every(el=>{const b=el.getBoundingClientRect();return b.left>=r.left&&b.right<=r.right+1})})()"),true);
      win.showInactive();await pause(100);fs.writeFileSync(path.join(evidence,`saved-key-${theme}-${width}.png`),(await win.webContents.capturePage()).toPNG());win.hide();
    }
    api.failNextKeyChange();await js("document.querySelector('#remove-key').click()");
    await until("!state.apiKeyBusy && Boolean(state.apiKeyError) && !document.querySelector('#remove-key').disabled && document.querySelector('#save-key').textContent==='Saved'");
    assert.equal(fs.existsSync(api.keyPath()),true);
    assert.equal(await js("state.desk.settings.hasKey && !document.querySelector('#remove-key').disabled && document.querySelector('#save-key').textContent==='Saved'"),true);
    await js("document.querySelector('#remove-key').click();removeApiKey()");
    await until("!state.apiKeyBusy && !state.desk.settings.hasKey");
    assert.equal(await js(cardDisabled),true,"Removing the key immediately disables GPT again");
    assert.equal(api.readKey(),"");assert.equal(fs.existsSync(api.keyPath()),false);assert.equal(api.configs.at(-1).dictationCleanupEnabled,false);
    assert.equal(await js("document.querySelector('#api-key').value==='' && !document.querySelector('#api-key').readOnly && document.querySelector('#remove-key').hidden && document.querySelector('#save-key').textContent==='Save Key' && document.querySelector('[data-dictation-cleanup-enabled]').disabled"),true);
    const count=improvements;
    const raw=await api.commitTranscript("Ähm, hallo Welt.",{text:"Ähm, hallo Welt.",usedPhrases:[],followUps:[]},{paste:true,sttEngine:"parakeet",targetHwnd:123});
    assert.equal(raw.text,"Ähm, hallo Welt.");assert.equal(improvements,count);
    await js("document.querySelector('#api-key').value='sk-openflow-synthetic-b';document.querySelector('#api-key').dispatchEvent(new Event('input'));document.querySelector('#api-key').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
    await until("!state.apiKeyBusy && state.desk.settings.hasKey");assert.equal(api.readKey(),"sk-openflow-synthetic-b");assert.equal(checks,2);assert.deepEqual(api.keyWrites,[true,false,true]);
    await js("document.querySelector('#remove-key').click()");await until("!state.apiKeyBusy && !state.desk.settings.hasKey");
    responseStatus=401;
    api.store.updateSettings({onboardingDone:false,aiFeaturesOnboardingDone:false});
    await js("state.onboardingStep='ai-features';state.onboardingKey='sk-onboard-rejected';paintOnboarding();saveOnboardingKey()");
    await until("!state.onboardingBusy && Boolean(state.onboardingError)");
    assert.equal(fs.existsSync(api.keyPath()),false);
    assert.equal(await js("document.querySelector('#onboarding [data-stt-select=openai]').getAttribute('aria-disabled')==='true' && document.querySelector('#onboarding [data-note-improve-enabled]').disabled && document.querySelector('#onboarding [data-dictation-cleanup-enabled]').disabled && state.onboardingKey==='sk-onboard-rejected'"),true);
    responseStatus=200;
    await js("state.onboardingKey='sk-onboard-valid';saveOnboardingKey()");
    await until("!state.onboardingBusy && state.desk.settings.hasWorkingKey");
    await inspectWithoutKey("#onboarding", false);
    assert.equal(await js("document.querySelector('#onboarding [data-stt-select=openai]').getAttribute('aria-disabled')==='false' && !document.querySelector('#onboarding [data-note-improve-enabled]').disabled && !document.querySelector('#onboarding [data-dictation-cleanup-enabled]').disabled"),true);
    api.rejectKey("sk-onboard-valid");await js("load()");
    assert.equal(api.readKey(),"");assert.equal(fs.existsSync(api.keyPath()),false,"A later rejection removes the saved key");
    console.log(JSON.stringify({verified:true,parakeetDevices:["cpu","gpu"],cleanupModes:["compact","polished"],improvementRequests:improvements,savedState:true,duplicateSaveBlocked:true,removeClearsStoredKey:true,keyPersistenceFailureRecovery:true,replacementWithEnter:true,rejectedDrafts:[401,403,404,429,503],rejectedLegacyKeyRemoved:true,onboardingValidation:true,revokedKeyRemoved:true,gptInfoWithoutKey:true,layouts:4,noNetwork:true}));
    win.destroy();app.exit(0);
  }catch(error){console.error(error);if(win&&!win.isDestroyed())win.destroy();app.exit(1);}
});
