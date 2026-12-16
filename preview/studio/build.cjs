// Generate local review candidates only. This entry point never replaces a published preview.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const { pathToFileURL } = require("node:url");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const products = require("./products.json");
const names = Object.keys(products);
const stories = Object.keys(require("./stories.cjs"));
const { values: options } = parseArgs({ options:{
  out:{type:"string"}, reuse:{type:"boolean"}, browser:{type:"string"}, help:{type:"boolean"},
  repo:{type:"string"}, story:{type:"string"}, draft:{type:"string"}
}});
if (options.help) {
  console.log("node preview/studio/build.cjs [--story all|fix|compare|review] [--draft text|image] [--out DIR] [--reuse] [--browser EXE] [--repo CHECKOUT]");
  process.exit(0);
}
if (options.story !== undefined && ![...stories,"all"].includes(options.story)) {
  throw Error("Unknown --story. Choose all, "+stories.join(", "));
}
if (options.draft !== undefined) {
  if (!["text","image"].includes(options.draft) || (options.story && options.story!=="fix"))
    throw Error("Use --draft text or --draft image for the shipping fix.");
  options.story="fix";
}
// Keep the original frame comparison available. Story candidates all use approved layout A.
const variants = options.story ? (options.story === "all" ? stories : [options.story]) : ["a","b","c"];
const prefix = options.story ? (options.story==="all" ? "story-" : options.story+"-") : "";
function inputName(id,variant) {
  return options.story ? variant+"/"+id+".png" : id+(variant==="c"?"-detail":"")+".png";
}
const repo = path.resolve(options.repo || path.join(__dirname, "../.."));
const root = path.resolve(options.out || path.join(tmpdir(), "herdr-preview-drafts"));
// Keep both the empty composer and the other drafts intact.
const out = options.draft ? path.join(root,"draft-"+options.draft) : root;
const uri = filename => "data:image/png;base64,"+fs.readFileSync(filename).toString("base64");
const hash = f => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
function findBrowser() {
  const paths = [options.browser, process.env.CHROME_PATH];
  for (const home of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"],process.env.LOCALAPPDATA]) {
    if (home) paths.push(path.join(home,"Google/Chrome/Application/chrome.exe"),path.join(home,"Microsoft/Edge/Application/msedge.exe"));
  }
  const file = paths.find(p => p && fs.existsSync(p));
  if (!file) throw Error("Specify installed Chrome or Edge with --browser PATH");
  return file;
}

const launch = (chromium, executablePath) => chromium.launch({ executablePath, headless:true,
  args:["--disable-gpu","--no-first-run","--disable-background-networking"] });
async function render(chromium, executablePath) {
  const browser = await launch(chromium, executablePath);
  const cards = {};
  try {
    const page = await browser.newPage({ viewport:{width:1600,height:1000}, deviceScaleFactor:1, offline:true });
    const errors = [];
    page.on("pageerror", error => errors.push(error));
    await page.goto(pathToFileURL(path.join(__dirname,"poster.html")).href);
    for (const id of names) {
      const product = products[id];
      cards[id] = {};
      for (const variant of variants) {
        const style = options.story ? "a" : variant;
        const story = options.story ? variant : null;
        const input = path.join(out,inputName(id,variant));
        const filename = id+"-"+variant+".png";
        const result = await page.evaluate(arg => window.draw(arg),{id,style,story,product,src:uri(input),draft:options.draft});
        if (result.name!==product.name || result.coverage<60) throw Error("Check "+filename+": "+JSON.stringify(result));
        if (errors.length) throw errors[0];
        await page.screenshot({ path:path.join(out,filename), animations:"disabled" });
        cards[id][variant] = { ...result, filename, style };
        console.log(filename, result.coverage+"%");
      }
    }
    // A quick proof at store-card scale, rows in variant order and columns layout / Timeline / Agent Chat.
    await page.setViewportSize({width:1518,height:variants.length*320+12});
    const proof = [];
    for (const variant of variants) for (const id of names) proof.push(cards[id][variant].filename);
    await page.setContent('<style>body{display:grid;grid-template-columns:repeat(3,490px);margin:12px;gap:12px;background:#101114}img{width:490px;height:308px;object-fit:contain}</style>'+
      proof.map(file=>'<img src="'+uri(path.join(out,file))+'">').join(""));
    await page.evaluate(()=>Promise.all(Array.from(document.images,i=>i.decode())));
    await page.screenshot({path:path.join(out,prefix+"overview.png")});
    return cards;
  } finally {
    await browser.close();
  }
}
async function main() {
  const { chromium } = require("playwright-core");
  const exe = findBrowser();
  fs.mkdirSync(out,{recursive:true});
  const relative = path.relative(fs.realpathSync(repo),fs.realpathSync(out));
  if (!path.isAbsolute(relative) && !relative.startsWith(".."+path.sep))
    throw Error("Write drafts to a separate directory outside this checkout.");
  if (!options.reuse) {
    for (const story of options.story ? variants : [null]) {
      const target = story ? path.join(out,story) : out;
      if (story==="compare" || options.draft==="image") {
        fs.mkdirSync(target,{recursive:true});
        const browser = await launch(chromium,exe);
        try {
          const createImages = story==="compare" ? require("./charts.cjs") : require("./checkout.cjs");
          await createImages(browser,target);
        }
        finally { await browser.close(); }
      }
      const args = ["-X","utf8","-u",path.join(__dirname,"capture.py"),"--repo",repo,"--out",target];
      if (story) args.push("--story",story);
      if (options.draft) args.push("--draft",options.draft);
      const result = spawnSync("python",args,{stdio:"inherit",windowsHide:true});
      if (result.error) throw result.error;
      if (result.status!==0) throw Error("Capture failed. No posters were generated.");
    }
  }
  const hashes = {};
  for (const id of names) for (const variant of variants) {
    const file=inputName(id,variant), frame=path.join(out,file);
    if (hashes[file]) continue;
    if (!fs.existsSync(frame)) throw Error("Missing "+file+". Run once without --reuse.");
    hashes[file]=hash(frame);
  }
  const cards = await render(chromium,exe);
  const manifest = { width:1600, height:1000, draft:options.draft, frames:hashes, cards };
  fs.writeFileSync(path.join(out,prefix+"cards.json"),JSON.stringify(manifest,null,2)+"\n");
  console.log(out);
}
main().catch(error=>{ console.error(error);process.exitCode=1; });
