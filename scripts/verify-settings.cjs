"use strict";
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "openflow-settings-")));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 820, height: 540, show: false, webPreferences: { offscreen: true } });
  try {
    await win.loadFile(path.join(root, "renderer/index.html"));
    const results = [];
    for (const width of [820, 720]) {
      win.setContentSize(width, 540);
      for (const theme of ["dark", "light"]) {
        for (const installed of [true, false]) {
          const result = await win.webContents.executeJavaScript(`(() => {
            document.documentElement.dataset.theme = ${JSON.stringify(theme)};
            state.desk = { settings: { theme: ${JSON.stringify(theme)}, parakeet: { installed: ${installed} }, textImprovementModels: [], bubbleElements: ['voice'], voiceNoteButton: false }, commands: [] };
            document.querySelector('#view').innerHTML = settingsHtml();
            const cards = [...document.querySelectorAll('.engine-option')].map(card => {
              const r = card.getBoundingClientRect(), label = card.querySelector('.engine-multilingual').getBoundingClientRect();
              return {height:r.height, bottomGap:r.bottom-label.bottom, overflow:card.scrollHeight>card.clientHeight+1};
            });
            const removed = [...document.querySelectorAll('[data-shelf-elem]')].map(item => {
              const icon = item.querySelector('.elem-single, .elem-vnote');
              return {round:getComputedStyle(icon).borderRadius, background:getComputedStyle(item).backgroundColor, color:getComputedStyle(icon).color, icons:item.querySelectorAll('svg').length, text:item.textContent.trim(), plus:item.querySelector('.elem-plus-btn') !== null, draggable:item.draggable};
            });
            const themeSwitch = document.querySelector('[data-theme-toggle]');
            const styleToggle = { checked: themeSwitch.getAttribute('aria-checked'), track: getComputedStyle(themeSwitch).backgroundColor,
              thumb: getComputedStyle(themeSwitch.querySelector('.switch-thumb')).backgroundColor };
            return { cards, removed, styleToggle, speeds:[...document.querySelectorAll(".engine-metric-row:last-child strong")].map(el=>el.textContent), speedBars:[...document.querySelectorAll(".engine-metric-row:last-child .engine-bar-fill")].map(el=>el.style.width) };
          })()`);
          for (const card of result.cards) {
            assert.ok(!card.overflow, JSON.stringify({width,theme,installed,card}));
            assert.ok(card.bottomGap <= 20, JSON.stringify({width,theme,installed,card}));
            assert.ok(card.bottomGap >= 10);
          }
          assert.deepEqual(result.speeds,["5–35×","26,0\u00d7"]);
          assert.deepEqual(result.speedBars,["30%","26%"]);
          assert.deepEqual(result.styleToggle,{checked:String(theme==="dark"),track:"rgb(0, 0, 0)",thumb:"rgb(255, 255, 255)"});
          assert.equal(result.removed.length, 4);
          for (const item of result.removed) {
            assert.equal(item.round, "50%");
            assert.equal(item.background, "rgb(0, 0, 0)");
            assert.equal(item.color, "rgb(255, 255, 255)");
            assert.equal(item.icons, 2);
            assert.equal(item.text, "");
            assert.equal(item.plus, true);
            assert.equal(item.draggable, true);
          }
          results.push({width,theme,installed,cards:result.cards});
        }
        await win.webContents.executeJavaScript(`document.querySelector('.manage-elements-card').scrollIntoView(); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
        fs.mkdirSync(path.join(root, ".cache"), {recursive:true});
        fs.writeFileSync(path.join(root, ".cache", `settings-${theme}-${width}.png`), (await win.webContents.capturePage()).toPNG());
      }
    }
    await win.webContents.executeJavaScript(`document.documentElement.dataset.theme='dark'; state.sttInfoParakeet=true; state.sttInfoOpenai=true; document.querySelector('#view').innerHTML=settingsHtml(); document.querySelector('#view').scrollIntoView(); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    fs.writeFileSync(path.join(root,".cache","ai-info-dark.png"),(await win.webContents.capturePage()).toPNG());
    console.log(JSON.stringify({verified:true,results})); app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
