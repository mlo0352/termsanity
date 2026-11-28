import{createServer}from'node:http';import{mkdir,readFile,writeFile}from'node:fs/promises';import{resolve,join}from'node:path';
const root=resolve('.test-data/update-channel');await mkdir(root,{recursive:true});let mode='tampered';
const server=createServer(async(req,res)=>{try{
  if(req.url.startsWith('/mode/')){mode=req.url.slice(6);res.end(mode);return;}
  if(req.url==='/latest.json'){const manifest=JSON.parse(await readFile(join(root,'latest.json'),'utf8'));if(mode==='wrong-version')manifest.version='0.1.19';res.setHeader('Content-Type','application/json');res.end(JSON.stringify(manifest));return;}
  if(req.url==='/update.exe'){let bytes=await readFile(join(root,'update.exe'));if(mode==='tampered'){bytes=Buffer.from(bytes);bytes[bytes.length-100]^=1;}res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Length',bytes.length);res.end(bytes);return;}
  res.writeHead(404).end();
}catch{res.writeHead(503).end('The update fixture is not built yet');}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;const data=join(root,'data');const config={identifier:'local.termsanity.update-test',productName:'TermSanity Update Test',mainBinaryName:'termsanity-update-test',plugins:{updater:{endpoints:[base+'/latest.json'],dangerousInsecureTransportProtocol:true,windows:{installMode:'quiet',installerArgs:['/D='+join(root,'installed')]}}},bundle:{windows:{nsis:{installMode:'currentUser'}}}};
await writeFile(join(root,'tauri-test.json'),JSON.stringify(config,null,2));await writeFile(join(root,'channel.json'),JSON.stringify({base,root,data,config:join(root,'tauri-test.json')}));console.log(JSON.stringify({base,root,data,config:join(root,'tauri-test.json')}));
