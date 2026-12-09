import { n as node, b as button, s as select, h as heading, f as field, r as reportError, k as keySequence, t as table, a as sourceTag } from './entry.js';
import { a as adoptPlan, b as adoptTrial, c as adoptCommit } from './team-client-11008012.js';

function parseLine(line, index) {
  const match = line.trim().match(/^(\d+)\s+(\S+)$/);
  if (!match) throw new Error('第 ' + (index + 1) + ' 行需要毫秒数和一个事件');
  const time = Number(match[1]);
  const token = match[2];
  if (token === 'wait' || token === 'cancel') return { time, type: token };
  if (token.startsWith('@')) return { time, type: 'scope', scope: token.slice(1) };
  if (token.startsWith('~')) return { time, type: 'key', stroke: token.slice(1), repeat: true };
  return { time, type: 'key', stroke: token };
}

function parseEvents(value) {
  const events = [];
  for (const [index, line] of value.split('\n').entries()) {
    if (line.trim()) events.push(parseLine(line, index));
  }
  return events;
}

const STATUS_VERBS = {
  'team-add': '团队新增',
  'team-change': '团队修改',
  'team-remove': '团队删除（个人未改动，将同步移除）',
  'row-apply': '团队变化',
  'personal-keep': '个人覆盖沿用',
  'personal-add': '个人新增沿用',
  'row-keep': '个人改动沿用',
  'row-retained': '个人明确保留',
  'conflict-row': '双方都修改',
  'collision-drop': '碰撞后不采用',
  'field-apply': '团队设置生效',
  'field-keep': '个人设置沿用',
};

function itemTitle(item, labels) {
  if (item.field) {
    const format = value => item.field === 'device' ? labels.device(value) : String(value);
    return (item.field === 'device' ? '物理配列' : '组合等待时间') + '：团队 ' + format(item.base) +
      ' → ' + format(item.team) + '；个人 ' + format(item.personal) +
      (item.chosen ? '（已选择）' : '');
  }
  const result = item.result ?? item.personal ?? item.team ?? item.base;
  const action = result?.action ? labels.action(result.action) : (item.id ?? '');
  const scope = result?.scope ? labels.scope(result.scope) : '';
  const keys = result?.sequence?.length ? result.sequence.join(' ') : '';
  return (STATUS_VERBS[item.status] ?? STATUS_VERBS[item.kind] ?? '变化') +
    ' · ' + item.id + ' · ' + action + (scope ? ' · ' + scope : '') + (keys ? ' · ' + keys : '');
}

function choiceOptionLabel(choice, value) {
  if (choice.kind === 'row' || choice.kind === 'field') {
    return value === 'team' ? '采用团队版本的内容' : '沿用我的个人修改';
  }
  const row = choice.rows?.find(candidate => candidate.id === value);
  const keys = row?.binding?.sequence?.length ? row.binding.sequence.join(' ') : '';
  return '保留 ' + value + (keys ? '（' + keys + '）' : '');
}

function decisionRadios(choice, decisions, onChoose) {
  const name = 'choice-' + choice.key.replace(/[^a-z0-9]+/gi, '-');
  return node('fieldset', { className: 'choice-card', 'data-choice-key': choice.key },
    node('legend', {}, choice.kind === 'collision'
      ? '组合用途冲突：' + choice.rows.map(row => row.id).join(' 与 ')
      : choice.kind === 'field' ? '设置冲突：' + choice.key
      : '同一绑定双方都修改：' + (choice.id ?? choice.key)),
    node('p', { className: 'choice-detail' },
      choice.kind === 'collision'
        ? '两个完整序列在重叠场景同时生效会阻塞发布，请选择保留哪一种结果。'
        : '团队与个人相对各自基线都做了修改，请选择本次采纳的结果。'),
    node('div', { className: 'choice-options' },
      choice.options.map(option => node('label', { className: 'choice-option' },
        node('input', {
          type: 'radio',
          name,
          value: option.value,
          checked: String(decisions[choice.key] ?? '') === String(option.value),
          onchange: () => onChoose(choice.key, option.value),
        }),
        node('span', {}, choiceOptionLabel(choice, option.value))))),
  );
}

