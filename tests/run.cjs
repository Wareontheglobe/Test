#!/usr/bin/env node
// End-to-end tests for Blog Quest. Run: node tests/run.cjs [name filter]
// Needs Playwright with Chromium. Everything runs against a pretend GitHub; nothing leaves the machine.
const assert = require("assert");
const { serve, newRepo, fixtureDeck, Session, answer, next, chromium, GOOD_KEY, VERSION } = require("./harness.cjs");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const cardId = (page) => page.evaluate(() => window.__bq.lesson.cards[window.__bq.lesson.i].id);
const dayStr = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const text = async (page, sel) => ((await page.textContent(sel)) || "").trim().replace(/\s+/g, " ");
async function finishLesson(page, choice = "fine") {
  while (await page.$("[data-act=check]")) { await answer(page, choice); await next(page); }
  await page.waitForTimeout(500);
}
async function playAll(page) {
  for (let g = 0; g < 12 && await page.$("[data-act=start]"); g++) { await page.click("[data-act=start]"); await finishLesson(page); await page.click("[data-act=home]"); }
}
const skipRecap = async (page) => { if (await page.$("[data-act=recap-done]")) await page.click("[data-act=recap-done]"); };
const syncNow = async (page) => { await page.click("[data-nav=settings]"); await page.click("[data-act=sync]"); await page.waitForTimeout(900); };

test("walkthrough explains the app, asks her name, and can be replayed", async (S) => {
  const { page, state } = await S.open({ intro: true });
  const titles = [];
  for (let i = 0; i < 4; i++) { titles.push(await text(page, ".intro h1")); if (i < 3) await page.click("[data-act=intro-next]"); }
  assert.deepStrictEqual(titles, ["Hi, I'm Pip!", "You make the call", "Then it gets fixed", "A little every day"]);
  await page.click("[data-act=intro-back]"); await page.click("[data-act=intro-next]");
  await page.fill("#intro-name", "Sam"); await page.click(".intro-actions [data-act=intro-done]");
  assert.strictEqual((await state()).settings.name, "Sam");
  assert.ok(await page.$("[data-act=start]"), "home shows Start lesson");
  await page.click("[data-nav=settings]"); await page.click("[data-act=show-intro]");
  assert.strictEqual(await text(page, ".intro h1"), "Hi, I'm Pip!");
  await page.click(".intro .skip"); await page.reload(); await page.waitForTimeout(500);
  assert.ok(!(await page.$(".intro")), "walkthrough is not shown again after the first time");
});

test("first card shows a hint; answers upload with everything needed to apply them", async (S) => {
  const { page, repo, state } = await S.open();
  assert.strictEqual(await text(page, "[data-act=start]"), "Start lesson · 3 cards");
  await page.click("[data-act=start]");
  assert.ok(await page.$("text=Your first card."));
  const first = await cardId(page);
  await answer(page, "a"); await next(page);                                  // the warm-up quick fix
  assert.ok(!(await page.$("text=Your first card.")), "hint goes away after the first answer");
  await page.click(".source a"); await page.waitForTimeout(200);              // open a source before deciding
  await answer(page, "fine", { reason: "first_hand" });
  assert.match(await text(page, "#sheet .xp"), /source checked/);
  await next(page);
  await answer(page, "other", { note: "Reword this please" }); await next(page);
  await page.waitForTimeout(900);
  assert.strictEqual(await text(page, ".complete h1"), "Lesson complete!");
  assert.strictEqual(repo.responses.length, 1);
  const up = repo.responses[0];
  assert.match(up.path, /^responses\/\d{4}-\d\d-\d\d\/.+\.json$/);
  const [a1, a2, a3] = up.body.answers;
  assert.strictEqual(a1.card_id, first);
  assert.strictEqual(a1.decision, "apply_option");
  assert.ok(a1.option.new_text && a1.option.action && a1.claim_quote && a1.post.id);
  assert.deepStrictEqual([a2.decision, a2.fine_reason, a2.checked_source], ["post_is_fine", "first_hand", true]);
  assert.deepStrictEqual([a3.decision, a3.note], ["other", "Reword this please"]);
  assert.deepStrictEqual(repo.badHeaders || [], [], "only headers GitHub accepts from a browser are sent");
  const s = await state();
  assert.strictEqual(s.streak.count, 1);
  assert.ok(s.badges.first && s.badges.lesson);
  assert.strictEqual(s.outbox.length + s.pending.length, 0);
});

