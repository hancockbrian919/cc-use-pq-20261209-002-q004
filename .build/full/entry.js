class ApiError extends Error {
  constructor(response, payload) {
    super(payload?.message ?? '工作台请求失败');
    this.status = response.status;
    this.code = payload?.code;
    this.details = payload?.details;
  }
}

async function request$1(path, body, signal) {
  const response = await fetch(path, {
    signal,
    ...(body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const payload = await response.json();
  if (!response.ok) throw new ApiError(response, payload);
  return payload;
}

function clientFor(id, signal) {
  const base = '/api/profiles/' + encodeURIComponent(id);
  return {
    read: version => request$1(base + (version === undefined ? '' : '?version=' + encodeURIComponent(version)), undefined, signal),
    history: () => request$1(base + '/history', undefined, signal),
    preview: body => request$1(base + '/preview', body, signal),
    publish: body => request$1(base + '/publish', body, signal),
    trial: body => request$1(base + '/trial', body, signal),
    exportUrl: version => base + '/export?version=' + encodeURIComponent(version),
  };
}

const getCatalog = signal => request$1('/api/catalog', undefined, signal);
const getProfiles = signal => request$1('/api/profiles', undefined, signal);

function node(tag, properties = {}, ...content) {
  const element = document.createElement(tag);
  for (const [property, value] of Object.entries(properties)) {
    if (property === 'className') element.className = value;
    else if (property.startsWith('on')) element.addEventListener(property.slice(2), value);
    else if (property !== 'list' && property in element) element[property] = value;
    else element.setAttribute(property, value);
  }
  element.append(...content.flat().filter(value => value !== null && value !== undefined));
  return element;
}

const heading = (title, detail) => node('header', { className: 'section-heading' },
  node('h2', {}, title),
  detail ? node('p', {}, detail) : null,
);

function select(label, options, value) {
  const field = node('select', { 'aria-label': label },
    options.map(option => node('option', { value: option.id }, option.label)));
  field.value = String(value);
  return field;
}

function table(headers, rows) {
  return node('div', { className: 'table-scroll' },
    node('table', {},
      node('thead', {}, node('tr', {}, headers.map(header => node('th', { scope: 'col' }, header)))),
      node('tbody', {}, rows.map(row => node('tr', {}, row.map(cell => node('td', {}, cell))))),
    ),
  );
}

function keySequence(sequence) {
  return node('span', { className: 'sequence' }, sequence.map(stroke => node('kbd', {}, stroke)));
}

const field = (label, input) => node('label', { className: 'field' }, node('span', {}, label), input);
const button = (label, click, className = '') => node('button', { type: 'button', onclick: click, className }, label);

function reportError(element, error) {
  element.replaceChildren(node('p', { className: 'notice error', role: 'alert' }, error.message));
  if (Array.isArray(error.details)) {
    element.append(node('ul', { className: 'notice error' },
      error.details.map(issue => node('li', {}, issue.rows.join(' / ') + ' · ' + issue.message))));
  }
}

function localDate(timestamp) {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(timestamp));
}

function sequenceText(sequence) {
  return Array.isArray(sequence) ? sequence.join(' ') : '';
}

// 绑定来源标记：团队继承、个人覆盖、个人新增或团队已删除但个人明确保留。
function sourceTag(source) {
  if (!source || typeof source !== 'object') return null;
  const original = sequenceText(source.original);
  let text;
  let className = 'source-tag';
  if (source.kind === 'retained') {
    className += ' retained';
    text = '个人明确保留 · 团队 v' + (source.teamVersion ?? '?') + ' 已删原绑定' + (original ? '（原 ' + original + '）' : '');
  } else if (source.kind === 'personal') {
    className += ' personal';
    text = '个人覆盖 · 基于团队 v' + (source.teamVersion ?? '?') + (original ? '（原 ' + original + '）' : '');
  } else if (source.kind === 'personal-add') {
    className += ' personal-add';
    text = '个人新增';
  } else {
    className += ' team';
    text = '团队 v' + (source.teamVersion ?? '');
  }
  return node('span', { className, title: text }, text);
}

async function renderOverview(context) {
  const { profile, api, openTrial, openAdopt, labels } = context;
  const history = await api.history();
  if (!context.active()) return;
  const { version } = profile;
  const sources = version.sources ?? {};
  const provenance = version.teamAdopted
    ? node('p', { className: 'notice team-provenance' },
      '本个人正式版已实际采用团队 v' + version.teamAdopted +
      (version.teamBase ? '（三方核对基线团队 v' + version.teamBase + '）' : ''))
    : null;
  const links = node('div', { className: 'actions' },
    button('采用团队版本', () => openAdopt(), 'primary adopt-entry'),
    button('用此版本试按', () => openTrial(version.number)),
    node('a', { className: 'button-link', href: api.exportUrl(version.number), download: '' }, '导出配置'),
  );
  const profileTable = table(
    ['动作', '生效场景', '物理键序列'],
    version.snapshot.bindings.map(binding => [
      node('span', { className: 'action-cell' },
        labels.action(binding.action),
        sourceTag(sources[binding.id])),
      labels.scope(binding.scope),
      keySequence(binding.sequence),
    ]),
  );
  const historyTable = table(
    ['版本', '发布时间', '说明', '配列', '导出'],
    history.map(record => [
      'v' + record.number + (record.teamAdopted ? ' · 采团队 v' + record.teamAdopted : ''),
      localDate(record.timestamp),
      record.note,
      labels.device(record.device),
      node('a', { href: api.exportUrl(record.number), download: '' }, '导出 v' + record.number),
    ]),
  );
  context.mount.replaceChildren(...[
    heading('当前正式配置', '组合等待 ' + version.snapshot.gap + ' 毫秒'),
    provenance,
    links,
    version.snapshot.bindings.length ? profileTable : node('p', { className: 'notice' }, '此版本没有快捷绑定'),
    heading('发布记录'),
    historyTable,
  ].filter(Boolean));
}

const views = {
  overview: async () => ({ render: renderOverview }),
  editor: () => Promise.resolve().then(function () { return editor; }),
  trial: () => Promise.resolve().then(function () { return trialView; }),
  adopt: () => Promise.resolve().then(function () { return adopt; }),
  team: () => Promise.resolve().then(function () { return teamView; }),
};

const sidebar = document.querySelector('#profiles');
const teamEntry = document.querySelector('#team-entry');
const title = document.querySelector('#profile-title');
const subtitle = document.querySelector('#profile-subtitle');
const status = document.querySelector('#status');
const navigation = document.querySelector('#navigation');
const mount = document.querySelector('#view');
const drafts = new Map();
let controller;
let catalog;
let currentId;
let currentView = 'overview';
let trialVersion;
let trialDraft = false;
let adoptTarget;

function labelFor(list, id) {
  return list.find(value => value.id === id)?.label ?? id;
}

function renderSidebar(profiles) {
  sidebar.replaceChildren(...profiles.map(profile => {
    const choose = button(profile.label, () => {
      currentId = profile.id;
      trialVersion = undefined;
      trialDraft = false;
      adoptTarget = undefined;
      show('overview');
    }, 'profile-choice');
    choose.setAttribute('aria-current', String(profile.id === currentId));
    choose.append(node('span', {}, 'v' + profile.head + ' · ' + profile.count + ' 项绑定'));
    return choose;
  }));
}

function openTrial(version, draft = false) {
  trialVersion = version;
  trialDraft = draft;
  return show('trial');
}

function openAdopt(teamVersion) {
  adoptTarget = teamVersion ?? undefined;
  return show('adopt');
}

function openTeam() {
  return show('team');
}

async function show(view) {
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  currentView = view;
  const active = () => !signal.aborted;
  const api = clientFor(currentId, signal);
  const id = currentId;
  status.textContent = '正在加载';
  mount.replaceChildren();
  for (const item of navigation.querySelectorAll('button')) {
    item.setAttribute('aria-pressed', String(item.dataset.view === view));
  }
  try {
    const [profiles, profile, module] = await Promise.all([
      getProfiles(signal),
      api.read(),
      views[view](),
    ]);
    if (!active()) return;
    title.textContent = profile.label;
    subtitle.textContent = 'v' + profile.version.number + ' · ' + labelFor(catalog.devices, profile.version.snapshot.device);
    renderSidebar(profiles);
    const viewContext = {
      mount,
      api,
      catalog,
      profile,
      title,
      subtitle,
      signal,
      active,
      draft: drafts.get(id),
      draftTrial: trialDraft,
      trialVersion,
      adoptTarget,
      labels: {
        action: action => labelFor(catalog.actions, action),
        scope: scope => labelFor(catalog.scopes, scope),
        device: device => labelFor(catalog.devices, device),
      },
      saveDraft: draft => drafts.set(id, draft),
      forgetDraft: () => drafts.delete(id),
      openTrial,
      openAdopt,
      openTeam,
      published: () => show('overview'),
    };
    await module.render(viewContext);
    if (!active()) return;
    status.textContent = '';
    mount.dataset.view = view;
    performance.mark('workbench:' + view + ':ready');
  } catch (error) {
    if (!active()) return;
    status.textContent = '';
    reportError(mount, error);
  }
}

navigation.addEventListener('click', event => {
  const view = event.target.closest('button')?.dataset.view;
  if (view && currentId && view !== currentView) {
    trialVersion = undefined;
    trialDraft = false;
    adoptTarget = undefined;
    show(view);
  }
});

teamEntry?.addEventListener('click', () => {
  adoptTarget = undefined;
  show('team');
});

try {
  const [masterCatalog, profiles] = await Promise.all([getCatalog(), getProfiles()]);
  catalog = masterCatalog;
  currentId = profiles[0]?.id;
  if (currentId) await show('overview');
  else status.textContent = '没有可用档案';
} catch (error) {
  reportError(mount, error);
}

function makeDraft(profile) {
  return {
    base: profile.version.number,
    snapshot: structuredClone(profile.version.snapshot),
    note: '',
  };
}

function issueList(title, issues, kind) {
  if (!issues.length) return null;
  return node('div', { className: 'notice ' + kind },
    node('h3', {}, title),
    node('ul', {}, issues.map(issue =>
      node('li', {}, (issue.rows.length ? issue.rows.join(' / ') + ' · ' : '') + issue.message))),
  );
}

function showReview(target, review) {
  const changes = review.changes;
  target.replaceChildren(...[
    review.stale ? node('p', { className: 'notice error' },
      '编辑基线 v' + review.base + '，当前正式版 v' + review.head) : null,
    issueList('阻塞问题', review.blockers, 'error'),
    issueList('需要确认的等待', review.warnings, 'warning'),
    changes ? node('p', { className: 'notice' },
      changes.added.length + ' 项新增 · ' + changes.changed.length + ' 项修改 · ' +
      changes.removed.length + ' 项删除' + (changes.device ? ' · 更换配列' : '') +
      (changes.gap ? ' · 更新等待时间' : '')) : null,
  ].filter(Boolean));
}

function rowRecord(binding, index, context, refresh, remove, device) {
  const action = select('动作 ' + binding.id, context.catalog.actions, binding.action);
  const scope = select('场景 ' + binding.id, context.catalog.scopes, binding.scope);
  const sequence = node('input', {
    'aria-label': '序列 ' + binding.id,
    size: 30,
    value: binding.sequence.join(' '),
    list: 'device-key-codes',
  });
  const keyList = index === 0 ? node('datalist', { id: 'device-key-codes' },
    device.codes.map(code => node('option', { value: code }))) : null;
  action.addEventListener('change', () => {
    binding.action = action.value;
    refresh();
  });
  scope.addEventListener('change', () => {
    binding.scope = scope.value;
    refresh();
  });
  sequence.addEventListener('input', () => {
    binding.sequence = sequence.value.trim().split(/\s+/).filter(Boolean);
    refresh();
  });
  return [binding.id, action, scope, node('div', {}, sequence, keyList), button('删除 ' + binding.id, remove)];
}

function render$3(context) {
  let draft = context.draft ?? makeDraft(context.profile);
  let epoch = 0;
  let pending = false;
  const { mount, api, catalog, profile } = context;
  const review = node('div', { id: 'review-result', role: 'status', 'aria-live': 'polite' });
  const editorTable = node('div');
  const baseStatus = node('p', { className: 'notice', id: 'draft-base' });
  const device = select('物理配列', catalog.devices, draft.snapshot.device);
  const gap = node('input', { type: 'number', min: 200, max: 2000, step: 10, value: draft.snapshot.gap });
  const note = node('input', { type: 'text', maxLength: 200, value: draft.note, placeholder: '说明本次修改的用途' });
  const release = button('发布正式版本', publish, 'primary');
  const preview = button('校验变更', validate);
  const sandbox = button('试按当前草稿', () => context.openTrial(draft.base, true));
  const add = button('添加绑定', addBinding);

  function invalidate() {
    epoch++;
    context.saveDraft(draft);
    review.replaceChildren();
    release.disabled = true;
    sandbox.disabled = true;
  }

  function updateTable() {
    const selected = catalog.devices.find(item => item.id === draft.snapshot.device);
    editorTable.replaceChildren(table(['标识', '动作', '场景', '物理键序列', '操作'],
      draft.snapshot.bindings.map((binding, index) => rowRecord(binding, index, context, invalidate, () => {
        if (pending) return;
        draft.snapshot.bindings.splice(index, 1);
        invalidate();
        updateTable();
      }, selected))));
    add.disabled = pending || draft.snapshot.bindings.length >= catalog.limits.rows;
  }

  function addBinding() {
    const known = new Set(draft.snapshot.bindings.map(binding => binding.id));
    let number = 1;
    while (known.has('custom-' + number)) number++;
    draft.snapshot.bindings.push({
      id: 'custom-' + number,
      action: catalog.actions[0].id,
      scope: 'write',
      sequence: [],
    });
    invalidate();
    updateTable();
  }

  function updateBase() {
    baseStatus.textContent = '编辑基线 v' + draft.base + (draft.base !== profile.version.number
      ? ' · 当前正式版 v' + profile.version.number : '');
  }

  function reset() {
    draft = makeDraft(profile);
    device.value = draft.snapshot.device;
    gap.value = draft.snapshot.gap;
    note.value = draft.note;
    invalidate();
    updateBase();
    updateTable();
  }

  async function validate() {
    const revision = ++epoch;
    preview.disabled = true;
    release.disabled = true;
    sandbox.disabled = true;
    try {
      const result = await api.preview({ base: draft.base, draft: draft.snapshot });
      if (!context.active() || revision !== epoch) return;
      showReview(review, result);
      release.disabled = !result.compatible || !result.changed || result.stale;
      sandbox.disabled = !result.compatible;
    } catch (error) {
      if (context.active() && revision === epoch) reportError(review, error);
    } finally {
      if (context.active()) preview.disabled = pending;
    }
  }

  async function publish() {
    pending = true;
    const group = mount.querySelector('fieldset');
    group.disabled = true;
    try {
      await api.publish({ base: draft.base, draft: draft.snapshot, note: draft.note });
      context.forgetDraft();
      if (context.active()) await context.published();
    } catch (error) {
      if (context.active()) {
        reportError(review, error);
        release.disabled = error.code !== 'note';
      }
    } finally {
      pending = false;
      group.disabled = false;
    }
  }

  device.addEventListener('change', () => {
    draft.snapshot.device = device.value;
    invalidate();
    updateTable();
  });
  gap.addEventListener('input', () => {
    draft.snapshot.gap = gap.value === '' ? null : Number(gap.value);
    invalidate();
  });
  note.addEventListener('input', () => {
    draft.note = note.value;
    context.saveDraft(draft);
  });

  updateBase();
  updateTable();
  invalidate();
  mount.replaceChildren(
    heading('编辑物理键绑定', '组合以空格隔开，修饰键和物理键以 + 相连'),
    baseStatus,
    node('fieldset', {},
      node('div', { className: 'fields' },
        field('物理配列', device), field('组合等待毫秒数', gap),
        button('从当前正式版重开', reset)),
      editorTable,
      node('div', { className: 'actions' }, add, preview, sandbox),
      field('发布说明', note),
      review,
      node('div', { className: 'actions' }, release),
    ),
  );
}

var editor = /*#__PURE__*/Object.freeze({
  __proto__: null,
  render: render$3
});

const reasons = {
  complete: '序列完成',
  timeout: '等待结束',
  'different-key': '输入了其他键',
  scope: '切换场景',
  cancel: '取消试按',
};

function parseLine$1(line, index) {
  const match = line.trim().match(/^(\d+)\s+(\S+)$/);
  if (!match) throw new Error('第 ' + (index + 1) + ' 行需要毫秒数和一个事件');
  const time = Number(match[1]);
  const token = match[2];
  if (token === 'wait' || token === 'cancel') return { time, type: token };
  if (token.startsWith('@')) return { time, type: 'scope', scope: token.slice(1) };
  if (token.startsWith('~')) return { time, type: 'key', stroke: token.slice(1), repeat: true };
  return { time, type: 'key', stroke: token };
}

function parseEvents$1(value) {
  const events = [];
  for (const [index, line] of value.split('\n').entries()) {
    if (line.trim()) events.push(parseLine$1(line, index));
  }
  return events;
}

function outcomeCells(entry, labels) {
  const strokes = entry.sequence ?? [entry.stroke];
  return [
    entry.time + ' ms',
    labels.scope(entry.scope),
    keySequence(strokes),
    entry.type === 'action' ? labels.action(entry.action) : entry.type === 'discard' ? '取消待定序列' : '无匹配',
    reasons[entry.reason] ?? '',
  ];
}

function showReport(report, labels) {
  const source = report.source === 'draft' ? '基于 v' + report.version + ' 的草稿' : '正式版 v' + report.version;
  const pending = report.pending;
  return node('section', { 'aria-label': '试按结果' },
    heading(source, '结束场景 ' + labels.scope(report.finalScope) + ' · 时钟 ' + report.clock + ' ms'),
    report.outcomes.length
      ? table(['时间', '场景', '组合', '动作', '原因'], report.outcomes.map(entry => outcomeCells(entry, labels)))
      : node('p', { className: 'notice' }, '尚未产生动作'),
    pending ? node('p', { className: 'notice warning' },
      '待定 ', keySequence(pending.sequence), ' · 等待至 ' + pending.expires + ' ms',
      pending.action ? ' · 超时触发 ' + labels.action(pending.action) : null) : null,
  );
}

async function render$2(context) {
  const profiles = await context.api.history();
  if (!context.active()) return;
  const choices = profiles.map(profile => ({ id: profile.number, label: '正式版 v' + profile.number }));
  if (context.draft) choices.unshift({ id: 'draft', label: '编辑草稿 · v' + context.draft.base });
  const chosen = context.draftTrial ? 'draft' : context.trialVersion ?? context.profile.version.number;
  const source = select('试按来源', choices, chosen);
  const scope = select('起始场景', context.catalog.scopes.filter(item => item.id !== 'all'), 'write');
  const sample = select('试按样例', context.catalog.trials, context.catalog.trials[0].id);
  const input = node('textarea', { 'aria-label': '试按序列', rows: 7, maxLength: 16000 });
  const result = node('div', { id: 'trial-result', role: 'status' });
  const launch = button('回放试按', play, 'primary');
  let revision = 0;

  function invalidate() {
    revision++;
    result.replaceChildren();
  }

  function useSample() {
    const fixture = context.catalog.trials.find(candidate => candidate.id === sample.value);
    scope.value = fixture.scope;
    input.value = fixture.text;
    invalidate();
  }

  async function play() {
    const requestRevision = ++revision;
    launch.disabled = true;
    try {
      const body = { scope: scope.value, events: parseEvents$1(input.value) };
      if (source.value === 'draft') {
        body.version = context.draft.base;
        body.draft = context.draft.snapshot;
      } else {
        body.version = Number(source.value);
      }
      const report = await context.api.trial(body);
      if (context.active() && revision === requestRevision) result.replaceChildren(showReport(report, context.labels));
    } catch (error) {
      if (context.active() && revision === requestRevision) reportError(result, error);
    } finally {
      launch.disabled = false;
    }
  }

  useSample();
  for (const control of [source, scope, input]) control.addEventListener('input', invalidate);
  sample.addEventListener('change', useSample);
  context.mount.replaceChildren(
    heading('试按回放', '以相对时间录入测试事件。试按使用这里的序列，不读取实际键盘记录。'),
    node('div', { className: 'fields' }, field('来源', source), field('起始场景', scope), field('样例', sample)),
    field('试按事件', input),
    node('p', { className: 'muted' }, '每行输入相对毫秒数和事件。用 @layout 切换场景，wait 等待，cancel 取消，~ 标记长按产生的重复事件。'),
    node('div', { className: 'actions' }, launch),
    result,
  );
}

var trialView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  render: render$2
});

