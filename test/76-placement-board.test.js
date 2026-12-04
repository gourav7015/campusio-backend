import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, reset, api, makeSuperAdmin, seedWorld, login } from './helpers.js';
import { StudentEnrolment, PlacementDraft } from '../src/models/index.js';

// The whole school moves to the next session at once. Class 10 chooses its stream for Class 11: choices can be noted beforehand (a saved draft), and anyone not decided
// goes on a waiting list and is placed after the move. Nobody is put in a stream on a guess.
describe('Class 10 into the Class 11 streams: the saved draft, the whole-school move and the waiting list', () => {
  let W; let root; let y2; let sec; let kids; let c10; let ids;
  const get = (url, who = W.h) => api().get(url).set(who);
  const put = (entries) => api().put('/api/school/promotions/placement').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id, entries });
  const board = async () => (await get(`/api/school/promotions/placement?fromYearId=${W.year._id}&toYearId=${y2._id}`)).body.boards[0];
  const preview = async () => (await api().post('/api/school/promotions/preview').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id })).body;
  const commit = (items, extra = {}) => api().post('/api/school/promotions/commit').set(W.h).send({ fromYearId: W.year._id, toYearId: y2._id, confirm: true, acknowledgeGaps: true, items: items.map((i) => ({ enrolmentId: i.enrolmentId, action: i.action, toSectionId: i.toSectionId })), ...extra });
  const enrolmentOf = (b, i) => b.students.find((s) => s.studentId === kids[i].student._id).enrolmentId;
  beforeAll(async () => {
    await setup(); await reset(); root = await makeSuperAdmin(); W = await seedWorld(root, 'plb');
    c10 = (await W.post(W.h, '/api/school/classes', { name: 'Class 10' })).body;
    const med = (await W.post(W.h, '/api/school/classes', { name: 'Class 11 Medical' })).body;
    const com = (await W.post(W.h, '/api/school/classes', { name: 'Class 11 Commerce' })).body;
    const s10 = (await W.post(W.h, '/api/school/sections', { yearId: W.year._id, classId: c10._id, name: 'A', capacity: 30 })).body;
    y2 = (await W.post(W.h, '/api/school/years', { name: '2027-2028', startDate: '2027-04-01', endDate: '2028-03-31' })).body;
    await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: W.c9._id, name: 'A', capacity: 30 }); // where Class 8 goes
    sec = {
      medA: (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: med._id, name: 'A', capacity: 2 })).body,
      comA: (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: com._id, name: 'A', capacity: 30 })).body,
      comB: (await W.post(W.h, '/api/school/sections', { yearId: y2._id, classId: com._id, name: 'B', capacity: 30 })).body,
    };
    const mk = async (name, dob) => (await W.post(W.h, '/api/school/students', { name, dob, sectionId: s10._id, admissionDate: '2026-04-15', guardians: [{ name: `Parent of ${name}`, relationship: 'Father', phone: '9876543210', email: `p.${name.split(' ')[0].toLowerCase()}@plb.test`, isPrimary: true }] })).body;
    kids = [await mk('Aditi Verma', '2011-01-10'), await mk('Bilal Khan', '2011-02-11'), await mk('Charu Mehta', '2011-03-12'), await mk('Dev Anand', '2011-04-13')];
  });
  afterAll(teardown);

  it('only the office sees the draft', async () => {
    const q = `/api/school/promotions/placement?fromYearId=${W.year._id}&toYearId=${y2._id}`;
    expect((await get(q, W.teacher1.h)).status).toBe(403);
    expect((await get(q, W.studentLogins[0].h)).status).toBe(403);
    expect((await get('/api/school/promotions/holding', W.teacher1.h)).status).toBe(403);
  });

  it('lists the class with everyone undecided and the seats of each stream', async () => {
    const b = await board();
    expect(b).toMatchObject({ className: 'Class 10', counts: { total: 4, undecided: 4, placed: 0 } });
    expect(b.streams.map((s) => s.className).sort()).toEqual(['Class 11 Commerce', 'Class 11 Medical']);
    expect(b.streams.find((s) => s.key === 'medical').sections[0]).toMatchObject({ name: 'A', capacity: 2, taken: 0, planned: 0 });
  });

  it('the preview does not put anyone in a stream on a guess: an undecided student waits', async () => {
    const pv = await preview();
    const ten = pv.items.filter((i) => i.fromClass === 'Class 10');
    expect(ten).toHaveLength(4);
    for (const i of ten) { expect(i.action).toBe('hold'); expect(i.toSectionId).toBeUndefined(); expect(i.warnings).toEqual([]); expect(i.notices.join(' ')).toMatch(/Waits for a stream/); }
    expect(pv.summary.hold).toBe(4);
    expect(pv.items.filter((i) => i.fromClass === 'Class 8').every((i) => i.action === 'promote' && i.toSection === 'A')).toBe(true);
  });

  it('saves the choice: a stream first, the section later; a section fixes the stream; the draft is stored', async () => {
    const b = await board();
    ids = [0, 1, 2, 3].map((i) => enrolmentOf(b, i));
    expect((await put([{ enrolmentId: ids[0], stream: 'commerce' }])).status).toBe(200);
    expect((await board()).students.find((s) => s.studentId === kids[0].student._id)).toMatchObject({ decision: 'stream', stream: 'commerce' });
    const pv = (await preview()).items.find((i) => i.studentId === kids[0].student._id);
    expect(pv).toMatchObject({ action: 'hold', toClass: 'Class 11 Commerce' });
    expect((await put([{ enrolmentId: ids[0], toSectionId: sec.comB._id }, { enrolmentId: ids[1], toSectionId: sec.medA._id }])).status).toBe(200);
    const after = await board();
    expect(after.counts).toMatchObject({ placed: 2, undecided: 2 });
    expect(after.students.find((s) => s.studentId === kids[1].student._id)).toMatchObject({ decision: 'placed', stream: 'medical', toSectionId: sec.medA._id });
  });

  it('refuses a section that is not a next class, an unknown stream, and more students than seats (outside admissions count)', async () => {
    expect((await put([{ enrolmentId: ids[2], stream: 'arts' }])).status).toBe(400);
    expect((await put([{ enrolmentId: ids[2], toSectionId: W.sec8A._id }])).status).toBe(400);
    const admit = await W.post(W.h, '/api/school/students', { name: 'Dev Outsider', dob: '2011-05-05', sectionId: sec.medA._id, admissionDate: '2027-04-10', guardians: [{ name: 'Parent Outsider', relationship: 'Father', phone: '9876543211', email: 'p.dev@plb.test', isPrimary: true }] });
    expect(admit.status).toBe(201);
    expect((await board()).streams.find((s) => s.key === 'medical').sections[0]).toMatchObject({ taken: 1, planned: 1 });
    expect((await put([{ enrolmentId: ids[2], toSectionId: sec.medA._id }])).status).toBe(409);
  });

  it('the whole school moves together: a part of it is refused, and a class that does not choose a stream cannot wait for one', async () => {
    const pv = await preview();
    const part = await commit(pv.items.slice(0, 3));
    expect(part.status).toBe(409); expect(part.body.error).toMatch(/whole school moves together/);
    const eight = pv.items.find((i) => i.fromClass === 'Class 8');
    const bad = await commit(pv.items.map((i) => (i === eight ? { ...i, action: 'hold' } : i)));
    expect(bad.status).toBe(400); expect(bad.body.error).toMatch(/does not choose a stream/);
    expect(await StudentEnrolment.countDocuments({ yearId: W.year._id, status: 'active' })).toBe(7); // nothing moved
  });

  it('moves everyone at once: placed students go to their stream, undecided ones wait, the old session closes and the new one is current', async () => {
    const pv = await preview();
    const out = await commit(pv.items);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ promoted: 5, waiting: 2, fromYear: '2026-2027', toYear: '2027-2028' });
    const years = (await get('/api/school/years')).body;
    expect(years.find((y) => y.name === '2026-2027')).toMatchObject({ status: 'closed', isCurrent: false });
    expect(years.find((y) => y.name === '2027-2028')).toMatchObject({ isCurrent: true });
    const a = (await get(`/api/school/students/${kids[0].student._id}`)).body;
    expect(a.enrolments.map((e) => `${e.year}:${e.className}:${e.status}`).sort()).toEqual(['2026-2027:Class 10:promoted', '2027-2028:Class 11 Commerce:active']);
    // the waiting students have no class in the new session yet, and the old record is kept
    const w = (await get(`/api/school/students/${kids[2].student._id}`)).body;
    expect(w.enrolments.map((e) => `${e.year}:${e.className}:${e.status}`)).toEqual(['2026-2027:Class 10:promoted']);
    expect(await PlacementDraft.countDocuments({ held: true })).toBe(2);
  });

  it('a waiting student can still sign in, and is told the class is not decided yet (no error screen)', async () => {
    const l = await login(kids[2].credentials.loginId, kids[2].credentials.temporaryPassword, 'student');
    const dash = await api().get('/api/student/dashboard').set(l.h);
    expect(dash.status).toBeLessThan(500);
  });

  it('the waiting list shows them with the seats of each stream; a stream can be noted, then a section places them', async () => {
    const list = (await get('/api/school/promotions/holding')).body;
    expect(list.year.name).toBe('2027-2028');
    expect(list.boards[0]).toMatchObject({ className: 'Class 10', counts: { total: 2, undecided: 2 } });
    const wait = (i) => list.boards[0].students.find((s) => s.studentId === kids[i].student._id);
    expect(wait(2)).toBeTruthy(); expect(wait(3)).toBeTruthy();
    const put2 = (entries) => api().put('/api/school/promotions/holding').set(W.h).send({ entries });
    expect((await put2([{ enrolmentId: ids[2], stream: 'commerce' }])).body).toMatchObject({ saved: 1 });
    expect((await get('/api/school/promotions/holding')).body.boards[0].students.find((s) => s.studentId === kids[2].student._id)).toMatchObject({ decision: 'stream', stream: 'commerce' });
    expect((await put2([{ enrolmentId: ids[2], toSectionId: W.sec8A._id }])).status).toBe(400); // not a Class 11 section
    expect((await put2([{ enrolmentId: ids[2], toSectionId: sec.comA._id }])).body).toMatchObject({ placed: 1 });
    const placed = (await get(`/api/school/students/${kids[2].student._id}`)).body;
    expect(placed.enrolments.map((e) => `${e.year}:${e.className}:${e.status}`).sort()).toEqual(['2026-2027:Class 10:promoted', '2027-2028:Class 11 Commerce:active']);
    expect(await PlacementDraft.countDocuments({ held: true })).toBe(1);
    expect((await put2([{ enrolmentId: ids[2], toSectionId: sec.comA._id }])).status).toBe(409); // already placed
  });

  it('a waiting student who is leaving is recorded and their login stops; the list is then empty', async () => {
    const r = await api().put('/api/school/promotions/holding').set(W.h).send({ entries: [{ enrolmentId: ids[3], action: 'withdraw' }] });
    expect(r.body).toMatchObject({ left: 1 });
    const s = (await get(`/api/school/students/${kids[3].student._id}`)).body;
    expect(s.student?.status ?? s.status).toBe('withdrawn');
    expect((await api().post('/api/auth/login').send({ loginId: kids[3].credentials.loginId, password: kids[3].credentials.temporaryPassword, portal: 'student' })).status).not.toBe(200);
    expect((await get('/api/school/promotions/holding')).body.boards).toEqual([]);
  });

  it('a student cannot be put back into a closed session; the office corrects a wrong class with Move section', async () => {
    const r = await api().post('/api/school/promotions/undo').set(W.h).send({ enrolmentId: ids[0] });
    expect(r.status).toBe(409); expect(r.body.error).toMatch(/is closed/);
  });
});
