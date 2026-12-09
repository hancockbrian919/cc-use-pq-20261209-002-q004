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

export const getTeam = (version, signal) =>
  request('/api/team' + (version === undefined ? '' : '?version=' + encodeURIComponent(version)), undefined, signal);

export const getTeamHistory = signal => request('/api/team/history', undefined, signal);

export const teamExportUrl = version => '/api/team/export?version=' + encodeURIComponent(version);

const adoptBase = id => '/api/profiles/' + encodeURIComponent(id) + '/adopt';

export const adoptPlan = (id, body, signal) => request(adoptBase(id) + '/plan', body, signal);
export const adoptTrial = (id, body, signal) => request(adoptBase(id) + '/trial', body, signal);
export const adoptCommit = (id, body, signal) => request(adoptBase(id), body, signal);