test("\"Something else\" needs a note; undo takes back an answer completely", async (S) => {
  const { page, state } = await S.open();
  await page.click("[data-act=start]");
  await page.click("[data-opt=other]"); await page.click("[data-act=check]");
  assert.ok(!(await page.$("#sheet.show")), "blocked without a note");
  const id = await cardId(page);
  await page.click('[data-opt^="opt:"]'); await page.click("[data-act=check]"); await page.waitForSelector("#sheet.show");
  assert.ok((await state()).xp > 0);
  // She switches apps and comes back: the background sync must not upload a mid-lesson answer, or Undo would be lost.
  await page.evaluate(() => { window.__bq.state.lastTry = 0; document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(700);
  await page.click("#sheet [data-act=undo]");
  const s = await state();
  assert.deepStrictEqual([s.xp, Object.keys(s.answers).length, s.pending.length, s.streak.count], [0, 0, 0, 0]);
  assert.strictEqual(await cardId(page), id);
  assert.ok(await page.$(".opt.sel"), "her selection is kept after undo");
});

test("research list: mark with a note, saved to the repo, edit, decide later", async (S) => {
  const { page, repo, state } = await S.open();
  await page.click("[data-act=start]");
  const id = await cardId(page);
  await answer(page, "later", { note: "Call and ask" }); await next(page);
  await page.click("[data-act=quit]"); await page.waitForTimeout(900);
  const file = repo.files["research/open.md"];
  assert.ok(file, "research/open.md written");
  assert.ok(file.text.includes("Call and ask") && file.text.includes(`Card: \`${id}\``));
  assert.match(file.message, /1 open/);
  await page.click("[data-nav=later]");
  await page.fill("[data-rnote]", "Check their website"); await page.click("[data-nav=home]"); await page.waitForTimeout(900);
  assert.ok(repo.files["research/open.md"].text.includes("Check their website"), "edited note saved");
  await page.click("[data-nav=later]"); await page.click("[data-laterid]");
  assert.ok(await page.$("text=Your note:"));
  const xp = (await state()).xp;
  await answer(page, "later"); assert.strictEqual((await state()).xp, xp, "no extra miles for keeping it on the list");
  await page.click("#sheet [data-act=undo]");
  await answer(page, "a"); await next(page); await page.waitForTimeout(900);
  const s = await state();
  assert.strictEqual(s.later.length, 0);
  assert.ok(s.badges.closed, "Case Closed badge");
  assert.ok(repo.files["research/open.md"].text.includes("Nothing is waiting"));
  assert.strictEqual(repo.responses.at(-1).body.answers[0].research_note, "Check their website");
});

test("an answer can be changed until it is applied, without earning twice", async (S) => {
  const { page, repo, state } = await S.open();
  await page.click("[data-act=start]"); await finishLesson(page, "a");
  await page.click("[data-act=home]"); await page.click("[data-nav=passport]");
  const before = await state();
  await page.click("[data-redo]"); await page.click(".modal [data-a=yes]");
  await answer(page, "fine"); await next(page); await page.waitForTimeout(900);
  const after = await state();
  assert.strictEqual(after.xp, before.xp);
  assert.strictEqual(repo.responses.length, 2);
  const id = repo.responses[1].body.answers[0].card_id;
  assert.strictEqual(repo.responses[1].body.answers[0].decision, "post_is_fine");
  repo.fixlog = { [id]: { status: "applied" } };
  await page.click("[data-act=home]"); await syncNow(page); await page.click("[data-nav=passport]");
  assert.ok(await page.$("text=Live on the blog"));
  assert.strictEqual((await state()).live[id].status, "applied");
  assert.strictEqual(await page.$$eval("[data-redo]", (els) => els.length), 2, "the applied answer can no longer be changed");
});

test("expired options are hidden; quick-fix cards have no source questions", async (S) => {
  const { page } = await S.open();
  await page.click('[data-post="103"]');
  for (let i = 0; i < 2; i++) {
    if (await cardId(page) === "c-103-2") {
      const labels = await page.$$eval('[data-opt^="opt:"]', (els) => els.map((e) => e.textContent));
      assert.strictEqual(labels.length, 1); assert.match(labels[0], /Remove it/);
    } else assert.ok(await page.$("text=Pip looked into it"), "research update shown on the card");
    await answer(page, "fine"); await next(page);
  }
  await page.click("[data-act=home]"); await page.click('[data-post="102"]');
  while (await cardId(page) !== "c-102-2") { await answer(page, "fine"); await next(page); }
  assert.ok(await page.$("text=Leave it the way it is"));
  await page.click("[data-opt=fine]");
  assert.ok(!(await page.$(".reasons")), "no 'why is the source wrong' on a typo card");
});

test("lessons mix one fact check with quick fixes; typo cards show the change in place", async (S) => {
  const { page, repo, state } = await S.open();
  assert.match(await text(page, '[data-post="101"] .label small'), /👀 4,200/);
  await page.click("[data-act=start]");
  const ids = await page.evaluate(() => window.__bq.lesson.cards.map((c) => c.id));
  assert.deepStrictEqual(ids, ["c-101-3", "c-101-1", "c-102-2"], "a quick fix to warm up, then the highest-priority fact check, then quick fixes");
  assert.match(await text(page, ".posttitle + .small"), /4,200 views in the last 3 months/);
  assert.strictEqual(await page.$eval("blockquote.claim", (e) => e.innerHTML), "You should <mark>visit teh museum</mark> before lunch.");
  assert.strictEqual(await page.$eval(".opt .diff", (e) => e.innerHTML), "visit <del>teh</del> <ins>the</ins> museum");
  await answer(page, "a"); await next(page);
  await answer(page, "a"); await next(page);
  repo.fixlog = { "c-101-1": { status: "applied" } };
  await finishLesson(page, "a"); await page.click("[data-act=home]"); await syncNow(page); await page.click("[data-nav=passport]");
  assert.match(await text(page, ".kpis ~ .kpi ~ .kpi"), /1,400 ?Readers a month on posts you've fixed/);
});

test("streak freezes when there is nothing left and picks up when cards arrive", async (S) => {
  const { page, repo, state } = await S.open();
  await playAll(page);
  let s = await state();
  assert.ok(s.frozen, "frozen once everything is answered");
  // Five days go by with nothing to do.
  await page.evaluate((old) => { const k = "blogquest.v1", s = JSON.parse(localStorage.getItem(k)); const t = Object.keys(s.days)[0]; s.days = { [old]: s.days[t] }; s.streak.lastDay = old; s.frozen = old; localStorage.setItem(k, JSON.stringify(s)); }, dayStr(-5));
  await page.reload(); await page.waitForTimeout(700); await skipRecap(page);
  assert.strictEqual(await text(page, ".pill.streak"), "🔥 1");
  assert.match(await text(page, ".hero .bubble"), /safe until new cards arrive/);
  const d = fixtureDeck(); d.cards = [{ ...d.cards[0], id: "c-101-9" }];
  repo.decks["2026-01-08"] = { sha: "d2", deck: d };
  await syncNow(page); await page.click("[data-nav=home]");
  s = await state();
  assert.strictEqual(s.frozen, ""); assert.strictEqual(Object.keys(s.frozenDays).length, 4);
  await page.click("[data-act=start]"); await answer(page, "a"); await next(page);
  assert.strictEqual((await state()).streak.count, 2, "the streak continues after the freeze");
});

test("a missed day with cards waiting does break the streak", async (S) => {
  const { page, state } = await S.open();
  await page.click("[data-act=start]"); await answer(page, "a"); await next(page); await page.click("[data-act=quit]"); await page.click(".modal [data-a=yes]");
  await page.waitForTimeout(900);                       // let the upload finish before rewriting saved state
  await page.evaluate((old) => { const k = "blogquest.v1", s = JSON.parse(localStorage.getItem(k)); s.days = { [old]: 1 }; s.streak.lastDay = old; localStorage.setItem(k, JSON.stringify(s)); }, dayStr(-3));
  await page.reload(); await page.waitForTimeout(600); await skipRecap(page);
  assert.strictEqual(await text(page, ".pill.streak"), "🔥 0");
  await page.click("[data-act=start]"); await answer(page, "a");
  assert.strictEqual((await state()).streak.count, 1);
});

test("a first sync that fails part-way restores nothing, then restores everything on the next try", async (S) => {
  const first = await S.open();
  await first.page.click("[data-act=start]");
  await answer(first.page, "later", { note: "look this up" }); await next(first.page);
  await finishLesson(first.page, "a");
  const s1 = await first.state();
  const backupBefore = first.repo.files["progress/state.json"].text, researchBefore = first.repo.files["research/open.md"].text;
  // New phone. GitHub fails on one request in the middle of the restore.
  const repo = first.repo; repo.failOnce = /contents\/responses\/\d{4}-\d\d-\d\d$/;
  const second = await S.open({ repo, device: "Pixel 7" });
  await second.page.waitForTimeout(700);
  let s2 = await second.state();
  assert.strictEqual(s2.restored, false, "an interrupted restore is not marked done");
  assert.deepStrictEqual([Object.keys(s2.answers).length, s2.later.length, s2.xp], [0, 0, 0], "nothing half-restored");
  assert.strictEqual(repo.files["progress/state.json"].text, backupBefore, "the progress backup is not overwritten");
  assert.strictEqual(repo.files["research/open.md"].text, researchBefore, "the research list is not overwritten");
  await syncNow(second.page);
  s2 = await second.state();
  assert.strictEqual(s2.restored, true);
  assert.deepStrictEqual([Object.keys(s2.answers).sort(), s2.later, s2.xp], [Object.keys(s1.answers).sort(), s1.later, s1.xp]);
});

test("the card can't be answered twice from behind the answer panel", async (S) => {
  const { page, repo, state } = await S.open();
  await page.click("[data-act=start]");
  const first = await cardId(page);
  await answer(page, "a");
  const xp = (await state()).xp;
  // Clicks sent straight to the buttons behind the panel, as a stray tap or a screen reader could.
  await page.evaluate(() => ['[data-opt="opt:b"]', "[data-opt=fine]", "#cardbody [data-act=later]", "[data-act=more-sources]", "[data-act=check]"]
    .forEach((sel) => document.querySelector(sel)?.click()));
  const s = await state();
  assert.deepStrictEqual([s.xp, s.pending.length, Object.values(s.days)[0]], [xp, 1, 1], "still one answer, one lot of miles");
  assert.ok(await page.$("#sheet.show"), "the panel is still up, with Undo available");
  await next(page); await finishLesson(page, "a");
  assert.strictEqual(repo.responses[0].body.answers.filter((a) => a.card_id === first).length, 1);
});

test("changing an answer and then backing out keeps the original; undo puts it back", async (S) => {
  const { page, repo, state } = await S.open();
  await page.click("[data-act=start]"); await finishLesson(page, "a"); await page.click("[data-act=home]");
  const before = await state();
  await page.click("[data-nav=passport]"); await page.click("[data-redo]"); await page.click(".modal [data-a=yes]");
  assert.ok(!(await page.$("[data-act=later]")), "no research option while changing an answer");
  const id = await cardId(page);
  await page.click("[data-act=quit]"); await page.waitForTimeout(400);
  let s = await state();
  assert.deepStrictEqual(s.answers[id], before.answers[id], "backing out leaves her answer as it was");
  assert.strictEqual(Object.keys(s.answers).length, 3);
  await page.click("[data-nav=passport]"); await page.click("[data-redo]"); await page.click(".modal [data-a=yes]");
  await answer(page, "fine"); await page.click("#sheet [data-act=undo]");
  s = await state();
  assert.strictEqual(s.answers[id].decision, "apply_option", "undo restores the original answer rather than deleting it");
  assert.strictEqual(repo.responses.length, 1);
});

test("her own link is kept: a missing https:// is added, and nonsense is questioned, not dropped", async (S) => {
  const { page, repo } = await S.open();
  await page.click("[data-act=start]");
  await page.click("[data-opt=fine]"); await page.click("details.extra summary");
  await page.fill("#source", "www.example.com/hours"); await page.click('[data-opt="opt:a"]');
  assert.strictEqual(await page.inputValue("#source"), "www.example.com/hours", "what she typed stays in the box");
  await page.click("[data-act=check]"); await page.waitForSelector("#sheet.show"); await next(page);
  await page.click("[data-opt=fine]"); await page.click("details.extra summary");
  await page.fill("#source", "see their instagram"); await page.click("[data-act=check]");
  assert.ok(!(await page.$("#sheet.show")), "asked to fix or clear it");
  await page.fill("#source", ""); await page.click("[data-act=check]"); await page.waitForSelector("#sheet.show"); await next(page);
  await finishLesson(page, "a");
  assert.strictEqual(repo.responses[0].body.answers[0].extra_source_url, "https://www.example.com/hours");
});

test("reset really resets this phone, and sends anything still waiting", async (S) => {
  const { ctx, page, repo, state } = await S.open();
  await page.click("[data-act=start]"); await finishLesson(page, "a"); await page.click("[data-act=home]");
  await ctx.setOffline(true);
  await page.click("[data-act=start]"); await answer(page, "a"); await next(page); await page.click("[data-act=quit]"); await page.click(".modal [data-a=yes]");
  assert.strictEqual((await state()).outbox.length, 1);
  await page.click("[data-nav=settings]"); await page.click("[data-act=reset]"); await page.click(".modal [data-a=yes]");
  let s = await state();
  assert.deepStrictEqual([s.xp, Object.keys(s.answers).length, s.outbox.length], [0, 0, 1], "progress cleared, the waiting answer kept");
  await ctx.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event("online"))); await page.waitForTimeout(1200);
  s = await state();
  assert.deepStrictEqual([s.xp, Object.keys(s.answers).length], [0, 0], "the old progress is not pulled back");
  assert.strictEqual(repo.responses.length, 2, "the waiting answer was uploaded");
});

test("small things: date stepping back, a refused upload, odd deck data, an all-research lesson", async (S) => {
  const tomorrow = dayStr(1);
  const a = await S.open({ state: { seenIntro: true, restored: true, xp: 50, streak: { count: 12, lastDay: tomorrow }, days: { [tomorrow]: 2 } } });
  assert.strictEqual(await text(a.page, ".pill.streak"), "🔥 12", "streak survives the date stepping back a day");
  await a.page.click("[data-act=start]"); await answer(a.page, "a");
  assert.strictEqual((await a.state()).streak.count, 12);
  await next(a.page);
  // a deck with also_in given as plain text must not break the card
  const repo = newRepo(); const d = fixtureDeck(); d.cards.forEach((c) => { c.also_in = "FAQ block"; }); repo.decks["2026-01-01"].deck = d; repo.status422 = true;
  const b = await S.open({ repo });
  await b.page.click("[data-act=start]");
  assert.match(await text(b.page, "#cardbody"), /Also in this post: FAQ block/);
  // every card to the research list: no "Lesson complete! 0 checked"
  for (let i = 0; i < 3; i++) { await answer(b.page, "later"); await next(b.page); }
  assert.strictEqual(await text(b.page, "h1.title"), "🔖 Research list");
  // an upload GitHub keeps refusing is retried a few times, not forever
  await b.page.click("[data-laterid]"); await answer(b.page, "a"); await next(b.page); await b.page.waitForTimeout(1200);
  const puts = repo.requests.filter((r) => r.startsWith("PUT /contents/responses")).length;
  assert.ok(puts >= 1 && puts <= 9, `refused upload retried a bounded number of times (${puts})`);
  assert.strictEqual((await b.state()).outbox.length, 1, "and the answer is still waiting on the phone");
});

test("daily quests track progress, pay out once, and are undone with the answer", async (S) => {
  const { page, state } = await S.open();
  let s = await state();
  assert.strictEqual(s.q.ids.length, 3); assert.strictEqual(s.q.ids[0], "goal");
  assert.strictEqual(await page.$$eval(".quest", (els) => els.length), 3);
  await page.click("[data-act=start]");
  await answer(page, "a"); await page.click("#sheet [data-act=undo]");
  s = await state();
  assert.deepStrictEqual([s.xp, s.q.prog.goal || 0], [0, 0], "undo takes quest progress back too");
  await answer(page, "a"); await next(page); await answer(page, "a"); await next(page);
  const before = (await state()).xp;
  await answer(page, "a");
  assert.match(await text(page, "#sheet"), /Quest complete: Decide 3 cards \+10/);
  s = await state();
  assert.ok(s.q.done.goal); assert.ok(s.xp >= before + 20, "card miles plus the quest's 10");
  assert.strictEqual(s.xpDays[Object.keys(s.xpDays)[0]], s.xp, "miles per day recorded for the recap");
  await next(page); await page.waitForTimeout(500); await page.click("[data-act=home]");
  assert.ok(await page.$(".quest.done"));
});

test("weekly recap appears once after a week with activity", async (S) => {
  const lastMon = new Date(); lastMon.setDate(lastMon.getDate() - ((lastMon.getDay() + 6) % 7) - 7);
  const k = (i) => { const d = new Date(lastMon); d.setDate(d.getDate() + i); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const { page, state } = await S.open({ state: { seenIntro: true, xp: 70, days: { [k(0)]: 3, [k(2)]: 2, [k(5)]: 1 }, xpDays: { [k(0)]: 40, [k(2)]: 30 }, streak: { count: 1, lastDay: k(5) } } });
  assert.strictEqual(await text(page, ".complete h1"), "Your week");
  assert.deepStrictEqual(await page.$$eval(".stat .v", (els) => els.map((e) => e.textContent)), ["6", "3/7", "+70"]);
  await page.click("[data-act=recap-done]");
  assert.ok(await page.$(".topbar"));
  await page.reload(); await page.waitForTimeout(500);
  assert.ok(!(await page.$("text=Your week")), "not shown twice");
});

test("reminder links, Pip's gear and the scoring guide", async (S) => {
  const { page, state } = await S.open({ state: { seenIntro: true, xp: 130 } });      // level 3
  assert.ok(await page.$(".hero svg.pip rect"), "Pip wears the backpack at level 3");
  await page.click("[data-nav=passport]");
  assert.match(await text(page, ".gear"), /a scarf, a backpack.*Next: a feather for the hat at level 5/);
  await page.click("details.how summary");
  assert.match(await text(page, "details.how"), /Streak 🔥: decide at least one card a day/);
  await page.click("[data-nav=settings]");
  await page.fill("#remind", "07:15");
  const g = new URL(await page.getAttribute("#remind-google", "href"));
  assert.strictEqual(g.hostname, "calendar.google.com");
  assert.match(g.searchParams.get("dates"), /^\d{8}T071500\/\d{8}T072500$/);
  assert.strictEqual(g.searchParams.get("recur"), "RRULE:FREQ=DAILY");
  const ics = decodeURIComponent((await page.getAttribute("#remind-ics", "href")).split(",")[1]);
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.includes("RRULE:FREQ=DAILY") && ics.includes("BEGIN:VALARM") && /DTSTART:\d{8}T071500/.test(ics));
  assert.strictEqual((await state()).settings.remindTime, "07:15");
});

test("answers given offline wait on the phone and upload on reconnect", async (S) => {
  const { ctx, page, repo, state } = await S.open();
  await ctx.setOffline(true);
  await page.click("[data-act=start]");
  assert.ok(await page.$("text=You're offline"));
  await finishLesson(page, "a");
  assert.strictEqual(repo.responses.length, 0);
  assert.match(await text(page, ".sync-line"), /uploads when you're back online/);
  assert.strictEqual((await state()).outbox.length, 1);
  await ctx.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event("online"))); await page.waitForTimeout(1200);
  assert.strictEqual(repo.responses.length, 1);
  assert.strictEqual((await state()).outbox.length, 0);
});

