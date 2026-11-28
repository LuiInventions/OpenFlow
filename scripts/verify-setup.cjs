"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {spawnSync}=require("node:child_process");
const asar=require("@electron/asar");
const root=path.resolve(__dirname,".."),version=require("../package.json").version;
const setup=path.join(root,"release-local",`OpenFlow-Setup-${version}-local.exe`);
const binary=fs.readFileSync(setup);
assert.equal(binary.toString("ascii",0,2),"MZ");
assert.ok(binary.includes(Buffer.from("NullsoftInst")),"A standard NSIS installer is required");
function files(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):[path.join(dir,e.name)]);}
const zip=files(path.join(root,".cache","electron-builder")).find(f=>path.basename(f)==="7za.exe");
assert.ok(zip,"Build the NSIS setup first to obtain its archive tool");
const evidence=path.join(root,".cache","setup-verification");fs.mkdirSync(evidence,{recursive:true});
const extracted=fs.mkdtempSync(path.join(evidence,"nsis-payload-"));
const result=spawnSync(zip,["x",setup,`-o${extracted}`,"-y"],{encoding:"utf8",windowsHide:true});
assert.ok(result.status===0||(result.status===1&&/There are data after the end of archive/.test(result.stdout+result.stderr)),result.stdout+result.stderr);
const payload=path.resolve(root,process.argv[2]||"release-local/win-unpacked");
let checked=0;
for(const file of files(payload)){
  const copy=path.join(extracted,path.relative(payload,file));
  assert.ok(fs.readFileSync(file).equals(fs.readFileSync(copy)),`Setup payload mismatch: ${copy}`);checked++;
}
const archive=path.join(extracted,"resources","app.asar");
assert.equal(JSON.parse(asar.extractFile(archive,"package.json")).version,version);
assert.ok(asar.extractFile(archive,"src/store.js").toString().includes('parakeetDevice: "cpu"'));
assert.ok(!asar.listPackage(archive).some(n=>/encoder\.weights|onnxruntime_providers_cuda\.dll|installed\.json/.test(n)));
const config=require("../build/local.cjs");assert.deepEqual(config.win.target,["nsis"]);assert.equal(config.nsis.oneClick,false);assert.equal(config.nsis.include,"build/installer.nsh");
const summary={verified:true,version,installer:"NSIS",checkedFiles:checked,allPayloadBytesMatch:true,cpuDefault:true,noBundledGpuPackages:true};
fs.writeFileSync(path.join(evidence,"nsis-result.json"),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary));
