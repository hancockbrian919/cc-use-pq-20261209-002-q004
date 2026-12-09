import { inspectDraft } from './bindings.js';

const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function sameBinding(left, right) {
  return Boolean(left && right) &&
    left.action === right.action &&
    left.scope === right.scope &&
    sameJson(left.sequence, right.sequence);
}

function normalize(snapshot) {
  const audit = inspectDraft(snapshot);
  return audit.profile ?? null;
}

function choiceObject(key, kind, options, extra = {}) {
  return { key, kind, options, resolved: false, value: null, ...extra };
}

function rowChoice(key, id, base, team, personal) {
  return choiceObject(key, 'row', [
    { value: 'personal', label: '沿用个人修改' },
    { value: 'team', label: '采用团队版本' },
  ], { id, base, team, personal });
}

function fieldChoice(key, field, base, team, personal) {
  return choiceObject(key, 'field', [
    { value: 'personal', label: '沿用个人设置' },
    { value: 'team', label: '采用团队设置' },
  ], { field, base, team, personal });
}

/**
 * 三方合并：base 是个人档案所依据的团队版本，target 是本次指定的团队版本，
 * personal 是个人正式版或正在编辑的草稿快照。所有分类都只在服务端计算，
 * 浏览器无需读取团队的全部历史版本。
 */
