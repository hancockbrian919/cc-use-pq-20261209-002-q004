import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRelease, openRelease } from '../release/bundles.js';
import { Ledger } from '../workbench/ledger.js';
import { Studio } from '../workbench/service.js';
import { close, createWorkbench, listen } from '../workbench/http.js';
import { memberSeedProfiles } from '../workbench/fixtures.js';

const date = () => new Date('2026-12-09T02:00:00.000Z');

async function session(t) {
  const directory = await mkdtemp(join(tmpdir(), 'test-team-ledger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'profiles.json');
  const ledger = await Ledger.open(path);
  return { directory, path, ledger, studio: new Studio(ledger, date) };
}

const linSeed = () => structuredClone(memberSeedProfiles.find(item => item.id === 'member-lin'));
const linSnapshot = () => linSeed().versions[0].snapshot;

function linPlan(studio, overrides = {}) {
  return studio.adoptionPlan('member-lin', { teamVersion: 3, ...overrides });
}

test('种子包含团队三版叙事与两位成员的不同起点', async t => {
  const { studio } = await session(t);
  assert.deepEqual(studio.teamHistory().map(item => item.number), [3, 2, 1]);
  const v2 = studio.teamRead(2).version.snapshot;
  const v3 = studio.teamRead(3).version.snapshot;
  assert.ok(v2.bindings.some(b => b.id === 'quick-write' && b.action === 'find-note' &&
    b.scope === 'write' && JSON.stringify(b.sequence) === JSON.stringify(['Control+KeyJ'])));
  assert.ok(v2.bindings.some(b => b.id === 'save' && JSON.stringify(b.sequence) === JSON.stringify(['Control+KeyS'])));
  assert.equal(v3.bindings.some(b => b.id === 'alignment'), false);
  assert.ok(v3.bindings.some(b => b.id === 'zoom' && b.action === 'zoom-selection'));

  const lin = studio.read('member-lin');
  assert.equal(lin.team.baseVersion, 1);
  const save = lin.version.snapshot.bindings.find(b => b.id === 'save');
  const alignment = lin.version.snapshot.bindings.find(b => b.id === 'alignment');
  assert.deepEqual(save.sequence, ['Control+KeyJ']);
  assert.deepEqual(alignment.sequence, ['Control+KeyA']);
  const an = studio.read('member-an');
  assert.equal(an.team.baseVersion, 3);
  assert.equal(an.version.teamAdopted, 3);
});

test('核对团队 v3：团队生效项、个人沿用项、碰撞选择与删除保留项分类正确', async t => {
  const { studio } = await session(t);
  const plan = linPlan(studio);
  assert.equal(plan.updateAvailable, true);
  assert.equal(plan.basedOn, 1);
  assert.equal(plan.target, 3);
  assert.equal(plan.teamHead, 3);

  const effectiveIds = plan.effective.map(item => item.id);
  assert.ok(effectiveIds.includes('quick-write'), '团队 v2 新增应实际生效');
  assert.ok(effectiveIds.includes('zoom'), '团队 v3 新增应实际生效');
  assert.ok(!effectiveIds.includes('alignment'), '被个人保留的删除不应作为同步删除生效');

  const keptIds = plan.kept.map(item => item.id);
  assert.ok(keptIds.includes('save'), '个人保存习惯应沿用');
  assert.ok(keptIds.includes('alignment'));

  assert.equal(plan.retained.length, 1);
  const retained = plan.retained[0];
  assert.equal(retained.id, 'alignment');
  assert.equal(retained.result.action, 'align-items');
  assert.equal(retained.result.scope, 'layout');
  assert.deepEqual(retained.result.sequence, ['Control+KeyA']);
  assert.equal(retained.source.kind, 'retained');
  assert.equal(retained.source.teamVersion, 3);
  assert.deepEqual(retained.source.original, ['NumpadAdd']);

  const collision = plan.choices.find(choice => choice.kind === 'collision');
  assert.ok(collision, 'Ctrl+J 双重用途应产生需要选择的碰撞');
  assert.deepEqual(collision.rows.map(row => row.id).sort(), ['quick-write', 'save']);
  assert.ok(plan.unresolved.includes(collision.key));
  assert.equal(plan.adoptable, false);
  assert.ok(plan.audit.blockers.some(issue => issue.code === 'collision'));
});

test('选择保留个人习惯后碰撞解除，团队新用途被跳过；选择团队用途则保存恢复原键', async t => {
  const { studio } = await session(t);
  const initial = linPlan(studio);
  const key = initial.choices.find(choice => choice.kind === 'collision').key;

  const keepHabit = linPlan(studio, { decisions: { [key]: 'save' } });
  assert.equal(keepHabit.adoptable, true);
  assert.deepEqual(keepHabit.unresolved, []);
  assert.equal(keepHabit.audit.blockers.length, 0);
  const mergedSave = keepHabit.merged.bindings.find(b => b.id === 'save');
  assert.deepEqual(mergedSave.sequence, ['Control+KeyJ']);
  assert.equal(keepHabit.merged.bindings.some(b => b.id === 'quick-write'), false);
  assert.ok(keepHabit.skipped.some(item => item.id === 'quick-write'));
  assert.ok(keepHabit.merged.bindings.some(b => b.id === 'alignment'));
  assert.ok(keepHabit.merged.bindings.some(b => b.id === 'zoom'));

  const takeTeamUse = linPlan(studio, { decisions: { [key]: 'quick-write' } });
  assert.equal(takeTeamUse.adoptable, true);
  const revertedSave = takeTeamUse.merged.bindings.find(b => b.id === 'save');
  assert.deepEqual(revertedSave.sequence, ['Control+KeyS']);
  assert.ok(takeTeamUse.merged.bindings.some(b => b.id === 'quick-write'));
  assert.equal(takeTeamUse.sources.save.kind, 'team');
});

test('指定团队 v2 时只核对到第二版，删除事件尚未发生', async t => {
  const { studio } = await session(t);
  const plan = linPlan(studio, { teamVersion: 2 });
  assert.equal(plan.target, 2);
  assert.ok(plan.effective.some(item => item.id === 'quick-write'));
  assert.ok(!plan.effective.some(item => item.id === 'zoom'));
  assert.equal(plan.retained.length, 0);
  const alignmentKeep = plan.kept.find(item => item.id === 'alignment');
  assert.equal(alignmentKeep.status, 'personal-keep');
  assert.ok(plan.choices.some(choice => choice.kind === 'collision'));
});

test('个人草稿可以带去指定团队版本试按，结果包含草稿改动与合并选择', async t => {
  const { studio } = await session(t);
  const draft = linSnapshot();
  draft.bindings.find(b => b.id === 'heading').sequence[1] = 'KeyY';
  const plan = linPlan(studio, { draft });
  const key = plan.choices.find(choice => choice.kind === 'collision').key;

  const trial = studio.adoptionTrial('member-lin', {
    teamVersion: 3,
    draft,
    decisions: { [key]: 'save' },
    scope: 'write',
    events: [
      { time: 0, type: 'key', stroke: 'Control+KeyK' },
      { time: 120, type: 'key', stroke: 'KeyY' },
      { time: 200, type: 'key', stroke: 'Control+KeyJ' },
    ],
  });
  assert.equal(trial.teamVersion, 3);
  assert.equal(trial.source, 'adoption-draft');
  assert.deepEqual(trial.outcomes.map(o => [o.time, o.action]), [
    [120, 'insert-title'],
    [200, 'save-draft'],
  ]);
});

test('仅查看团队新版本不改变个人正式配置', async t => {
  const { studio, path } = await session(t);
  const before = studio.read('member-lin');
  studio.teamRead(3);
  studio.teamHistory();
  studio.teamExport(3);
  const after = new Studio(await Ledger.open(path)).read('member-lin');
  assert.equal(after.version.number, before.version.number);
  assert.equal(after.team.baseVersion, 1);
  assert.deepEqual(after.version.snapshot, before.version.snapshot);
});

test('采纳办理生成新个人正式版，记录实际团队版本，旧版原样可导出试按', async t => {
  const { studio, path } = await session(t);
  const oldExport = studio.export('member-lin', 1);
  const plan = linPlan(studio);
  const key = plan.choices.find(choice => choice.kind === 'collision').key;

  await assert.rejects(
    studio.adopt('member-lin', { teamVersion: 3, note: '尝试不带选择采纳' }),
    error => error.code === 'decision-required' && error.status === 409,
  );

  const result = await studio.adopt('member-lin', {
    teamVersion: 3,
    decisions: { [key]: 'save' },
    note: '采用团队 v3：保留 Ctrl+J 保存习惯，保留个人对齐绑定',
  });
  assert.equal(result.version.number, 2);
  assert.equal(result.version.parent, 1);
  assert.equal(result.adoption.teamVersion, 3);
  assert.equal(result.adoption.baseTeamVersion, 1);
  assert.equal(result.version.teamAdopted, 3);
  assert.equal(result.version.sources.alignment.kind, 'retained');
  assert.deepEqual(result.version.sources.alignment.original, ['NumpadAdd']);
  assert.equal(result.team.baseVersion, 3);

  const reopened = new Studio(await Ledger.open(path));
  assert.deepEqual(reopened.export('member-lin', 1), oldExport);
  const oldTrial = reopened.trial('member-lin', {
    version: 1, scope: 'layout',
    events: [{ time: 0, type: 'key', stroke: 'Control+KeyA' }],
  });
  assert.equal(oldTrial.outcomes[0].action, 'align-items');

  const head = reopened.read('member-lin');
  assert.equal(head.version.number, 2);
  assert.deepEqual(head.version.snapshot.bindings.find(b => b.id === 'save').sequence, ['Control+KeyJ']);
  assert.ok(head.version.snapshot.bindings.some(b => b.id === 'alignment' &&
    JSON.stringify(b.sequence) === JSON.stringify(['Control+KeyA'])));
  assert.ok(!head.version.snapshot.bindings.some(b => b.id === 'quick-write'));
  assert.ok(head.version.snapshot.bindings.some(b => b.id === 'zoom'));

  const followUp = reopened.adoptionPlan('member-lin', {});
  assert.equal(followUp.updateAvailable, false);
  assert.equal(followUp.target, 3);
});

test('无更新成员的采用界面没有选择项，且无变化时拒绝发布', async t => {
  const { studio } = await session(t);
  const plan = studio.adoptionPlan('member-an', {});
  assert.equal(plan.updateAvailable, false);
  assert.equal(plan.target, 3);
  assert.deepEqual(plan.choices, []);
  assert.equal(plan.adoptable, true);
  await assert.rejects(
    studio.adopt('member-an', { note: '重复采纳最新团队' }),
    error => error.code === 'no-change',
  );
});

test('团队可以连续发布，近期版本窗口有界', async t => {
  const { studio } = await session(t);
  const v3 = studio.teamRead(3).version.snapshot;
  for (let n = 0; n < 12; n++) {
    const draft = structuredClone(v3);
    draft.gap = 560 + n * 10;
    await studio.publishTeam({ base: 3 + n, draft, note: '团队连续微调等待时间 ' + n });
  }
  assert.equal(studio.teamHeadNumber(), 15);
  assert.equal(studio.teamRecent(8).length, 8);
  await assert.rejects(
    studio.publishTeam({ base: 3, draft: structuredClone(v3), note: '旧基线' }),
    error => error.code === 'head-moved',
  );
});

async function startHttp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'test-team-http-'));
  t.after(async () => {
    await close(server);
    await rm(directory, { recursive: true, force: true });
  });
  const releasePath = join(directory, 'release');
  await buildRelease(releasePath);
  const release = await openRelease(releasePath);
  const ledger = await Ledger.open(join(directory, 'ledger.json'));
  const unexpected = [];
  const server = await createWorkbench(new Studio(ledger, date), release, { error: error => unexpected.push(error) });
  const origin = await listen(server, 0);
  t.after(() => assert.deepEqual(unexpected, []));
  return { origin };
}

