"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {createRequire}=require("node:module");
function fixture({blocked=false,drift=false,speedFactor=1,clockStep=10000,measureGate}={}) {
  const filename=path.resolve(__dirname,"../src/parakeet.js"),realRequire=createRequire(filename),hosts=[];
  const files=JSON.parse(fs.readFileSync(filename,"utf8").match(/const REQUIRED_FILES = (\[[\s\S]*?\n\]);/)[1]);
  let clock=0;
  const module={exports:{}};
  const localRequire=name=>{
    if(name==="node:fs")return {...fs,existsSync:()=>true,statSync:file=>({size:files.find(f=>file.endsWith(f.name))?.expectedBytes||1,mtimeMs:1})};
    if(name==="node:perf_hooks")return {performance:{now:()=>++clock*clockStep}};
    if(name==="./benchmark-telemetry")return {cpuTimes:()=>({total:1,idle:1}),cpuUsage:()=>12,gpuTelemetry:async()=>null};
    if(name==="./parakeet-host")return {createHost(config,nativePath,deviceId,options){
      let rejectPending;
      const host={config,nativePath,deviceId,options,lengths:[],measured:[],iterations:[],pauses:0,stopped:false,ready:async()=>{},isRunning:()=>!host.stopped,
        transcribe:async samples=>{host.lengths.push(samples.length);if(blocked)return new Promise((_,reject)=>{rejectPending=reject;});return {text:"discard this benchmark transcript"};},
        measure:async(samples,rate,iterations)=>{const factor=drift?1+Math.floor(host.measured.length/(config.modelConfig.provider==='cpu'?9:15))*.3:1;host.measured.push(samples.length);host.iterations.push(iterations);await measureGate?.(host, samples.length, () => new Promise((_,reject) => { rejectPending=reject; }));return {elapsedMs:({160000:1000,480000:2000,960000:10000})[samples.length]/factor/speedFactor};},
        pauseMeasurement:async()=>{host.pauses++;rejectPending?.(new Error("Speed check paused"));rejectPending=undefined;},
        stop:async()=>{host.stopped=true;rejectPending?.(new Error("worker stopped"));}};
      hosts.push(host);return host;
    }};
    if(name==="./gpu")return {status:()=>({available:true,installed:true,device:{build:"cuda11",uuid:"test-gpu"}}),modelDir:()=>"gpu-model",nativeDir:()=>"gpu-native",MODEL_FILES:[]};
    return realRequire(name);
  };
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{module,require:localRequire,__dirname:path.dirname(filename),Buffer,AbortController,Float32Array,process:{env:{},arch:"x64"}},{filename});
  return {model:module.exports,hosts};
}
test("benchmarks the exact fixtures after an untimed warm-up and keeps the selected device",async()=>{
  const {model,hosts}=fixture();
  const progress=[];
  const result=await model.measureSpeed("gpu","profile",value=>progress.push(value));
  assert.equal(progress[0].phase,"preparing");
  assert.equal(progress.find(value=>value.remainingMs>0).remainingMs,470000,"GPU ETA uses completed batch and probe wall times, including the verification reserve");
  assert.equal(progress.at(-1).remainingMs,0);
  assert.deepEqual(hosts[0].lengths,[160000,480000,960000]);
  assert.equal(hosts[0].measured.length,33,"three GPU pilot calls are untimed warm-up");
  for(const length of [160000,480000,960000])assert.equal(hosts[0].measured.slice(3).filter(n=>n===length).length,10);
  assert.notDeepEqual(hosts[0].measured.slice(3,6),hosts[0].measured.slice(6,9));
  assert.equal(result.speedX,10);
  assert.equal(result.stable,true);
  assert.equal(result.samples[0].count,10);
  assert.equal(result.blocks[0].samples[0].roundTripMs,10000,"parent IPC time is recorded separately from worker time");
  assert.equal(hosts[0].config.modelConfig.provider,"cuda");
  assert.equal(hosts[0].options,undefined,"same priority as ordinary dictation");
  assert.equal(hosts[0].stopped,true);
  assert.equal(model.getStatus("profile").device,"cpu");
  assert.equal(model.getStatus("profile").benchmarking,false);
});
test("inconsistent blocks get one additional block and remain explicitly provisional",async()=>{
  const {model,hosts}=fixture({drift:true});
  const remaining=[];
  const result=await model.measureSpeed("cpu","profile",value=>remaining.push(value.remainingMs));
  assert.equal(result.stable,false);assert.equal(result.blocks.length,3);
  assert.equal(remaining.filter(Number.isFinite)[15],90000,"the extra block is already budgeted when verification starts");
  assert.equal(remaining.filter(Number.isFinite).every((value,i,values)=>i===0||value<=values[i-1]),true,"the extra block does not reset the forecast");
  assert.equal(hosts[0].measured.length,27);assert.equal(hosts[0].stopped,true);
});