test("once opened, the app starts with no connection at all", async (S) => {
  const { ctx, page, state } = await S.open();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForTimeout(800);                                  // let the service worker finish saving the app's files
  await ctx.setOffline(true);
  await page.reload(); await page.waitForTimeout(800);
  assert.ok(await page.$("[data-act=start]"), "home screen loads from the saved copy");
  assert.ok(await page.$("text=Offline"));
  await page.click("[data-act=start]"); await answer(page, "a"); await next(page);
  assert.strictEqual(Object.keys((await state()).answers).length, 1);
});

test("home-screen shortcuts open a lesson or the research list", async (S) => {
  const a = await S.open({ state: { seenIntro: true }, key: "" });
  await a.page.evaluate((k) => { const s = JSON.parse(localStorage.getItem("blogquest.v1")); s.settings = { token: k }; localStorage.setItem("blogquest.v1", JSON.stringify(s)); }, GOOD_KEY);
  await a.page.reload(); await a.page.waitForTimeout(900);           // cards download on this load
  await a.page.goto(S.base + "#start"); await a.page.reload(); await a.page.waitForTimeout(600);
  assert.ok(await a.page.$("[data-act=check]"), "#start lands in a lesson");
  await a.page.goto(S.base + "#research"); await a.page.reload(); await a.page.waitForTimeout(600);
  assert.strictEqual(await text(a.page, "h1.title"), "🔖 Research list");
});

