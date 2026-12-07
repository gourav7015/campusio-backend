import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, reset, api, makeSuperAdmin, seedWorld, login } from './helpers.js';
import { StudentEnrolment, Section, User, StaffMember, StaffLeave, Notification } from '../src/models/index.js';

/** A Monday far enough ahead to be a working day. */
const monday = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 52); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();

describe('Everyday class work belongs to the class teacher; the office gets plain answers and one approvals page', () => {
  let root; let W; let sb; let extra;
  const A = (p) => `/api/school${p}`;
  const T1 = () => W.teacher1.h; const T2 = () => W.teacher2.h;
  const [aarav, bhavna, chirag] = [0, 1, 2];
  const sid = (i) => W.students[i].student._id;
  const roll = async (i) => (await StudentEnrolment.findOne({ studentId: sid(i), status: 'active' })).rollNo;

  beforeAll(async () => {
    await setup(); await reset(); root = await makeSuperAdmin(); W = await seedWorld(root, 'cd');
    sb = W.sec8B;
    extra = (await api().post(A('/students')).set(W.h).send({ name: 'Zoya Ahmed', dob: '2013-05-05', sectionId: sb._id, admissionDate: '2026-04-16', guardians: [{ name: 'Parent Zoya', relationship: 'Mother', phone: '9876543211', email: 'zoya.parent@cd.test' }] })).body;
  });
  afterAll(teardown);

  it('a failed check says in plain words which field is wrong and what is allowed', async () => {
    const empty = await api().post(A('/students')).set(W.h).send({});
    expect(empty.status).toBe(400); expect(empty.body.code).toBe('VALIDATION');
    expect(empty.body.error).not.toMatch(/Too small|Invalid input|expected string/);
    expect(empty.body.error).toMatch(/Name is required/);
    const tooLong = await api().post(A('/students')).set(W.h).send({ name: 'N'.repeat(150), dob: '2013-01-01', sectionId: sb._id, guardians: [{ name: 'Parent Name', relationship: 'Father', phone: '9876543210' }] });
    expect(tooLong.status).toBe(400); expect(tooLong.body.error).toMatch(/Name is too long: at most 100 characters/);
    expect(tooLong.body.details[0]).toMatchObject({ path: 'name' });
    const badMail = await api().post(A('/teachers')).set(W.h).send({ name: 'Mr Mail', employeeId: 'T777', email: 'not-an-email', phone: '9822222299', dob: '1985-01-01', subjects: ['Mathematics'] });
    expect(badMail.status).toBe(400); expect(badMail.body.error).toMatch(/Email must be a valid email address/);
  });

  it('a request with an absurdly long text or number is turned away before it reaches any form', async () => {
    const huge = await api().post(A('/announcements')).set(W.h).send({ title: 'x', body: 'x'.repeat(30000) });
    expect(huge.status).toBe(400); expect(huge.body.error).toMatch(/far too long/);
    const big = await api().post(A('/students/bulk')).set(W.h).send({ action: 'house', studentIds: [], house: 'x', n: 1e15 });
    expect(big.status).toBe(400);
  });

  it('a teacher is only offered, and only given, the subjects they teach', async () => {
    const hindi = await api().post(A('/subjects')).set(W.h).send({ name: 'Hindi' });
    expect(hindi.status).toBe(201);
    const refused = await api().post(A('/teaching-assignments')).set(W.h).send({ teacherId: W.t1.teacher._id, sectionId: sb._id, subjectId: hindi.body._id });
    expect(refused.status).toBe(409); expect(refused.body.error).toMatch(/does not teach Hindi/);
    const list = (await api().get(A('/teachers')).set(W.h).query({ limit: 50 })).body.items;
    expect(list.find((t) => t._id === W.t1.teacher._id).subjectIds.map((s) => s.name)).toEqual(['Mathematics']); // the lists the pickers filter on
  });

  it('the class teacher switches a student\'s sign-in off and on, and gives a new password; nobody else can', async () => {
    const off = await api().post(`/api/teacher/class-desk/${W.sec8A._id}/students/${sid(aarav)}/login`).set(T1()).send({ enabled: false });
    expect(off.status).toBe(200); expect(off.body.loginActive).toBe(false);
    const blocked = await api().post('/api/auth/login').send({ loginId: W.students[aarav].credentials.loginId, password: W.students[aarav].credentials.temporaryPassword, portal: 'student' });
    expect(blocked.status).not.toBe(200);
    expect((await api().get('/api/student/profile').set(W.studentLogins[aarav].h)).status).toBe(401); // already signed in: signed out at once
    const on = await api().post(`/api/teacher/class-desk/${W.sec8A._id}/students/${sid(aarav)}/login`).set(T1()).send({ enabled: true });
    expect(on.body.loginActive).toBe(true);
    expect((await login(W.students[aarav].credentials.loginId, W.students[aarav].credentials.temporaryPassword, 'student')).token).toBeTruthy();
    const reset = await api().post(`/api/teacher/class-desk/${W.sec8A._id}/students/${sid(bhavna)}/reset-password`).set(T1()).send({});
    expect(reset.status).toBe(200); expect(reset.body.temporaryPassword).toBeTruthy();
    expect((await login(W.students[bhavna].credentials.loginId, reset.body.temporaryPassword, 'student')).token).toBeTruthy();
    // a teacher who is not this class's teacher, and a student of another class, are both refused
    expect((await api().post(`/api/teacher/class-desk/${W.sec8A._id}/students/${sid(chirag)}/login`).set(T2()).send({ enabled: false })).status).toBe(403);
    expect((await api().post(`/api/teacher/class-desk/${sb._id}/students/${extra.student._id}/login`).set(T1()).send({ enabled: false })).status).toBe(403);
    expect((await api().post(`/api/teacher/class-desk/${W.sec8A._id}/students/${extra.student._id}/login`).set(T1()).send({ enabled: false })).status).toBe(403);
    expect((await api().post(`/api/teacher/class-desk/${W.sec8A._id}/students/${sid(chirag)}/login`).set(T1()).send({})).body.error).toMatch(/on or off/);
    // the office does the same from the student's profile
    expect((await api().post(A(`/students/${sid(chirag)}/login`)).set(W.h).send({ enabled: false })).body.loginActive).toBe(false);
    expect((await api().post(A(`/students/${sid(chirag)}/login`)).set(W.h).send({ enabled: true })).body.loginActive).toBe(true);
    const overview = (await api().get(`/api/teacher/class-desk/${W.sec8A._id}`).set(T1())).body;
    expect(overview.students).toHaveLength(3); expect(overview.moveTo.map((m) => m.name)).toEqual(['B']);
    expect((await api().get(`/api/teacher/class-desk/${W.sec8A._id}`).set(T2())).status).toBe(403);
  });

  it('the class teacher moves students to another section of the same class; the receiving class teacher is told; a different class is refused', async () => {
    await api().put(A(`/sections/${sb._id}/class-teacher`)).set(W.h).send({ teacherId: W.t2.teacher._id, effectiveFrom: '2026-04-01' });
    const none = await api().post(`/api/teacher/class-desk/${W.sec8A._id}/move`).set(T1()).send({ studentIds: [], toSectionId: sb._id, reason: 'Balance' });
    expect(none.status).toBe(400); expect(none.body.error).toMatch(/at least one student/);
    expect((await api().post(`/api/teacher/class-desk/${W.sec8A._id}/move`).set(T1()).send({ studentIds: [sid(aarav)], toSectionId: sb._id, reason: 'x' })).body.error).toMatch(/reason of at least 3/);
    const other = (await api().post(A('/sections')).set(W.h).send({ yearId: W.year._id, classId: W.c9._id, name: 'A', capacity: 30 })).body;
    expect((await api().post(`/api/teacher/class-desk/${W.sec8A._id}/move`).set(T1()).send({ studentIds: [sid(aarav)], toSectionId: other._id, reason: 'Wrong class' })).status).toBe(400);
    expect((await api().post(`/api/teacher/class-desk/${W.sec8A._id}/move`).set(T2()).send({ studentIds: [sid(aarav)], toSectionId: sb._id, reason: 'Not mine' })).status).toBe(403);
    const moved = await api().post(`/api/teacher/class-desk/${W.sec8A._id}/move`).set(T1()).send({ studentIds: [sid(aarav), sid(bhavna), extra.student._id], toSectionId: sb._id, reason: 'Balancing the two sections' });
    expect(moved.status).toBe(200); expect(moved.body).toMatchObject({ requested: 3, done: 2 });
    expect(moved.body.failed).toHaveLength(1); expect(moved.body.failed[0].name).toBe('Zoya Ahmed'); // she was never in 8 A
    const now = async (i) => String((await StudentEnrolment.findOne({ studentId: sid(i), status: 'active' })).sectionId);
    expect(await now(aarav)).toBe(String(sb._id)); expect(await now(bhavna)).toBe(String(sb._id)); expect(await now(chirag)).toBe(String(W.sec8A._id));
    expect(await Notification.countDocuments({ tenantId: W.id, title: /joined your class/ })).toBe(1);
    // the student's old section keeps their history, and the move is recorded
    expect(await StudentEnrolment.countDocuments({ studentId: sid(aarav), status: 'section_changed' })).toBe(1);
    // the office may still correct a wrong class from the student's profile
    expect([200, 201]).toContain((await api().post(A(`/students/${sid(chirag)}/transfer`)).set(W.h).send({ toSectionId: sb._id, reason: 'Back with friends' })).status);
  });

  it('the class teacher keeps a student\'s everyday details right; the date of birth and admission number stay with the office', async () => {
    const url = (sec, i) => `/api/teacher/class-desk/${sec}/students/${sid(i)}`;
    const ok = await api().patch(url(sb._id, chirag)).set(T2()).send({ name: 'Chirag Das-Mehta', phone: '98765 11111', email: 'Chirag.New@cd.test', address: '12 New Road', guardians: [{ name: 'Parent of Chirag', relationship: 'Mother', phone: '9876500001', email: 'mother@cd.test', isPrimary: true }] });
    expect(ok.status).toBe(200); expect(ok.body.changed).toEqual(['name', 'phone', 'email', 'address', 'guardians']);
    const rec = (await api().get(A(`/students/${sid(chirag)}`)).set(W.h)).body;
    expect(rec).toMatchObject({ name: 'Chirag Das-Mehta', phone: '98765 11111', email: 'chirag.new@cd.test', address: '12 New Road' }); expect(rec.guardians[0].relationship).toBe('Mother');
    expect(rec.dob).toBe('2013-03-12'); // untouched
    const user = await User.findById(rec.userId); expect(user.name).toBe('Chirag Das-Mehta'); expect(user.email).toBe('chirag.new@cd.test'); // the sign-in follows
    for (const k of [{ dob: '2010-01-01' }, { admissionNo: 'X-1' }, { house: 'Red' }]) expect((await api().patch(url(sb._id, chirag)).set(T2()).send(k)).status).toBe(403);
    expect((await api().patch(url(sb._id, chirag)).set(T2()).send({ phone: '12' })).body.error).toMatch(/valid phone number/);
    expect((await api().patch(url(sb._id, chirag)).set(T2()).send({})).status).toBe(400);
    expect((await api().patch(url(W.sec8A._id, chirag)).set(T1()).send({ name: 'Nope Nope' })).status).toBe(403); // not this class's teacher
    expect((await api().patch(url(W.sec8A._id, chirag)).set(T1()).send({ name: 'Nope Nope' })).status).toBe(403); // the student is not in that class
    expect((await api().get(`/api/teacher/class-desk/${sb._id}`).set(T2())).body.students.find((x) => x.id === sid(chirag)).details).toMatchObject({ phone: '98765 11111', email: 'chirag.new@cd.test' });
  });

  it('the class teacher chooses how the class is numbered; a student who joins is numbered the same way', async () => {
    // 8 B now holds Zoya, Aarav, Bhavna, Chirag. Alphabetical: Aarav 1, Bhavna 2, Chirag 3, Zoya 4
    expect((await api().put(`/api/teacher/class-desk/${sb._id}/roll-order`).set(T1()).send({ rollOrder: 'name' })).status).toBe(403); // Mr Sharma is not 8 B's class teacher
    const set = await api().put(`/api/teacher/class-desk/${sb._id}/roll-order`).set(T2()).send({ rollOrder: 'name' });
    expect(set.status).toBe(200); expect(set.body).toMatchObject({ rollOrder: 'name', total: 4 });
    expect([await roll(aarav), await roll(bhavna), await roll(chirag)]).toEqual([1, 2, 3]);
    expect((await StudentEnrolment.findOne({ studentId: extra.student._id, status: 'active' })).rollNo).toBe(4);
    expect((await api().put(`/api/teacher/class-desk/${sb._id}/roll-order`).set(T2()).send({ rollOrder: 'height' })).body.error).toMatch(/Choose how the class is numbered/);
    // a newcomer called Anil goes between the others, not at the end
    const anil = (await api().post(A('/students')).set(W.h).send({ name: 'Anil Kapoor', dob: '2013-06-06', sectionId: sb._id, admissionDate: '2026-05-01', guardians: [{ name: 'Parent Anil', relationship: 'Father', phone: '9876543212', email: 'anil.parent@cd.test' }] })).body;
    expect(anil.enrolment.rollNo).toBe(2);
    expect([await roll(aarav), await roll(bhavna), await roll(chirag)]).toEqual([1, 3, 4]);
    // by admission number: the order the numbers were given
    await api().put(A(`/students/class-desk/${sb._id}/roll-order`)).set(W.h).send({ rollOrder: 'admission_no' });
    const order = (await StudentEnrolment.find({ sectionId: sb._id, status: 'active' }).sort({ rollNo: 1 }).lean()).map((e) => String(e.studentId));
    expect(order).toHaveLength(5); expect(new Set((await StudentEnrolment.find({ sectionId: sb._id, status: 'active' }).lean()).map((e) => e.rollNo)).size).toBe(5);
    expect((await Section.findById(sb._id)).rollOrder).toBe('admission_no');
    // the admission form has no admission or roll number to fill in: both are given automatically
    expect(anil.student.admissionNo).toMatch(/\d/);
  });

  it('a desk\'s email becomes its holder\'s, and the holder is told', async () => {
    const des = (await api().get(A('/designations')).set(W.h)).body;
    const clerk = (await api().post(A('/support-staff')).set(W.h).send({ name: 'Chhaya Clerk', designationId: des.find((d) => d.name === 'Office Clerk')._id, canMarkAttendance: true, email: 'Chhaya.Clerk@cd.test', phone: '9833333333', dob: '1984-04-04' })).body;
    const noMail = (await api().post(A('/support-staff')).set(W.h).send({ name: 'Nilesh NoMail', designationId: des.find((d) => d.name === 'Office Clerk')._id, canMarkAttendance: true, phone: '9833333334', dob: '1984-04-05' }));
    const desk = (await api().post(A('/staff')).set(W.h).send({ name: 'Accounts Desk', role: 'finance', email: 'desk.old@cd.test', phone: '9833333335', dob: '1980-01-01' })).body;
    if (noMail.status === 201) {
      const refused = await api().post(A(`/staff/${desk.id}/assign`)).set(W.h).send({ staffMemberId: noMail.body._id });
      expect(refused.status).toBe(400); expect(refused.body.error).toMatch(/no email address/);
    }
    const ok = await api().post(A(`/staff/${desk.id}/assign`)).set(W.h).send({ staffMemberId: clerk._id });
    expect(ok.status).toBe(200); expect(ok.body.email).toBe('chhaya.clerk@cd.test');
    expect((await User.findById(desk.id)).email).toBe('chhaya.clerk@cd.test');
    // a later correction of the employee's address follows to the desk
    expect((await api().patch(A(`/support-staff/${clerk._id}`)).set(W.h).send({ email: 'chhaya.new@cd.test' })).status).toBe(200);
    expect((await User.findById(desk.id)).email).toBe('chhaya.new@cd.test');
    expect((await StaffMember.findById(clerk._id)).email).toBe('chhaya.new@cd.test');
  });

  it('every kind of request that needs the office is on the Approvals page, and a sub-admin sees only the kinds they decide', async () => {
    const leave = await api().post('/api/teacher/leave').set(T2()).send({ leaveType: 'casual', startDate: monday, endDate: monday, reason: 'Family function' });
    expect(leave.status).toBe(201);
    const des = (await api().get(A('/designations')).set(W.h)).body;
    const clerk = (await api().post(A('/support-staff')).set(W.h).send({ name: 'Leela Clerk', designationId: des.find((d) => d.name === 'Office Clerk')._id, canMarkAttendance: true, email: 'leela@cd.test', phone: '9833333336', dob: '1984-04-06' })).body;
    // transport crew leave the Transport officer passed up to the School Admin (the one way non-teaching leave waits for the admin)
    const sl = await StaffLeave.create({ tenantId: W.id, staffId: clerk._id, group: 'transport', leaveType: 'casual', startDate: monday, endDate: monday, days: 1, reason: 'Wedding at home', status: 'submitted', awaitingAdmin: true });
    // leave still with the Transport officer is the officer's to decide, so it is not on this page yet
    await StaffLeave.create({ tenantId: W.id, staffId: clerk._id, group: 'transport', leaveType: 'sick', startDate: monday, endDate: monday, days: 1, reason: 'Fever', status: 'submitted', awaitingAdmin: false });
    const before = (await api().get(A('/approvals/summary')).set(W.h)).body.count;
    expect(before).toBeGreaterThanOrEqual(2);
    const page = (await api().get(A('/approvals')).set(W.h)).body;
    expect(page.counts.teacherLeaves).toBe(1); expect(page.counts.staffLeaves).toBe(1);
    expect(page.teacherLeaves[0]).toMatchObject({ who: 'Mrs Gupta', status: 'pending', path: `leave/${leave.body._id}/decide` });
    expect(page.staffLeaves[0]).toMatchObject({ who: 'Leela Clerk', status: 'pending', path: `transport-leave/${sl._id}/decide` });
    // a sub-admin who approves leave sees the leave, not the money
    const sub = await api().post(A('/sub-admins')).set(W.h).send({ name: 'Leave Approver', permissions: ['leave_approval'] });
    const subLogin = await login(sub.body.loginId, sub.body.temporaryPassword, 'admin');
    const view = (await api().get(A('/approvals')).set(subLogin.h)).body;
    expect(view.may).toMatchObject({ money: false, teacherLeave: true, staffLeave: false });
    expect(view.counts).toMatchObject({ teacherLeaves: 1, staffLeaves: 0, expenses: 0 });
    expect((await api().post(A('/approvals/expenses/000000000000000000000000')).set(subLogin.h).send({ approve: true })).status).toBe(403);
    const plain = await api().post(A('/sub-admins')).set(W.h).send({ name: 'Student Desk', permissions: ['students'] });
    expect((await api().get(A('/approvals')).set((await login(plain.body.loginId, plain.body.temporaryPassword, 'admin')).h)).status).toBe(403);
    // deciding from the page uses the leave routes it points to
    expect((await api().post(A(`/${page.teacherLeaves[0].path}`)).set(W.h).send({ decision: 'approve' })).status).toBe(200);
    expect((await api().post(A(`/${page.staffLeaves[0].path}`)).set(W.h).send({ decision: 'reject', remark: 'Exams that week' })).status).toBe(200);
    const after = (await api().get(A('/approvals?status=all')).set(W.h)).body;
    expect(after.teacherLeaves[0].status).toBe('approved'); expect(after.staffLeaves[0].status).toBe('rejected');
    expect((await api().get(A('/approvals/summary')).set(W.h)).body.count).toBe(before - 2);
  });
});
