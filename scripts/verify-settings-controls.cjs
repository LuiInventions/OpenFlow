"use strict";
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { createStore } = require("../src/store");
const { TEXT_MODELS } = require("../src/note-improve");
const root = path.resolve(__dirname,"..");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.setPath("userData",fs.mkdtempSync(path.join(os.tmpdir(),"openflow-controls-")));
app.whenReady().then(async()=>{
  const win=new BrowserWindow({width:820,height:540,show:false,webPreferences:{offscreen:true}});
  const cache=path.join(root,".cache");fs.mkdirSync(cache,{recursive:true});
  try {
    const base=pathToFileURL(path.join(root,"renderer")+path.sep).href;
    const mock=`<base href="${base}"><script>
      window.__devices=[{kind:'audioinput',deviceId:'builtin',label:'Built-in microphone'},{kind:'audioinput',deviceId:'usb',label:'USB microphone'},{kind:'audiooutput',deviceId:'speaker',label:'Speakers'},{kind:'videoinput',deviceId:'camera',label:'Camera'}];
      window.__media=Object.assign(new EventTarget(),{enumerateDevices:async()=>window.__devices,getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})});
      Object.defineProperty(navigator,'mediaDevices',{value:window.__media,configurable:true});
    </script>`;
    fs.writeFileSync(path.join(cache,"settings-controls.html"),fs.readFileSync(path.join(root,"renderer/index.html"),"utf8").replace("<head>","<head>"+mock));
    await win.loadFile(path.join(cache,"settings-controls.html"));
    await win.webContents.insertCSS("*{transition:none!important;animation:none!important;}");
    const settings={...createStore(":memory:").getSettings(),textImprovementModels:TEXT_MODELS,hasKey:true,hasWorkingKey:true,inputDeviceId:"usb",inputDeviceLabel:"USB microphone",openAtLogin:true};
    await win.webContents.executeJavaScript(`window.__desk={settings:${JSON.stringify(settings)},commands:[],pads:[],history:[]};window.__updates=[];
      window.openflow={dispatch:async(action,payload)=>{
        if(action==='settings.save'||action==='settings.soundVolume'){__updates.push(payload);Object.assign(__desk.settings,payload);return {settings:__desk.settings,soundVolume:__desk.settings.soundVolume};}
        if(action==='desk.snapshot')return __desk;return {};
      }};
      state.desk=__desk;state.view='settings';render();`);
    const results=[];
    for(const width of [820,720]) {
      win.setContentSize(width,540);
      for(const theme of ["dark","light"]) {
        await win.webContents.executeJavaScript(`document.documentElement.dataset.theme='${theme}';render();new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
        const layout=await win.webContents.executeJavaScript(`(() => {
          const models=document.querySelector('.models-settings-card'), grid=models.querySelector('.engine-grid'), notes=models.querySelector('.improvement-switches'), model=models.querySelector('.improvement-model-row'), api=models.querySelector('.api-key-block');
          const rows=[...notes.querySelectorAll('.mode-toggle-card')];
          const dictation=[...document.querySelectorAll('.settings-card')].find(card=>card.querySelector('.section-label').textContent==='Dictation');
          const reference=getComputedStyle(dictation.querySelector('.mode-toggle-card'));
          const before=(a,b)=>Boolean(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
          return {heading:models.querySelector('.section-label').textContent,order:before(grid,notes)&&before(notes,api)&&before(model,api),divider:getComputedStyle(api).borderTopWidth,oldDivider:getComputedStyle(notes).borderTopWidth,
            rows:rows.map(row=>{const css=getComputedStyle(row);return {background:css.backgroundColor,radius:css.borderRadius,padding:css.padding,border:css.borderWidth};}),
            reference:{background:reference.backgroundColor,radius:reference.borderRadius,padding:reference.padding,border:reference.borderWidth},inputLast:dictation.lastElementChild.classList.contains('input-device-card'),
            custom:document.querySelectorAll('[role=combobox]').length,native:document.querySelectorAll('select').length,triggerBorders:[...document.querySelectorAll('[role=combobox]')].map(el=>getComputedStyle(el).borderWidth)};
        })()`);
        assert.equal(layout.heading,"Models");assert.equal(layout.order,true);assert.equal(layout.divider,"1px");assert.equal(layout.oldDivider,"0px");
        assert.equal(layout.rows.length,4);for(const row of layout.rows)assert.deepEqual(row,layout.reference);
        assert.equal(layout.inputLast,true);assert.equal(layout.custom,2);assert.equal(layout.native,0);assert.deepEqual(layout.triggerBorders,["0px","0px"]);
        results.push({width,theme,layout:true});
        await win.webContents.executeJavaScript(`document.querySelector('#improvement-model').scrollIntoView({block:'center'});new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
        await win.webContents.executeJavaScript(`document.querySelector('#improvement-model').click()`);
        const popup=await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('.settings-select-menu'),r=el.getBoundingClientRect(),css=getComputedStyle(el);return {background:css.backgroundColor,color:css.color,trigger:getComputedStyle(document.querySelector('#improvement-model')).backgroundColor,role:el.getAttribute('role'),options:el.querySelectorAll('[role=option]').length,inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight};})()`);
        assert.equal(popup.role,"listbox");assert.equal(popup.options,3);assert.equal(popup.inside,true);
        assert.equal(popup.background,"rgb(0, 0, 0)");assert.equal(popup.color,"rgb(255, 255, 255)");assert.equal(popup.trigger,"rgb(0, 0, 0)");
        await win.webContents.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
        fs.writeFileSync(path.join(cache,`settings-model-menu-${theme}-${width}.png`),(await win.webContents.capturePage()).toPNG());
        await win.webContents.executeJavaScript(`document.querySelector('#improvement-model').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
        assert.equal(await win.webContents.executeJavaScript(`document.querySelector('.settings-select-menu')===null`),true);
      }
    }
    const behavior=await win.webContents.executeJavaScript(`(async()=>{
      const wait=async check=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw new Error('Control update timed out');};
      const key=value=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));
      let trigger=document.querySelector('#improvement-model');trigger.focus();key('ArrowDown');key('End');key('Home');key('ArrowDown');key('End');key('Enter');
      await wait(()=>document.querySelector('#improvement-model')?.dataset.value==='gpt-6-sol'&&!document.querySelector('#improvement-model').disabled);
      trigger=document.querySelector('#improvement-model');trigger.focus();key('ArrowDown');for(const letter of 'gpt-6 l')key(letter);key('Enter');
      await wait(()=>document.querySelector('#improvement-model')?.dataset.value==='gpt-6-luna'&&!document.querySelector('#improvement-model').disabled);
      trigger=document.querySelector('#input-device');trigger.scrollIntoView({block:'center'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));trigger.click();
      await wait(()=>document.querySelector('.settings-select-menu')?.querySelectorAll('[role=option]').length===3);
      const deviceOptions=[...document.querySelectorAll('.settings-select-menu [role=option]')].map(el=>el.textContent.trim());
      document.querySelector('.settings-select-menu [data-select-index="1"]').click();
      await wait(()=>__desk.settings.inputDeviceId==='builtin'&&!document.querySelector('#input-device').disabled);
      __devices=__devices.filter(device=>device.deviceId!=='builtin');__media.dispatchEvent(new Event('devicechange'));
      await wait(()=>document.querySelector('#input-device-status').textContent.includes('unavailable'));
      const unavailable=document.querySelector('#input-device').textContent;
      __devices.push({kind:'audioinput',deviceId:'builtin',label:'Built-in microphone'});__media.dispatchEvent(new Event('devicechange'));
      await wait(()=>document.querySelector('#input-device-status').textContent==='');
      document.querySelector('#input-device').click();document.querySelector('h1').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      const outsideClosed=!document.querySelector('.settings-select-menu');
      return {updates:__updates,deviceOptions,unavailable,outsideClosed,selected:__desk.settings.inputDeviceId};
    })()`);
    assert.deepEqual(behavior.updates,[{noteImproveModel:"gpt-6-sol"},{noteImproveModel:"gpt-6-luna"},{inputDeviceId:"builtin",inputDeviceLabel:"Built-in microphone"}]);
    assert.deepEqual(behavior.deviceOptions,["System default","Built-in microphone","USB microphone"]);
    assert.match(behavior.unavailable,/unavailable/);assert.equal(behavior.outsideClosed,true);assert.equal(behavior.selected,"builtin");
    const bubble = await win.webContents.executeJavaScript(`(async () => {
      const order = () => [...document.querySelectorAll('#bubble-preview-pill [data-elem-id]')].map(item => item.dataset.elemId);
      const click = selector => document.querySelector(selector).click();
      const drag = (from, to) => {
        const dataTransfer = new DataTransfer();
        document.querySelector(from).dispatchEvent(new DragEvent('dragstart', {bubbles:true, dataTransfer}));
        document.querySelector(to).dispatchEvent(new DragEvent('dragover', {bubbles:true, cancelable:true, dataTransfer}));
        document.querySelector(to).dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer}));
      };
      document.querySelector('.manage-elements-card').scrollIntoView();
      const buttonsRemoved = !document.querySelector('#bubble-reset,#bubble-save,.bubble-manage-actions');
      const centered = [...document.querySelectorAll('.elem-badge')].every(badge => {
        const rect = badge.getBoundingClientRect(), icon = badge.querySelector('svg').getBoundingClientRect();
        return Math.abs(rect.left + rect.width / 2 - icon.left - icon.width / 2) < .5
          && Math.abs(rect.top + rect.height / 2 - icon.top - icon.height / 2) < .5;
      });
      const iconOnly = [...document.querySelectorAll('[data-shelf-elem]')].every(item => item.querySelector('svg') && !item.textContent.trim());
      click('[data-elem-remove=note]');
      const removed = order();
      drag('[data-shelf-elem=note]', '[data-elem-id=shot]');
      const added = order();
      drag('[data-elem-id=shot]', '[data-elem-id=tune]');
      const reordered = order();
      drag('[data-elem-id=tune]', '.removed-elements-shelf');
      const draggedOut = order();
      click('[data-elem-add=voice]');
      drag('[data-voice-note-drag]', '.removed-elements-shelf');
      const voiceRemoved = Boolean(document.querySelector('[data-elem-add=vnote] .elem-plus-btn, [data-elem-add=vnote].elem-plus-btn'));
      click('[data-elem-add=vnote]');
      await bubbleSaveQueue;
      await load();
      return { buttonsRemoved, centered, iconOnly, removed, added, reordered, draggedOut, voiceRemoved, saved:order(),
        voiceNote:__desk.settings.voiceNoteButton, updates:__updates.slice(3) };
    })()`);
    assert.equal(bubble.buttonsRemoved, true);
    assert.equal(bubble.centered, true);
    assert.equal(bubble.iconOnly, true);
    assert.deepEqual(bubble.removed, ["tune","shot"]);
    assert.deepEqual(bubble.added, ["tune","note","shot"]);
    assert.deepEqual(bubble.reordered, ["shot","tune","note"]);
    assert.deepEqual(bubble.draggedOut, ["shot","note"]);
    assert.equal(bubble.voiceRemoved, true);
    assert.deepEqual(bubble.saved, ["shot","note","voice"]);
    assert.equal(bubble.voiceNote, true);
    assert.equal(bubble.updates.length, 7);
    await win.webContents.executeJavaScript("document.querySelector('.manage-elements-card').scrollIntoView();new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    fs.writeFileSync(path.join(cache,"manage-elements-light.png"),(await win.webContents.capturePage()).toPNG());
    const newControls=await win.webContents.executeJavaScript(`(async()=>{
      const slider=document.querySelector('#dictation-volume');
      const sliderCard=slider.closest('.mode-toggle-card');
      const toggle=()=>document.querySelector('[data-autostart-toggle]');
      const initial={volume:slider.valueAsNumber,autostart:toggle().getAttribute('aria-checked')};
      slider.focus();slider.value='0';slider.dispatchEvent(new Event('input',{bubbles:true}));
      slider.dispatchEvent(new Event('change',{bubbles:true}));
      await Promise.resolve();
      const output=slider.nextElementSibling.value, retainedFocus=document.activeElement===slider;
      toggle().click();await new Promise(resolve=>requestAnimationFrame(resolve));
      const off=toggle().getAttribute('aria-checked');
      toggle().click();await new Promise(resolve=>requestAnimationFrame(resolve));
      return {initial,output,retainedFocus,off,on:toggle().getAttribute('aria-checked'),
        section:toggle().closest('.settings-card').querySelector('.section-label').textContent,
        afterSounds:!!sliderCard.previousElementSibling.querySelector('[data-dictation-sounds-toggle]'),updates:__updates.slice(-3)};
    })()`);
    assert.deepEqual(newControls,{initial:{volume:100,autostart:"true"},output:"0%",retainedFocus:true,off:"false",on:"true",
      section:"Style & App",afterSounds:true,updates:[{soundVolume:0},{openAtLogin:false},{openAtLogin:true}]});
    win.setContentSize(820,540);
    await win.webContents.executeJavaScript(`document.documentElement.dataset.theme='dark';document.querySelector('#input-device').scrollIntoView({block:'center'});new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    await win.webContents.executeJavaScript(`document.querySelector('#input-device').click();new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    assert.equal(await win.webContents.executeJavaScript(`getComputedStyle(document.querySelector('.settings-select-menu')).backgroundColor`),"rgb(0, 0, 0)");
    fs.writeFileSync(path.join(cache,'settings-input-menu-dark.png'),(await win.webContents.capturePage()).toPNG());
    console.log(JSON.stringify({verified:true,results,keyboardAndMouse:true,hotplug:true,settingsPayloads:true}));app.exit(0);
  }catch(error){console.error(error);app.exit(1);}
});