function outcomeTable(report, labels) {
  const reasons = {
    complete: '序列完成', timeout: '等待结束', 'different-key': '输入了其他键',
    scope: '切换场景', cancel: '取消试按',
  };
  return table(['时间', '场景', '组合', '动作', '原因'], report.outcomes.map(entry => [
    entry.time + ' ms',
    labels.scope(entry.scope),
    keySequence(entry.sequence ?? [entry.stroke].filter(Boolean)),
    entry.type === 'action' ? labels.action(entry.action)
      : entry.type === 'discard' ? '取消待定序列' : '无匹配',
    reasons[entry.reason] ?? '',
  ]));
}

function render(context) {
  const { mount, api, catalog, profile, labels, active, signal } = context;
  const profileId = profile.id;
  let target = context.adoptTarget ?? null;
  const decisions = {};
  let plan = null;
  let epoch = 0;
  let trialRevision = 0;

  const banner = node('div', { id: 'adopt-banner' });
  const versionField = node('div', { id: 'adopt-version' });
  const draftNote = node('p', { className: 'muted', id: 'adopt-draft-note' });
  const sectionsMount = node('div', { id: 'adopt-sections' });
  const trialResult = node('div', { id: 'adopt-trial-result', role: 'status' });
  const errorMount = node('div', { id: 'adopt-error' });
  const note = node('input', { type: 'text', maxLength: 200, placeholder: '说明本次采纳了哪个团队版本、如何处理个人覆盖' });
  const confirm = button('确认采用并发布个人正式版', submit, 'primary');
  const trialButton = button('试按合并结果', playTrial);
  const scope = select('起始场景', catalog.scopes.filter(item => item.id !== 'all'), 'write');
  const sample = select('试按样例', catalog.trials, catalog.trials[0].id);
  const events = node('textarea', { 'aria-label': '采纳试按序列', rows: 6, maxLength: 16000 });

  function useSample() {
    const fixture = catalog.trials.find(item => item.id === sample.value);
    scope.value = fixture.scope;
    events.value = fixture.text;
    trialResult.replaceChildren();
  }
  sample.addEventListener('change', useSample);
  useSample();

  function renderBanner() {
    if (!plan) return;
    if (plan.updateAvailable) {
      banner.replaceChildren(node('p', { className: 'notice warning', role: 'status' },
        '有团队更新：个人档案当前依据团队 v' + plan.linkedBase +
        '，团队最新为 v' + plan.teamHead + '。本次核对并可采纳指定的团队 v' + plan.target + '。'));
    } else {
      banner.replaceChildren(node('p', { className: 'notice', role: 'status' },
        '无更新：个人档案已与团队最新 v' + plan.teamHead + ' 对齐。仍可指定其他团队版本核对；仅查看不会改变个人正式配置。'));
    }
    draftNote.textContent = context.draft
      ? '将带上编辑中的个人草稿（草稿基线个人 v' + context.draft.base + '，' +
        context.draft.snapshot.bindings.length + ' 项绑定）参与核对与试按。'
      : '未携带编辑草稿，按个人正式 v' + plan.personalHead + ' 核对。';
  }

  function renderVersionPicker() {
    const options = (plan?.recent ?? []).map(item => ({
      id: item.number,
      label: '团队 v' + item.number + ' · ' + item.note,
    }));
    if (target != null && !options.some(option => Number(option.id) === Number(target))) {
      options.push({ id: target, label: '团队 v' + target + '（指定版本）' });
    }
    const picker = select('指定团队版本', options, target ?? plan?.teamHead);
    picker.setAttribute('data-adopt-version', '');
    const custom = node('input', { type: 'number', min: 1, 'aria-label': '指定团队版本号', placeholder: '版本号' });
    const applyCustom = button('读取指定版本', () => {
      const value = Number(custom.value);
      if (!Number.isSafeInteger(value) || value < 1) {
        reportError(errorMount, new Error('请输入正整数团队版本号'));
        return;
      }
      target = value;
      loadPlan();
    });
    picker.addEventListener('change', () => {
      target = Number(picker.value);
      loadPlan();
    });
    versionField.replaceChildren(field('团队版本（浏览器只读取所选版本的核对结果）', picker),
      node('div', { className: 'actions compact' }, custom, applyCustom));
  }

  function groupSection(title, items, renderItem, attributes = {}) {
    if (!items.length) return null;
    return node('section', { className: 'adopt-group', 'data-group': title, ...attributes },
      node('h3', {}, title + '（' + items.length + '）'),
      node('ul', { className: 'adopt-items' }, items.map(renderItem)));
  }

  function renderPlan() {
    renderBanner();
    renderVersionPicker();
    errorMount.replaceChildren();
    if (!plan) return;

    const retainedTable = plan.retained.length ? table(
      ['动作（个人版里的结果）', '生效场景', '个人键序列', '来源'],
      plan.retained.map(item => [
        labels.action(item.result.action),
        labels.scope(item.result.scope),
        keySequence(item.result.sequence),
        sourceTag(item.source),
      ]),
    ) : null;

    const choiceCards = plan.choices.map(choice => decisionRadios(choice, decisions, (key, value) => {
      decisions[key] = value;
      loadPlan();
    }));

    const warnings = plan.audit.warnings.length
      ? node('div', { className: 'notice warning' },
        node('h3', {}, '需要确认的等待'),
        node('ul', {}, plan.audit.warnings.map(issue => node('li', {},
          (issue.rows.length ? issue.rows.join(' / ') + ' · ' : '') + issue.message))))
      : null;
    const blockers = plan.audit.blockers.length
      ? node('div', { className: 'notice error', role: 'alert' },
        node('h3', {}, '合并结果仍有阻塞'),
        node('ul', {}, plan.audit.blockers.map(issue => node('li', {},
          (issue.rows.length ? issue.rows.join(' / ') + ' · ' : '') + issue.message))))
      : null;
    const draftBlockers = plan.draftBlockers.length
      ? node('div', { className: 'notice error', role: 'alert' },
        node('h3', {}, '个人草稿存在阻塞问题'),
        node('ul', {}, plan.draftBlockers.map(issue => node('li', {},
          (issue.rows.length ? issue.rows.join(' / ') + ' · ' : '') + issue.message))))
      : null;

    confirm.disabled = !plan.adoptable || !plan.hasChanges;
    confirm.textContent = '确认采用团队 v' + plan.target + ' 并发布个人正式版';
    const hint = !plan.hasChanges
      ? node('p', { className: 'muted' }, '合并后与当前个人配置没有差异，无需发布。')
      : plan.unresolved.length
        ? node('p', { className: 'notice warning' }, '还有 ' + plan.unresolved.length + ' 项选择未完成，完成后才能采纳。')
        : plan.audit.blockers.length
          ? node('p', { className: 'notice error' }, '请先解决合并阻塞。')
          : node('p', { className: 'notice', 'data-adopt-ready-hint': '1' },
            '核对完成：采纳将把下列结果发布为新的个人正式版本；旧个人版本仍可按原样导出和试按。');

    sectionsMount.replaceChildren(...[
      node('p', { className: 'adopt-summary' },
        '本次三方核对：团队基线 v' + plan.basedOn + ' → 目标团队 v' + plan.target +
        '；个人侧：' + (plan.personalSource === 'draft' ? '编辑草稿' : '个人正式 v' + plan.personalHead) + '。'),
      groupSection('团队变化将实际生效', plan.effective, item =>
        node('li', { className: 'adopt-item effective' }, itemTitle(item, labels))),
      groupSection('个人覆盖仍能沿用', plan.kept.filter(item => item.status !== 'retained'), item =>
        node('li', { className: 'adopt-item kept' },
          itemTitle(item, labels),
          item.result ? keySequence(item.result.sequence) : null,
          item.source ? sourceTag(item.source) : null)),
      plan.retained.length ? node('section', { className: 'adopt-group retained-group', 'data-group': 'retained' },
        node('h3', {}, '团队已删除但你明确保留的动作（' + plan.retained.length + '）'),
        node('p', { className: 'muted' },
          '团队目标版本已移除这些原绑定；它们作为个人明确保留的动作继续出现在个人版中，来源与在个人版里的结果如下。'),
        retainedTable) : null,
      plan.choices.length ? node('section', { className: 'adopt-group choices-group', 'data-group': 'choices' },
        node('h3', {}, '需要你选择（' + plan.choices.length + '）'),
        ...choiceCards) : null,
      warnings,
      blockers,
      draftBlockers,
      hint,
    ].filter(Boolean));
    mount.setAttribute('data-adopt-ready', '1');
    performance.mark('workbench:adopt:ready');
  }

  async function loadPlan() {
    const revision = ++epoch;
    banner.replaceChildren(node('p', { className: 'muted' }, '正在核对团队变化…'));
    const body = { decisions: { ...decisions } };
    if (target != null) body.teamVersion = target;
    if (context.draft) body.draft = context.draft.snapshot;
    try {
      const result = await adoptPlan(profileId, body, signal);
      if (!active() || revision !== epoch) return;
      plan = result;
      target = result.target;
      renderPlan();
    } catch (error) {
      if (active() && revision === epoch) {
        banner.replaceChildren();
        reportError(errorMount, error);
      }
    }
  }

  async function playTrial() {
    const revision = ++trialRevision;
    trialButton.disabled = true;
    trialResult.replaceChildren();
    try {
      const body = {
        scope: scope.value,
        events: parseEvents(events.value),
        decisions: { ...decisions },
      };
      if (plan) body.teamVersion = plan.target;
      if (context.draft) body.draft = context.draft.snapshot;
      const report = await adoptTrial(profileId, body, signal);
      if (!active() || revision !== trialRevision) return;
      const sourceLabel = report.source === 'adoption-draft'
        ? '团队 v' + report.teamVersion + ' + 个人草稿的合并试按'
        : '团队 v' + report.teamVersion + ' + 个人正式配置的合并试按';
      trialResult.replaceChildren(
        node('section', { 'aria-label': '采纳试按结果' },
          heading(sourceLabel, '结束场景 ' + labels.scope(report.finalScope) + ' · 时钟 ' + report.clock + ' ms'),
          report.outcomes.length
            ? outcomeTable(report, labels)
            : node('p', { className: 'notice' }, '尚未产生动作'),
          report.pending ? node('p', { className: 'notice warning' },
            '待定 ', keySequence(report.pending.sequence), ' · 等待至 ' + report.pending.expires + ' ms',
            report.pending.action ? ' · 超时触发 ' + labels.action(report.pending.action) : null) : null,
        ),
      );
    } catch (error) {
      if (active() && revision === trialRevision) reportError(trialResult, error);
    } finally {
      trialButton.disabled = false;
    }
  }

  async function submit() {
    if (!plan || confirm.disabled) return;
    if (!note.value.trim()) {
      reportError(errorMount, new Error('请填写采纳说明（写明实际采用的团队版本）'));
      return;
    }
    confirm.disabled = true;
    errorMount.replaceChildren();
    try {
      const body = {
        teamVersion: plan.target,
        decisions: { ...decisions },
        note: note.value,
      };
      if (context.draft) body.draft = context.draft.snapshot;
      const result = await adoptCommit(profileId, body, signal);
      if (!active()) return;
      context.forgetDraft?.();
      mount.replaceChildren(
        node('section', { className: 'adopt-success', role: 'status' },
          heading('采纳已办理', '个人正式配置已发布为 v' + result.version.number),
          node('p', { className: 'notice success', 'data-adopted-version': String(result.adoption.teamVersion) },
            '本次实际采用了团队 v' + result.adoption.teamVersion +
            '（三方核对基线团队 v' + result.adoption.baseTeamVersion + '）。' +
            '个人新正式版 v' + result.version.number + ' 已保留独立快照；团队更新与个人历史版本均可继续导出和试按。'),
          node('div', { className: 'actions' },
            button('查看个人正式配置', () => context.published(), 'primary'),
            node('a', { className: 'button-link', href: api.exportUrl(result.version.number), download: '' },
              '导出个人 v' + result.version.number + ' JSON'),
          ),
        ),
      );
      mount.dataset.view = 'adopt';
      mount.setAttribute('data-adopt-committed', String(result.version.number));
    } catch (error) {
      if (active()) {
        reportError(errorMount, error);
        confirm.disabled = false;
      }
    }
  }

  mount.replaceChildren(
    heading('采用团队版本', '核对团队变化、个人覆盖与需要选择的冲突；确认后才会发布新的个人正式版本'),
    banner,
    draftNote,
    versionField,
    sectionsMount,
    node('section', { className: 'adopt-trial-panel', 'data-group': 'trial' },
      heading('带个人改动试按指定团队版本', '试按使用下方事件，不读取实际键盘记录'),
      node('div', { className: 'fields' },
        field('起始场景', scope), field('样例', sample)),
      field('试按事件', events),
      node('div', { className: 'actions' }, trialButton),
      trialResult,
    ),
    field('采纳说明', note),
    errorMount,
    node('div', { className: 'actions adopt-footer' }, confirm),
  );
  loadPlan();
}

export { render };
