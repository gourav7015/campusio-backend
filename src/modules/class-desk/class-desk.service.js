import { Student, StudentEnrolment, Section, ClassModel, User, ClassTeacherAssignment, Teacher } from '../../models/index.js';
import { forbidden, notFound, bad } from '../../core/utils.js';
import { notifyUsers } from '../../services/notify.js';
import { ROLL_ORDERS, renumberSection } from '../../services/enrolment.js';
import { setStudentLogin, resetStudentPassword, transferStudent, updateStudent } from '../students/students.service.js';

/**
 * The class desk: what the class teacher may do for the students of the section they are in charge of, so the office is not needed for everyday class work.
 * The same functions serve the School Admin (who may do it for any section). The teacher's power stops at their own section:
 *  - switch a student's sign-in off or on, and give a student a new password;
 *  - move students to another section of the same class (the receiving class teacher is told);
 *  - choose how the class is numbered (name, admission number, last result) and number it.
 * Withdrawing a student, changing fees or promoting stay with the office.
 */
const mine = (ctx, sectionId) => ctx.role !== 'teacher' || (ctx.scope?.classTeacherSectionIds || []).includes(String(sectionId));
export function assertClassTeacher(ctx, sectionId) {
  if (!mine(ctx, sectionId)) throw forbidden('Only the class teacher of this class can do this');
}

/** A student who is on the roll of this section now. */
async function member(ctx, sectionId, studentId) {
  assertClassTeacher(ctx, sectionId);
  const e = await StudentEnrolment.findOne({ tenantId: ctx.tenantId, sectionId, studentId, status: 'active' }).lean();
  if (!e) throw forbidden('That student is not in this class');
  return e;
}

export async function overview(ctx, sectionId) {
  assertClassTeacher(ctx, sectionId);
  const section = await Section.findOne({ _id: sectionId, tenantId: ctx.tenantId }).lean();
  if (!section) throw notFound('Section not found');
  const [cls, enrols, siblings] = await Promise.all([
    ClassModel.findById(section.classId).select('name').lean(),
    StudentEnrolment.find({ tenantId: ctx.tenantId, sectionId, status: 'active' }).sort({ rollNo: 1 }).lean(),
    Section.find({ tenantId: ctx.tenantId, yearId: section.yearId, classId: section.classId, status: 'active', _id: { $ne: section._id } }).sort({ name: 1 }).lean(),
  ]);
  const [students, seated] = await Promise.all([
    Student.find({ tenantId: ctx.tenantId, _id: { $in: enrols.map((e) => e.studentId) } }).select('name admissionNo userId gender phone email address bloodGroup guardians emergencyContact').lean(),
    StudentEnrolment.aggregate([{ $match: { tenantId: ctx.tenantId, sectionId: { $in: siblings.map((x) => x._id) }, status: 'active' } }, { $group: { _id: '$sectionId', n: { $sum: 1 } } }]),
  ]);
  const users = await User.find({ _id: { $in: students.map((s) => s.userId).filter(Boolean) } }).select('loginId status lastLoginAt mustChangePassword').lean();
  const S = new Map(students.map((s) => [String(s._id), s])); const U = new Map(users.map((u) => [String(u._id), u])); const taken = new Map(seated.map((x) => [String(x._id), x.n]));
  return {
    section: { id: section._id, name: section.name, className: cls?.name, capacity: section.capacity, rollOrder: section.rollOrder || 'join' },
    rollOrders: ROLL_ORDERS,
    students: enrols.map((e) => {
      const s = S.get(String(e.studentId)) || {}; const u = U.get(String(s.userId)) || {};
      return { id: e.studentId, name: s.name, admissionNo: s.admissionNo, rollNo: e.rollNo, loginId: u.loginId || null, loginActive: u.status === 'active', mustChangePassword: !!u.mustChangePassword, lastLoginAt: u.lastLoginAt || null,
        details: { name: s.name, gender: s.gender || '', phone: s.phone || '', email: s.email || '', address: s.address || '', bloodGroup: s.bloodGroup || '', guardians: (s.guardians || []).map((g) => ({ name: g.name, relationship: g.relationship, phone: g.phone, email: g.email || '', isPrimary: !!g.isPrimary })), emergencyContact: s.emergencyContact || null } };
    }).sort((a, b) => (a.rollNo || 1e9) - (b.rollNo || 1e9) || String(a.name).localeCompare(String(b.name))),
    moveTo: siblings.map((x) => ({ id: x._id, name: x.name, className: cls?.name, capacity: x.capacity, taken: taken.get(String(x._id)) || 0 })),
  };
}

