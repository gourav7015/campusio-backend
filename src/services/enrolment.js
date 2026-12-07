import {
  Student, StudentEnrolment, Section, AcademicYear, ClassModel, ReportCard,
} from '../models/index.js';
import { conflict, notFound, bad } from '../core/utils.js';
import { nextSeq } from './context.js';

export async function nextRollNo(tenantId, sectionId) {
  const last = await StudentEnrolment.findOne({ tenantId, sectionId, status: 'active' }).sort({ rollNo: -1 }).select('rollNo');
  return (last?.rollNo || 0) + 1;
}

export async function assertSectionHasRoom(tenantId, section, adding = 1) {
  const n = await StudentEnrolment.countDocuments({ tenantId, sectionId: section._id, status: 'active' });
  if (n + adding > section.capacity) throw conflict(`Section is full (${n}/${section.capacity})`, { capacity: section.capacity, enrolled: n });
}

/** Resolve and cross-check year / class / section so a record can never point across tenants or years. */
export async function resolvePlacement(tenantId, { yearId, classId, sectionId }) {
  const [year, section] = await Promise.all([
    AcademicYear.findOne({ _id: yearId, tenantId }), Section.findOne({ _id: sectionId, tenantId }),
  ]);
  if (!year) throw notFound('Academic year not found');
  if (!section) throw notFound('Section not found');
  if (String(section.yearId) !== String(year._id)) throw bad('Section does not belong to that academic year');
  if (classId && String(section.classId) !== String(classId)) throw bad('Section does not belong to that class');
  if (section.status !== 'active') throw conflict('Section is archived');
  const cls = await ClassModel.findOne({ _id: section.classId, tenantId });
  if (!cls || cls.status !== 'active') throw conflict('Class is archived');
  return { year, section, cls };
}

export async function generateAdmissionNo(tenantId, format, dateStr) {
  const yyyy = dateStr.slice(0, 4);
  for (let i = 0; i < 20; i++) {
    const seq = await nextSeq(tenantId, `admission:${format}:${yyyy}`);
    const no = format.replace('{YYYY}', yyyy).replace('{YY}', yyyy.slice(2)).replace(/\{SEQ:(\d)\}/, (_, n) => String(seq).padStart(Number(n), '0'));
    if (!(await Student.exists({ tenantId, admissionNo: no }))) return no;
  }
  throw conflict('Could not generate a unique admission number');
}

/** How a class can be numbered. `join` keeps numbers as they were given (a newcomer takes the next one); the others sort the whole class by that field. */
export const ROLL_ORDERS = [
  { value: 'name', label: 'Name, A to Z' }, { value: 'admission_no', label: 'Admission number' }, { value: 'last_result', label: 'Last result, highest first' }, { value: 'join', label: 'Order of joining (no re-sorting)' },
];

/**
 * Give a section's students roll numbers 1, 2, 3... in the order the section is set to (or `order`, which is then saved on the section).
 * Ties and students with no result keep a fixed place by name, so running it twice gives the same numbers. Returns how many numbers changed.
 */
export async function renumberSection(tenantId, sectionId, order) {
  const section = await Section.findOne({ _id: sectionId, tenantId });
  if (!section) throw notFound('Section not found');
  if (order && order !== section.rollOrder) { section.rollOrder = order; await section.save(); }
  const by = section.rollOrder || 'join';
  if (by === 'join') return { changed: 0, total: 0, rollOrder: by };
  const enrols = await StudentEnrolment.find({ tenantId, sectionId, status: 'active' }).lean();
  const students = await Student.find({ tenantId, _id: { $in: enrols.map((e) => e.studentId) } }).select('name admissionNo').lean();
  const S = new Map(students.map((x) => [String(x._id), x]));
  const result = new Map();
  if (by === 'last_result') {
    const cards = await ReportCard.find({ tenantId, isCurrent: true, studentId: { $in: students.map((x) => x._id) } }).select('studentId snapshot.percentage publishedAt').sort({ publishedAt: 1 }).lean();
    for (const c of cards) if (c.snapshot?.percentage != null) result.set(String(c.studentId), c.snapshot.percentage); // the latest published one wins
  }
  const nm = (e) => S.get(String(e.studentId))?.name || '';
  const cmpName = (a, b) => nm(a).localeCompare(nm(b), 'en', { sensitivity: 'base' }) || String(a.studentId).localeCompare(String(b.studentId));
  const sorted = [...enrols].sort((a, b) => {
    if (by === 'admission_no') return String(S.get(String(a.studentId))?.admissionNo || '').localeCompare(String(S.get(String(b.studentId))?.admissionNo || ''), 'en', { numeric: true }) || cmpName(a, b);
    if (by === 'last_result') { const x = result.get(String(a.studentId)); const y = result.get(String(b.studentId)); if (x == null && y == null) return cmpName(a, b); if (x == null) return 1; if (y == null) return -1; return y - x || cmpName(a, b); }
    return cmpName(a, b);
  });
  const changes = sorted.map((e, i) => ({ e, no: i + 1 })).filter((x) => x.e.rollNo !== x.no);
  if (!changes.length) return { changed: 0, total: sorted.length, rollOrder: by };
  // two steps, because no two active students of a section may hold the same number at any moment
  await StudentEnrolment.bulkWrite(changes.map((x, i) => ({ updateOne: { filter: { _id: x.e._id, tenantId }, update: { $set: { rollNo: 1_000_000 + i } } } })));
  await StudentEnrolment.bulkWrite(changes.map((x) => ({ updateOne: { filter: { _id: x.e._id, tenantId }, update: { $set: { rollNo: x.no } } } })));
  return { changed: changes.length, total: sorted.length, rollOrder: by };
}
