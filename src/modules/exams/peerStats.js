import { ReportCard } from '../../models/index.js';
import { round1 } from '../../core/utils.js';

const mean = (xs) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const sat = (card) => (card.snapshot?.subjects || []).some((s) => !s.absent);
/** The key a subject goes by across examinations (the same one the student's own subject lines use). */
export const subjectKey = (s) => s.code || s.subject;

/**
 * How the rest of the section did in the same examinations as one student's published report cards: the section average, the best score, the
 * student's rank, and the same for each subject. Numbers only: nobody else is named or identifiable. A section of one student has nothing to compare
 * with, so it gives nothing rather than comparing a student with themselves.
 *
 * Returns a Map keyed by examId: { classAverage, highest, rank, takers, subjects: { [subjectKey]: { classAverage, highest } } }.
 */
export async function peerStats(tenantId, cards) {
  const out = new Map();
  const mine = (cards || []).filter((c) => c.sectionId && c.examId);
  if (!mine.length) return out;
  const peers = await ReportCard.find({
    tenantId, isCurrent: true, examId: { $in: [...new Set(mine.map((c) => String(c.examId)))] }, sectionId: { $in: [...new Set(mine.map((c) => String(c.sectionId)))] },
  }).select('examId sectionId studentId snapshot.percentage snapshot.subjects').lean();
  for (const c of mine) {
    const list = peers.filter((p) => String(p.examId) === String(c.examId) && String(p.sectionId) === String(c.sectionId) && sat(p));
    if (list.length < 2) continue;
    const pcts = list.map((p) => p.snapshot.percentage ?? 0);
    const mp = c.snapshot.percentage ?? 0;
    const subjects = {};
    const by = new Map();
    for (const p of list) for (const s of p.snapshot.subjects || []) {
      if (s.percentage == null || s.absent) continue;
      const k = subjectKey(s);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(s.percentage);
    }
    for (const [k, v] of by) subjects[k] = { classAverage: mean(v), highest: Math.max(...v) };
    out.set(String(c.examId), { classAverage: mean(pcts), highest: Math.max(...pcts), rank: sat(c) ? 1 + pcts.filter((v) => v > mp).length : null, takers: list.length, subjects });
  }
  return out;
}
