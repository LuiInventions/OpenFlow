"use strict";
// Uses only the explicitly provided test model cache and audio fixture.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const runtime = path.resolve(process.argv[2] || path.join(__dirname,".."));
const profile = path.resolve(process.argv[3]);
const wav = fs.readFileSync(path.resolve(process.argv[4]));
const gpu = require(path.join(runtime,"src/gpu")), parakeet = require(path.join(runtime,"src/parakeet"));
const memory = () => execFileSync(path.join(process.env.SystemRoot,"System32/nvidia-smi.exe"),["--query-gpu=memory.used","--format=csv,noheader,nounits"],{encoding:"utf8",windowsHide:true}).trim();
(async()=>{
  await gpu.detect(); assert.equal(gpu.status(profile).available,true); assert.equal(gpu.status(profile).installed,true);
  const before=memory(); await parakeet.switchDevice("gpu",profile); const during=memory();
  assert.equal(parakeet.getStatus(profile).device,"gpu"); assert.equal(parakeet.getStatus(profile).state,"ready");
  const start=performance.now(), gpuText=await parakeet.transcribeWav(wav,profile), gpuMs=performance.now()-start;
  assert.ok(gpuText.text.length>10);
  await parakeet.switchDevice("cpu",profile); const after=memory();
  assert.equal(parakeet.getStatus(profile).device,"cpu"); assert.equal(parakeet.getStatus(profile).state,"ready");
  const cpuText=await parakeet.transcribeWav(wav,profile); assert.ok(cpuText.text.length>10);
  await parakeet.stopBackground();
  console.log(JSON.stringify({verified:true,runtime,device:gpu.status(profile).device.name,memoryMb:{before,during,after},gpuMs,gpuText,cpuText}));
})().catch(async error=>{console.error(error);await parakeet.stopBackground();process.exitCode=1;});
