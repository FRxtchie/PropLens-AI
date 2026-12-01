/**
 * Repeatable real browser regression; no mocks, refresh calls, purchases or deployment.
 * Run: PROPLENS_TEST_URL=https://<development-origin> pnpm --filter @workspace/proplens run test:browser
 * Requires local Chromium (CHROMIUM_PATH or /repl/tools/bin/chromium).
 * Fixed real fixtures require updating after kickoff; the test fails rather than fabricating data.
 * AI is opt-in via PROPLENS_TEST_AI=1; by default no AI credits are consumed.
 */
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const base = process.env.PROPLENS_TEST_URL ?? (process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}` : null);
if (!base) throw Error("Set PROPLENS_TEST_URL");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/repl/tools/bin/chromium", headless:true, args:["--no-sandbox"] });
const page = await browser.newPage({ viewport:{width:1440,height:1100} });
page.setDefaultTimeout(30000);
const errors=[];
page.on("pageerror", e => errors.push(e.message));
page.on("request", r => {
  assert.ok(!/\/sportsbook\/refresh/.test(r.url()),"Regression must never refresh paid quotes");
});
const id = name => page.getByTestId(name);
async function until(check, label) {
  const deadline=Date.now()+30000;
  while(Date.now()<deadline) { try { if(await check()) return; } catch {} await page.waitForTimeout(150); }
  throw Error("Timed out: "+label);
}
async function metric(value) {
  await until(async()=> (await id("metric-custom-projection").innerText()).split("\n").includes(value),"Custom projection "+value);
}
async function pick(player,name,prop) {
  await id("input-player-search").fill(name);
  await id("option-player-"+player).click();
  await id("chip-prop-"+prop).click();
}
try {
  await page.goto(base,{waitUntil:"networkidle"});
  // Retired features: gone from navigation, and their routes redirect instead of rendering a page.
  assert.equal(await page.locator('[data-testid="link-nav-our-best-bets"]').count(),0,"Our Best Bets must not be a navigation tab");
  assert.equal(await page.locator('[data-testid="link-nav-parlay-builder"]').count(),0,"Parlay Builder must not be a navigation tab");
  assert.equal(await page.locator('[data-testid="text-parlay-count"]').count(),0,"the parlay leg badge must be gone");
  assert.equal(await page.locator('header nav a').count(),5,"five primary navigation tabs remain");
  const navLabels=(await page.locator('header nav a').allInnerTexts()).map(t=>t.trim());
  assert.deepEqual(navLabels,["Projection Lab","Player Research","Team Research","Performance Lab","How It Works"]);
  for(const retired of ["/best-bets","/parlay"]) {
    await page.goto(base+retired,{waitUntil:"networkidle"});
    assert.equal(new URL(page.url()).pathname.replace(/\/$/,""),new URL(base).pathname.replace(/\/$/,""),retired+" redirects to the Projection Lab");
    assert.equal(await id("panel-selectors").count(),1,retired+" shows the Projection Lab selector");
    assert.ok((await page.locator("body").innerText()).includes("NFL Player Projections"),retired+" shows the Projection Lab, not a broken page");
  }
  await page.goto(base,{waitUntil:"networkidle"});
  // The player dropdown renders in a portal and must be the topmost element, not clipped or hidden.
  await id("input-player-search").fill("Kyren");
  const results=id("input-player-search-results");
  await results.waitFor();
  const rbox=await results.boundingBox();
  assert.ok(rbox && rbox.width>120 && rbox.height>20, "the player dropdown renders with usable size");
  assert.ok(rbox.x>=0 && rbox.y>=0 && rbox.y+rbox.height<=1100, "the player dropdown stays inside the viewport");
  const onTop=await page.evaluate(([x,y])=>{const el=document.elementFromPoint(x,y);return !!(el&&el.closest('[data-testid="input-player-search-results"]'));},[Math.round(rbox.x+rbox.width/2),Math.round(rbox.y+18)]);
  assert.ok(onTop,"the player dropdown is not covered by another panel");
  await page.keyboard.press("Escape");
  await results.waitFor({state:"hidden"});
  await id("button-week-next").click();
  await id("card-matchup-2026_13_KC_LA").click();
  await pick("00-0037840","Kyren","rushing_yards");
  await id("input-threshold").fill("60.5");
  await id("button-generate").click();
  await metric("57.9");
  assert.equal(await page.locator('[data-testid^="toggle-factor-"]').count(),8);
  // Projection Sensitivity: readable heading, no raw model feature names on the surface.
  assert.match(await id("section-factors").innerText(),/Projection Sensitivity/);
  assert.match(await id("section-factors").innerText(),/See how much your projection changes when individual factors are removed/);
  assert.equal(await page.locator('[data-testid^="without-"]').count(),8,"every factor shows its projection without it");
  assert.ok(!/(_lag\d|_pct|offense_snaps|_total|_rate)\b/.test(await id("section-factors").innerText()),"no raw feature identifiers in the factor surface");
  await id("toggle-factor-playing_time_opportunities").click();
  await metric("59.5");
  await id("button-disable-all").click();
  await metric("60.5");
  for(const v of await page.locator('[data-testid^="without-"]').allInnerTexts()) assert.equal(v.trim(),"60.5","with every factor off, removing one changes nothing");
  await id("button-reset-factors").click();
  await metric("57.9");
  await id("input-threshold").fill("70.5");
  await metric("67.9");
  for(const n of [5,10,20]) {
    await id("button-recent-window-"+n).click();
    await until(async()=> (await id("dashboard-hit-rates").innerText()).includes(`${n} eligible appearances`),"Historical last "+n);
  }
  await id("input-threshold").fill("-1");
  assert.equal(await id("button-generate").isDisabled(),true);
  await page.goto(base,{waitUntil:"networkidle"});
  await id("card-matchup-2026_12_CAR_TB").click();
  await pick("00-0036555","Chuba","rushing_yards");
  await id("button-generate").click();
  await metric("Unavailable");
  await id("button-toggle-sportsbook-comparison").click();
  await id("use-quote-draftkings").click();
  await metric("78.2");
  assert.match(await id("metric-sportsbook-line").innerText(),/DraftKings/);
  await id("button-disable-all").click();
  await metric("65.5");
  await id("button-reset-factors").click();
  await metric("78.2");
  await id("input-threshold").fill("65.4");
  await metric("78.1");
  assert.match(await id("metric-sportsbook-line").innerText(),/Manual line/);
  await id("input-threshold").fill("65.5");
  await metric("78.2");
  assert.match(await id("metric-sportsbook-line").innerText(),/Manual line/);
  if(process.env.PROPLENS_TEST_AI==="1") {
    await id("button-disable-all").click();
    await metric("65.5");
    const enable=page.locator('[data-testid$="-enable"]');
    if(await enable.count()) await enable.first().click();
    else await page.locator('[data-testid$="-explain"]').first().click();
    await id("ai-answer").waitFor({timeout:90000});
    console.log("Actual AI answer rendered; provider usage authorized by PROPLENS_TEST_AI=1.");
  }
  for(const path of ["/players","/teams","/sources","/lab","/how-it-works"]) {
    await page.goto(base+path,{waitUntil:"networkidle"});
    assert.ok((await page.locator("body").innerText()).length>200,path+" rendered");
    assert.equal(await page.locator("vite-error-overlay").count(),0);
    if(path==="/players") assert.equal(await page.getByText("Maximum wind",{exact:true}).count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log("PASS: repeatable browser journey, week selection, manual + quote anchors, eight factors, toggles/all-off/reset, last5/10/20, invalid line, provenance and navigation.");
} finally {
  await browser.close();
}
