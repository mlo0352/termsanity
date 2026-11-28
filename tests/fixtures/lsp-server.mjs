// A minimal LSP server: it publishes one diagnostic on open and clears it on
// change, which is enough to prove the pane's LSP path end to end.
let buffer = Buffer.alloc(0);
let pending=Promise.resolve();

function send(message) {
  const body = JSON.stringify(message);
  const frame=`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
  if(process.argv.includes('--fragment'))pending=pending.then(async()=>{const at=frame.indexOf('\r\n')+2;process.stdout.write(frame.slice(0,at));await new Promise(r=>setTimeout(r,4));process.stdout.write(frame.slice(at,at+1));await new Promise(r=>setTimeout(r,4));process.stdout.write(frame.slice(at+1));});else process.stdout.write(frame);
}

function diagnostics(uri, empty) {
  send({
    jsonrpc: "2.0",
    method: "textDocument/publishDiagnostics",
    params: {
      uri,
      diagnostics: empty
        ? []
        : [
            {
              range: {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 4 },
              },
              severity: 1,
              source: "fixture",
              code: "FIXTURE1",
              message: "The fixture language server found a problem.",
            },
          ],
    },
  });
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const separator = buffer.indexOf("\r\n\r\n");
    if (separator < 0) return;
    const header = buffer.subarray(0, separator).toString();
    const length = Number(/content-length:\s*(\d+)/i.exec(header)?.[1]);
    if (!Number.isFinite(length)) return;
    if (buffer.length < separator + 4 + length) return;
    const body = buffer
      .subarray(separator + 4, separator + 4 + length)
      .toString("utf8");
    buffer = buffer.subarray(separator + 4 + length);
    const message = JSON.parse(body);
    if (message.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            definitionProvider:true,referencesProvider:true,hoverProvider:true,documentSymbolProvider:true,
          },
          serverInfo: { name: "fixture", version: "1.0.0" },
        },
      });
      continue;
    }
    if (message.method === "initialized") {
      send({
        jsonrpc: "2.0",
        method: "window/logMessage",
        params: { type: 3, message: "fixture ready" },
      });
      continue;
    }
    if (message.method === "textDocument/didOpen") {
      diagnostics(message.params.textDocument.uri, false);
      continue;
    }
    if(['textDocument/definition','textDocument/references','textDocument/hover','textDocument/documentSymbol'].includes(message.method)){const range={start:{line:0,character:0},end:{line:0,character:1}};send({jsonrpc:'2.0',id:message.id,result:message.method.endsWith('/hover')?{contents:{kind:'plaintext',value:'fixture hover'},range}:message.method.endsWith('/documentSymbol')?[{name:'fixtureSymbol',kind:13,range,selectionRange:range}]:[{uri:message.params.textDocument.uri,range}]});continue;}
    if (message.method === "textDocument/didChange") {
      diagnostics(message.params.textDocument.uri, true);
      continue;
    }
    if (message.method === "shutdown") {
      send({ jsonrpc: "2.0", id: message.id, result: null });
      continue;
    }
    if (message.method === "exit") process.exit(0);
    if (message.id !== undefined)
      send({ jsonrpc: "2.0", id: message.id, result: null });
  }
});
