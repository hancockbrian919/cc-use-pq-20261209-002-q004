import { n as node, b as button, t as table, k as keySequence, l as localDate, h as heading } from './entry.js';
import { g as getTeam, d as getTeamHistory, t as teamExportUrl } from './team-client-11008012.js';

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

export { render };
