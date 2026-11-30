import { StudentEnrolment, Student, Section, ClassModel, PlacementDraft, ReportCard } from '../../models/index.js';
import { bad, conflict } from '../../core/utils.js';
import { years, nextClassFor } from '../admin-tools/promotion.service.js';

/**
 * The placement board: where a class has to choose between several classes next year (Class 10 into Medical, Non-Medical, Commerce or Arts),
 * the office records each student's choice here, ahead of the promotion, as a draft that is saved and can be changed for weeks (board results
 * come late). Nothing moves until the promotion is committed; a student with no choice recorded is never put anywhere on a guess.
 *
 * `decision` of a student: undecided (nothing recorded), stream (stream chosen, section not yet), placed (stream and section), repeat (stays in the same class),
 * leaving (transfer out or withdrawn).
 */
const DECISION = (d) => (!d ? 'undecided' : d.action === 'retain' ? 'repeat' : d.action !== 'promote' ? 'leaving' : d.toSectionId ? 'placed' : d.stream ? 'stream' : 'undecided');

export async function board(ctx, { fromYearId, toYearId }) {
  const { tenantId } = ctx;
  const { from, to } = await years(tenantId, fromYearId, toYearId);
  const [classes, enrols, toSecs] = await Promise.all([
    ClassModel.find({ tenantId, status: 'active' }).sort({ level: 1 }).lean(), StudentEnrolment.find({ tenantId, yearId: from._id, status: 'active' }).lean(),
    Section.find({ tenantId, yearId: to._id, status: 'active' }).lean(),
  ]);
  const CL = new Map(classes.map((c) => [String(c._id), c]));
  const choosing = new Map(); // source class id -> the classes it can go to
  for (const e of enrols) {
    const k = String(e.classId);
    if (choosing.has(k)) continue;
    const { atNext, needsStream } = nextClassFor(classes, CL.get(k));
    choosing.set(k, needsStream ? atNext : null);
  }
  const mine = enrols.filter((e) => choosing.get(String(e.classId)));
  const [students, drafts, fromSecs, cards, seated] = await Promise.all([
    Student.find({ tenantId, _id: { $in: mine.map((e) => e.studentId) }, status: 'active' }).select('name admissionNo').lean(),
    PlacementDraft.find({ tenantId, toYearId: to._id, enrolmentId: { $in: mine.map((e) => e._id) } }).lean(),
    Section.find({ tenantId, yearId: from._id }).select('name').lean(),
    ReportCard.find({ tenantId, yearId: from._id, isCurrent: true, studentId: { $in: mine.map((e) => e.studentId) } }).select('studentId snapshot.percentage snapshot.exam publishedAt').sort({ publishedAt: 1 }).lean(),
    StudentEnrolment.aggregate([{ $match: { tenantId, yearId: to._id, status: 'active' } }, { $group: { _id: '$sectionId', n: { $sum: 1 } } }]),
  ]);
  const S = new Map(students.map((s) => [String(s._id), s])); const D = new Map(drafts.map((d) => [String(d.enrolmentId), d]));
  const FS = new Map(fromSecs.map((s) => [String(s._id), s.name]));
  const latest = new Map(); // the most recent published result of each student: only a hint beside the name
  for (const c of cards) if (c.snapshot?.percentage != null) latest.set(String(c.studentId), { percentage: c.snapshot.percentage, exam: c.snapshot.exam?.name });
  const taken = new Map(seated.map((x) => [String(x._id), x.n]));
  const boards = [];
  for (const [classId, atNext] of choosing) {
    if (!atNext) continue;
    const list = mine.filter((e) => String(e.classId) === classId && S.has(String(e.studentId)));
    if (!list.length) continue;
    const rows = list.map((e) => {
      const d = D.get(String(e._id));
      return { enrolmentId: e._id, studentId: e.studentId, name: S.get(String(e.studentId)).name, admissionNo: S.get(String(e.studentId)).admissionNo, fromSection: FS.get(String(e.sectionId)) || '', decision: DECISION(d), action: d?.action || null, stream: d?.stream || null, toSectionId: d?.toSectionId || null, lastResult: latest.get(String(e.studentId)) || null };
    }).sort((a, b) => a.name.localeCompare(b.name));
    const planned = new Map();
    for (const r of rows) if (r.decision === 'placed') planned.set(String(r.toSectionId), (planned.get(String(r.toSectionId)) || 0) + 1);
    boards.push({
      classId, className: CL.get(classId).name, students: rows,
      counts: { total: rows.length, undecided: rows.filter((r) => r.decision === 'undecided').length, stream: rows.filter((r) => r.decision === 'stream').length, placed: rows.filter((r) => r.decision === 'placed').length, repeat: rows.filter((r) => r.decision === 'repeat').length, leaving: rows.filter((r) => r.decision === 'leaving').length },
      streams: atNext.map((c) => ({
        key: c.stream, classId: c._id, className: c.name,
        sections: toSecs.filter((s) => String(s.classId) === String(c._id)).sort((a, b) => a.name.localeCompare(b.name)).map((s) => ({ id: s._id, name: s.name, capacity: s.capacity, taken: taken.get(String(s._id)) || 0, planned: planned.get(String(s._id)) || 0 })),
      })),
    });
  }
  return { fromYear: { id: from._id, name: from.name }, toYear: { id: to._id, name: to.name }, boards };
}

