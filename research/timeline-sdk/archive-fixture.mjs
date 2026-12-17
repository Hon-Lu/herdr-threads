// Exercise Timeline paging in the private App proof without a provider call.
import {publication} from './channel.mjs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const home = process.argv[2], address = process.env.HC_TERMINAL_ID;
if (!/^tslab[a-f0-9]{11}-/.test(path.basename(process.cwd())) || !process.env.HC_SESSION?.startsWith('tslab') ||
    !address || path.dirname(home) !== process.cwd()) throw Error('Private test profile required');
const channel = publication(home,address,true);
const epoch = Date.now() - 1043 * 55000;
channel.data.state = 'done';
for (let i = 1; i <= 1042; i++) {
  const text = i === 1 ? '幫我確認倉庫的運費規則。' : i === 1042 ? '最後一批都檢查完了嗎？' : '請幫我檢查第 '+i+' 批出貨清單。';
  const answer = i === 1 ? '已確認 `shipping.ts` 的免運門檻是 1,000 元。第一版條件已保留。' :
    i === 1042 ? '已經檢查完最後一批，共 1,042 批。' : '第 '+i+' 批檢查完成，收件地址和配送區域一致。';
  const at = epoch + i * 55000;
  channel.data.turns.push({uuid:randomUUID(),role:'user',text,answer,at,status:'done',ended:at+3000});
  if (i % 20 === 0) channel.publish();
}
channel.publish();
process.stdout.write('\x1b]7501;state=done:app=timeline-sdk\x1b\\');
console.log('READY');
setInterval(channel.heartbeat,3900);
process.on('exit',channel.close);
