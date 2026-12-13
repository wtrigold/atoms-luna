// End-to-end walkthrough in a real browser (uses the locally installed Chrome).
// Start the server with LLM_PROVIDER=mock first, then:
//   BASE_URL=http://localhost:8790 node test/e2e.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL || 'http://localhost:8787';
const SHOTS = process.env.SHOTS_DIR || '/tmp/atoms-shots';
mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => !e.message.startsWith('Demo:') && errors.push(e.message));
const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const step = (s) => console.log(`✓ ${s}`);

try {
  // 1. Home
  await page.goto(BASE);
  await page.getByText('把想法变成可运行的应用').waitFor();
  await shot('01-home');
  step('home renders');

  // 2. Create a project in Team mode from a template
  await page.getByRole('button', { name: /记账本/ }).click();
  await page.getByRole('radio', { name: 'Team' }).click();
  await page.getByRole('button', { name: '开始生成' }).click();
  // No platform key and no visitor key: generation asks for a key first.
  await page.getByText('先配置模型，再开始生成').waitFor();
  await shot('02a-model-gate');
  await page.getByRole('button', { name: '先用演示模式看看流程' }).click();
  await page.waitForURL(/\/project\//);
  step('without any model, generation first asks for a key (demo mode chosen)');
  await page.getByText('Mike', { exact: true }).first().waitFor();
  await page.waitForTimeout(800);
  await shot('02-team-working');
  step('team mode starts, Mike speaks');

  await page.getByText(/Version 1:/).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1200);
  await shot('03-version1');
  for (const name of ['Emma', 'Bob', 'Alex']) await page.getByText(name, { exact: true }).first().waitFor();
  step('Emma → Bob → Alex produce Version 1');

  // Alex's steps include the browser self-test and the runtime check on finish
  await page.getByRole('button', { name: /已处理 \d+ 个步骤/ }).first().click();
  await page.getByText('自测：执行 2 步操作').waitFor();
  await page.getByText(/运行检查通过/).first().waitFor();
  await shot('03b-self-test-steps');
  await page.getByRole('button', { name: /已处理 \d+ 个步骤/ }).first().click(); // collapse again
  step('self-test (test_app) and runtime check appear in the steps');

  // Token usage: per agent message and the project total in the header
  const badges = page.getByTestId('token-badge');
  await badges.first().waitFor();
  assert.ok((await badges.count()) >= 5, 'header + Mike/Emma/Bob/Alex show token usage');
  const alexBadgeTitle = await badges.last().getAttribute('title');
  assert.match(alexBadgeTitle, /输入 [\d,]+/);
  assert.match(alexBadgeTitle, /使用平台额度/);
  step('token usage shown per agent message and per project');

  // 3. Interact with the generated app inside the preview iframe; data persists via storage sync
  const app = page.frameLocator('iframe[title="应用预览"]');
  await app.locator('#input').fill('买咖啡');
  await app.locator('#input').press('Enter');
  await app.getByText('买咖啡').waitFor();
  await page.waitForTimeout(700); // debounce flush to /api/storage
  await page.getByRole('button', { name: '刷新预览' }).click();
  await app.getByText('买咖啡').waitFor({ timeout: 10_000 });
  step('generated app works in preview and its data survives reload');

  // 4. Code tab
  await page.getByRole('button', { name: '代码' }).click();
  await page.getByText('index.html').first().waitFor();
  await page.getByRole('button', { name: /app\.js/ }).click();
  await shot('04-code');
  step('code view lists files');
  await page.getByRole('button', { name: '预览' }).first().click();

  // 5. Follow-up iteration in Engineer mode
  const composer = page.getByPlaceholder(/描述你想要的修改/);
  await page.getByRole('radio', { name: 'Engineer' }).last().click();
  await composer.fill('把主题色改成天蓝色');
  await composer.press('Enter');
  await page.getByText(/Version 2:/).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(600);
  await shot('05-version2');
  step('iteration produces Version 2');

  // 6. History: preview V1 then restore it
  await page.getByTitle('版本历史').click();
  await page.getByText('版本历史', { exact: true }).waitFor();
  await shot('06-history');
  // The drawer lists newest first: V2 (current), V1 → restore V1.
  await page.getByRole('button', { name: '恢复', exact: true }).last().click();
  await page.getByRole('dialog').getByRole('button', { name: '恢复' }).click();
  await page.getByText(/已恢复到 Version 1/).first().waitFor();
  step('restore creates Version 3 from Version 1');
  await page.getByRole('button', { name: '关闭' }).first().click();

  // 7. Publish and open the public link
  await page.getByRole('button', { name: '发布' }).click();
  await page.getByRole('button', { name: '立即发布' }).click();
  const url = await page.locator('input[readonly]').inputValue();
  assert.match(url, /\/p\/[a-z0-9x]+\/$/);
  await shot('07-published');
  const pub = await ctx.newPage();
  await pub.goto(url);
  await pub.locator('#input').fill('公开链接里的数据');
  await pub.locator('#input').press('Enter');
  await pub.waitForTimeout(700);
  await pub.reload();
  await pub.getByText('公开链接里的数据').waitFor();
  await pub.close();
  step(`published app is live at ${url} and persists data`);

  // 8. Runtime error → Issue report → Resolve
  // (simulated: the mock app has no errors, so inject one through the probe channel)
  await page.keyboard.press('Escape');
  await page.mouse.click(10, 300);
  const frame = page.frames().find((f) => f.url().includes('/preview/v/'));
  await frame.evaluate(() => setTimeout(() => { throw new Error('Demo: something broke'); }));
  await page.getByText(/检测到 1 个运行时问题/).waitFor();
  await shot('08-issue-report');
  await page.getByRole('button', { name: 'Resolve' }).click();
  await page.getByText('自动修复').waitFor();
  await page.getByText(/Version 4:/).waitFor({ timeout: 60_000 });
  step('issue report → Resolve → Alex fixes → Version 4');

  // 9. Race mode from home
  await page.goto(BASE);
  await page.getByPlaceholder(/描述你想做的应用/).fill('做一个习惯打卡应用');
  await page.getByRole('button', { name: 'Race Mode' }).click();
  await page.getByRole('button', { name: /3 个候选并行/ }).click();
  await page.getByRole('button', { name: '开始生成' }).click();
  await page.waitForURL(/\/project\//);
  await page.getByText('Race Mode').first().waitFor();
  await page.waitForTimeout(500);
  await shot('09-race-running');
  await page.getByText('全部完成，逐个体验后选出你最满意的一个').waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1000);
  await shot('10-race-done');
  await page.getByRole('button', { name: "I'm loving this one" }).nth(1).click();
  await page.getByRole('button', { name: '就它了' }).click();
  await page.getByText(/作为 Version 1/).waitFor();
  await page.waitForTimeout(800);
  await shot('11-race-selected');
  step('race: 3 candidates in parallel, pick one → Version 1');

  // 10. Mobile preview toggle
  await page.getByRole('button', { name: '手机视图' }).click();
  await page.waitForTimeout(800);
  await shot('12-mobile');
  step('mobile preview');

  // 11. Plan mode: Mike asks, then proposes a plan; nothing is built until approval
  await page.goto(BASE);
  await page.getByPlaceholder(/描述你想做的应用/).fill('做一个待办应用');
  await page.getByRole('switch', { name: 'Plan 模式' }).click();
  await page.getByRole('button', { name: '开始生成' }).click();
  await page.waitForURL(/\/project\//);
  await page.getByText('需要你确认').waitFor({ timeout: 30_000 });
  const answer = page.getByPlaceholder(/回答 Mike 的问题/);
  await answer.fill('单个清单，不需要截止日期');
  await answer.press('Enter');
  const planCard = page.getByTestId('plan-card');
  await planCard.getByText('待确认').waitFor({ timeout: 30_000 });
  await shot('13-plan');
  assert.equal(await page.getByText(/Version 1:/).count(), 0, 'nothing is built before approval');
  await planCard.getByRole('button', { name: '批准并开始构建' }).click();
  await page.getByText(/Version 1:/).waitFor({ timeout: 60_000 });
  await planCard.getByText('已批准').waitFor();
  step('plan mode: questions → plan → approve → Version 1');

  // 12. Select an element in the preview and edit it
  await page.getByRole('button', { name: '选择元素' }).click();
  await page.getByText(/点击预览中的元素/).first().waitFor().catch(() => {});
  await page.frameLocator('iframe[title="应用预览"]').locator('h1').click();
  await page.getByRole('button', { name: '取消选中元素' }).waitFor();
  await shot('14-element-selected');
  const edit = page.getByPlaceholder(/描述你想对选中元素做的修改/);
  await edit.fill('改成天蓝色');
  await edit.press('Enter');
  await page.getByText(/Version 2:/).waitFor({ timeout: 60_000 });
  step('select element → targeted edit → Version 2');

  // 13. Diff view of Version 2 against Version 1
  await page.getByRole('button', { name: '改动' }).last().click();
  await page.getByText('#0ea5e9').first().waitFor();
  await page.getByText('#7c3aed').first().waitFor();
  await shot('15-diff');
  await page.getByRole('button', { name: '退出对比' }).click();
  step('diff view shows the change between versions');

  // 14. Message queue: messages sent while the team works are queued, then auto-sent
  const box = page.getByPlaceholder(/描述你想要的修改/);
  await box.fill('加一个页脚');
  await box.press('Enter');
  await page.getByRole('button', { name: '停止' }).waitFor();
  const busyBox = page.getByPlaceholder(/新消息会排队/);
  await busyBox.fill('排队的第二条需求');
  await busyBox.press('Enter');
  await page.getByTestId('message-queue').getByText('排队的第二条需求').waitFor();
  await shot('16-queue');
  await page.getByTestId('message-queue').waitFor({ state: 'detached', timeout: 60_000 });
  await page.locator('.bg-zinc-900', { hasText: '排队的第二条需求' }).first().waitFor();
  await page.getByRole('button', { name: '停止' }).waitFor({ state: 'detached', timeout: 60_000 });
  step('queued message is sent automatically after the current run');

  // 15. Race by model
  await page.goto(BASE);
  await page.getByPlaceholder(/描述你想做的应用/).fill('做一个番茄钟');
  await page.getByRole('button', { name: 'Race Mode' }).click();
  await page.getByRole('radio', { name: '比模型' }).click();
  await page.getByRole('button', { name: /3 个候选并行/ }).click();
  await page.getByRole('button', { name: '开始生成' }).click();
  await page.waitForURL(/\/project\//);
  for (const m of ['mock-opus', 'mock-sonnet', 'mock-haiku']) await page.getByText(m, { exact: true }).first().waitFor();
  await page.getByText('全部完成，逐个体验后选出你最满意的一个').waitFor({ timeout: 90_000 });
  await shot('17-race-models');
  step('race by model: three models build the same brief');

  // 16. Home lists projects
  await page.goto(BASE);
  await page.getByText('我的项目').waitFor();
  await page.waitForTimeout(1500);
  await shot('18-home-projects');
  step('home lists projects');

  assert.deepEqual(errors, [], `page errors: ${errors.join('\n')}`);
  console.log(`\nAll steps passed. Screenshots in ${SHOTS}`);
} catch (err) {
  await shot('zz-failure').catch(() => {});
  console.error('E2E failed:', err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