test("a key that stops working shows a clear warning, and recovers", async (S) => {
  const { page, repo, state } = await S.open();
  await page.click("[data-act=start]"); await answer(page, "a"); await next(page);
  repo.status = 401;
  await page.click("[data-act=quit]"); await page.click(".modal [data-a=yes]"); await page.waitForTimeout(900);
  assert.ok(await page.$(".alert"), "warning banner on the home screen");
  assert.match(await text(page, ".alert"), /access key has stopped working/);
  assert.strictEqual((await state()).outbox.length, 1, "her answer is kept");
  await page.click("[data-nav=settings]");
  assert.match(await text(page, ".card.small"), /Last problem: GitHub didn't accept the access key/);
  await page.click("[data-act=copy-help]"); await page.waitForTimeout(200);
  const help = await page.inputValue("#help-text");
  assert.match(help, /Blog Quest \d+\.\d+/); assert.match(help, /Last problem: auth/); assert.match(help, /Waiting to upload: 1 files/);
  assert.ok(!help.includes(GOOD_KEY), "the key is never in the help details");
  await page.click("[data-nav=home]");
  repo.status = 0;
  await syncNow(page); await page.click("[data-nav=home]");
  assert.ok(!(await page.$(".alert")));
  assert.strictEqual(repo.responses.length, 1);
});

test("a wrong key is refused at setup", async (S) => {
  const { page, state } = await S.open({ key: "" });
  assert.ok(await page.$("[data-act=paste-key]"), "welcome screen asks for the key");
  await page.click("details.extra summary"); await page.fill("#token", "github_pat_WRONG"); await page.click("[data-act=save-key]"); await page.waitForTimeout(700);
  assert.strictEqual((await state()).settings.token, "");
  assert.match(await text(page, ".alert"), /GitHub didn't recognise that key.*Copy it again/, "the reason stays on the screen");
  await page.fill("#token", GOOD_KEY); await page.click("[data-act=save-key]"); await page.waitForTimeout(1200);
  assert.strictEqual(await text(page, ".intro h1"), "Hi, I'm Pip!", "the walkthrough comes after connecting, not before");
  await page.click(".intro .skip"); await page.waitForTimeout(300);
  assert.ok(await page.$("[data-act=start]"));
  await page.reload(); await page.waitForTimeout(600);
  assert.ok(await page.$("[data-act=start]") && !(await page.$(".intro")), "and only once");
});

test("a key that can't open the repo gets a plain explanation and a note to forward", async (S) => {
  const repo = newRepo(); repo.status = 404;
  const { page, state } = await S.open({ key: "", repo });
  await page.click("details.extra summary"); await page.fill("#token", GOOD_KEY); await page.click("[data-act=save-key]"); await page.waitForTimeout(700);
  assert.strictEqual((await state()).settings.token, "", "the key is not kept");
  const alert = await text(page, ".alert");
  assert.match(alert, /genuine, but it isn't allowed to open your cards/);
  assert.match(alert, /Only select repositories.*blog-fixes.*Contents.*Read and write/, "the note names the exact settings");
  assert.ok(!alert.includes(GOOD_KEY), "the note never contains the key");
  assert.ok(await page.isVisible("[data-act=copy-keyfix]"));
  repo.status = 0;                                                               // the key's settings get fixed
  await page.fill("#token", GOOD_KEY); await page.click("[data-act=save-key]"); await page.waitForTimeout(1200);      // the box to type in stays open
  assert.strictEqual(await text(page, ".intro h1"), "Hi, I'm Pip!", "the same key now connects");
  await page.click(".intro .skip"); await page.waitForTimeout(300);
  assert.ok(!(await page.$(".alert")), "and the warning is gone");
});

test("a brand-new phone opens on the connect screen, not the walkthrough", async (S) => {
  const { page } = await S.open({ key: "", intro: true });
  assert.ok(!(await page.$(".intro")), "no walkthrough before the key is in");
  assert.ok(await page.isVisible("[data-act=paste-key]"), "the Paste key button is the first thing she sees");
  assert.match(await text(page, ".card"), /Step 1 · Connect/);
});

test("progress is backed up and restored on a new phone, without her name", async (S) => {
  const first = await S.open();
  await first.page.click("[data-nav=settings]"); await first.page.fill("#name", "Sam"); await first.page.click("[data-act=save-settings]"); await first.page.waitForTimeout(600);
  await first.page.click("[data-nav=home]"); await first.page.click("[data-act=start]");
  await answer(first.page, "later", { note: "look this up" }); await next(first.page);
  await finishLesson(first.page, "a");
  const s1 = await first.state();
  const backup = first.repo.files["progress/state.json"];
  assert.ok(backup, "progress/state.json written");
  const doc = JSON.parse(backup.text);
  assert.strictEqual(doc.xp, s1.xp); assert.strictEqual(doc.streak.count, 1);
  assert.ok(!backup.text.includes("Sam") && !backup.text.includes(GOOD_KEY), "no name or key in the backup");
  const second = await S.open({ repo: first.repo, device: "Pixel 7" });
  await second.page.waitForTimeout(600);
  const s2 = await second.state();
  assert.strictEqual(s2.xp, s1.xp, "miles restored");
  assert.strictEqual(s2.streak.count, 1);
  assert.deepStrictEqual(Object.keys(s2.answers).sort(), Object.keys(s1.answers).sort(), "answered cards are not asked again");
  assert.deepStrictEqual(s2.later, s1.later, "research list restored");
  assert.strictEqual(Object.values(s2.laterNotes)[0].note, "look this up");
});

test("cards removed from the repo disappear; a broken deck file is ignored", async (S) => {
  const { page, repo, state } = await S.open();
  const d = fixtureDeck(); d.cards = d.cards.slice(0, 2).concat([{ id: "c-bad-1" }, null, "nonsense"]);
  repo.decks["2026-01-01"] = { sha: "d9", deck: d };
  repo.decks["2026-01-02"] = { sha: "bad", deck: "{ this is not json" };
  await syncNow(page);
  const s = await state();
  assert.strictEqual(s.decks["2026-01-01"].cards.length, 2, "malformed cards dropped");
  assert.ok(!s.decks["2026-01-02"]);
  await page.click("[data-nav=home]");
  assert.strictEqual(await text(page, "[data-act=start]"), "Start lesson · 2 cards");
  delete repo.decks["2026-01-01"]; repo.decks["2026-01-03"] = { sha: "e", deck: { created: "2026-01-03", cards: [] } };
  await syncNow(page);
  assert.deepStrictEqual(Object.keys((await state()).decks), ["2026-01-03"]);
});

test("lessons open with a quick fix as a warm-up, then a fact check", async (S) => {
  const { page } = await S.open(); await skipRecap(page);
  await page.click("[data-act=start]");
  const kinds = await page.evaluate(() => window.__bq.lesson.cards.map((c) => ((c.sources || []).length ? "fact" : "quick")));
  assert.deepStrictEqual(kinds, ["quick", "fact", "quick"]);
});

test("a card with many sources folds the extras away until she asks for them", async (S) => {
  const repo = newRepo(); const d = fixtureDeck(); const src = d.cards[0].sources[0];
  const many = (c) => ({ ...c, sources: [1, 2, 3, 4].map((n) => ({ ...src, label: `Source ${n}` })) });
  d.cards = [many(d.cards[0]), many(d.cards[1])]; repo.decks["2026-01-01"].deck = d;
  const { page } = await S.open({ repo }); await skipRecap(page);
  await page.click("[data-act=start]");
  assert.strictEqual(await page.locator(".source").count(), 1, "only the first source shows at first");
  // nothing chosen yet: the bottom button takes her down to the choices instead of sitting there greyed out
  assert.ok(await page.isHidden("[data-act=check]")); assert.strictEqual(await text(page, "[data-act=to-choices]"), "Choose an answer ↓");
  await page.click("[data-act=to-choices]"); await page.waitForTimeout(700);
  assert.ok(await page.evaluate(() => { const r = document.querySelector("#choices").getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight - 100; }), "the choices are on screen");
  assert.strictEqual(await text(page, "[data-act=more-sources]"), "Show 3 more sources");
  await page.click(".opt >> nth=0"); await page.click("details.extra summary"); await page.fill("#note", "keep me");
  assert.ok(await page.isVisible("[data-act=check]") && await page.isHidden("[data-act=to-choices]"), "once she has chosen, it becomes Save answer");
  await page.click("[data-act=more-sources]");
  assert.strictEqual(await page.locator(".source").count(), 4);
  assert.ok(!(await page.$("[data-act=more-sources]")), "the button goes away once they are all showing");
  assert.strictEqual(await page.inputValue("#note"), "keep me", "a note she was typing survives");
  assert.strictEqual(await page.locator(".opt.sel").count(), 1, "her choice survives");
  await page.click("[data-act=check]"); await page.waitForSelector("#sheet.show"); await next(page);
  assert.strictEqual(await page.locator(".source").count(), 1, "the next card starts folded again");
});

test("new cards arrive as soon as the app is opened or brought back, even hundreds at once", async (S) => {
  const { page, repo, state } = await S.open();
  await playAll(page);
  assert.ok((await state()).frozen, "out of cards");
  const big = (n, from) => { const d = fixtureDeck(); const q = d.cards.find((c) => ["typo", "consistency", "dated"].includes(c.type)) || d.cards[0];
    d.cards = Array.from({ length: n }, (_, i) => ({ ...q, id: `c-${700 + Math.floor((from + i) / 50)}-${(from + i) % 50 + 1}` })); return d; };
  // A deck pushed while she is away is fetched when she next opens the app, with no button to press.
  repo.decks["2026-02-01"] = { sha: "big1", deck: big(375, 0) };
  await page.reload(); await page.waitForTimeout(1500); await skipRecap(page);
  let s = await state();
  assert.strictEqual(Object.values(s.decks).reduce((k, d) => k + d.cards.length, 0) >= 375, true, "the big deck is on the phone");
  assert.strictEqual(s.frozen, "", "the freeze ends");
  assert.ok(await page.$("[data-act=start]"), "home offers a lesson straight away");
  // The app was left open in the background: coming back to it picks up the next deck.
  repo.decks["2026-02-02"] = { sha: "big2", deck: big(300, 375) };
  await page.evaluate(() => { window.__bq.state.lastTry = Date.now() - 61 * 1000; document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(1500);
  s = await state();
  assert.strictEqual(Object.values(s.decks).reduce((k, d) => k + d.cards.length, 0) >= 675, true, "the second deck arrives on returning to the app");
});

test("background syncs are throttled", async (S) => {
  const { page, repo } = await S.open();
  await page.waitForTimeout(400);
  const before = repo.requests.length;
  for (let i = 0; i < 5; i++) await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  assert.strictEqual(repo.requests.length, before, "no extra requests within a minute when nothing is waiting");
});

test("every screen fits a small phone, light and dark, with no script or policy errors", async (S) => {
  for (const dark of [false, true]) {
    const { page } = await S.open({ dark, viewport: { width: 320, height: 568 } });
    const fits = async (where) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `sideways scroll on ${where}`);
    await fits("home");
    await page.click("[data-act=start]"); await fits("card");
    await answer(page, "later", { note: "a note" }); await fits("research sheet"); await next(page);
    await answer(page, "a"); await fits("answer sheet"); await next(page);
    await answer(page, "fine"); await next(page); await page.waitForTimeout(400); await fits("lesson complete");
    await page.click("[data-act=home]");
    for (const tab of ["later", "passport", "settings"]) { await page.click(`[data-nav=${tab}]`); await fits(tab); }
    await page.click("[data-act=show-intro]"); await fits("walkthrough");
  }
});

test("reviewer mode shows her answers and research list, and never writes", async (S) => {
  const repo = newRepo();
  const cards = fixtureDeck().cards, ans = (i, extra) => ({ card_id: cards[i].id, post: cards[i].post, claim_quote: cards[i].claim.quote, note: "", fine_reason: "", ...extra });
  repo.responses.push({ path: "responses/2026-01-02/a.json", body: { answers: [
    ans(0, { decision: "apply_option", option: cards[0].options[0], answered_at: "2026-01-02T10:00:00Z", checked_source: true }),
    ans(2, { decision: "apply_option", option: cards[2].options[0], answered_at: "2026-01-02T10:01:00Z" }),
    ans(4, { decision: "post_is_fine", fine_reason: "first_hand", answered_at: "2026-01-02T10:02:00Z" }) ] } });
  repo.responses.push({ path: "responses/2026-01-03/b.json", body: { answers: [
    ans(0, { decision: "other", note: "Say it opens at ten", answered_at: "2026-01-03T09:00:00Z" }) ] } });        // she changed her mind
  repo.fixlog = { [cards[4].id]: { status: "no_change", date: "2026-01-03", summary: "She says the post is right." } };
  repo.files["research/open.md"] = { sha: "r1", text: `# Research list\n\n## 1. x\n\n- **Her note:** ring them\n- **Marked:** 2026-01-02 · Card: \`${cards[6].id}\`\n` };
  const { page } = await S.open({ repo, hash: "&reviewer=1" });
  await page.waitForTimeout(600);
  assert.ok(!(await page.$(".intro")), "the reviewer link skips the walkthrough");
  assert.strictEqual(await text(page, "h1.title"), "Her answers");
  assert.deepStrictEqual(await page.$$eval(".kpi .v", (els) => els.map((e) => e.textContent)), ["2", "1", "4", "0"]);
  const body = await text(page, "#app");
  assert.match(body, /Her own wording ?“Say it opens at ten”/, "her latest answer wins");
  assert.ok(!body.includes("Update to 10 AM"), "the answer she replaced is not shown");
  assert.match(body, /visit ?teh ?the ?museum/, "typo fix shown as a before/after");
  assert.match(body, /ring them/);
  assert.match(body, /Recently handled.*no change/);
  assert.strictEqual(await page.$$eval("nav.tabs button", (els) => els.length), 2);
  await page.click("[data-act=copy-review]"); await page.waitForTimeout(200);
  assert.match(await page.inputValue("#review-text"), /2 answers to apply, 1 on her research list, 4 cards still waiting/);
  await page.click("[data-act=sync]"); await page.waitForTimeout(600);
  assert.ok(!repo.requests.some((r) => r.startsWith("PUT")), "reviewer mode made no writes");
  assert.strictEqual(repo.requests.filter((r) => r.includes("responses/2026-01-02/a.json")).length, 1, "response files are downloaded once");
});

// ---- version 2.0 ----
// Twelve quick fixes on two posts, on top of the usual deck.
function bigRepo(n = 12) {
  const repo = newRepo(), base = fixtureDeck().cards.find((c) => c.id === "c-101-3");
  repo.decks["2026-01-05"] = { sha: "big", deck: { created: "2026-01-05", cards: Array.from({ length: n }, (_, i) => ({ ...base, id: `c-${200 + (i % 2)}-${i}`,
    post: { id: 200 + (i % 2), title: `Post number ${200 + (i % 2)}`, url: `https://example.com/${200 + (i % 2)}/`, views: { count: i % 2 ? 9000 : 8000, days: 90, as_of: "2026-01-01" } } })) } };
  return repo;
}
const PUBLIC_KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const withKey = (repo) => { repo.files["notify/public-key.txt"] = { sha: "k1", text: PUBLIC_KEY + "\n" }; return repo; };
// Chromium in a test has no push service, so the browser's half of the sign-up is pretend.
const fakePush = () => {
  let sub = null, n = 0, perm = "default"; window.__push = { get sub() { return sub; }, deny: false, drop: () => { sub = null; } };
  Object.defineProperty(Notification, "permission", { configurable: true, get: () => perm });
  Notification.requestPermission = async () => (perm = window.__push.deny ? "denied" : "granted");
  PushManager.prototype.getSubscription = async () => sub;
  PushManager.prototype.subscribe = async (o) => { if (!o.userVisibleOnly || o.applicationServerKey.length !== 65) throw new Error("bad subscribe"); const id = ++n;
    return (sub = { toJSON: () => ({ endpoint: `https://push.example/${id}`, expirationTime: null, keys: { p256dh: "p", auth: "a" } }), unsubscribe: async () => { sub = null; return true; } }); };
};
// Someone who has been playing for a while: many miles, old answers whose deck has left the phone, a broken daily streak.
function herState() {
  const mk = (i, post, day) => ({ card_id: `old-${i}`, post: { id: post, title: `Finished post ${post}`, url: `https://example.com/${post}/`, views: { count: 3000, days: 90 } }, type: "typo",
    claim_quote: "teh sea", decision: "apply_option", option: { id: "a", label: "Fix", action: "replace", new_text: "the sea" }, note: "", answered_at: `${day}T15:00:00.000Z` });
  const answers = {}, live = {}; for (let i = 0; i < 6; i++) { const a = mk(i, 900 + (i % 2), dayStr(-8)); answers[a.card_id] = a; live[a.card_id] = { status: "applied" }; }
  return { seenIntro: true, restored: true, xp: 3126, answers, live, seenLive: 6, justLive: ["old-1", "old-2", "old-3", "old-4"], recapSeen: "", days: { [dayStr(-8)]: 6, [dayStr(-15)]: 4, [dayStr(-22)]: 5 }, streak: { count: 3, lastDay: dayStr(-8), graceDay: "" }, badges: { first: dayStr(-22) } };
}
// The review is only offered around New Year, so the tests set the clock instead of depending on today.
const atDate = (iso) => `{ const Real = Date, shift = new Real("${iso}").getTime() - Real.now(); class D extends Real { constructor(...a) { a.length ? super(...a) : super(Real.now() + shift); } static now() { return Real.now() + shift; } } window.Date = D; }`;

test("speed round: one tap each, same miles, undo, and it uploads like any lesson", async (S) => {
  const repo = bigRepo(12), { page, state } = await S.open({ repo, state: { seenIntro: true } });
  assert.match(await text(page, "[data-act=speed]"), /Speed round · 10 one-tap fixes/);
  await page.click("[data-act=speed]"); await page.waitForTimeout(400);
  assert.match(await cardId(page), /^c-201-/, "starts with the most-read post");
  assert.strictEqual(await text(page, ".claim del"), "teh"); assert.strictEqual(await text(page, ".claim ins"), "the");
  // A double tap answers one card, not two.
  await page.evaluate(() => { document.querySelector("[data-act=speed-fix]").click(); document.querySelector("[data-act=speed-fix]").click(); });
  let s = await state(); assert.strictEqual(Object.keys(s.answers).length, 1); assert.ok(s.xp >= 10);
  const first = Object.values(s.answers)[0];
  assert.deepStrictEqual([first.decision, first.option.action, first.option.new_text], ["apply_option", "replace", "visit the museum"]);
  await page.click("[data-act=undo]"); s = await state();
  assert.deepStrictEqual([Object.keys(s.answers).length, s.xp, s.pending.length, s.streak.count], [0, 0, 0, 0], "undo takes it all back");
  assert.strictEqual(await cardId(page), first.card_id);
  await page.waitForTimeout(400); await page.click("[data-act=speed-keep]"); await page.waitForTimeout(400);
  await page.click("[data-act=speed-more]"); await answer(page, "later"); await next(page);
  for (let i = 0; i < 8; i++) { await page.waitForTimeout(380); await page.click("[data-act=speed-fix]"); }
  await page.waitForTimeout(900);
  assert.strictEqual(await text(page, ".complete h1"), "Speed round complete!");
  assert.match(await text(page, ".complete .muted"), /9 checked · 1 left as is · 1 saved for research/);
  assert.strictEqual(repo.responses.length, 1);
  const d = repo.responses[0].body.answers.map((a) => a.decision);
  assert.deepStrictEqual([d.length, d.filter((x) => x === "post_is_fine").length], [9, 1]);
  s = await state(); assert.ok(s.badges.speed); assert.strictEqual(s.later.length, 1); assert.strictEqual(s.days[dayStr()], 9);
  await page.click("[data-act=home]");
  assert.ok(await page.$("[data-act=start]"), "normal lessons are still there");
});

test("speed round is only for simple fixes, and its shortcut works", async (S) => {
  const { page } = await S.open({ state: { seenIntro: true } });
  assert.ok(!(await page.$("[data-act=speed]")), "not offered when there are too few quick fixes");
  const b = await S.open({ repo: bigRepo(5), state: { seenIntro: true } });
  await b.page.goto(S.base + "#speed"); await b.page.reload(); await b.page.waitForTimeout(600);
  assert.ok(await b.page.$("[data-act=speed-fix]"));
  assert.ok(await b.page.evaluate(() => window.__bq.lesson.cards.every((c) => !c.sources.length && c.options.length === 1)), "never a fact card");
});

test("what's new appears once after an update, with the promotion and badges already earned", async (S) => {
  const { page, state } = await S.open({ news: true, state: herState(), repo: bigRepo() });
  assert.strictEqual(await text(page, ".complete h1"), "What's new");
  assert.match(await text(page, ".news"), /3,126 miles make you a Cartographer \(level 10\)/);
  assert.match(await text(page, ".news"), /already earned.*Jet Setter/);
  assert.ok(!(await page.$("[data-act=push-on]")), "no mention of notifications until they are set up");
  await page.click("[data-act=news-done]");
  assert.strictEqual((await state()).seenNews, VERSION);
  await page.reload(); await page.waitForTimeout(500);
  assert.ok(!(await page.$(".news")), "not shown twice");
  const fresh = await S.open();
  await fresh.page.reload(); await fresh.page.waitForTimeout(500);
  assert.ok(!(await fresh.page.$(".news")), "someone who has just arrived isn't told what changed");
});

test("weeks in a row, stamps from archived decks, and a warm welcome back", async (S) => {
  const { page } = await S.open({ state: { ...herState(), recapSeen: "x" }, repo: bigRepo() }); await skipRecap(page);
  assert.match(await text(page, ".weeks"), /3 weeks in a row/);
  assert.strictEqual(await text(page, ".pill.streak"), "🔥 0");
  assert.match(await text(page, ".hero .bubble"), /played 3 weeks in a row/);
  await page.click("[data-nav=passport]");
  assert.deepStrictEqual((await page.$$eval(".stamp", (e) => e.map((x) => x.textContent))).sort(), ["✔ Finished post 900", "✔ Finished post 901"]);
  assert.match(await text(page, "#app"), /2,000 ?Readers a month/, "each post counted once");
});

test("fixes that went live are listed on the home screen until she has seen them", async (S) => {
  const { page, repo, state } = await S.open({ state: { seenIntro: true } });
  await page.click("[data-act=start]"); await finishLesson(page, "a"); await page.click("[data-act=home]");
  assert.ok(!(await page.$(".card.live")));
  const ids = Object.keys((await state()).answers);
  repo.fixlog = Object.fromEntries(ids.map((id) => [id, { status: "applied" }]));
  await syncNow(page); await page.click("[data-nav=home]");
  assert.match(await text(page, ".card.live"), /3 of your fixes are live/);
  assert.ok(await page.$(".card.live ins"));
  await page.click("[data-act=live-seen]"); assert.ok(!(await page.$(".card.live")));
  await syncNow(page); await page.click("[data-nav=home]"); assert.ok(!(await page.$(".card.live")), "not listed again");
  const phone2 = await S.open({ repo }); await phone2.page.waitForTimeout(600);
  assert.ok(!(await phone2.page.$(".card.live")), "a new phone doesn't list old fixes as new");
});

test("the year in review shows around New Year only, and adds up", async (S) => {
  const y = 2026, st = () => { const s = herState(); s.recapSeen = "x"; Object.values(s.answers).forEach((a) => (a.answered_at = `${y}-12-20T15:00:00.000Z`)); s.days = { [`${y}-12-20`]: 6 }; return s; };
  const a = await S.open({ state: st(), init: atDate("2026-12-31T12:00:00") }); await skipRecap(a.page);
  await a.page.click("[data-act=year]");
  const t = await text(a.page, ".year");
  assert.match(t, /Your 2026/); assert.match(t, /6 cards decided ?across 2 posts, on 1 day/); assert.match(t, /6 fixes live on the blog ?6 typos gone/);
  assert.match(t, /2,000 readers a month/); assert.match(t, /December 20 was your biggest day/);
  await a.page.click("[data-act=home]"); assert.ok(!(await a.page.$(".card.up [data-act=year]")), "the card goes once opened");
  await a.page.click("[data-nav=passport]"); assert.ok(await a.page.$("[data-act=year]"), "still in the Passport");
  const b = await S.open({ state: st(), init: atDate("2027-01-10T12:00:00") }); await skipRecap(b.page); assert.match(await text(b.page, ".card.up"), /Your 2026/);
  const c = await S.open({ state: st(), init: atDate("2027-03-10T12:00:00") }); await skipRecap(c.page); assert.ok(!(await c.page.$("[data-act=year]")));
});

test("notifications: hidden until set up, then sign up, renew and switch off", async (S) => {
  const none = await S.open({ state: { seenIntro: true }, init: fakePush });
  await none.page.click("[data-nav=settings]"); assert.ok(!(await none.page.$("[data-act=push-on]")), "nothing offered without a key");
  const repo = withKey(newRepo()), { page, state } = await S.open({ repo, state: { seenIntro: true }, init: fakePush });
  assert.match(await text(page, "#app"), /Want to know when a fix goes live/);
  await page.click("[data-act=push-on]"); await page.waitForTimeout(700);
  const file = Object.keys(repo.files).find((f) => f.startsWith("notify/devices/"));
  assert.ok(file, "sign-up saved in the private repo");
  let saved = JSON.parse(repo.files[file].text);
  assert.deepStrictEqual([saved.endpoint, saved.keys.p256dh, saved.keys.auth], ["https://push.example/1", "p", "a"]);
  assert.ok(!(await page.$("[data-act=push-on]")));
  const puts = () => repo.requests.filter((r) => r.startsWith("PUT") && r.includes("notify/")).length, n = puts();
  await syncNow(page); assert.strictEqual(puts(), n, "not saved again when nothing changed");
  await page.evaluate(() => window.__push.drop()); await syncNow(page);
  assert.strictEqual(JSON.parse(repo.files[file].text).endpoint, "https://push.example/2", "a replaced sign-up is saved");
  await page.click("[data-act=push-off]"); await page.waitForTimeout(600);
  assert.deepStrictEqual(JSON.parse(repo.files[file].text), { off: true }); assert.strictEqual((await state()).push.on, false);
  assert.deepStrictEqual(repo.badHeaders || [], []);
});

test("notifications: saying no, 'not now', and a failed sign-up never get in the way", async (S) => {
  const a = await S.open({ repo: withKey(newRepo()), state: { seenIntro: true }, init: fakePush });
  await a.page.click("[data-act=push-later]"); assert.ok(!(await a.page.$("[data-act=push-on]")));
  await a.page.click("[data-nav=settings]"); await a.page.evaluate(() => (window.__push.deny = true));
  await a.page.click("[data-act=push-on]"); await a.page.waitForTimeout(300);
  assert.match(await text(a.page, "#app"), /Notifications are blocked/);
  const repo = withKey(newRepo()), b = await S.open({ repo, state: { seenIntro: true }, init: fakePush });
  await b.page.evaluate(() => { PushManager.prototype.subscribe = async () => { throw new Error("no push service"); }; });
  await b.page.click("[data-act=push-on]"); await b.page.waitForTimeout(500);
  await b.page.click("[data-act=start]"); await finishLesson(b.page, "a");
  assert.strictEqual(repo.responses.length, 1, "answers still upload"); assert.strictEqual((await b.state()).syncError, null);
});

test("a notification service that never answers doesn't hold up a sync", async (S) => {
  const { page, repo, state } = await S.open({ repo: withKey(newRepo()), init: fakePush, state: { seenIntro: true } });
  await page.evaluate(() => { PushManager.prototype.getSubscription = () => new Promise(() => {}); });
  await page.click("[data-act=push-on]"); await page.waitForTimeout(200);
  await page.click("[data-act=start]"); await finishLesson(page, "a"); await page.waitForTimeout(500);
  assert.strictEqual(repo.responses.length, 1, "answers go up first");
  await page.waitForTimeout(10500); const before = (await state()).lastSync;
  await page.click("[data-act=home]"); await syncNow(page); await page.waitForTimeout(10500);
  assert.notStrictEqual((await state()).lastSync, before, "later syncs still finish");
});

test("a push message is shown, even a damaged one", async (S) => {
  // The slimmed-down browser the other tests use refuses all notifications, so this one runs in full Chromium.
  const full = await chromium.launch({ channel: "chromium" }); S.browser = full; S.after = () => full.close();
  const { ctx, page } = await S.open({ state: { seenIntro: true } });
  await ctx.grantPermissions(["notifications"], { origin: new URL(S.base).origin });
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cdp = await ctx.newCDPSession(page); let reg = "";
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => { reg = e.registrations.at(-1)?.registrationId || reg; });
  await cdp.send("ServiceWorker.enable"); await page.waitForTimeout(300);
  const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body]));
  const send = async (data) => { await cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(S.base).origin, registrationId: reg, data }); await page.waitForTimeout(400); };
  await send(JSON.stringify({ title: "3 fixes are live", body: "Have a look" })); assert.deepStrictEqual(await shown(), [["3 fixes are live", "Have a look"]]);
  await send("{oops"); assert.deepStrictEqual(await shown(), [["Blog Quest", "Pip has news for you."]]);
});

