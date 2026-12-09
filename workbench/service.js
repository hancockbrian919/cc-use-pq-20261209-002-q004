import { changesMatter, describeChanges, inspectDraft, MappingError } from '../mapping/bindings.js';
import { planAdoption } from '../mapping/adopt.js';
import { runTrial } from '../mapping/trial.js';
import { getCatalog } from '../mapping/devices.js';
import { sampleTrials } from './fixtures.js';
import { WorkbenchError } from './ledger.js';

function readBase(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new WorkbenchError(400, 'base', '请选择正整数版本作为编辑基线');
  }
  return value;
}

function readPositive(value, code, message) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new WorkbenchError(400, code, message);
  }
  return value;
}

function readNote(value) {
  const note = typeof value === 'string' ? value.trim() : '';
  if (!note || note.length > 200) {
    throw new WorkbenchError(400, 'note', '发布说明需包含 1 到 200 个字符');
  }
  return note;
}

function readDecisions(value) {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WorkbenchError(400, 'decisions', '选择结果须为对象');
  }
  const entries = Object.entries(value);
  if (entries.length > 200) throw new WorkbenchError(400, 'decisions', '选择项过多');
  const decisions = {};
  for (const [key, choice] of entries) {
    if (!/^[a-z]+(?::[a-z0-9-]+(?:~[a-z0-9-]+)?)?$/.test(key) || typeof choice !== 'string' || choice.length > 48) {
      throw new WorkbenchError(400, 'decisions', '选择结果包含无效项');
    }
    decisions[key] = choice;
  }
  return decisions;
}

export class Studio {
  constructor(ledger, clock = () => new Date()) {
    this.ledger = ledger;
    this.clock = clock;
  }

  home() {
    return this.ledger.list();
  }

  catalog() {
    return { ...getCatalog(), trials: structuredClone(sampleTrials) };
  }

  read(id, version) {
    return this.ledger.get(id, version);
  }

  history(id) {
    return this.ledger.history(id);
  }

  preview(id, request) {
    const base = readBase(request?.base);
    const original = this.ledger.get(id, base);
    const head = this.ledger.get(id).version.number;
    const audit = inspectDraft(request.draft);
    const changes = audit.blockers.length ? null : describeChanges(original.version.snapshot, audit.profile);
    return {
      base,
      head,
      stale: head !== base,
      changed: changes === null ? false : changesMatter(changes),
      compatible: audit.blockers.length === 0,
      changes,
      blockers: audit.blockers,
      warnings: audit.warnings,
    };
  }

  async publish(id, request) {
    const note = readNote(request?.note);
    const result = this.preview(id, request);
    if (result.stale) {
      throw new WorkbenchError(409, 'head-moved', '正式版本已移动，请核对编辑基线', {
        head: result.head,
        expected: result.base,
      });
    }
    if (!result.compatible) {
      throw new WorkbenchError(422, 'blocking', '请先处理阻塞问题', result.blockers);
    }
    if (!result.changed) throw new WorkbenchError(409, 'no-change', '正式配置没有变化');
    const { profile } = inspectDraft(request.draft);
    return this.ledger.publish(id, result.base, profile, note, this.clock);
  }

  trial(id, request) {
    const selected = this.ledger.get(id, request?.version === undefined ? undefined : readBase(request.version));
    let profile = selected.version.snapshot;
    if (request?.draft !== undefined) {
      if (request.version === undefined) {
        throw new WorkbenchError(400, 'trial-base', '试按编辑稿时请选择基线版本');
      }
      const audit = inspectDraft(request.draft);
      if (audit.blockers.length) {
        throw new WorkbenchError(422, 'blocking', '档案有阻塞问题，无法试按', audit.blockers);
      }
      profile = audit.profile;
    }
    try {
      return {
        id,
        version: selected.version.number,
        source: request?.draft === undefined ? 'published' : 'draft',
        ...runTrial(profile, request),
      };
    } catch (error) {
      if (error instanceof MappingError) throw new WorkbenchError(422, error.code, error.message);
      throw error;
    }
  }

  export(id, number) {
    const record = this.ledger.get(id, number);
    const { version } = record;
    return {
      schema: 1,
      id,
      version: version.number,
      parent: version.parent,
      label: record.label,
      published: version.timestamp,
      ...version.snapshot,
    };
  }

  teamRead(number) {
    return this.ledger.teamGet(number);
  }

  teamHeadNumber() {
    return this.ledger.teamHeadNumber();
  }

  teamHistory() {
    return this.ledger.teamHistory();
  }

  teamRecent(limit) {
    return this.ledger.teamRecent(limit);
  }

  teamExport(number) {
    const record = this.ledger.teamGet(number);
    const { version } = record;
    return {
      schema: 1,
      id: record.id,
      team: true,
      version: version.number,
      parent: version.parent,
      label: record.label,
      published: version.timestamp,
      ...version.snapshot,
    };
  }