// 团队与采纳接口只被按需加载的团队阅读页和采用界面使用，
// 因此不进入首屏 entry 包，控制首页到个人正式配置的脚本传输量。
async function request(path, body, signal) {
  const response = await fetch(path, {
    signal,
    ...(body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload?.message ?? '团队请求失败');
    error.status = response.status;
    error.code = payload?.code;
    error.details = payload?.details;
    throw error;
  }
  return payload;
}

const getTeam = (version, signal) =>
  request('/api/team' + (version === undefined ? '' : '?version=' + encodeURIComponent(version)), undefined, signal);

const getTeamHistory = signal => request('/api/team/history', undefined, signal);

const teamExportUrl = version => '/api/team/export?version=' + encodeURIComponent(version);

const adoptBase = id => '/api/profiles/' + encodeURIComponent(id) + '/adopt';

const adoptPlan = (id, body, signal) => request(adoptBase(id) + '/plan', body, signal);
const adoptTrial = (id, body, signal) => request(adoptBase(id) + '/trial', body, signal);
const adoptCommit = (id, body, signal) => request(adoptBase(id), body, signal);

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

function render$1(context) {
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

var adopt = /*#__PURE__*/Object.freeze({
  __proto__: null,
  render: render$1
});

async function render(context) {
  const { labels, active, mount, openAdopt, signal } = context;
  const [record, history] = await Promise.all([getTeam(undefined, signal), getTeamHistory(signal)]);
  if (!active()) return;
  const { version } = record;
  context.title.textContent = record.label;
  context.subtitle.textContent = '团队正式 v' + version.number + ' · ' +
    labels.device(version.snapshot.device) + ' · 团队历史独立于个人档案';

  const links = node('div', { className: 'actions' },
    button('采用团队 v' + version.number + ' 到我的档案', () => openAdopt(version.number), 'primary'),
    node('a', { className: 'button-link', href: teamExportUrl(version.number), download: '' },
      '导出团队 v' + version.number + ' JSON'),
  );
  const profileTable = table(
    ['动作', '生效场景', '物理键序列'],
    version.snapshot.bindings.map(binding => [
      labels.action(binding.action),
      labels.scope(binding.scope),
      keySequence(binding.sequence),
    ]),
  );
  const historyTable = table(
    ['团队版本', '发布时间', '说明', '配列', '导出'],
    history.map(item => [
      'v' + item.number,
      localDate(item.timestamp),
      item.note,
      labels.device(item.device),
      node('a', { href: teamExportUrl(item.number), download: '' }, '导出 v' + item.number),
    ]),
  );
  mount.replaceChildren(
    heading('团队共用配置 · 正式版本', '团队发布的共用键位；个人档案从某个团队版本开始管理自己的绑定'),
    node('p', { className: 'notice' }, '这里只阅读团队正式配置。查看团队版本不会改变任何个人正式配置；采纳请使用上方操作。'),
    links,
    version.snapshot.bindings.length ? profileTable : node('p', { className: 'notice' }, '此团队版本没有快捷绑定'),
    heading('团队发布记录'),
    historyTable,
  );
}

var teamView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  render: render
});
