import { LeaveApplication, StaffLeave, Teacher, MarksSheet, ExaminationSubject, Examination, Section } from '../../models/index.js';

/**
 * What the Approvals page adds to the finance and timetable requests: leave that waits for the office, and marks that teachers have handed in for review.
 * Everything that needs a decision from the office is listed on that one page, whichever part of the school it comes from.
 * `want` is the list of statuses asked for (pending, approved, rejected). Each row says what it is and how to decide it.
 */
const LIMIT = 100; // earlier decisions: the newest hundred

const LEAVE_STATUS = { pending: ['submitted'], approved: ['approved'], rejected: ['rejected'] };
const norm = (s) => (s === 'submitted' ? 'pending' : s);

/** Teachers' leave. Decided through POST /leave/:id/decide. */
export async function teacherLeaves(ctx, want) {
  const statuses = want.flatMap((w) => LEAVE_STATUS[w] || []);
  const rows = await LeaveApplication.find({ tenantId: ctx.tenantId, status: { $in: statuses } }).populate('teacherId', 'name employeeId').sort({ createdAt: -1 }).limit(want.includes('pending') ? 300 : LIMIT).lean();
  return rows.map((l) => ({
    _id: l._id, who: l.teacherId?.name || 'A teacher', code: l.teacherId?.employeeId, kind: 'teacher', leaveType: l.leaveType, startDate: l.startDate, endDate: l.endDate, days: l.days, halfDay: l.halfDay,
    reason: l.reason, status: norm(l.status), createdAt: l.createdAt, decidedAt: l.decidedAt, decisionRemark: l.decisionRemark, path: `leave/${l._id}/decide`,
  }));
}

/** Non-teaching staff leave that waits for the School Admin: the office desk's staff, and transport crew leave passed up (or kept by the admin). */
export async function staffLeaves(ctx, want) {
  const statuses = want.flatMap((w) => LEAVE_STATUS[w] || []);
  const f = { tenantId: ctx.tenantId, status: { $in: statuses } };
  const rows = await StaffLeave.find(f).populate('staffId', 'name staffId').sort({ createdAt: -1 }).limit(want.includes('pending') ? 300 : LIMIT).lean();
  return rows
    // a leave still with the Transport officer is the officer's to decide; it comes here once passed on
    .filter((l) => l.status !== 'submitted' || l.group === 'general' || l.awaitingAdmin)
    .map((l) => ({
      _id: l._id, who: l.staffId?.name || 'A staff member', code: l.staffId?.staffId, kind: 'staff', group: l.group, leaveType: l.leaveType, startDate: l.startDate, endDate: l.endDate, days: l.days, halfDay: l.halfDay,
      reason: l.reason, status: norm(l.status), createdAt: l.createdAt, decidedAt: l.decidedAt, decisionRemark: l.decisionRemark, path: `${l.group === 'transport' ? 'transport-leave' : 'staff-leave'}/${l._id}/decide`,
    }));
}

/** Marks sheets a teacher has submitted: they wait for the office to review, approve or send back. Opened in Examinations → Marks review. */
export async function marksSheets(ctx, want) {
  const map = { pending: ['submitted', 'under_review'], approved: ['approved', 'published'], rejected: ['returned'] };
  const statuses = want.flatMap((w) => map[w] || []);
  const sheets = await MarksSheet.find({ tenantId: ctx.tenantId, status: { $in: statuses } }).sort({ submittedAt: -1 }).limit(want.includes('pending') ? 300 : LIMIT).lean();
  if (!sheets.length) return [];
  const [subs, exams, sections, teachers] = await Promise.all([
    ExaminationSubject.find({ tenantId: ctx.tenantId, _id: { $in: sheets.map((s) => s.examSubjectId) } }).populate('subjectId', 'name').lean(),
    Examination.find({ tenantId: ctx.tenantId, _id: { $in: sheets.map((s) => s.examId) } }).select('name').lean(),
    Section.find({ tenantId: ctx.tenantId, _id: { $in: sheets.map((s) => s.sectionId) } }).populate('classId', 'name').lean(),
    Teacher.find({ tenantId: ctx.tenantId, _id: { $in: sheets.map((s) => s.teacherId).filter(Boolean) } }).select('name').lean(),
  ]);
  const mk = (a) => new Map(a.map((x) => [String(x._id), x]));
  const ES = mk(subs); const EX = mk(exams); const SEC = mk(sections); const T = mk(teachers);
  return sheets.map((s) => {
    const sec = SEC.get(String(s.sectionId));
    return {
      _id: s._id, examId: s.examId, exam: EX.get(String(s.examId))?.name, subject: ES.get(String(s.examSubjectId))?.subjectId?.name, section: `${sec?.classId?.name || ''} ${sec?.name || ''}`.trim(), teacher: T.get(String(s.teacherId))?.name,
      status: ['submitted', 'under_review'].includes(s.status) ? 'pending' : s.status === 'returned' ? 'rejected' : 'approved', sheetStatus: s.status, submittedAt: s.submittedAt, decidedAt: s.reviewedAt, returnReason: s.returnReason,
    };
  });
}

export const countStaffLeaves = async (ctx) => (await StaffLeave.countDocuments({ tenantId: ctx.tenantId, status: 'submitted', $or: [{ group: 'general' }, { awaitingAdmin: true }] }));
export const countTeacherLeaves = (ctx) => LeaveApplication.countDocuments({ tenantId: ctx.tenantId, status: 'submitted' });
export const countMarksSheets = (ctx) => MarksSheet.countDocuments({ tenantId: ctx.tenantId, status: { $in: ['submitted', 'under_review'] } });