test("the notification key page makes a working key pair and keeps it on the page", async (S) => {
  const { ctx, page, repo } = await S.open({ key: "" }); const asked = [];
  page.on("request", (r) => asked.push(r.url()));
  await page.goto(S.base + "setup-notifications.html"); await page.waitForTimeout(400);
  const key = await page.inputValue("#key");
  assert.match(key, /^[\w-]{43}$/);
  const { createECDH } = require("crypto"), e = createECDH("prime256v1"); e.setPrivateKey(Buffer.from(key, "base64url"));
  assert.strictEqual(e.getPublicKey().length, 65);
  assert.strictEqual(await page.getAttribute("#key", "type"), "password", "hidden on screen");
  assert.ok(asked.every((u) => u.startsWith(S.base)), "nothing sent anywhere"); assert.strictEqual(repo.requests.length, 0);
  assert.ok(await page.evaluate((k) => !JSON.stringify(localStorage).includes(k) && !location.href.includes(k), key));
  await page.reload(); await page.waitForTimeout(300); assert.notStrictEqual(await page.inputValue("#key"), key);
});

test("version 2 screens fit a small phone, and the research list can be worked through", async (S) => {
  const { page } = await S.open({ news: true, state: herState(), repo: withKey(bigRepo()), init: fakePush, viewport: { width: 320, height: 568 } });
  const fits = async (where) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `sideways scroll on ${where}`);
  await fits("news"); await page.click("[data-act=news-done]"); await page.waitForTimeout(500); await fits("home");
  await page.click("[data-act=speed]"); await fits("speed"); await page.waitForTimeout(400);
  assert.ok(await page.evaluate(() => document.querySelector("[data-act=speed-fix]").getBoundingClientRect().bottom <= window.innerHeight), "Fix it is on screen without scrolling");
  await page.click("[data-act=quit]");
  await page.click("[data-act=start]"); for (let i = 0; i < 3; i++) { await answer(page, "later"); await next(page); }
  await page.waitForTimeout(300); await page.click("[data-act=sort-research]");
  assert.strictEqual(await page.evaluate(() => window.__bq.lesson.cards.length), 3);
});