  async publishTeam(request) {
    const note = readNote(request?.note);
    const base = readBase(request?.base);
    const original = this.ledger.teamGet(base).version.snapshot;
    const head = this.ledger.teamHeadNumber();
    const audit = inspectDraft(request.draft);
    if (head !== base) {
      throw new WorkbenchError(409, 'head-moved', '团队正式版本已移动，请核对基线', { head, expected: base });
    }
    if (audit.blockers.length) {
      throw new WorkbenchError(422, 'blocking', '请先处理阻塞问题', audit.blockers);
    }
    const changes = describeChanges(original, audit.profile);
    if (!changesMatter(changes)) throw new WorkbenchError(409, 'no-change', '团队配置没有变化');
    return this.ledger.publishTeam(base, audit.profile, note, this.clock);
  }

  #adoptionInputs(id, request) {
    const personal = this.ledger.get(id);
    const linkage = personal.team ?? { id: 'team', baseVersion: 1 };
    const basedOn = request?.baseTeamVersion === undefined
      ? readPositive(linkage.baseVersion, 'base-team-version', '个人档案的团队基线版本无效')
      : readPositive(request.baseTeamVersion, 'base-team-version', '团队基线版本须为正整数');
    const teamHead = this.ledger.teamHeadNumber();
    const target = request?.teamVersion === undefined
      ? teamHead
      : readPositive(request.teamVersion, 'team-version', '团队目标版本须为正整数');
    const baseTeam = this.ledger.teamGet(basedOn).version.snapshot;
    const targetTeam = this.ledger.teamGet(target).version.snapshot;

    let personalSnapshot = personal.version.snapshot;
    let personalSource = 'published';
    let draftAudit = null;
    if (request?.draft !== undefined) {
      draftAudit = inspectDraft(request.draft);
      if (draftAudit.profile) personalSnapshot = draftAudit.profile;
      personalSource = 'draft';
    }
    const decisions = readDecisions(request?.decisions);
    const plan = planAdoption({
      base: baseTeam,
      target: targetTeam,
      personal: personalSnapshot,
      decisions,
      baseVersion: basedOn,
      targetVersion: target,
    });
    return { personal, linkage, basedOn, target, teamHead, personalSource, draftAudit, decisions, plan };
  }

  adoptionPlan(id, request) {
    const { personal, linkage, basedOn, target, teamHead, personalSource, draftAudit, decisions, plan } =
      this.#adoptionInputs(id, request);
    const current = describeChanges(personal.version.snapshot, plan.merged);
    return {
      profileId: id,
      profileLabel: personal.label,
      personalHead: personal.version.number,
      teamId: 'team',
      teamLabel: this.ledger.teamMeta().label,
      basedOn,
      target,
      teamHead,
      updateAvailable: teamHead > linkage.baseVersion,
      linkedBase: linkage.baseVersion,
      personalSource,
      recent: this.ledger.teamRecent(8),
      decisions,
      hasChanges: changesMatter(current),
      draftBlockers: draftAudit?.blockers ?? [],
      draftWarnings: draftAudit?.warnings ?? [],
      ...plan,
    };
  }

  adoptionTrial(id, request) {
    const { basedOn, target, personalSource, draftAudit, plan } = this.#adoptionInputs(id, request);
    if (draftAudit?.blockers.length) {
      throw new WorkbenchError(422, 'blocking', '个人草稿有阻塞问题，无法试按', draftAudit.blockers);
    }
    try {
      return {
        id,
        teamVersion: target,
        baseTeamVersion: basedOn,
        source: personalSource === 'draft' ? 'adoption-draft' : 'adoption-published',
        ...runTrial(plan.merged, request),
      };
    } catch (error) {
      if (error instanceof MappingError) throw new WorkbenchError(422, error.code, error.message);
      throw error;
    }
  }

  async adopt(id, request) {
    const note = readNote(request?.note);
    const review = this.adoptionPlan(id, request);
    if (review.draftBlockers.length) {
      throw new WorkbenchError(422, 'blocking', '个人草稿有阻塞问题，请先处理', review.draftBlockers);
    }
    if (review.unresolved.length) {
      throw new WorkbenchError(409, 'decision-required', '还有需要成员选择的冲突，请逐项选择后再采纳', {
        unresolved: review.unresolved,
        choices: review.choices,
      });
    }
    if (review.audit.blockers.length) {
      throw new WorkbenchError(422, 'blocking', '合并结果仍有阻塞问题', review.audit.blockers);
    }
    if (!review.hasChanges) {
      throw new WorkbenchError(409, 'no-change', '采纳所选团队版本后个人配置没有变化');
    }
    const personalHead = this.ledger.get(id).version.number;
    const expected = request?.personalBase === undefined
      ? personalHead
      : readPositive(request.personalBase, 'personal-base', '个人基线版本须为正整数');
    const result = await this.ledger.adopt(id, expected, review.merged, note, this.clock, {
      teamLink: { id: 'team', baseVersion: review.target },
      versionFields: {
        teamAdopted: review.target,
        teamBase: review.basedOn,
        adoptionDecisions: review.decisions,
        sources: review.sources,
      },
    });
    return {
      ...result,
      adoption: {
        teamId: 'team',
        teamVersion: review.target,
        baseTeamVersion: review.basedOn,
        decisions: review.decisions,
      },
    };
  }
}
