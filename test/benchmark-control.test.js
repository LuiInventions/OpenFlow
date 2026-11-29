"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{fork}=require("node:child_process");
const {createBenchmarkControl}=require("../src/benchmark-control");
const {createHost}=require("../src/parakeet-host");
test("a benchmark host can close while its controller is still starting",{skip:process.platform!=="win32",timeout:20000},async()=>{
 const host=createHost({},undefined,undefined,{benchmarkOnly:true});
 let paused=false;const gating=host.setBenchmarkPaused(true).then(()=>paused=true);
 await Promise.resolve();await Promise.resolve();
 assert.equal(paused,true,"dictation pause must not wait for controller compilation while no native work exists");
 await gating;
 await host.stop();assert.equal(host.isRunning(),false);await host.stop();
});
test("Windows benchmark child freezes and resumes without losing its process",{skip:process.platform!=="win32",timeout:20000},async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"openflow-control-test-")),filename=path.join(directory,"worker.cjs");
 fs.writeFileSync(filename,"let n=0;function work(){const end=performance.now()+2;while(performance.now()<end)n++;setImmediate(work);}work();setInterval(()=>process.send(n),30);process.on('disconnect',()=>process.exit(0));");
 const child=fork(filename,[],{windowsHide:true,stdio:["ignore","ignore","ignore","ipc"]});
 let count=0,last=0,control;child.on("message",value=>{count++;last=value;});
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 try{
  control=createBenchmarkControl(child.pid);await control.ready;await control.setPaused(false);await pause(100);
  await control.setPaused(true);await pause(60);const frozen=count,progress=last;
  await pause(160);assert.equal(count,frozen);assert.equal(last,progress);
  await control.setPaused(false);await pause(100);assert.ok(count>frozen);assert.ok(last>progress);
  await control.setPaused(true);const beforeClose=count;await control.close();await pause(100);
  assert.ok(count>beforeClose,"closing the controller resumes its child");
 }finally{
  const exited=new Promise(resolve=>child.once("exit",resolve));child.kill();await exited;
  if(control)await control.close();fs.unlinkSync(filename);fs.rmdirSync(directory);
 }
});
