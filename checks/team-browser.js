import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { launchBrowser } from './browser.js';

export { launchBrowser };

async function scriptSample(page) {
  return page.evaluate(() => {
    const resources = performance.getEntriesByType('resource').map(entry => ({
      path: new URL(entry.name).pathname,
      transfer: entry.transferSize,
      decoded: entry.decodedBodySize,
    }));
    const scripts = resources.filter(entry => entry.path.endsWith('.js') && entry.path.startsWith('/bundles/'));
    return {
      scripts,
      jsBytes: scripts.reduce((sum, script) => sum + script.transfer, 0),
      scriptPaths: scripts.map(script => script.path),
    };
  });
}

async function waitView(page, view) {
  await page.waitForFunction(
    name => document.querySelector('#view [role=alert]') ||
      (document.querySelector('#view')?.dataset.view === name && document.querySelector('#status').textContent === ''),
    view,
    { timeout: 15000 },
  );
  assert.equal(await page.locator('#view [role=alert]').count(), 0, await page.locator('#view').innerText());
}

async function waitText(page, text, timeout = 15000) {
  try {
    await page.getByText(text, { exact: false }).first().waitFor({ timeout });
  } catch (error) {
    await page.screenshot({ path: '/tmp/team-adopt-failure.png', fullPage: true }).catch(() => {});
    console.error('WAITTEXT FAIL:', text, '| view=', await page.locator('#view').getAttribute('data-view'),
      '| ready=', await page.locator('#view').getAttribute('data-adopt-ready'),
      '| text=', (await page.locator('#view').innerText().catch(() => '')).slice(0, 800));
    throw error;
  }
}

/**
 * 从首页冷缓存进入指定个人档案的正式配置，再点开采用界面并完成（或只核对）
 * 团队采纳流程。返回各阶段脚本传输量、网络读取计数与业务观察结果。
 */
export async function inspectAdoptionJourney(browser, origin, delivery, options = {}) {
  const {
    profileId = 'member-lin',
    profileLabel = '林的个人配置',
    scenario = 'update', // update | current
    carryDraft = true,
    commit = true,
    targetVersion = 3,
  } = options;

  const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
  const network = { teamGets: [], teamHistoryGets: 0, teamVersionReads: new Set(), adoptCalls: 0, allApi: [] };
  const faults = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith('/api/')) return;
      network.allApi.push({ method: request.method(), path: url.pathname, version: url.searchParams.get('version') });
      if (url.pathname === '/api/team/history') network.teamHistoryGets += 1;
      if (url.pathname === '/api/team') {
        network.teamGets.push(request.method() + ' ' + url.pathname + (url.search ? '?' + url.search : ''));
        const version = url.searchParams.get('version');
        if (version) network.teamVersionReads.add(version);
      }
      if (url.pathname.match(/\/adopt(\/plan|\/trial)?$/)) network.adoptCalls += 1;
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

    // 路径一：打开首页（默认选中第一个个人档案的正式配置）。
    await page.goto(origin + '/?delivery=' + delivery);
    await waitView(page, 'overview');
    const home = await scriptSample(page);

    // 选中指定的个人正式配置（侧边栏个人档案入口）。
    await page.locator('#profiles .profile-choice', { hasText: profileLabel }).click();
    await waitView(page, 'overview');
    await page.locator('#profile-title').filter({ hasText: profileLabel }).waitFor();
    const personal = await scriptSample(page);

    // 可选：先在编辑绑定里留下个人草稿改动，再回到正式配置页。
    let draftSummary = null;
    if (carryDraft && scenario === 'update') {
      await page.getByRole('button', { name: '编辑绑定', exact: true }).click();
      await waitView(page, 'editor');
      const sequence = page.getByLabel('序列 heading', { exact: true });
      await sequence.fill('Control+KeyK KeyY');
      await page.getByRole('button', { name: '校验变更' }).click();
      await page.getByText('1 项修改', { exact: false }).first().waitFor();
      draftSummary = await page.locator('#review-result').innerText();
      await page.getByRole('button', { name: '正式配置', exact: true }).click();
      await waitView(page, 'overview');
    }

    // 从个人页点开采用界面。
    await page.getByRole('button', { name: '采用团队版本', exact: true }).first().click();
    await page.waitForFunction(() => document.querySelector('#view')?.dataset.view === 'adopt', null, { timeout: 15000 });
    await page.waitForSelector('[data-adopt-ready="1"]', { timeout: 15000 });
    const adopt = await scriptSample(page);

    const observations = {};
    observations.banner = (await page.locator('#adopt-banner').innerText()).trim();

    if (scenario === 'update') {
      await waitText(page, '团队变化将实际生效');
      observations.effective = (await page.locator('[data-group="团队变化将实际生效"]').innerText()).trim();
      await waitText(page, '团队已删除但你明确保留的动作');
      observations.retained = (await page.locator('.retained-group').innerText()).trim();
      assert.match(observations.retained, /对齐元素/);
      assert.match(observations.retained, /Control\+KeyA/);
      assert.match(observations.retained, /个人明确保留/);
      assert.match(observations.retained, /团队 v3 已删原绑定/);
      assert.match(observations.effective, /quick-write/);
      assert.match(observations.effective, /zoom/);
      assert.match(observations.banner, /有团队更新/);
      assert.match(observations.banner, /团队 v3/);

      // 选择碰撞处理：保留个人习惯键 save=Control+KeyJ，放弃团队对该组合的新用途。
      const collisionCard = page.locator('.choice-card[data-choice-key^="collision:"]').first();
      await collisionCard.locator('label.choice-option', { hasText: '保留 save' }).click();
      await page.waitForSelector('[data-adopt-ready-hint="1"]', { timeout: 15000 });
      observations.choicesAfter = (await page.locator('.choices-group').innerText()).trim();
      assert.equal(await page.locator('.choice-card[data-choice-key^="collision:"] input[value="save"]').isChecked(), true);

      // 把个人草稿改动与选择一起带去试按指定团队版本。
      await page.getByLabel('采纳试按序列').fill('0 Control+KeyK\n120 KeyY\n200 Control+KeyJ');
      await page.getByRole('button', { name: '试按合并结果', exact: true }).click();
      await page.locator('#adopt-trial-result').getByText('插入标题').waitFor({ timeout: 15000 });
      await page.locator('#adopt-trial-result').getByText('保存草稿').waitFor({ timeout: 15000 });
      observations.trial = (await page.locator('#adopt-trial-result').innerText()).trim();
      assert.match(observations.trial, /团队 v3 \+ 个人草稿的合并试按/);

      if (commit) {
        await page.getByPlaceholder('说明本次采纳了哪个团队版本、如何处理个人覆盖').fill('Chromium 验收：采用团队 v3，保留 Ctrl+J 保存习惯与个人对齐绑定');
        const confirmButton = page.getByRole('button', { name: /确认采用团队 v3/ });
        await confirmButton.waitFor({ state: 'visible' });
        assert.equal(await confirmButton.isDisabled(), false);
        await confirmButton.click();
        await page.waitForSelector('[data-adopt-committed]', { timeout: 20000 });
        observations.committed = (await page.locator('.adopt-success').innerText()).trim();
        assert.match(observations.committed, /本次实际采用了团队 v3/);
        assert.match(observations.committed, /个人正式配置已发布为 v2/);

        await page.getByRole('button', { name: '查看个人正式配置' }).click();
        await waitView(page, 'overview');
        observations.personalAfter = (await page.locator('.profile-header').innerText()).trim();
        observations.provenance = (await page.locator('.team-provenance').innerText()).trim();
        assert.match(observations.provenance, /已实际采用团队 v3/);
        const linChoice = page.locator('#profiles .profile-choice', { hasText: profileLabel });
        observations.sidebarAfter = (await linChoice.innerText()).trim();
        assert.match(observations.sidebarAfter, /v2/);
      }
    } else {
      // 无更新场景：默认目标就是团队最新版，没有待选择项，确认按钮不可用。
      await waitText(page, '无更新');
      assert.match(observations.banner, /无更新/);
      assert.equal(await page.locator('.choice-card').count(), 0);
      assert.equal(await page.locator('.retained-group').count(), 0);
      const confirmButton = page.getByRole('button', { name: /确认采用团队/ });
      assert.equal(await confirmButton.isDisabled(), true);
      observations.noUpdateHint = (await page.locator('#adopt-sections').innerText()).trim();

      // 切换到指定的旧版本仍可核对，且不会改动正式配置。
      await page.locator('[data-adopt-version]').selectOption('2');
      await page.waitForFunction(() => {
        const summary = document.querySelector('.adopt-summary');
        return summary && summary.innerText.includes('目标团队 v2');
      }, null, { timeout: 15000 });
      observations.targetV2 = (await page.locator('.adopt-summary').innerText()).trim();
      assert.match(observations.targetV2, /目标团队 v2/);
      // 仅切换核对版本不得产生采纳提交。
      assert.equal(await page.locator('[data-adopt-committed]').count(), 0);
    }

    assert.deepEqual(faults, [], '浏览器页面错误: ' + faults.join('; '));
    return {
      delivery,
      profileId,
      scenario,
      metrics: { home, personal, adopt },
      network,
      observations,
    };
  } finally {
    await context.close();
  }
}

