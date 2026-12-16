// Offline preview data for Herdr. This process never starts an agent or accepts input.
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.CLAUDE_CONFIG_DIR;
const cwd = process.cwd();
const [role, state, app, title, description] = process.argv.slice(2);
if (!root || path.basename(path.dirname(root)) !== process.env.HC_SESSION ||
    !path.basename(path.dirname(root)).startsWith("poster-") ||
    !cwd.startsWith(path.dirname(root) + path.sep)) throw new Error("Use capture.py in an isolated preview home");
const status = "\x1b]7501;state=" + state + ":app=" + app + "\x1b\\";
if (role === "lead") {
  const sessionId = "acme-checkout-demo", dir = path.join(root, "projects", cwd.replace(/[^a-z0-9]/gi,"-"));
  for (const d of [dir, path.join(root,"sessions"), path.join(cwd, "src"), path.join(cwd, "tests")])
    fs.mkdirSync(d, {recursive:true});
  fs.writeFileSync(path.join(cwd,"src/checkout.ts"),"export const total = (subtotal, tax) => subtotal + tax;\n");
  fs.writeFileSync(path.join(cwd,"tests/checkout.test.ts"),"// Cart and checkout totals agree.\n");
  const records = [];
  let secs = 0;
  function add(role, content, duration = 1, more = {}, fields = {}) {
    secs += duration;
    const i = records.length + 1;
    const timestamp = new Date(Date.parse("2026-12-15T02:23:00Z") + 1000*secs).toISOString();
    const meta = role === "assistant" ? {id:"m-"+i,model:"claude-opus-5-5",stop_reason:"end_turn",usage:{input_tokens:28591,output_tokens:76}} : {};
    records.push({type:role,version:"2.1.342",uuid:"p-"+i,sessionId,cwd,timestamp,...fields,
      message:{role,content,...meta,...more}});
  }
  const answer = (text, ms) => add("assistant", [{type:"text",text}], ms);
  function tool(id, name, input, result, duration) {
    add("assistant", [{type:"tool_use",id,name,input}], 1, {stop_reason:"tool_use"});
    add("user", [{type:"tool_result",tool_use_id:id,content:result,is_error:false}], duration);
  }
  if (process.env.POSTER_STORY) {
    require("./stories.cjs")[process.env.POSTER_STORY]({
      agent: process.env.POSTER_VIEW === "agent", add, answer, tool, cwd
    });
  } else {
    if (process.env.POSTER_VIEW !== "agent") {
      add("user","Where does the extra cent come from?");
      answer("Checkout rounds tax twice. The cart rounds it once.",4);
    }
    add("user","Fix the checkout total and add a regression test.",61);
    answer("I found a second rounding step in the tax calculation.",2);
    tool("trace","Bash",{command:"rg calculateTax src",description:"Trace the checkout calculation"},"src/checkout.ts:28: calculateTax(items)",1);
    tool("edit","Edit",{file_path:path.join(cwd,"src/checkout.ts"),old_string:"return subtotal + Math.ceil(tax);",new_string:"return subtotal + tax;"},"Updated src/checkout.ts",2);
    tool("check","Bash",{command:"npm test -- checkout",description:"Run the checkout tests"},"PASS  tests/checkout.test.ts\n18 passed, 0 failed",3);
    answer("**All 18 tests pass.** The cart and checkout now agree on `$44.99`.\n\nI added a test for fractional tax in `tests/checkout.test.ts`.",5);
  }
  fs.writeFileSync(path.join(dir,sessionId+".jsonl"), records.map(r=>JSON.stringify(r)).join("\n")+"\n");
  // Give the real usage reader a matching, unexpired snapshot in this private App home.
  const view = process.env.POSTER_VIEW === "agent" ? "terminal-chat" : "timeline-terminal-chat";
  const usage = path.join(path.dirname(root),"herdr-app","data",view,"usage");
  fs.mkdirSync(usage,{recursive:true});
  const now = Date.now();
  fs.writeFileSync(path.join(usage,sessionId+".json"), JSON.stringify({
    at:now, session_id:sessionId, context_window:{context_window_size:1000000, used_percentage:3},
    rate_limits:{five_hour:{used_percentage:32,resets_at:Math.floor(now/1000)+10800}}
  }));
  fs.writeFileSync(path.join(root,"sessions",process.pid+".json"),JSON.stringify({pid:process.pid,sessionId,kind:"interactive",cwd}));
}
process.stdout.write("\x1b[2J\x1b[H\x1b]0;"+title+"\x07"+status+description+"\r\n\r\n"+"─".repeat(52)+"\r\n❯ \r\n"+"─".repeat(52)+"\r\n"+(role==="lead"?"Opus 5.5 │ high │ context 3%\r\n⏵⏵ auto mode on":"")+"\r\n");
const stopMarker = path.join(root, "close-fixture");
setInterval(() => {
  if (!fs.existsSync(root) || fs.existsSync(stopMarker)) process.exit(0);
}, 150);
setInterval(() => process.stdout.write(status), 5000);
setTimeout(() => process.exit(0), 120000);
