import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, reset, api, makeSuperAdmin, seedWorld, login } from './helpers.js';
import { StudentEnrolment, StudentCharge } from '../src/models/index.js';

describe('Whole-school move to the next session: the office moves every class at once; the old session closes and the new one becomes current', () => {
  let root; let W; let y2; let s9A2; let s10A2; let nine; let items;
  beforeAll(async () => {
    await setup(); await reset(); root = await makeSuperAdmin(); W = await seedWorld(root, 'cp');
    const c10 = (await W.post(W.h, '/api/school/classes', { name: 'Class 10' })).body;
    y2 = (await W.post(W.h, '/api/school/years', { name: '2027-2028', startDate: '2027-04-01', endDate: '2028-03-31' })).body;
    await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: W.c8._id, name: 'A', capacity: 30 });
    await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: W.c8._id, name: 'B', capacity: 30 });
    s9A2 = (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: W.c9._id, name: 'A', capacity: 30 })).body;
    await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: W.c9._id, name: 'B', capacity: 30 });
    s10A2 = (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: c10._id, name: 'A', capacity: 30 })).body;
    // Class 8 has two sections with students; Class 9 has a student of its own
    await W.post(W.h, '/api/school/students', { name: 'Eight B Student', dob: '2013-07-07', sectionId: W.sec8B._id, admissionDate: '2026-04-15', guardians: [{ name: 'Parent Eight', relationship: 'Father', phone: '9876543212', email: 'eight@cp.test' }] });
    const s9A1 = (await W.post(W.h, '/api/school/sections', { yearId: W.year._id, classId: W.c9._id, name: 'A', capacity: 30 })).body;
    nine = (await W.post(W.h, '/api/school/students', { name: 'Nine Student', dob: '2012-05-05', sectionId: s9A1._id, admissionDate: '2026-04-15', guardians: [{ name: 'Parent Nine', relationship: 'Father', phone: '9876543211', email: 'nine@cp.test' }] })).body;
  });
  afterAll(teardown);
  const preview = () => api().post('/api/school/promotions/preview').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id });
  const commit = (its, b = {}) => api().post('/api/school/promotions/commit').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id, confirm: true, items: its.map((i) => ({ enrolmentId: i.enrolmentId, action: i.action, toSectionId: i.toSectionId })), ...b });

  it('class teachers have no say in promotion: it is a decision made by the office', async () => {
    expect((await api().get('/api/teacher/promotion').set(W.teacher1.h)).status).toBe(404);
    expect((await api().post('/api/school/promotions/preview').set(W.teacher1.h).send({ fromYearId: W.year._id, toYearId: y2._id })).status).toBe(403);
    expect((await api().post('/api/school/promotions/commit').set(W.teacher1.h).send({ fromYearId: W.year._id, toYearId: y2._id, confirm: true, items: [] })).status).toBe(403);
  });

  it('the preview covers every class of the school, every section of each', async () => {
    const pv = (await preview()).body;
    expect(pv.items).toHaveLength(5); // 3 in 8A, 1 in 8B, 1 in Class 9
    expect(new Set(pv.items.map((i) => i.fromClass))).toEqual(new Set(['Class 8', 'Class 9']));
    expect(pv.items.every((i) => i.action === 'promote' && i.toSectionId)).toBe(true);
    expect(pv.availableSections.every((s) => s.yearName === '2027-2028')).toBe(true);
    items = pv.items;
  });

  it('a part of the school cannot be moved, and the next session must be set up on purpose', async () => {
    const part = await commit(items.slice(0, 4), { acknowledgeGaps: true });
    expect(part.status).toBe(409); expect(part.body.error).toMatch(/whole school moves together.*1 of the 5/);
    expect(await StudentEnrolment.countDocuments({ yearId: W.year._id, status: 'active' })).toBe(5); // nothing moved
    const gaps = await commit(items); expect(gaps.status).toBe(409); expect(gaps.body.error).toMatch(/not fully set up/);
    expect((await commit(items, { acknowledgeGaps: true, confirm: false })).status).toBe(400);
  });

  it('everyone moves in one go; the old session closes and the new one is current, whatever the flags say', async () => {
    const out = await commit(items, { acknowledgeGaps: true, closeFromYear: false, makeCurrent: false });
    expect(out.status).toBe(200); expect(out.body).toMatchObject({ promoted: 5, waiting: 0 });
    expect((await commit(items, { acknowledgeGaps: true })).status).not.toBe(200); // repeating it cannot move anyone twice
    const years = (await api().get('/api/school/years').set(W.h)).body;
    expect(years.find((y) => y.name === '2026-2027')).toMatchObject({ status: 'closed', isCurrent: false });
    expect(years.find((y) => y.name === '2027-2028')).toMatchObject({ isCurrent: true });
    expect((await api().get('/api/student/profile').set(W.studentLogins[0].h)).body.academic).toMatchObject({ academicYear: '2027-2028', className: 'Class 9' });
    expect((await api().get('/api/student/profile').set((await login(nine.credentials.loginId, nine.credentials.temporaryPassword, 'student')).h)).body.academic).toMatchObject({ className: 'Class 10' });
    const old = await StudentEnrolment.findOne({ _id: items[0].enrolmentId }); expect(old.status).toBe('promoted'); expect(old.endDate).toBeTruthy();
    const p = (await api().get(`/api/school/promotions/progress?yearId=${W.year._id}`).set(W.h)).body;
    expect(p.year.status).toBe('closed'); expect(p.classes.every((c) => c.status === 'archived')).toBe(true);
    expect(await StudentEnrolment.countDocuments({ yearId: W.year._id })).toBe(5); // history is kept
  });

  it('a moved student keeps the old year dues, and new bills and admissions follow the new session', async () => {
    const aaravId = items[0].studentId;
    await StudentCharge.create({ tenantId: (await StudentEnrolment.findOne({ studentId: aaravId })).tenantId, studentId: aaravId, yearId: W.year._id, kind: 'fee', label: 'Tuition — Aug', amount: 1000, dueDate: '2026-08-10' });
    expect(JSON.stringify((await api().get('/api/school/finance/students?status=overdue').set(W.h)).body)).toContain('Aarav');
    const fs = await api().post('/api/school/staff').set(W.h).send({ name: 'Fiona Finance', email: 'fiona@cp.test', role: 'finance', phone: '9833333333', dob: '1984-04-04' });
    const fin = await login(fs.body.loginId, fs.body.temporaryPassword, 'finance');
    expect((await api().post('/api/finance/charges').set(fin.h).send({ studentId: aaravId, label: 'Trip', amount: 200, dueDate: '2027-05-01' })).status).toBe(201);
    expect(String((await StudentCharge.findOne({ studentId: aaravId, label: 'Trip' })).yearId)).toBe(String(y2._id));
    const r = await api().post('/api/school/students').set(W.h).send({ name: 'Late Joiner', dob: '2012-06-06', sectionId: s9A2._id, admissionDate: '2027-04-10', guardians: [{ name: 'Parent Late', relationship: 'Father', phone: '9876543299', email: 'late@cp.test' }] });
    expect(r.status).toBe(201);
    expect(String((await StudentEnrolment.findOne({ studentId: r.body._id ?? r.body.student?._id, status: 'active' })).yearId)).toBe(String(y2._id));
  });

  it('a student moved by mistake is corrected in the new session (Move section), not put back into the closed one', async () => {
    expect((await api().post('/api/school/promotions/undo').set(W.h).send({ enrolmentId: items[0].enrolmentId })).status).toBe(409);
    const moved = (await api().post(`/api/school/students/${nine.student?._id ?? nine._id}/transfer`).set(W.h).send({ toSectionId: s9A2._id, reason: 'Put in the wrong class by mistake', effectiveDate: '2027-04-12' }));
    expect([200, 201]).toContain(moved.status);
    expect((await api().get('/api/student/profile').set((await login(nine.credentials.loginId, nine.credentials.temporaryPassword, 'student')).h)).body.academic).toMatchObject({ className: 'Class 9' });
  });
});