test("CPU work is roughly halved while retaining all lengths and two consistent blocks",async()=>{
  const {model,hosts}=fixture();
  const progress=[];
  const result=await model.measureSpeed("cpu","profile",value=>progress.push(value)),host=hosts[0];
  const firstTime=progress.findIndex(value=>value.remainingMs>0);
  assert.equal(progress[firstTime].remainingMs,240000,"no ETA until every length has been timed, then include the full potential work");
  assert.equal(progress[firstTime-1].remainingMs,null);
  assert.equal(progress[firstTime+1].remainingMs,230000,"completed work reduces the time based on real sample throughput");
  assert.equal(progress.at(-1).remainingMs,0);
  assert.deepEqual(host.lengths,[160000],"one short CPU warm-up outside the timed samples");
  assert.equal(host.measured.length,18);assert.equal(result.blocks.length,2);assert.equal(result.stable,true);
  for(const sample of result.samples)assert.equal(sample.count,6);
  const work=[...host.lengths,...host.measured].reduce((sum,length)=>sum+length/16000,0);
  assert.ok(work/1100>=.45&&work/1100<=.6,`CPU audio work ratio ${work/1100}`);
  assert.equal(result.speedX,10);assert.equal(host.stopped,true);
});
test("fast GPU samples use an adaptive native timing window without adding IPC to speed",async()=>{
  const {model,hosts}=fixture({speedFactor:10,clockStep:1000});
  const times=[];
  const result=await model.measureSpeed("gpu","profile",value=>times.push(value.remainingMs));
  assert.equal(times.find(value=>value>0),90000,"fast GPU includes a minute of initial contingency");
  assert.equal(result.speedX,100);assert.equal(result.stable,true);
  const byLength={160000:20,480000:10,960000:2};
  hosts[0].measured.slice(3).forEach((length,i)=>assert.equal(hosts[0].iterations[i+3],byLength[length]));
});

test("worker times native recognition and returns no benchmark transcript",async()=>{
  const handlers={},sent=[];let time=10,decoded=0;
  const recognizer={createStream:()=>({acceptWaveform:()=>{}}),decodeAsync:async()=>{decoded++;return {text:"private benchmark text",lang:"en"};}};
  const filename=path.resolve(__dirname,"../src/parakeet-worker.js");
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{Buffer,Float32Array,process:{on:(event,fn)=>handlers[event]=fn,send:message=>sent.push(message)},require:name=>name==="node:perf_hooks"?{performance:{now:()=>{const value=time;time+=15;return value;}}}:{OfflineRecognizer:{createAsync:async()=>recognizer}}});
  await handlers.message({id:1,type:"load",config:{}});
  const audio={type:"transcribe",samples:Buffer.from(new Float32Array(160).buffer).toString("base64"),sampleRate:16000};
  await handlers.message({...audio,id:2,benchmark:true});
  assert.equal(sent[1].result.elapsedMs,15);assert.equal(sent[1].result.text,undefined);
  await handlers.message({...audio,id:3});
  assert.equal(sent[2].result.text,"private benchmark text");assert.equal(sent[2].result.elapsedMs,undefined);assert.equal(decoded,3);
  await handlers.message({...audio,id:4,benchmark:true,iterations:5});
  assert.equal(sent[3].result.elapsedMs,3);assert.equal(sent[3].result.totalElapsedMs,15);assert.equal(decoded,8);
});

test("optional NVIDIA telemetry is cancelled without probing another executable",async()=>{
  const filename=path.resolve(__dirname,"../src/benchmark-telemetry.js"),actual=createRequire(filename),module={exports:{}};
  let calls=0;
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{module,process:{platform:"win32",env:{SystemRoot:"C:\\Windows",ProgramW6432:"C:\\Program Files"}},require:name=>name==="node:child_process"?{execFile:(_file,_args,options,callback)=>{calls++;options.signal.addEventListener("abort",()=>callback(new Error("aborted")),{once:true});}}:actual(name)});
  const controller=new AbortController();
  const pending=module.exports.gpuTelemetry({index:0},controller.signal);controller.abort();
  assert.equal(await pending,null);assert.equal(calls,1);
});
test("cancelling a running native benchmark stops its worker and leaves no measured state",async()=>{
  const {model,hosts}=fixture({blocked:true});
  const run=model.measureSpeed("cpu","profile");
  const rejected=assert.rejects(run,/worker stopped|aborted/);
  for(let n=0;n<10&&!hosts[0]?.lengths.length;n++)await Promise.resolve();
  await model.cancelBenchmark();await rejected;
  assert.equal(hosts[0].stopped,true);assert.equal(model.getStatus("profile").benchmarking,false);
});

