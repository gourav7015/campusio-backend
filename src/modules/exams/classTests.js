import { Examination, ExaminationSubject, MarksSheet, Section, Subject, TeachingAssignment } from '../../models/index.js';

/**
 * Every test a section sits that is not published yet, from whoever set it: the school's own examinations and the tests a subject teacher added.
 * One list for every screen that has to show them (the class teacher's dashboard and class page, the student's file, the admin's class and student pages),
 * so a test never shows in one place and not in another. Published results come from the report cards, not from here.
 *
 * stage: upcoming (its date has not come), awaiting_marks (the date is over and marks are not in), in_review (submitted, waiting for approval),
 *        approved (approved, not published yet). `announced` says whether the students have been told (a surprise test is not announced).
 */
export async function pendingTests(ctx, sectionId, { limit = 12 } = {}) {
  const section = await Section.findOne({ _id: sectionId, tenantId: ctx.tenantId }).select('classId yearId').lean();
  if (!section) return [];
  const exams = await Examination.find({
    tenantId: ctx.tenantId, yearId: section.yearId, status: { $nin: ['archived', 'draft'] }, classIds: section.classId, $or: [{ sectionId: { $exists: false } }, { sectionId: null }, { sectionId: section._id }],
  }).select('name type sectionId createdByName schedulePublished').lean();
  if (!exams.length) return [];
  const examById = new Map(exams.map((e) => [String(e._id), e]));
  const [ess, sheets, assigns] = await Promise.all([
    ExaminationSubject.find({ tenantId: ctx.tenantId, classId: section.classId, examId: { $in: exams.map((e) => e._id) } }).lean(),
    MarksSheet.find({ tenantId: ctx.tenantId, sectionId: section._id, examId: { $in: exams.map((e) => e._id) } }).select('examSubjectId status').lean(),
    TeachingAssignment.find({ tenantId: ctx.tenantId, sectionId: section._id, open: true }).populate('teacherId', 'name').lean(),
  ]);
  const subjects = new Map((await Subject.find({ tenantId: ctx.tenantId, _id: { $in: ess.map((e) => e.subjectId) } }).select('name').lean()).map((s) => [String(s._id), s.name]));
  const sheetOf = new Map(sheets.map((s) => [String(s.examSubjectId), s.status]));
  const teacherOf = new Map(assigns.map((a) => [String(a.subjectId), a.teacherId?.name]));
  const rows = [];
  for (const es of ess) {
    const exam = examById.get(String(es.examId));
    const sheet = sheetOf.get(String(es._id));
    if (sheet === 'published') continue;
    const date = es.date || null;
    const stage = sheet === 'submitted' ? 'in_review' : sheet === 'approved' ? 'approved' : date && date >= ctx.today ? 'upcoming' : 'awaiting_marks';
    rows.push({
      examId: exam._id, examSubjectId: es._id, exam: exam.name, type: exam.type, subject: subjects.get(String(es.subjectId)), date, startTime: es.startTime || null,
      teacher: teacherOf.get(String(es.subjectId)) || null, addedBy: exam.sectionId ? exam.createdByName || null : null, announced: exam.schedulePublished !== false, stage,
    });
  }
  const order = { upcoming: 0, awaiting_marks: 1, in_review: 2, approved: 3 };
  rows.sort((a, b) => order[a.stage] - order[b.stage] || (a.date || '9999').localeCompare(b.date || '9999'));
  return rows.slice(0, limit);
}
