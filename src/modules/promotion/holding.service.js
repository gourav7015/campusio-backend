import { StudentEnrolment, Student, Section, ClassModel, PlacementDraft, ReportCard, AcademicYear, User, Session } from '../../models/index.js';
import { bad, conflict } from '../../core/utils.js';
import { nextClassFor } from '../admin-tools/promotion.service.js';
import { autoAssignForEnrolment } from '../finance/finance.service.js';
import { nextRollNo, assertSectionHasRoom, renumberSection } from '../../services/enrolment.js';

/**
 * The waiting list. When the whole school moves to the next session, a Class 10 student whose stream was not decided yet has no class in the new session:
 * their Class 10 record has ended and a held PlacementDraft keeps their place here. The office places each of them (a stream and a section) whenever the
 * choice is made, or records that they repeat Class 10 or are leaving. Placing creates their record in the new session, with nothing lost from the old one.
 */
export async function list(ctx) {
  const { tenantId } = ctx;
  const drafts = await PlacementDraft.find({ tenantId, held: true }).lean();
  if (!drafts.length) return { year: null, boards: [] };
  const year = await AcademicYear.findOne({ _id: drafts[0].toYearId, tenantId }).lean();
  const [classes, toSecs, enrols, students, seated] = await Promise.all([
    ClassModel.find({ tenantId, status: 'active' }).sort({ level: 1 }).lean(), Section.find({ tenantId, yearId: year._id, status: 'active' }).lean(),
    StudentEnrolment.find({ tenantId, _id: { $in: drafts.map((d) => d.enrolmentId) } }).lean(),
    Student.find({ tenantId, _id: { $in: drafts.map((d) => d.studentId) }, status: 'active' }).select('name admissionNo').lean(),
    StudentEnrolment.aggregate([{ $match: { tenantId, yearId: year._id, status: 'active' } }, { $group: { _id: '$sectionId', n: { $sum: 1 } } }]),
  ]);
  const fromSecs = await Section.find({ tenantId, _id: { $in: enrols.map((e) => e.sectionId) } }).select('name').lean();
  const cards = await ReportCard.find({ tenantId, isCurrent: true, studentId: { $in: students.map((s) => s._id) } }).select('studentId snapshot.percentage snapshot.exam publishedAt').sort({ publishedAt: 1 }).lean();
  const CL = new Map(classes.map((c) => [String(c._id), c])); const S = new Map(students.map((s) => [String(s._id), s])); const E = new Map(enrols.map((e) => [String(e._id), e]));
  const FS = new Map(fromSecs.map((s) => [String(s._id), s.name])); const taken = new Map(seated.map((x) => [String(x._id), x.n]));
  const latest = new Map();
  for (const c of cards) if (c.snapshot?.percentage != null) latest.set(String(c.studentId), { percentage: c.snapshot.percentage, exam: c.snapshot.exam?.name });
  const boards = [];
  for (const classId of [...new Set(drafts.map((d) => String(d.classId)))]) {
    const cls = CL.get(classId); if (!cls) continue;
    const { atNext } = nextClassFor(classes, cls);
    const rows = drafts.filter((d) => String(d.classId) === classId && S.has(String(d.studentId))).map((d) => ({
      enrolmentId: d.enrolmentId, studentId: d.studentId, name: S.get(String(d.studentId)).name, admissionNo: S.get(String(d.studentId)).admissionNo,
      fromSection: FS.get(String(E.get(String(d.enrolmentId))?.sectionId)) || '', decision: d.stream ? 'stream' : 'undecided', action: null, stream: d.stream || null, toSectionId: null,
      lastResult: latest.get(String(d.studentId)) || null,
    })).sort((a, b) => a.name.localeCompare(b.name));
    if (!rows.length) continue;
    boards.push({
      classId, className: cls.name, students: rows, counts: { total: rows.length, undecided: rows.filter((r) => r.decision === 'undecided').length, stream: rows.filter((r) => r.decision === 'stream').length },
      repeat: { className: cls.name, sections: toSecs.filter((s) => String(s.classId) === classId).sort((a, b) => a.name.localeCompare(b.name)).map((s) => ({ id: s._id, name: s.name, capacity: s.capacity, taken: taken.get(String(s._id)) || 0 })) },
      streams: atNext.map((c) => ({ key: c.stream, classId: c._id, className: c.name, sections: toSecs.filter((s) => String(s.classId) === String(c._id)).sort((a, b) => a.name.localeCompare(b.name)).map((s) => ({ id: s._id, name: s.name, capacity: s.capacity, taken: taken.get(String(s._id)) || 0, planned: 0 })) })),
    });
  }
  return { year: { id: year._id, name: year.name }, boards };
}

