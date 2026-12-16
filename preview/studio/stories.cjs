// Demonstration transcripts only. Commands are recorded as text, never executed.
const fs = require("node:fs");
const path = require("node:path");

exports.fix = ({add, answer, tool, cwd, agent}) => {
  const filename = path.join(cwd, "src/shipping.ts");
  const code = [
    "const FREE_SHIPPING = 5_000;",
    "",
    "export function shippingFee(cents: number) {",
    "  return cents >= FREE_SHIPPING ? 0 : 499;",
    "}"
  ].join("\n");
  fs.writeFileSync(filename,code+"\n");
  add("user","Why am I paying $4.99 shipping on a $50 order? Can you fix it?");
  if (!agent) {
    tool("find","Read",{file_path:filename},code.replace(">=",">"),2);
    tool("patch","Edit",{file_path:filename,old_string:"cents > FREE_SHIPPING",new_string:"cents >= FREE_SHIPPING"},"Updated shipping.ts",3);
  }
  tool("test","Bash",{command:"npm test -- shipping",description:"Run shipping tests"},"8 passed",2);
  answer([
    "**Fixed the cutoff.** I changed `>` to `>=` in `shippingFee`.",
    agent ? "**8 tests passed.** Shipping is now free on orders of $50 or more." :
      "**8 tests passed**, including both sides of the cutoff.\n\n- `$49.99` → $4.99 shipping\n- `$50.00` → Free shipping",
    "```ts\n"+code+"\n```"
  ].join("\n\n"),4);
};

exports.compare = ({add, answer}) => {
  const paths = ["line.png","bars.png"].map(name => path.join(process.env.POSTER_PICTURES,name));
  add("user",[...paths.map(file=>({type:"image",source:{
    type:"base64",media_type:"image/png",data:fs.readFileSync(file).toString("base64")
  }})),{type:"text",text:"Which chart makes the weekend jump easier to see?"}]);
  add("user",paths.map(file=>"[Image: source: "+file+"]").join("\n"),1,{},{isMeta:true});
  answer("I’d use **B**. The two orange bars make Saturday and Sunday stand out.",5);
  add("user","What would you put above it?",65);
  answer("**Weekend orders doubled**\n\nWe averaged `30` orders per weekday and `60` per weekend day.",5);
};

exports.review = ({add, answer, tool, cwd, agent}) => {
  const question="Is the cart fast enough to ship?";
  const report = [
    "| Cart action | Before | Now |",
    "| --- | ---: | ---: |",
    "| Open cart | 420 ms | 164 ms |",
    "| Apply coupon | 310 ms | 91 ms |",
    "| Check out | 680 ms | 265 ms |"
  ].join("\n");
  fs.mkdirSync(path.join(cwd,"reports"),{recursive:true});
  fs.writeFileSync(path.join(cwd,"reports/cart.md"),report+"\n");
  if (agent) add("user",question);
  else add("user","<command-message>perf-check</command-message>\n<command-name>/perf-check</command-name>\n<command-args>"+question+"</command-args>",1,{},{origin:{kind:"human"}});
  tool("bench","Bash",{command:"npm run bench -- cart",description:"Measure cart latency"},report,8);
  tool("report","Write",{file_path:path.join(cwd,"reports/cart.md"),content:report},"Saved cart report",1);
  answer([
    "**Ready to ship.** All three actions are under the `300 ms` target.",
    ...(agent ? [] : ["### Cart latency"]),
    report,
    "Checkout improved the most, saving **415 ms**. Full results in `reports/cart.md`."
  ].join("\n\n"),4);
};