for (const device of ["cpu", "gpu"]) {
  test(`a ${device} pause during a timed sample preserves completed timings and the device order`, async () => {
    let reachedSample;
    const started = new Promise(resolve => { reachedSample = resolve; });
    const pilotCount = device === "gpu" ? 3 : 0;
    const {model,hosts}=fixture({measureGate: (host, length, block) => {
      if (host === hosts[0] && host.measured.length === pilotCount + 5) {
        reachedSample(length);
        return block();
      }
    }});
    const run = model.measureSpeed(device, "profile");
    const interruptedLength = await started;
    await model.pauseBenchmark();
    assert.equal(hosts[0].stopped, true);
    assert.equal(model.getStatus("profile").benchmarking, device);
    assert.equal(model.getStatus("profile").benchmarkProgress.phase, "paused");
    assert.equal(model.getStatus("profile").benchmarkProgress.remainingMs, null);

    await model.switchDevice("gpu", "profile");
    assert.equal(model.getStatus("profile").device, "gpu");
    const wav = fs.readFileSync(path.resolve(__dirname,"../src/benchmark-audio/speech-10s.wav"));
    assert.equal((await model.transcribeWav(wav, "profile")).text, "discard this benchmark transcript");
    assert.equal(hosts.length, 2, "benchmark must stay idle during the whole foreground operation");

    model.resumeBenchmark();
    const result = await run;
    const resumedHost = device === "gpu" ? hosts[1] : hosts[2];
    assert.equal(resumedHost.measured[pilotCount], interruptedLength, "retry only the measurement that overlapped the pause");
    assert.deepEqual([...hosts[0].measured.slice(pilotCount, -1), ...resumedHost.measured.slice(pilotCount)],
      Array.from(result.blocks).flatMap(block => Array.from(block.samples, sample => sample.durationSeconds * 16000)));
    assert.equal(resumedHost.config.modelConfig.provider, device === "gpu" ? "cuda" : "cpu");
    assert.equal(hosts[1].stopped, false, "leave the selected dictation worker warm");
    assert.equal(result.stable, true);
    assert.equal(result.speedX, 10);
    assert.equal(result.blocks[0].telemetry.cpuUsagePercent, null);
    assert.equal(result.blocks[1].telemetry.cpuUsagePercent, 12);
    assert.equal(model.getStatus("profile").benchmarking, false);
  });
}

test("active CUDA benchmarking yields a warm worker to dictation and resumes on that worker", async () => {
  let entered;
  const enteredSample = new Promise(resolve => { entered = resolve; });
  const {model,hosts}=fixture({measureGate: (host, _length, block) => {
    if (host.measured.length === 4) { entered(); return block(); }
  }});
  model.configureDevice("gpu");
  await model.startBackground("profile");
  const run = model.measureSpeed("gpu", "profile");
  await enteredSample;
  await model.pauseBenchmark();
  assert.equal(hosts.length,1);
  assert.equal(hosts[0].pauses,1);
  assert.equal(hosts[0].stopped,false);
  assert.equal(model.getStatus("profile").state,"ready");

  const wav = fs.readFileSync(path.resolve(__dirname,"../src/benchmark-audio/speech-10s.wav"));
  const transcript = await model.transcribeWav(wav,"profile");
  assert.ok(transcript.text);
  assert.equal(hosts[0].measured.length,4,"No timed work runs during dictation");
  model.resumeBenchmark();
  const result = await run;
  assert.equal(result.stable,true);
  assert.equal(result.speedX,10);
  assert.equal(hosts.length,1);
  assert.equal(hosts[0].stopped,false);
  await model.stopBackground();
});

test("the native worker yields after one decode and discards the interrupted timing", async () => {
  const handlers = {}, sent = [];
  let decoded = 0, unblock;
  const recognizer = {
    createStream: () => ({ acceptWaveform: () => {} }),
    decodeAsync: async () => {
      decoded++;
      if (decoded === 2) await new Promise(resolve => { unblock = resolve; });
      return { text: "ready", lang: "en" };
    },
  };
  const filename = path.resolve(__dirname,"../src/parakeet-worker.js");
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{
    Buffer, Float32Array, process: { on: (event, fn) => { handlers[event] = fn; }, send: message => sent.push(message) },
    require: name => name === "node:perf_hooks" ? { performance } : { OfflineRecognizer: { createAsync: async () => recognizer } },
  });
  await handlers.message({id:1,type:"load",config:{}});
  const audio = {type:"transcribe",samples:Buffer.from(new Float32Array(160).buffer).toString("base64"),sampleRate:16000};
  const batch = handlers.message({...audio,id:2,benchmark:true,iterations:5});
  await handlers.message({id:3,type:"pause-measurement"});
  assert.equal(sent[1].paused,true);
  unblock();
  await batch;
  assert.equal(decoded,2);
  assert.equal(sent[2].error,"Speed check paused");
  assert.equal(sent[2].result,undefined);
  await handlers.message({...audio,id:4});
  assert.equal(sent[3].result.text,"ready");
});
