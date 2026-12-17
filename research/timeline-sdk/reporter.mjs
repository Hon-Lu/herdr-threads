// Synthetic MCP peer. The test selects a single fixed destination and message at launch.
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
const [hc,root,target,source] = process.argv.slice(2);
if (!/^tslab[a-f0-9]{11}-/.test(path.basename(root)) || !/^t[0-9a-z]+$/.test(target) ||
    !['claude','codex'].includes(source)) throw Error('lab only');
if (!process.env.HC_SESSION || !path.basename(root).startsWith(process.env.HC_SESSION+'-') || !/^t[a-z0-9]+$/.test(process.env.HC_TERMINAL_ID)) throw Error('Core identity missing');
let used = false;
for await (const input of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(input);
  if (id == null) continue;
  let result = {};
  if (method === 'initialize') result = { protocolVersion:params.protocolVersion,capabilities:{tools:{}},
    serverInfo:{name:'lab',version:'1.0.0'} };
  if (method === 'tools/list') result = {tools:[{name:'send_report',description:'Send the fixed synthetic report to the local test agent.',
    inputSchema:{type:'object',properties:{},additionalProperties:false}}]};
  if (method === 'tools/call' && params.name === 'send_report' && !used) {
    used = true;
    const read = spawnSync(hc,['read',target,'--lines','0'],{encoding:'utf8',windowsHide:true,timeout:6000});
    const sawTask = read.status === 0 && read.stdout.includes('LAB_RELAY');
    if (!sawTask) throw Error('Unexpected target');
    const r = spawnSync(hc,['send',target,'PEER_FROM_'+source.toUpperCase()],{encoding:'utf8',timeout:12000,windowsHide:true});
    result = {content:[{type:'text',text:r.status===0?'sent':'failed'}],isError:r.status!==0};
    appendFileSync(path.join(root,'mcp-events.ndjson'),JSON.stringify({source,target,sawTask,status:r.status})+'\n');
  }
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}