for (const dark of [false, true]) test(`accessibility: every screen passes the automated WCAG AA checks, ${dark ? "dark" : "light"}`, async (S) => {
  const axe = require("fs").readFileSync(require("path").join(__dirname, "vendor", "axe.min.js"), "utf8");
  const problems = [];
  const check = async (page, where) => {
    await page.waitForTimeout(350);                      // let panels finish sliding in before measuring colours
    await page.evaluate(axe);
    const res = await page.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] } }));
    res.violations.forEach((v) => v.nodes.forEach((n) => problems.push(`${where}: ${v.id} at ${n.target.join(" ")}`)));
  };
  {
    const tag = dark ? "dark" : "light";
    const intro = await S.open({ dark, intro: true }); await check(intro.page, `${tag} walkthrough`);
    const nokey = await S.open({ dark, key: "" }); await check(nokey.page, `${tag} welcome`);
    const badRepo = newRepo(); badRepo.status = 404;
    const refused = await S.open({ dark, key: "", repo: badRepo });
    await refused.page.click("details.extra summary"); await refused.page.fill("#token", GOOD_KEY); await refused.page.click("[data-act=save-key]"); await refused.page.waitForTimeout(700);
    await check(refused.page, `${tag} welcome, key refused`);
    const { page, repo } = await S.open({ dark });
    await check(page, `${tag} home`);
    await page.click("[data-act=start]"); await check(page, `${tag} fact card`);
    await page.click("[data-opt=fine]"); await check(page, `${tag} reasons`);
    await answer(page, "later", { note: "x" }); await check(page, `${tag} research panel`); await next(page);
    await check(page, `${tag} quick-fix card`);
    await answer(page, "a"); await check(page, `${tag} answer panel`); await next(page);
    await answer(page, "a"); await next(page); await page.waitForTimeout(400); await check(page, `${tag} lesson complete`);
    await page.click("[data-act=home]");
    await page.click("[data-nav=later]"); await check(page, `${tag} research list`);
    await page.click("[data-nav=passport]"); await page.click("details.how summary"); await check(page, `${tag} passport`);
    await page.click("[data-redo]"); await check(page, `${tag} confirmation`); await page.click(".modal [data-a=no]");
    await page.click("[data-nav=settings]"); await page.click("details.conn summary"); await check(page, `${tag} settings`);
    repo.status = 401; await page.click("[data-act=sync]"); await page.waitForTimeout(600); await page.click("[data-nav=home]"); await check(page, `${tag} warning banner`);
    const rv = await S.open({ dark, repo: (() => { const r = newRepo(); const c = fixtureDeck().cards[2]; r.responses.push({ path: "responses/2026-01-02/a.json", body: { answers: [{ card_id: c.id, post: c.post, claim_quote: c.claim.quote, decision: "apply_option", option: c.options[0], answered_at: "2026-01-02T10:00:00Z" }] } }); return r; })(), hash: "&reviewer=1" });
    await check(rv.page, `${tag} reviewer`);
    const big = await S.open({ dark, news: true, state: herState(), repo: withKey(bigRepo(12)), init: fakePush });
    await big.page.waitForTimeout(500); await big.page.click("[data-nav=home], [data-act=news-done]"); await big.page.evaluate(() => { const s = window.__bq.state; s.seenNews = ""; });
    await check(big.page, `${tag} home with everything on it`);
    await big.page.click("[data-nav=settings]"); await check(big.page, `${tag} settings with notifications`);
    await big.page.click("[data-act=show-news]"); await check(big.page, `${tag} what's new`); await big.page.click("[data-act=news-done]");
    await big.page.click("[data-act=year]"); await big.page.waitForTimeout(600); await check(big.page, `${tag} year in review`); await big.page.click("[data-act=home]");
    await big.page.click("[data-act=speed]"); await big.page.waitForTimeout(400); await check(big.page, `${tag} speed card`);
    await big.page.click("[data-act=speed-fix]"); await check(big.page, `${tag} speed card with undo`);
  }
  assert.deepStrictEqual(problems, []);
});