const post = (url, body) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('HTTP 团队阅读入口与采纳接口完成完整办理并保持旧版契约', async t => {
  const { origin } = await startHttp(t);
  const team = await fetch(origin + '/api/team').then(r => r.json());
  assert.equal(team.version.number, 3);
  const history = await fetch(origin + '/api/team/history').then(r => r.json());
  assert.deepEqual(history.map(item => item.number), [3, 2, 1]);
  const exportReply = await fetch(origin + '/api/team/export?version=1');
  assert.equal(exportReply.headers.get('content-disposition'), 'attachment; filename="team-v1.json"');
  const teamExport = await exportReply.json();
  assert.equal(teamExport.id, 'team');
  assert.equal(teamExport.bindings.length, 11);

  const base = origin + '/api/profiles/member-lin/adopt';
  const planReply = await post(base + '/plan', { teamVersion: 3 });
  assert.equal(planReply.status, 200);
  const plan = await planReply.json();
  const key = plan.choices.find(c => c.kind === 'collision').key;

  const blocked = await post(base, { teamVersion: 3, note: '缺少选择' });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'decision-required');

  const trial = await post(base + '/trial', {
    teamVersion: 3,
    decisions: { [key]: 'save' },
    scope: 'write',
    events: [{ time: 0, type: 'key', stroke: 'Control+KeyJ' }],
  });
  assert.equal(trial.status, 200);
  const trialBody = await trial.json();
  assert.equal(trialBody.teamVersion, 3);
  assert.equal(trialBody.outcomes[0].action, 'save-draft');

  const committed = await post(base, {
    teamVersion: 3,
    decisions: { [key]: 'save' },
    note: 'HTTP 办理采纳团队 v3',
  });
  assert.equal(committed.status, 201);
  const committedBody = await committed.json();
  assert.equal(committedBody.version.number, 2);
  assert.equal(committedBody.adoption.teamVersion, 3);

  const v1 = await fetch(origin + '/api/profiles/member-lin?version=1').then(r => r.json());
  assert.deepEqual(v1.version.snapshot.bindings, linSnapshot().bindings);
  const head = await fetch(origin + '/api/profiles/member-lin').then(r => r.json());
  assert.equal(head.version.number, 2);
  assert.equal(head.version.teamAdopted, 3);

  const missing = await post(origin + '/api/profiles/missing-person/adopt/plan', {});
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'profile');
});