/**
 * Entries are one waiting student each: `stream` alone remembers the choice; `toSectionId` places the student now (the stream follows from the section);
 * `action: 'retain'` with a section of the same class puts them back in Class 10; `transfer_out` / `withdraw` records that they are leaving; `clear` forgets a remembered stream.
 */
export async function place(ctx, { entries }) {
  const { tenantId } = ctx;
  const drafts = new Map((await PlacementDraft.find({ tenantId, held: true, enrolmentId: { $in: entries.map((e) => e.enrolmentId) } })).map((d) => [String(d.enrolmentId), d]));
  const classes = await ClassModel.find({ tenantId, status: 'active' }).lean(); const CL = new Map(classes.map((c) => [String(c._id), c]));
  const year = drafts.size ? await AcademicYear.findOne({ _id: [...drafts.values()][0].toYearId, tenantId }) : null;
  if (year && year.status === 'closed') throw conflict(`${year.name} is closed`);
  const secs = year ? new Map((await Section.find({ tenantId, yearId: year._id, status: 'active' }).lean()).map((s) => [String(s._id), s])) : new Map();
  const plan = []; const wanted = new Map();
  for (const en of entries) {
    const d = drafts.get(String(en.enrolmentId));
    if (!d) throw conflict('A student in the list is not on the waiting list (already placed, or never waiting)');
    const cur = CL.get(String(d.classId)); const { atNext } = nextClassFor(classes, cur);
    const action = en.action || 'promote';
    if (en.clear) { plan.push({ d, kind: 'clear' }); continue; }
    if (action === 'transfer_out' || action === 'withdraw') { plan.push({ d, kind: 'leave', action }); continue; }
    if (action === 'retain') {
      const sec = secs.get(String(en.toSectionId));
      if (!sec || String(sec.classId) !== String(d.classId)) throw bad(`Choose a section of ${cur?.name} in ${year.name}`);
      wanted.set(String(sec._id), (wanted.get(String(sec._id)) || 0) + 1); plan.push({ d, kind: 'place', sec, status: 'retained' }); continue;
    }
    if (en.toSectionId) {
      const sec = secs.get(String(en.toSectionId));
      if (!sec || !atNext.some((c) => String(c._id) === String(sec.classId))) throw bad(`That section is not one of ${cur?.name}'s next classes in ${year.name}`);
      wanted.set(String(sec._id), (wanted.get(String(sec._id)) || 0) + 1); plan.push({ d, kind: 'place', sec, status: 'promoted' }); continue;
    }
    if (!en.stream || !atNext.some((c) => c.stream === en.stream)) throw bad(`Choose one of: ${atNext.map((c) => c.name).join(', ')}`);
    plan.push({ d, kind: 'stream', stream: en.stream });
  }
  for (const [sid, n] of wanted) await assertSectionHasRoom(tenantId, secs.get(sid), n);
  const out = { placed: 0, left: 0, saved: 0 };
  for (const p of plan) {
    const { d } = p;
    if (p.kind === 'clear') { await PlacementDraft.updateOne({ _id: d._id }, { $unset: { stream: 1 } }); out.saved++; }
    else if (p.kind === 'stream') { await PlacementDraft.updateOne({ _id: d._id }, { $set: { stream: p.stream } }); out.saved++; }
    else if (p.kind === 'place') {
      const ne = await StudentEnrolment.create({ tenantId, studentId: d.studentId, yearId: year._id, classId: p.sec.classId, sectionId: p.sec._id, rollNo: await nextRollNo(tenantId, p.sec._id), startDate: year.startDate });
      if (p.status === 'retained') await StudentEnrolment.updateOne({ _id: d.enrolmentId, tenantId }, { status: 'retained' });
      await autoAssignForEnrolment(tenantId, ne, ctx.actorId).catch(() => 0);
      await PlacementDraft.deleteOne({ _id: d._id }); out.placed++;
    } else {
      const status = p.action === 'withdraw' ? 'withdrawn' : 'transferred_out';
      await StudentEnrolment.updateOne({ _id: d.enrolmentId, tenantId }, { status });
      const stu = await Student.findOneAndUpdate({ _id: d.studentId, tenantId }, { status }, { new: true }).select('userId');
      if (stu?.userId) { await User.updateOne({ _id: stu.userId }, { status: 'disabled' }); await Session.updateMany({ userId: stu.userId, revokedAt: null }, { revokedAt: new Date() }); }
      await PlacementDraft.deleteOne({ _id: d._id }); out.left++;
    }
  }
  for (const sid of new Set(plan.filter((p) => p.kind === 'place').map((p) => String(p.sec._id)))) if (p0Order(secs.get(sid))) await renumberSection(tenantId, sid);
  return out;
}
const p0Order = (sec) => !!sec?.rollOrder && sec.rollOrder !== 'join';
