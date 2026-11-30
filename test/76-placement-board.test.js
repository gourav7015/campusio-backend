import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, reset, api, makeSuperAdmin, seedWorld } from './helpers.js';

// Class 10 chooses its stream for Class 11. The office records each student's choice on a saved draft; nobody is placed on a guess.
describe('placement board: Class 10 into the Class 11 streams', () => {
  let W; let root; let y2; let sec; let kids; let c10;
  const get = (url, who = W.h) => api().get(url).set(who);
  const put = (entries) => api().put('/api/school/promotions/placement').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id, entries });
  const board = async () => (await get(`/api/school/promotions/placement?fromYearId=${W.year._id}&toYearId=${y2._id}`)).body.boards[0];
  const preview = async () => (await api().post('/api/school/promotions/preview').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id, classIds: [c10._id] })).body;
  beforeAll(async () => {
    await setup(); await reset(); root = await makeSuperAdmin(); W = await seedWorld(root, 'plb');
    c10 = (await W.post(W.h, '/api/school/classes', { name: 'Class 10' })).body;
    const med = (await W.post(W.h, '/api/school/classes', { name: 'Class 11 Medical' })).body;
    const com = (await W.post(W.h, '/api/school/classes', { name: 'Class 11 Commerce' })).body;
    const s10 = (await W.post(W.h, '/api/school/sections', { yearId: W.year._id, classId: c10._id, name: 'A', capacity: 30 })).body;
    y2 = (await W.post(W.h, '/api/school/years', { name: '2027-2028', startDate: '2027-04-01', endDate: '2028-03-31' })).body;
    sec = {
      medA: (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: med._id, name: 'A', capacity: 2 })).body,
      comA: (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: com._id, name: 'A', capacity: 30 })).body,
      comB: (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: com._id, name: 'B', capacity: 30 })).body,
    };
    const mk = async (name, dob) => (await W.post(W.h, '/api/school/students', { name, dob, sectionId: s10._id, admissionDate: '2026-04-15', guardians: [{ name: `Parent of ${name}`, relationship: 'Father', phone: '9876543210', email: `p.${name.split(' ')[0].toLowerCase()}@plb.test`, isPrimary: true }] })).body;
    kids = [await mk('Aditi Verma', '2011-01-10'), await mk('Bilal Khan', '2011-02-11'), await mk('Charu Mehta', '2011-03-12')];
  });
  afterAll(teardown);
  const enrolmentOf = (b, i) => b.students.find((s) => s.studentId === kids[i].student._id).enrolmentId;

  it('only the office sees it', async () => {
    const q = `/api/school/promotions/placement?fromYearId=${W.year._id}&toYearId=${y2._id}`;
    expect((await get(q, W.teacher1.h)).status).toBe(403);
    expect((await get(q, W.studentLogins[0].h)).status).toBe(403);
  });

  it('lists the class with everyone undecided and the seats of each stream', async () => {
    const b = await board();
    expect(b).toMatchObject({ className: 'Class 10', counts: { total: 3, undecided: 3, placed: 0 } });
    expect(b.streams.map((s) => s.className).sort()).toEqual(['Class 11 Commerce', 'Class 11 Medical']);
    expect(b.streams.find((s) => s.key === 'medical').sections[0]).toMatchObject({ name: 'A', capacity: 2, taken: 0, planned: 0 });
  });

  it('the promotion preview does not put anyone in a stream on a guess', async () => {
    const pv = await preview();
    expect(pv.items).toHaveLength(3);
    for (const i of pv.items) { expect(i.toSectionId).toBeUndefined(); expect(i.toClassId).toBeUndefined(); expect(i.needsStream).toBe(true); expect(i.warnings.join(' ')).toMatch(/Not placed yet/); }
  });

  it('saves the choice: a stream first, the section later', async () => {
    const b = await board();
    expect((await put([{ enrolmentId: enrolmentOf(b, 0), stream: 'commerce' }])).status).toBe(200);
    const after = await board();
    expect(after.students.find((s) => s.studentId === kids[0].student._id)).toMatchObject({ decision: 'stream', stream: 'commerce' });
    const pv = (await preview()).items.find((i) => i.studentId === kids[0].student._id);
    expect(pv).toMatchObject({ toClass: 'Class 11 Commerce' });
    expect(pv.toSectionId).toBeUndefined();
    expect(pv.warnings.join(' ')).toMatch(/pick the section/);
  });

  it('a section fixes the stream, and the draft survives a reload (it is stored)', async () => {
    const b = await board();
    expect((await put([{ enrolmentId: enrolmentOf(b, 0), toSectionId: sec.comB._id }, { enrolmentId: enrolmentOf(b, 1), toSectionId: sec.medA._id }])).status).toBe(200);
    const after = await board();
    expect(after.counts).toMatchObject({ placed: 2, undecided: 1 });
    expect(after.students.find((s) => s.studentId === kids[1].student._id)).toMatchObject({ decision: 'placed', stream: 'medical', toSectionId: sec.medA._id });
    expect(after.streams.find((s) => s.key === 'medical').sections[0].planned).toBe(1);
  });

  it('refuses a section that is not a next class, an unknown stream, and more students than seats', async () => {
    const b = await board();
    expect((await put([{ enrolmentId: enrolmentOf(b, 2), stream: 'arts' }])).status).toBe(400); // the school has no Arts class
    expect((await put([{ enrolmentId: enrolmentOf(b, 2), toSectionId: W.sec8A._id }])).status).toBe(400);
    // an outside student joins Medical A through admissions: one of its two seats is taken
    const admit = await W.post(W.h, '/api/school/students', { name: 'Dev Outsider', dob: '2011-05-05', sectionId: sec.medA._id, admissionDate: '2027-04-10', guardians: [{ name: 'Parent Outsider', relationship: 'Father', phone: '9876543211', email: 'p.dev@plb.test', isPrimary: true }] });
    expect(admit.status).toBe(201);
    expect((await board()).streams.find((s) => s.key === 'medical').sections[0]).toMatchObject({ taken: 1, planned: 1 });
    expect((await put([{ enrolmentId: enrolmentOf(b, 2), toSectionId: sec.medA._id }])).status).toBe(409); // 1 admitted + 1 planned + this one = 3 for 2 seats
  });

  it('commit waits for everyone: undecided students cannot be promoted', async () => {
    const pv = await preview();
    const items = pv.items.map((i) => ({ enrolmentId: i.enrolmentId, action: i.action, toSectionId: i.toSectionId }));
    const r = await api().post('/api/school/promotions/commit').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id, classIds: [c10._id], items, confirm: true, acknowledgeGaps: true });
    expect(r.status).toBe(400);
  });

  it('a student who is leaving is recorded, then the promotion carries the plan out and keeps each record in its own year', async () => {
    const b = await board();
    expect((await put([{ enrolmentId: enrolmentOf(b, 2), action: 'transfer_out' }])).status).toBe(200);
    expect((await board()).counts).toMatchObject({ placed: 2, leaving: 1, undecided: 0 });
    const pv = await preview();
    expect(pv.items.find((i) => i.studentId === kids[2].student._id)).toMatchObject({ action: 'transfer_out' });
    const items = pv.items.map((i) => ({ enrolmentId: i.enrolmentId, action: i.action, toSectionId: i.toSectionId }));
    const r = await api().post('/api/school/promotions/commit').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id, classIds: [c10._id], items, confirm: true, acknowledgeGaps: true });
    expect(r.body).toMatchObject({ promoted: 2, transferredOut: 1 });
    const a = (await get(`/api/school/students/${kids[0].student._id}`)).body;
    expect(a.enrolments.map((e) => `${e.year}:${e.className}:${e.status}`).sort()).toEqual(['2026-2027:Class 10:promoted', '2027-2028:Class 11 Commerce:active']);
    const bb = (await get(`/api/school/students/${kids[1].student._id}`)).body;
    expect(bb.enrolments.find((e) => e.status === 'active')).toMatchObject({ className: 'Class 11 Medical' });
    // the plan is used up: no board for a class that has moved
    expect((await get(`/api/school/promotions/placement?fromYearId=${W.year._id}&toYearId=${y2._id}`)).body.boards).toEqual([]);
  });
});
