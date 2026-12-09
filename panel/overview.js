import { button, heading, keySequence, localDate, node, sourceTag, table } from './dom.js';

export async function renderOverview(context) {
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
