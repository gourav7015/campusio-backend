import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, reset, api, makeSuperAdmin, seedWorld } from './helpers.js';
import { todayStr, addDays } from '../src/core/utils.js';

const TODAY = todayStr('Asia/Kolkata');

// A test set by a subject teacher belongs to the class, so it has to be seen wherever the class is looked at, not only by the teacher who set it.
describe('a test added by a subject teacher shows everywhere it is needed', () => {
  let W; let root;
  beforeAll(async () => { await setup(); await reset(); root = await makeSuperAdmin(); W = await seedWorld(root, 'tse'); });
  afterAll(teardown);
  const get = (url, who) => api().get(url).set(who);
  const add = (body) => api().post('/api/teacher/exams').set(W.teacher2.h).send({ type: 'class_test', sectionId: W.sec8A._id, subjectId: W.eng._id, components: [{ label: 'Score', max: 20 }], ...body });
  const names = (list) => (list || []).map((t) => t.exam);

  it('an announced test: the class teacher, the admin, the student file and the student all see it', async () => {
    expect((await add({ name: 'Reading Test', date: addDays(TODAY, 3) })).status).toBe(201);
    // the class teacher (Mr Sharma teaches Maths; the English teacher set this) on the dashboard and on the class page
    const dash = (await get('/api/teacher/dashboard', W.teacher1.h)).body;
    expect(names(dash.exams.classTests)).toContain('Reading Test');
    expect(dash.exams.classTests.find((t) => t.exam === 'Reading Test')).toMatchObject({ subject: 'English', teacher: 'Mrs Gupta', stage: 'upcoming', section: 'Class 8 A' });
    // the setter does not see it twice: it is already in their own list
    expect(names((await get('/api/teacher/dashboard', W.teacher2.h)).body.exams.classTests)).not.toContain('Reading Test');
    const card = (await get(`/api/teacher/classes/${W.sec8A._id}`, W.teacher1.h));
    if (card.status === 200) expect(names(card.body.tests)).toContain('Reading Test');
    // admin: the class page and a student's file
    expect(names((await get(`/api/school/sections/${W.sec8A._id}/insight`, W.h)).body.tests)).toContain('Reading Test');
    expect(names((await get(`/api/school/students/${W.students[0].student._id}/overview`, W.h)).body.tests)).toContain('Reading Test');
    // the class teacher's own pages (the class page and one student's file)
    expect(names((await get(`/api/teacher/office/sections/${W.sec8A._id}/insight`, W.teacher1.h)).body.tests)).toContain('Reading Test');
    expect(names((await get(`/api/teacher/students/${W.students[0].student._id}`, W.teacher1.h)).body.full?.tests)).toContain('Reading Test');
    // the student
    expect(JSON.stringify((await get('/api/student/dashboard', W.studentLogins[0].h)).body)).toContain('Reading Test');
  });

  it('a surprise test is hidden from students until the results are out, but staff see it', async () => {
    expect((await add({ name: 'Pop Quiz', type: 'surprise_test', date: addDays(TODAY, 1) })).status).toBe(201);
    expect(JSON.stringify((await get('/api/student/dashboard', W.studentLogins[0].h)).body)).not.toContain('Pop Quiz');
    const t = (await get(`/api/school/sections/${W.sec8A._id}/insight`, W.h)).body.tests.find((x) => x.exam === 'Pop Quiz');
    expect(t).toMatchObject({ announced: false, stage: 'upcoming', subject: 'English' });
    expect(names((await get('/api/teacher/dashboard', W.teacher1.h)).body.exams.classTests)).toContain('Pop Quiz');
  });

  it('a section-only test never leaks to another section of the same class', async () => {
    const other = (await get(`/api/school/sections/${W.sec8B._id}/insight`, W.h)).body.tests;
    expect(names(other)).not.toContain('Reading Test');
    expect(names(other)).not.toContain('Pop Quiz');
  });

  it('once the date is over and marks are not in, it says so', async () => {
    expect((await add({ name: 'Old Test', date: addDays(TODAY, -2) })).status).toBe(201);
    const t = (await get(`/api/school/sections/${W.sec8A._id}/insight`, W.h)).body.tests.find((x) => x.exam === 'Old Test');
    expect(t.stage).toBe('awaiting_marks');
  });
});