export async function setLogin(ctx, sectionId, studentId, enabled) {
  await member(ctx, sectionId, studentId);
  return setStudentLogin(ctx, studentId, enabled);
}

export async function resetPassword(ctx, sectionId, studentId, body) {
  await member(ctx, sectionId, studentId);
  return resetStudentPassword(ctx.tenantId, studentId, body || {});
}

/** Move students to another section of the same class. Each one succeeds or fails on its own and the answer says which. */
export async function move(ctx, sectionId, { studentIds, toSectionId, reason }) {
  assertClassTeacher(ctx, sectionId);
  const [from, to] = await Promise.all([Section.findOne({ _id: sectionId, tenantId: ctx.tenantId }).lean(), Section.findOne({ _id: toSectionId, tenantId: ctx.tenantId }).lean()]);
  if (!from || !to) throw notFound('Section not found');
  if (String(from.classId) !== String(to.classId) || String(from.yearId) !== String(to.yearId)) throw bad('Students can only be moved to another section of the same class');
  if (String(from._id) === String(to._id)) throw bad('Choose a different section');
  const ids = [...new Set(studentIds.map(String))];
  const names = new Map((await Student.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name userId').lean()).map((s) => [String(s._id), s]));
  const failed = []; const moved = [];
  for (const id of ids) {
    try {
      await member(ctx, sectionId, id);
      await transferStudent(ctx, id, { toSectionId, reason, sameClass: true });
      moved.push(id);
    } catch (e) { failed.push({ studentId: id, name: names.get(id)?.name, error: e.message }); }
  }
  if (moved.length) {
    const [cls, ct] = await Promise.all([ClassModel.findById(from.classId).select('name').lean(), ClassTeacherAssignment.findOne({ tenantId: ctx.tenantId, sectionId: to._id, open: true }).lean()]);
    const teacher = ct ? await Teacher.findById(ct.teacherId).select('userId').lean() : null;
    const label = `${cls?.name || 'Class'} ${from.name} to ${to.name}`;
    await notifyUsers(ctx.tenantId, [teacher?.userId], { category: 'class', title: `${moved.length} student${moved.length === 1 ? '' : 's'} joined your class`, body: `Moved ${label}: ${moved.map((id) => names.get(id)?.name).filter(Boolean).slice(0, 5).join(', ')}${moved.length > 5 ? ' and more' : ''}.`, link: { type: 'class' } });
    await notifyUsers(ctx.tenantId, moved.map((id) => names.get(id)?.userId), { category: 'class', title: 'Your section has changed', body: `You are now in ${cls?.name || 'your class'} ${to.name}${reason ? `: ${reason}` : ''}.` });
  }
  return { requested: ids.length, done: moved.length, failed, from: from.name, to: to.name };
}

/** Choose how the class is numbered, and number it now. */
export async function setRollOrder(ctx, sectionId, rollOrder) {
  assertClassTeacher(ctx, sectionId);
  return renumberSection(ctx.tenantId, sectionId, rollOrder);
}

/**
 * The everyday details of a student in this class: name, gender, phone, email, address, blood group, guardians and the emergency contact. The class teacher
 * keeps these right as families change numbers and addresses. The date of birth, the admission number, the house, the photo and the documents are the
 * school office's: they identify the student, so a teacher cannot change them.
 */
export async function editDetails(ctx, sectionId, studentId, body) {
  await member(ctx, sectionId, studentId);
  const keys = Object.keys(body);
  if (!keys.length) throw bad('Nothing to change');
  const s = await updateStudent(ctx.tenantId, studentId, body);
  return { id: s._id, name: s.name, changed: keys };
}