export function planAdoption(input) {
  const {
    base,
    target,
    personal,
    decisions = {},
    baseVersion = null,
    targetVersion = null,
  } = input;

  const B = normalize(base) ?? base;
  const T = normalize(target) ?? target;
  const P = normalize(personal) ?? personal;
  const baseMap = new Map(B.bindings.map(binding => [binding.id, binding]));
  const teamMap = new Map(T.bindings.map(binding => [binding.id, binding]));
  const personalMap = new Map(P.bindings.map(binding => [binding.id, binding]));

  const choices = [];
  const effective = [];
  const kept = [];
  const retained = [];
  const skipped = [];
  const sources = {};
  const mergedMap = new Map();
  const info = new Map();

  const markSource = (id, descriptor) => {
    if (descriptor) sources[id] = descriptor;
  };

  // 配列与等待时间同样做三方合并。
  let device = T.device;
  let gap = T.gap;
  for (const field of ['device', 'gap']) {
    const baseValue = B[field];
    const teamValue = T[field];
    const personalValue = P[field];
    const teamChanged = !sameJson(teamValue, baseValue);
    const personalChanged = !sameJson(personalValue, baseValue);
    const key = 'field:' + field;
    const decision = decisions[key];
    const item = { key, field, base: baseValue, team: teamValue, personal: personalValue };
    if (teamChanged && !personalChanged) {
      item.result = teamValue;
      effective.push({ ...item, kind: 'field-apply' });
      if (field === 'device') device = teamValue;
      else gap = teamValue;
    } else if (!teamChanged && personalChanged) {
      item.result = personalValue;
      kept.push({ ...item, kind: 'field-keep' });
      if (field === 'device') device = personalValue;
      else gap = personalValue;
    } else if (teamChanged && personalChanged && !sameJson(teamValue, personalValue)) {
      const resolved = decision === 'team' || decision === 'personal';
      const useTeam = decision === 'team';
      const result = resolved ? (useTeam ? teamValue : personalValue) : personalValue;
      item.result = result;
      choices.push({ ...fieldChoice(key, field, baseValue, teamValue, personalValue), resolved, value: resolved ? decision : null });
      if (resolved) {
        if (useTeam) effective.push({ ...item, kind: 'field-apply', chosen: true });
        else kept.push({ ...item, kind: 'field-keep', chosen: true });
      }
      if (field === 'device') device = result;
      else gap = result;
    } else {
      item.result = teamValue ?? personalValue;
      if (field === 'device') device = item.result;
      else gap = item.result;
    }
  }

  for (const id of new Set([...baseMap.keys(), ...teamMap.keys(), ...personalMap.keys()])) {
    const before = baseMap.get(id) ?? null;
    const teamRow = teamMap.get(id) ?? null;
    const personalRow = personalMap.get(id) ?? null;
    const teamChanged = Boolean(teamRow && (!before || !sameBinding(teamRow, before)));
    const personalChanged = Boolean(personalRow && (!before || !sameBinding(personalRow, before)));
    const key = 'row:' + id;
    const decision = decisions[key];

    let result = null;
    let status = 'same';
    let source = null;

    if (teamRow && !before) {
      // 团队新增的行。
      if (personalRow && !sameBinding(teamRow, personalRow)) {
        if (decision === 'team' || decision === 'personal') {
          const useTeam = decision === 'team';
          result = useTeam ? teamRow : personalRow;
          status = useTeam ? 'team-add' : 'personal-add';
          if (useTeam) effective.push({ key, kind: 'row-apply', status, id, base: null, team: teamRow, personal: personalRow, result, chosen: true });
          else kept.push({ key, kind: 'row-keep', status, id, base: null, team: teamRow, personal: personalRow, result, chosen: true });
          source = useTeam ? { kind: 'team', teamVersion: targetVersion } : { kind: 'personal-add' };
        } else {
          result = personalRow;
          status = 'conflict-row';
          choices.push({ ...rowChoice(key, id, null, teamRow, personalRow), resolved: false, value: null });
        }
      } else {
        result = teamRow;
        status = 'team-add';
        effective.push({ key, kind: 'row-apply', status, id, base: before, team: teamRow, personal: personalRow, result });
      }
    } else if (!teamRow && before) {
      // 团队在目标版本删除了该行。
      if (personalRow && personalChanged) {
        // 成员已经把它作为个人明确保留（修改过原绑定）：不得静默丢弃。
        result = personalRow;
        status = 'retained';
        const item = {
          key, kind: 'row-retained', status, id, base: before, team: null, personal: personalRow, result,
          source: { kind: 'retained', teamVersion: targetVersion, baseVersion, original: structuredClone(before.sequence) },
        };
        retained.push(item);
        kept.push(item);
        source = item.source;
      } else {
        result = null;
        status = 'team-remove';
        effective.push({ key, kind: 'row-apply', status, id, base: before, team: null, personal: personalRow, result: null });
      }
    } else if (teamRow && before) {
      if (!teamChanged && !personalChanged) {
        result = teamRow;
        status = 'same';
      } else if (teamChanged && !personalChanged) {
        result = teamRow;
        status = 'team-change';
        effective.push({ key, kind: 'row-apply', status, id, base: before, team: teamRow, personal: personalRow, result });
      } else if (!teamChanged && personalChanged) {
        result = personalRow;
        status = 'personal-keep';
        kept.push({ key, kind: 'row-keep', status, id, base: before, team: teamRow, personal: personalRow, result });
        source = { kind: 'personal', teamVersion: baseVersion, original: structuredClone(before.sequence) };
      } else if (sameBinding(teamRow, personalRow)) {
        result = teamRow;
        status = 'same';
      } else if (decision === 'team' || decision === 'personal') {
        const useTeam = decision === 'team';
        result = useTeam ? teamRow : personalRow;
        status = useTeam ? 'team-change' : 'personal-keep';
        if (useTeam) {
          effective.push({ key, kind: 'row-apply', status, id, base: before, team: teamRow, personal: personalRow, result, chosen: true });
          source = { kind: 'team', teamVersion: targetVersion };
        } else {
          kept.push({ key, kind: 'row-keep', status, id, base: before, team: teamRow, personal: personalRow, result, chosen: true });
          source = { kind: 'personal', teamVersion: baseVersion, original: structuredClone(before.sequence) };
        }
        choices.push({ ...rowChoice(key, id, before, teamRow, personalRow), resolved: true, value: decision });
      } else {
        result = personalRow;
        status = 'conflict-row';
        choices.push({ ...rowChoice(key, id, before, teamRow, personalRow), resolved: false, value: null });
      }
    } else if (personalRow) {
      // 仅个人档案存在的自定义行。
      result = personalRow;
      status = 'personal-add';
      kept.push({ key, kind: 'row-keep', status, id, base: null, team: null, personal: personalRow, result });
      source = { kind: 'personal-add' };
    }

    if (result) mergedMap.set(id, result);
    info.set(id, { status });
    markSource(id, source);
  }

  // 合并后仍可能出现同序列、场景重叠的碰撞（例如个人习惯键恰好被团队赋予新用途）。
  const provisional = { device, gap, bindings: [...mergedMap.values()] };
  const collisionAudit = inspectDraft(provisional);
  const resolutions = [];
  for (const issue of collisionAudit.blockers.filter(item => item.code === 'collision')) {
    const [first, second] = issue.rows;
    const ids = [first, second].sort();
    const key = 'collision:' + ids.join('~');
    const decision = decisions[key];
    const valid = decision === first || decision === second;
    const choice = choiceObject(key, 'collision', [
      { value: first, label: first },
      { value: second, label: second },
    ], {
      rows: issue.rows.map(id => ({
        id,
        binding: mergedMap.get(id) ?? personalMap.get(id) ?? teamMap.get(id) ?? null,
        status: info.get(id)?.status ?? null,
      })),
      scopes: issue.scopes ?? [],
    });
    if (valid) {
      choice.resolved = true;
      choice.value = decision;
      const other = decision === first ? second : first;
      const otherInfo = info.get(other);
      const otherBinding = mergedMap.get(other);
      const personalSide = otherInfo && [
        'personal-keep', 'personal-add', 'retained', 'conflict-row',
      ].includes(otherInfo.status);
      const teamCounterpart = teamMap.get(other);
      if (personalSide && teamCounterpart) {
        // 选择团队新用途：把被覆盖的个人行恢复为团队目标版本的原绑定。
        mergedMap.set(other, teamCounterpart);
        info.set(other, { status: 'collision-reverted' });
        sources[other] = { kind: 'team', teamVersion: targetVersion };
        resolutions.push({ key, survive: decision, reverted: [other] });
      } else {
        mergedMap.delete(other);
        resolutions.push({ key, survive: decision, removed: [other] });
        skipped.push({
          key, kind: 'collision-drop', id: other, result: otherBinding,
          reason: 'collision', survive: decision,
        });
      }
    }
    choices.push(choice);
  }

  const merged = { device, gap, bindings: [...mergedMap.values()] };
  const audit = inspectDraft(merged);
  const unresolved = choices.filter(choice => !choice.resolved).map(choice => choice.key);
  return {
    merged,
    choices,
    effective,
    kept,
    retained,
    skipped,
    sources,
    resolutions,
    audit: { blockers: audit.blockers, warnings: audit.warnings },
    unresolved,
    adoptable: unresolved.length === 0 && audit.blockers.length === 0,
  };
}
