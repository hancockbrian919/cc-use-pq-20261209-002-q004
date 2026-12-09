import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildRelease, openRelease } from '../release/bundles.js';
import { Ledger } from '../workbench/ledger.js';
import { Studio } from '../workbench/service.js';
import { close, createWorkbench, listen } from '../workbench/http.js';
import {
  inspectAdoptOpen,
  inspectAdoptionJourney,
  launchBrowser,
} from './team-browser.js';

async function startEnvironment(prefix = 'keyboard-team-') {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const buildPath = join(directory, 'release');
  const ledgerPath = join(directory, 'ledger.json');
  await buildRelease(buildPath);
  const ledger = await Ledger.open(ledgerPath);
  const studio = new Studio(ledger);
  const release = await openRelease(buildPath);
  const server = await createWorkbench(studio, release);
  const origin = await listen(server, 0);
  return { directory, ledgerPath, ledger, studio, server, origin };
}

async function stopEnvironment(env) {
  if (env?.server?.listening) await close(env.server);
  if (env?.directory) await rm(env.directory, { recursive: true, force: true });
}

function budget(stage) {
  return { jsBytes: stage.jsBytes, scripts: stage.scriptPaths };
}

export async function verifyTeam() {
  const browser = await launchBrowser();
  const report = { scenarios: {}, budget: {}, boundedHistory: null };
  const environments = [];
  try {
    // 环境 A：仓库叙事种子（团队 v1-v3、成员林有更新、成员安无更新）。
    const narrative = await startEnvironment('keyboard-team-narrative-');
    environments.push(narrative);

    // 1) split 冷缓存主路径：林（有更新），携带编辑草稿，完成选择、试按与采纳。
    const splitUpdate = await inspectAdoptionJourney(browser, narrative.origin, 'split', {
      profileId: 'member-lin',
      profileLabel: '林的个人配置',
      scenario: 'update',
      carryDraft: true,
      commit: true,
    });
    report.scenarios.splitUpdate = {
      metrics: { home: budget(splitUpdate.metrics.home), personal: budget(splitUpdate.metrics.personal), adopt: budget(splitUpdate.metrics.adopt) },
      network: splitUpdate.network,
      committed: splitUpdate.observations.committed,
      provenance: splitUpdate.observations.provenance,
    };
    assert.ok(splitUpdate.metrics.personal.jsBytes <= 12 * 1024,
      '选中个人正式配置时 split 累计脚本传输 ' + splitUpdate.metrics.personal.jsBytes + ' > 12 KiB');

    // 2) split 冷缓存：安（无更新）场景。
    const splitCurrent = await inspectAdoptionJourney(browser, narrative.origin, 'split', {
      profileId: 'member-an',
      profileLabel: '安的个人配置',
      scenario: 'current',
      carryDraft: false,
      commit: false,
    });
    report.scenarios.splitCurrent = {
      metrics: { home: budget(splitCurrent.metrics.home), personal: budget(splitCurrent.metrics.personal), adopt: budget(splitCurrent.metrics.adopt) },
      network: splitCurrent.network,
      banner: splitCurrent.observations.banner,
      targetV2: splitCurrent.observations.targetV2,
    };

    // 3) full 整包冷缓存路径：在一份相同的全新林档案上核对同样的业务结果（只核对不提交），
    //    避免与 split 主路径的采纳提交互相影响；两条路径使用相同的种子档案。
    const parity = await startEnvironment('keyboard-team-full-');
    environments.push(parity);
    const fullReview = await inspectAdoptionJourney(browser, parity.origin, 'full', {
      profileId: 'member-lin',
      profileLabel: '林的个人配置',
      scenario: 'update',
      carryDraft: true,
      commit: false,
    });
    report.scenarios.fullReview = {
      metrics: { home: budget(fullReview.metrics.home), personal: budget(fullReview.metrics.personal), adopt: budget(fullReview.metrics.adopt) },
      retained: fullReview.observations.retained,
      trial: fullReview.observations.trial,
    };
    assert.match(fullReview.observations.retained, /Control\+KeyA/);
    assert.match(fullReview.observations.trial, /插入标题/);
    assert.match(fullReview.observations.trial, /保存草稿/);

    // 4) 历史增长环境：团队再连续发布 20 版，浏览器打开采用界面不得随历史读取版本。
    const grown = await startEnvironment('keyboard-team-grown-');
    environments.push(grown);
    const v3 = grown.studio.teamRead(3).version.snapshot;
    for (let n = 0; n < 20; n++) {
      const draft = structuredClone(v3);
      draft.gap = 560 + n * 10;
      await grown.studio.publishTeam({ base: 3 + n, draft, note: '验收增长版本 ' + n });
    }
    assert.equal(grown.studio.teamHeadNumber(), 23);

    const grownOpen = await inspectAdoptOpen(browser, grown.origin, 'split', '林的个人配置', {
      useCustomVersion: 3,
    });
    const seedOpen = await inspectAdoptOpen(browser, narrative.origin, 'split', '林的个人配置', {});
    report.boundedHistory = {
      grownHead: 23,
      grown: {
        teamHistoryGetsAtOpen: grownOpen.teamHistoryAtOpen,
        teamGetsAtOpen: grownOpen.teamGetsAtOpen,
        teamVersionReadsAtOpen: grownOpen.teamReadsAtOpen,
        apiCallsAtOpen: grownOpen.apiCallsAtOpen,
        optionCount: grownOpen.optionCount,
        customSummary: grownOpen.customResult,
        personalJsBytes: grownOpen.personal.jsBytes,
      },
      seed: {
        teamHistoryGetsAtOpen: seedOpen.teamHistoryAtOpen,
        teamGetsAtOpen: seedOpen.teamGetsAtOpen,
        teamVersionReadsAtOpen: seedOpen.teamReadsAtOpen,
        apiCallsAtOpen: seedOpen.apiCallsAtOpen,
        optionCount: seedOpen.optionCount,
        personalJsBytes: seedOpen.personal.jsBytes,
      },
    };
    assert.equal(grownOpen.teamHistoryAtOpen, 0, '采用界面不得请求团队全量历史');
    assert.deepEqual(grownOpen.teamGetsAtOpen, [], '采用界面不得直接 GET 团队版本快照');
    assert.deepEqual(grownOpen.teamReadsAtOpen, []);
    assert.equal(grownOpen.optionCount, 8, '版本选择只给最近有界窗口');
    assert.match(grownOpen.customResult ?? '', /目标团队 v3/);
    assert.ok(grownOpen.personal.jsBytes <= 12 * 1024);
    // 历史从 3 增长到 23，打开采用界面阶段的 API 调用数保持不变。
    assert.equal(grownOpen.apiCallsAtOpen, seedOpen.apiCallsAtOpen);

    // 5) 团队正常阅读入口在真实 Chromium 中可读，且不含采纳 mutation。
    const teamPage = await browser.newContext({ viewport: { width: 1280, height: 960 } });
    try {
      const page = await teamPage.newPage();
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      await page.goto(narrative.origin + '/?delivery=split');
      await page.waitForFunction(() => document.querySelector('#view')?.dataset.view === 'overview');
      await page.locator('#team-entry').click();
      await page.waitForFunction(() => document.querySelector('#view')?.dataset.view === 'team', null, { timeout: 15000 });
      await page.getByText('团队共用配置 · 正式版本').waitFor();
      await page.getByText('团队发布记录').waitFor();
      const teamText = await page.locator('#view').innerText();
      assert.match(teamText, /团队 v3/);
      assert.match(teamText, /移除对齐元素原绑定/);
      assert.match(teamText, /采用团队 v3 到我的档案/);
      assert.deepEqual(faults, []);
      report.teamReadingEntry = teamText.slice(0, 400);
    } finally {
      await teamPage.close();
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
    await Promise.all(environments.map(stopEnvironment));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyTeam().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