// With no arguments beyond a filter, the tests are shared out between a few processes (a little over one per processor core, at most six; they mostly wait).
function shareOut(n) {
  const { spawn } = require("child_process");
  const run = (i) => new Promise((resolve) => {
    let out = ""; const p = spawn(process.execPath, [__filename, ...process.argv.slice(2)], { env: { ...process.env, BQ_SHARD: `${i}/${n}` } });
    p.stdout.on("data", (d) => { out += d; const cut = out.lastIndexOf("\n") + 1; process.stdout.write(out.slice(0, cut)); out = out.slice(cut); }); p.stderr.pipe(process.stderr);
    p.on("close", (code) => { process.stdout.write(out); resolve(code); });
  });
  return Promise.all(Array.from({ length: n }, (_, i) => run(i)));
}

(async () => {
  const shard = (process.env.BQ_SHARD || "").split("/").map(Number);
  const filter = process.argv.slice(2).filter((a) => !a.startsWith("--") && a !== "off" && a !== "on")[0];   // flags such as --trace off are not a name filter
  if (filter && !tests.some((x) => x.name.includes(filter))) { console.error(`No test name contains "${filter}".`); process.exit(2); }
  const matching = tests.filter((x) => !filter || x.name.includes(filter));
  const workers = shard.length === 2 ? 1 : Math.min(6, require("os").cpus().length + 2, matching.length);
  if (workers > 1) {
    const bad = (await shareOut(workers)).filter(Boolean).length;
    console.log(bad ? "\nsome tests failed (see FAIL above)" : `\nall ${matching.length} passed${filter ? ` (of ${tests.length}; name filter "${filter}")` : ""}`);
    process.exit(bad ? 1 : 0);
  }
  const server = await serve();
  const browser = await chromium.launch();
  let failed = 0;
  // Browser tests can trip on timing now and then. A failed test gets one more try; if it then passes it is
  // reported as flaky, so a real problem (fails twice) is never hidden and a shaky test is still visible.
  let flaky = 0;
  // Each test goes to whichever process has least to do; the accessibility checks take several times as long as the rest.
  const load = Array(shard[1] || 1).fill(0);
  const mine = (t) => { const k = load.indexOf(Math.min(...load)); load[k] += t.name.startsWith("accessibility") ? 25 : 4; return k === shard[0]; };
  const chosen = shard.length === 2 ? [...matching].sort((x, y) => y.name.startsWith("accessibility") - x.name.startsWith("accessibility")).filter(mine) : matching;
  for (const t of chosen) {
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const S = new Session(browser, server.url);
      const started = Date.now();
      try {
        await t.fn(S);
        assert.deepStrictEqual(S.errors, [], "errors in the page");
        console.log(`ok    ${t.name} (${((Date.now() - started) / 1000).toFixed(1)}s)${attempt > 1 ? "  [flaky: passed on the second try]" : ""}`);
        if (attempt > 1) { flaky++; console.log(`      first try failed with: ${String(lastError.message).split("\n").slice(0, 12).join(" | ")}`); }
        lastError = null;
      } catch (e) { lastError = e; }
      for (const c of browser.contexts()) await c.close();
      if (S.after) await S.after();
      if (!lastError) break;
    }
    if (lastError) {
      failed++;
      console.log(`FAIL  ${t.name}\n      ${String(lastError.message).split("\n").slice(0, 8).join("\n      ")}`);
    }
  }
  await browser.close(); server.close();
  if (shard.length !== 2) console.log(failed ? `\n${failed} failed` : `\nall ${chosen.length} passed${chosen.length < tests.length ? ` (of ${tests.length}; name filter "${filter}")` : ""}${flaky ? ` (${flaky} needed a second try)` : ""}`);
  process.exit(failed ? 1 : 0);
})();