/** 仅打开采用界面并等待计划返回，用于历史增长时的读取计数与脚本预算测量。 */
export async function inspectAdoptOpen(browser, origin, delivery, profileLabel, { useCustomVersion = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
  const network = { teamHistoryGets: 0, teamGets: [], teamVersionReads: new Set(), apiCalls: 0 };
  const faults = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith('/api/')) return;
      network.apiCalls += 1;
      if (url.pathname === '/api/team/history') network.teamHistoryGets += 1;
      if (url.pathname === '/api/team') {
        network.teamGets.push(url.pathname + (url.search || ''));
        const version = url.searchParams.get('version');
        if (version) network.teamVersionReads.add(version);
      }
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.goto(origin + '/?delivery=' + delivery);
    await waitView(page, 'overview');
    const personal = await scriptSample(page);
    await page.locator('#profiles .profile-choice', { hasText: profileLabel }).click();
    await waitView(page, 'overview');
    await page.getByRole('button', { name: '采用团队版本', exact: true }).first().click();
    await page.waitForSelector('[data-adopt-ready="1"]', { timeout: 15000 });
    const open = await scriptSample(page);
    const optionCount = await page.locator('[data-adopt-version] option').count();
    const apiCallsAtOpen = network.apiCalls;
    const teamHistoryAtOpen = network.teamHistoryGets;
    const teamGetsAtOpen = [...network.teamGets];
    const teamReadsAtOpen = [...network.teamVersionReads];

    let customResult = null;
    if (useCustomVersion != null) {
      await page.getByPlaceholder('版本号').fill(String(useCustomVersion));
      await page.getByRole('button', { name: '读取指定版本' }).click();
      await page.waitForFunction(version => {
        const summary = document.querySelector('.adopt-summary');
        return summary && summary.innerText.includes('目标团队 v' + version);
      }, useCustomVersion, { timeout: 15000 });
      customResult = await page.locator('.adopt-summary').innerText();
    }
    assert.deepEqual(faults, []);
    return {
      personal, open, network, optionCount, customResult,
      apiCallsAtOpen, teamHistoryAtOpen, teamGetsAtOpen, teamReadsAtOpen,
    };
  } finally {
    await context.close();
  }
}
