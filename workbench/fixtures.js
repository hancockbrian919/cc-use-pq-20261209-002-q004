const binding = (id, action, scope, ...sequence) => ({ id, action, scope, sequence });

export const initialProfiles = [
  {
    id: 'studio',
    label: '文稿工作室',
    profile: {
      device: 'desk',
      gap: 550,
      bindings: [
        binding('open', 'open-draft', 'all', 'Control+KeyO'),
        binding('save', 'save-draft', 'all', 'Control+KeyS'),
        binding('notes', 'find-note', 'write', 'Control+KeyK'),
        binding('heading', 'insert-title', 'write', 'Control+KeyK', 'KeyT'),
        binding('layout', 'page-preview', 'layout', 'Control+KeyK'),
        binding('grid', 'toggle-grid', 'layout', 'Control+KeyK', 'KeyG'),
        binding('alignment', 'align-items', 'layout', 'NumpadAdd'),
        binding('next', 'next-slide', 'present', 'ArrowRight'),
        binding('previous', 'previous-slide', 'present', 'ArrowLeft'),
        binding('speaker', 'toggle-notes', 'present', 'F8'),
        binding('stop', 'end-preview', 'present', 'Escape'),
      ],
    },
  },
  {
    id: 'portable',
    label: '便携演示',
    profile: {
      device: 'travel',
      gap: 450,
      bindings: [
        binding('save', 'save-draft', 'all', 'Control+KeyS'),
        binding('open', 'open-draft', 'write', 'Control+KeyO'),
        binding('preview', 'page-preview', 'layout', 'F5'),
        binding('next', 'next-slide', 'present', 'ArrowRight'),
        binding('previous', 'previous-slide', 'present', 'ArrowLeft'),
        binding('stop', 'end-preview', 'present', 'Escape'),
      ],
    },
  },
];

export const sampleTrials = [
  {
    id: 'studio-write',
    label: '撰写时选标题',
    scope: 'write',
    text: '0 Control+KeyK\n170 KeyT\n280 Control+KeyS',
  },
  {
    id: 'studio-switch',
    label: '等待期间切到排版',
    scope: 'write',
    text: '0 Control+KeyK\n100 @layout\n230 Control+KeyK\n900 wait',
  },
  {
    id: 'studio-timeout',
    label: '等待短序列触发',
    scope: 'write',
    text: '0 Control+KeyK\n1000 wait',
  },
];

const cloneProfile = profile => structuredClone(profile);

// 团队共用配置的第一版就是原有基础键位。
const teamV1Profile = cloneProfile(initialProfiles[0].profile);

// 团队第二版：保留 Control+KeyS 原保存动作，同时把成员习惯键 Control+KeyJ
// 在撰写场景赋予另一种用途（查询笔记）。
const teamV2Profile = cloneProfile(teamV1Profile);
teamV2Profile.bindings.push(binding('quick-write', 'find-note', 'write', 'Control+KeyJ'));

// 团队第三版：删除对齐动作的原绑定 NumpadAdd，并新增缩放选区。
const teamV3Profile = cloneProfile(teamV2Profile);
teamV3Profile.bindings = teamV3Profile.bindings.filter(item => item.id !== 'alignment');
teamV3Profile.bindings.push(binding('zoom', 'zoom-selection', 'layout', 'Control+Equal'));

export const teamSeed = {
  id: 'team',
  label: '团队共用配置',
  versions: [
    {
      number: 1,
      parent: null,
      timestamp: '2026-12-01T08:00:00.000Z',
      note: '团队 v1：统一基础键位',
      snapshot: teamV1Profile,
    },
    {
      number: 2,
      parent: 1,
      timestamp: '2026-12-04T10:00:00.000Z',
      note: '保留 Ctrl+S 保存；撰写场景新增 Ctrl+J 查询笔记',
      snapshot: teamV2Profile,
    },
    {
      number: 3,
      parent: 2,
      timestamp: '2026-12-08T15:00:00.000Z',
      note: '移除对齐元素原绑定，新增缩放选区',
      snapshot: teamV3Profile,
    },
  ],
};

// 成员小林从团队 v1 起步：把保存动作换到自己的习惯键 Control+KeyJ，
// 并把即将被团队删除的对齐绑定改成个人组合，作为明确保留的动作。
const linProfile = cloneProfile(teamV1Profile);
linProfile.bindings.find(item => item.id === 'save').sequence = ['Control+KeyJ'];
linProfile.bindings.find(item => item.id === 'alignment').sequence = ['Control+KeyA'];

export const memberSeedProfiles = [
  {
    id: 'member-lin',
    label: '林的个人配置',
    team: { id: 'team', baseVersion: 1 },
    versions: [
      {
        number: 1,
        parent: null,
        timestamp: '2026-12-02T09:30:00.000Z',
        note: '从团队 v1 开始：保存改用习惯键 Ctrl+J，对齐改用 Ctrl+A 个人保留',
        snapshot: linProfile,
        sources: {
          save: { kind: 'personal', teamVersion: 1, original: ['Control+KeyS'] },
          alignment: { kind: 'personal', teamVersion: 1, original: ['NumpadAdd'] },
        },
      },
    ],
  },
  {
    id: 'member-an',
    label: '安的个人配置',
    team: { id: 'team', baseVersion: 3 },
    versions: [
      {
        number: 1,
        parent: null,
        timestamp: '2026-12-08T16:20:00.000Z',
        note: '已采纳团队 v3',
        snapshot: cloneProfile(teamV3Profile),
        teamAdopted: 3,
        teamBase: 1,
        sources: {},
      },
    ],
  },
];