/**
 * Record or change choices. Each entry is one student: a stream (and section), repeat, leaving, or `clear` to take the choice back.
 * A section fixes the stream. Seats are counted against the section's capacity, together with students already placed there (new admissions too).
 */
export async function save(ctx, { fromYearId, toYearId, entries }) {
  const { tenantId } = ctx;
  const { from, to } = await years(tenantId, fromYearId, toYearId);
  const [classes, toSecs] = await Promise.all([ClassModel.find({ tenantId, status: 'active' }).lean(), Section.find({ tenantId, yearId: to._id, status: 'active' }).lean()]);
  const CL = new Map(classes.map((c) => [String(c._id), c])); const SEC = new Map(toSecs.map((s) => [String(s._id), s]));
  const enrols = new Map((await StudentEnrolment.find({ tenantId, _id: { $in: entries.map((e) => e.enrolmentId) } }).lean()).map((e) => [String(e._id), e]));
  const ops = []; const wanted = new Map();
  for (const en of entries) {
    const e = enrols.get(String(en.enrolmentId));
    if (!e || String(e.yearId) !== String(from._id)) throw bad('A student in the list is not in the year being promoted');
    if (e.status !== 'active') throw conflict('A student in the list has already been moved');
    if (en.clear) { ops.push({ deleteOne: { filter: { tenantId, enrolmentId: e._id, toYearId: to._id } } }); continue; }
    const cur = CL.get(String(e.classId));
    const { atNext, needsStream } = nextClassFor(classes, cur);
    const action = en.action || 'promote';
    const set = { tenantId, fromYearId: from._id, toYearId: to._id, enrolmentId: e._id, studentId: e.studentId, classId: e.classId, action, by: ctx.actorId };
    const unset = {};
    if (action === 'promote') {
      if (!needsStream) throw bad(`${cur?.name || 'This class'} does not choose a stream: it moves up on the promotion page`);
      let stream = en.stream;
      if (en.toSectionId) {
        const sec = SEC.get(String(en.toSectionId));
        const dest = sec && atNext.find((c) => String(c._id) === String(sec.classId));
        if (!dest) throw bad(`That section is not one of ${cur?.name}'s next classes in ${to.name}`);
        stream = dest.stream; set.toSectionId = sec._id;
        wanted.set(String(sec._id), (wanted.get(String(sec._id)) || 0) + 1);
      } else { unset.toSectionId = 1; }
      if (!stream || !atNext.some((c) => c.stream === stream)) throw bad(`Choose one of: ${atNext.map((c) => c.name).join(', ')}`);
      set.stream = stream;
    } else { unset.stream = 1; unset.toSectionId = 1; }
    ops.push({ updateOne: { filter: { tenantId, enrolmentId: e._id, toYearId: to._id }, update: { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, upsert: true } });
  }
  // seats: what is already in the section (admitted there, or placed by an earlier save) plus what this save adds
  const ids = [...wanted.keys()];
  if (ids.length) {
    const [already, drafted] = await Promise.all([
      StudentEnrolment.aggregate([{ $match: { tenantId, sectionId: { $in: toSecs.filter((s) => ids.includes(String(s._id))).map((s) => s._id) }, status: 'active', yearId: to._id } }, { $group: { _id: '$sectionId', n: { $sum: 1 } } }]),
      PlacementDraft.find({ tenantId, toYearId: to._id, toSectionId: { $in: ids }, action: 'promote', enrolmentId: { $nin: entries.map((e) => e.enrolmentId) } }).select('toSectionId').lean(),
    ]);
    const have = new Map(already.map((x) => [String(x._id), x.n]));
    for (const d of drafted) have.set(String(d.toSectionId), (have.get(String(d.toSectionId)) || 0) + 1);
    for (const [sid, n] of wanted) { const sec = SEC.get(sid); if ((have.get(sid) || 0) + n > sec.capacity) throw conflict(`${CL.get(String(sec.classId))?.name} ${sec.name} has ${sec.capacity} seats and would have ${(have.get(sid) || 0) + n}`); }
  }
  if (ops.length) await PlacementDraft.bulkWrite(ops);
  return { saved: entries.length };
}
