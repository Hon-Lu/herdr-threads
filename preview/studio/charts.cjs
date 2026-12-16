// Tiny, local UI fixtures for the two attachments in the design discussion.
// Both plots use the same seven days. Weekday mean 30, weekend mean 60.
const path = require("node:path");

module.exports = async function charts(browser, folder) {
  const page = await browser.newPage({viewport:{width:420,height:280}, offline:true});
  try {
    for (const bars of [false,true]) {
      await page.evaluate(bars=>{
        const value = [26,32,28,34,30,55,65];
        const accent = bars ? "#ffb078" : "#79e7d6";
        const card = document.createElement("canvas");
        card.width=420;
        card.height=280;
        document.body.style.margin="0";
        document.body.replaceChildren(card);
        const c = card.getContext("2d");
        c.fillStyle = bars ? "#262640" : "#142e36";
        c.fillRect(0,0,420,280);
        c.fillStyle=accent;
        c.beginPath();
        c.roundRect(22,20,42,42,11);
        c.fill();
        c.font="bold 26px Segoe UI";
        c.fillStyle="#19202a";
        c.textAlign="center";
        c.fillText(bars ? "B" : "A",43,50);
        c.fillStyle="#f0f2fa";
        c.font="600 26px Segoe UI";
        c.textAlign="left";
        c.fillText("Daily orders",80,50);
        for (const y of [95,156,217]) {
          c.fillStyle="#ffffff17";
          c.fillRect(24,y,372,2);
        }
        const x=i=>48+i*54, y=i=>217-2*value[i];
        if (bars) {
          value.forEach((_,i)=>{
            c.fillStyle=i<5?"#a4a5ff":accent;
            c.beginPath();
            c.roundRect(x(i)-17,y(i),34,217-y(i),[7,7,0,0]);
            c.fill();
          });
        } else {
          c.beginPath();
          value.forEach((_,i)=>c.lineTo(x(i),y(i)));
          c.lineJoin="round";
          c.lineWidth=6;
          c.strokeStyle=accent;
          c.stroke();
          const fade=c.createLinearGradient(0,85,0,220);
          fade.addColorStop(0,"#56e2bc99");
          fade.addColorStop(1,"#56e2bc05");
          c.fillStyle=fade;
          c.lineTo(x(6),217);
          c.lineTo(x(0),217);
          c.fill();
          value.forEach((_,i)=>{
            c.fillStyle=accent;
            c.beginPath();
            c.arc(x(i),y(i),7,0,Math.PI*2);
            c.fill();
          });
        }
        c.font="500 20px Segoe UI";
        c.textAlign="center";
        c.fillStyle="#d1d7eb";
        Array.from("MTWTFSS",(s,i)=>c.fillText(s,x(i),252));
      },bars);
      await page.screenshot({path:path.join(folder,bars?"bars.png":"line.png")});
    }
  } finally {
    await page.close();
  }
};
