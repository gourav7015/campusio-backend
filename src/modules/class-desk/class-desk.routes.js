import { Router } from 'express';
import { z } from 'zod';
import { parse, forbidden } from '../../core/utils.js';
import { guardianSchema } from '../students/students.validation.js';
import { audit } from '../../services/audit.js';
import * as svc from './class-desk.service.js';

const id = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const orders = z.enum(['join', 'name', 'admission_no', 'last_result'], { error: 'Choose how the class is numbered' });
const loginBody = z.object({ enabled: z.boolean({ error: 'Say whether the sign-in is on or off' }) });
const passwordBody = z.object({ password: z.string().min(8, 'A password needs at least 8 characters').max(128, 'A password can be at most 128 characters').optional() });
const moveBody = z.object({ studentIds: z.array(id).min(1, 'Choose at least one student').max(100, 'Move at most 100 students at once'), toSectionId: id, reason: z.string().trim().min(3, 'Give a reason of at least 3 characters').max(200, 'The reason can be at most 200 characters') });

const phone = z.string().trim().regex(/^[0-9+\-\s()]{7,18}$/, 'Enter a valid phone number (digits only, 7 to 15)');
// what a class teacher may change; the office keeps the date of birth, admission number, house, photo and documents
const detailsBody = z.object({
  name: z.string().trim().min(2, 'A name needs at least 2 characters').max(100), gender: z.enum(['male', 'female', 'other', '']), phone: phone.or(z.literal('')), email: z.string().trim().toLowerCase().max(254).email().or(z.literal('')),
  address: z.string().trim().max(300), bloodGroup: z.string().trim().max(5), guardians: z.array(guardianSchema).min(1, 'At least one guardian is required').max(4), emergencyContact: z.object({ name: z.string().trim().max(100), phone: phone.or(z.literal('')) }),
}).partial();
const OFFICE_ONLY = ['dob', 'admissionNo', 'house', 'photoFileId', 'status'];

/** Both portals use the same handlers; the teacher's reach is limited to the sections they are class teacher of inside the service. */
function routes() {
  const r = Router();
  r.get('/class-desk/:sectionId', async (req, res) => res.json(await svc.overview(req.ctx, parse(z.object({ sectionId: id }), req.params).sectionId)));
  r.post('/class-desk/:sectionId/students/:studentId/login', async (req, res) => {
    const p = parse(z.object({ sectionId: id, studentId: id }), req.params); const b = parse(loginBody, req.body);
    const out = await svc.setLogin(req.ctx, p.sectionId, p.studentId, b.enabled);
    await audit(req, b.enabled ? 'student.login_enabled' : 'student.login_disabled', 'Student', p.studentId, `${b.enabled ? 'Switched on' : 'Switched off'} the sign-in of ${out.name}`);
    res.json(out);
  });
  r.post('/class-desk/:sectionId/students/:studentId/reset-password', async (req, res) => {
    const p = parse(z.object({ sectionId: id, studentId: id }), req.params); const b = parse(passwordBody, req.body);
    const out = await svc.resetPassword(req.ctx, p.sectionId, p.studentId, b);
    await audit(req, 'user.password_reset', 'Student', p.studentId, 'Reset student password (class teacher)');
    res.json(out);
  });
  r.patch('/class-desk/:sectionId/students/:studentId', async (req, res) => {
    const p = parse(z.object({ sectionId: id, studentId: id }), req.params);
    const asked = OFFICE_ONLY.filter((k) => req.body && k in req.body);
    if (asked.length) throw forbidden('The date of birth, admission number, house and documents are changed by the school office');
    const out = await svc.editDetails(req.ctx, p.sectionId, p.studentId, parse(detailsBody, req.body));
    await audit(req, 'student.updated', 'Student', p.studentId, `Updated ${out.name} (${out.changed.join(', ')}) as class teacher`);
    res.json(out);
  });
  r.post('/class-desk/:sectionId/move', async (req, res) => {
    const p = parse(z.object({ sectionId: id }), req.params); const b = parse(moveBody, req.body);
    const out = await svc.move(req.ctx, p.sectionId, b);
    await audit(req, 'student.section_changed', 'Section', p.sectionId, `Moved ${out.done} of ${out.requested} student(s) from ${out.from} to ${out.to}`, { reason: b.reason, failed: out.failed.length });
    res.json(out);
  });
  r.put('/class-desk/:sectionId/roll-order', async (req, res) => {
    const p = parse(z.object({ sectionId: id }), req.params); const b = parse(z.object({ rollOrder: orders }), req.body);
    const out = await svc.setRollOrder(req.ctx, p.sectionId, b.rollOrder);
    await audit(req, 'section.roll_order', 'Section', p.sectionId, `Roll numbers set by ${b.rollOrder}: ${out.changed} changed`);
    res.json(out);
  });
  return r;
}

export const teacherRoutes = routes();
/** The School Admin may do the same for any section. The path starts with "students" so a sub-admin needs the Students permission. */
export const adminRoutes = (() => { const r = Router(); r.use('/students', routes()); return r; })();
