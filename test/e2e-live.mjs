// End-to-end walkthrough against a server using a REAL model (costs credits).
// Start the server with a real provider configured, then:
//   BASE_URL=http://localhost:8787 node test/e2e-live.mjs
// Assertions are generic because the generated app differs on every run.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL || 'http://localhost:8787';
const SHOTS = process.env.SHOTS_DIR || '/tmp/atoms-live-shots';
const BUILD_TIMEOUT = 8 * 60_000;
mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const t0 = Date.now();
const step = (s) => console.log(`✓ [${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);
const app = page.frameLocator('iframe[title="应用预览"]');

/** Labels of the steps in the latest Alex build card. */
async function lastBuildSteps() {
  const card = page.getByRole('button', { name: /已处理 \d+ 个步骤/ }).last();
  await card.click();
  const list = card.locator('xpath=following-sibling::ol[1]');
  const labels = await list.locator('li').allInnerTexts();
  await card.click();
  return labels.map((l) => l.replace(/\s+/g, ' ').trim());
}

async function waitVersion(n) {
  await page.getByText(new RegExp(`Version ${n}:`)).first().waitFor({ timeout: BUILD_TIMEOUT });
  await page.waitForTimeout(2500); // preview reload
}

async function noIssueReport() {
  assert.equal(await page.getByText(/检测到 \d+ 个运行时问题/).count(), 0, 'preview reported runtime problems');
}

try {
  const me = await (await page.request.get(`${BASE}/api/me`)).json();
  console.log(`server: ${JSON.stringify(me).slice(0, 160)}`);

  // 1. Team mode build from the home page
  await page.goto(BASE);
  await page.getByPlaceholder(/描述你想做的应用/).fill(
    '一个记账小工具：输入金额和备注后添加到列表，顶部显示总支出，可以删除单条记录，数据保存在本地',
  );
  await page.getByRole('radio', { name: 'Team' }).click();
  await page.getByRole('button', { name: '开始生成' }).click();
  await page.waitForURL(/\/project\//);
  for (const name of ['Mike', 'Emma', 'Bob', 'Alex']) {
    await page.getByText(name, { exact: true }).first().waitFor({ timeout: BUILD_TIMEOUT });
  }
  await waitVersion(1);
  await shot('01-v1');
  const steps1 = await lastBuildSteps();
  console.log(`  Alex steps: ${steps1.join(' | ').slice(0, 600)}`);
  assert.ok(steps1.some((s) => s.includes('运行检查')), 'finish should run the browser check');
  await app.locator('body').waitFor();
  const text1 = await app.locator('body').innerText();
  assert.ok(text1.trim().length > 20, 'preview should render content');
  await noIssueReport();
  step(`Team build → Version 1 (${steps1.some((s) => s.startsWith('自测')) ? 'with' : 'without'} explicit test_app)`);

  // 2. Use the generated app: fill the first two inputs and submit
  const inputs = app.locator('input:visible');
  if ((await inputs.count()) >= 1) {
    await inputs.nth(0).fill('35');
    if ((await inputs.count()) >= 2) await inputs.nth(1).fill('午饭');
    await inputs.nth(0).press('Enter');
    await page.waitForTimeout(800);
    await shot('02-used');
    const after = await app.locator('body').innerText();
    console.log(`  app shows "35": ${after.includes('35')}`);
  }
  await noIssueReport();
  step('interacted with the generated app');

  // 3. Engineer-mode iteration
  await page.getByRole('radio', { name: 'Engineer' }).last().click();
  const composer = page.getByPlaceholder(/描述你想要的修改/);
  await composer.fill('加一个「清空全部」按钮，点击前先弹出确认');
  await composer.press('Enter');
  await waitVersion(2);
  await shot('03-v2');
  await noIssueReport();
  step('Engineer iteration → Version 2');

  // 4. Select an element and change it
  await page.getByRole('button', { name: '选择元素' }).click();
  await app.locator('h1, h2').first().click();
  await page.getByRole('button', { name: '取消选中元素' }).waitFor();
  const edit = page.getByPlaceholder(/描述你想对选中元素做的修改/);
  await edit.fill('把这个标题改成「我的账本」');
  await edit.press('Enter');
  await waitVersion(3);
  await app.getByText('我的账本').first().waitFor({ timeout: 15_000 });
  await shot('04-v3-title');
  step('element-targeted edit → Version 3 shows 「我的账本」');

  // 5. Diff of Version 3
  await page.getByRole('button', { name: '改动' }).last().click();
  await page.getByText('退出对比').waitFor();
  await page.getByText(/我的账本/).first().waitFor();
  await shot('05-diff');
  await page.getByRole('button', { name: '退出对比' }).click();
  step('diff view shows the title change');

  // 6. Publish and open the public link
  await page.getByRole('button', { name: '发布' }).click();
  await page.getByRole('button', { name: '立即发布' }).click();
  const url = await page.locator('input[readonly]').inputValue();
  const pub = await ctx.newPage();
  const pubErrors = [];
  pub.on('pageerror', (e) => pubErrors.push(e.message));
  await pub.goto(url);
  await pub.getByText('我的账本').first().waitFor();
  await pub.screenshot({ path: `${SHOTS}/06-published.png` });
  assert.deepEqual(pubErrors, [], `published app errors: ${pubErrors.join('\n')}`);
  await pub.close();
  step(`published at ${url}`);

  assert.deepEqual(errors, [], `page errors: ${errors.join('\n')}`);
  console.log(`\nAll live steps passed in ${((Date.now() - t0) / 1000).toFixed(0)}s. Screenshots in ${SHOTS}`);
} catch (err) {
  await shot('zz-failure').catch(() => {});
  console.error('LIVE E2E failed:', err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
