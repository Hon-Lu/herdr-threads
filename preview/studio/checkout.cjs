// Two offline checkout screenshots for the unsent follow-up in the shipping example.
const path = require("node:path");

module.exports = async function checkout(browser, folder) {
  const page = await browser.newPage({ viewport:{width:540,height:360}, offline:true });
  try {
    await page.setContent(`<!doctype html><html lang="en"><meta charset="utf-8">
      <style>
        * { box-sizing:border-box }
        body {
          margin:0; padding:0 26px; height:360px; background:#20242b; color:#c9cdd5;
          font:500 16px/1.3 "Segoe UI",sans-serif; font-variant-numeric:tabular-nums;
          --mark:#c3a888; --wash:#322f2c;
        }
        body.after { --mark:#93b6a9; --wash:#243332 }
        header, section, footer, div { display:flex; align-items:center; gap:15px }
        header { height:60px; border-bottom:1px solid #373c45; font-weight:600; font-size:19px }
        header span { font-size:14px; color:#969eac; font-weight:400 }
        aside { margin-left:auto; font:500 14px "Segoe UI"; color:var(--mark) }
        section { height:64px }
        section:first-of-type { margin-top:7px }
        section:last-of-type { margin-bottom:7px }
        svg { width:48px; height:46px; padding:4px; background:#2a2f37; border-radius:7px }
        small { font-size:13px; display:block; margin-top:2px; color:#939caa }
        b { margin-left:auto; font-weight:500 }
        div { height:34px; color:#acb3c0 }
        div:first-of-type { border-top:1px solid #373c45; height:44px; padding-top:4px }
        div:last-of-type { margin:0 -9px; padding:0 9px; background:var(--wash); border-radius:5px }
        div:last-of-type b { color:var(--mark); font-weight:600 }
        footer { height:60px; font-size:19px; font-weight:600 }
        footer b { font-weight:600 }
      </style>
      <header>Order summary <span>2 items</span><aside>Before</aside></header>
      <section>
        <svg viewBox="0 0 40 38">
          <rect x="1" y="7" width="38" height="24" rx="4" fill="#414856" stroke="#656e80"/>
          <rect x="3" y="9" width="34" height="20" rx="3" fill="none" stroke="#525c6d" stroke-dasharray="2 1"/>
          <path d="M29 26h5" stroke="#828b9c"/>
        </svg>
        <span>Desk mat<small>Graphite &nbsp;·&nbsp; Qty 1</small></span><b>$32.00</b>
      </section>
      <section>
        <svg viewBox="0 0 40 38">
          <rect x="8" y="2" width="24" height="34" rx="2" fill="#87948c"/>
          <path d="M11 3v32" stroke="#657a70" stroke-width="2"/>
          <path d="M28 2v34" stroke="#485e56" stroke-width="1.5"/>
          <path d="M16 12h8m-8 3h5" stroke="#bdc5bc"/>
        </svg>
        <span>Notebook<small>Sage &nbsp;·&nbsp; Qty 1</small></span><b>$18.00</b>
      </section>
      <div>Subtotal<b>$50.00</b></div>
      <div>Standard shipping<b id="shipping">$4.99</b></div>
      <footer>Total<b id="total">$54.99</b></footer>
      </html>`);
    await page.screenshot({path:path.join(folder,"checkout-before.png")});
    await page.evaluate(() => {
      document.body.classList.add("after");
      document.querySelector("aside").textContent="After";
      document.querySelector("#shipping").textContent="Free";
      document.querySelector("#total").textContent="$50.00";
    });
    await page.screenshot({path:path.join(folder,"checkout-after.png")});
  } finally {
    await page.close();
  }
};
