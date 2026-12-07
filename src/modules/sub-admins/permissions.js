import { forbidden } from '../../core/utils.js';

/**
 * What a sub-admin can be allowed to do. A sub-admin is a School Admin login limited to the parts listed here; everything not listed
 * (school settings, desk logins, the audit log, other sub-admins) stays with the full School Admin.
 */
export const PERMISSIONS = {
  academics: { label: 'Years, classes, sections, subjects, timetable, promotion', paths: ['years', 'classes', 'sections', 'subjects', 'offerings', 'class-teachers', 'teaching-assignments', 'timetable', 'substitutions', 'promotions'] },
  students: { label: 'Students and admissions, moving students between sections, sign-ins and roll numbers', paths: ['students', 'houses', 'imports', 'documents', 'remarks'] },
  teachers: { label: 'Teachers and teacher leave', paths: ['teachers', 'teacher-designations', 'employees', 'leave', 'leave-balances', 'swaps', 'attendance-exceptions', 'queries'] },
  leave_approval: { label: "Approve teachers' leave", paths: ['leave', 'substitutions', 'queries'] },
  attendance: { label: 'Student attendance', paths: ['attendance', 'attendance-overview', 'monitors', 'period-attendance'] },
  staff_attendance: { label: 'Staff and teacher attendance, staff leave, non-teaching staff', paths: ['staff-attendance', 'staff-leave', 'transport-leave', 'leave-balances', 'employees', 'support-staff', 'designations', 'correct', 'month', 'punches', 'register', 'queries'] },
  exams: { label: 'Examinations, homework and study materials', paths: ['exams', 'marks', 'report-cards', 'sheets', 'homework', 'materials'] },
  communication: { label: 'Notices, calendar, messages', paths: ['announcements', 'events', 'messages', 'school-info', 'licenses', 'queries'] },
  payroll: { label: 'Payroll and salaries', paths: ['payroll'] },
  finance_view: { label: 'View fees, expenses and budgets', paths: ['finance'] },
  approvals: { label: 'Approve expenses, vendors, period swaps and attendance on closed days (the Approvals page)', paths: ['approvals'] },
  library_view: { label: 'View the library', paths: ['library'] },
  transport_view: { label: 'View transport', paths: ['transport'] },
  reports: { label: 'Reports and exports', paths: ['reports', 'export', 'analysis', 'sections'] },
};
/** Who may decide a teacher's leave besides the full admin, and who may answer the teachers' queries. Notifications go to exactly these people. */
export const LEAVE_DECIDERS = ['teachers', 'leave_approval'];
/** Permissions that decide something listed on the Approvals page (the 'approvals' permission itself covers the money and timetable requests). */
export const APPROVAL_KINDS = ['approvals', 'teachers', 'leave_approval', 'staff_attendance', 'exams'];
export const QUERY_HANDLERS = ['communication', 'staff_attendance', 'teachers', 'leave_approval'];
export const isFullAdmin = (u) => u.role === 'super_admin' || (u.role === 'school_admin' && u.adminLevel !== 'sub');
/** Does this admin login hold at least one of these permissions? A full admin holds them all. */
export const holdsAny = (u, keys) => isFullAdmin(u) || (u.permissions || []).some((k) => keys.includes(k));
export const PERMISSION_KEYS = Object.keys(PERMISSIONS);
/** Ready-made sets, e.g. a desk that only takes attendance. */
export const PRESETS = {
  attendance_desk: { label: 'Attendance desk (teachers and staff)', permissions: ['staff_attendance'] },
  student_attendance_desk: { label: 'Student attendance desk', permissions: ['attendance'] },
  office_clerk: { label: 'Office clerk (students, communication)', permissions: ['students', 'communication'] },
};

const ALWAYS = new Set(['dashboard', 'search', 'notifications', 'me', 'helpdesk']); // helpdesk: everyone may write to AtKaksha support
const LOOKUPS = new Set(['years', 'classes', 'sections', 'subjects', 'designations', 'offerings']); // read-only lists every page needs
const OWNER = { settings: 1, staff: 1, audit: 1, 'sub-admins': 1 };

/** Is this request allowed for a sub-admin holding these permissions? The first segment of the path decides. */
export function subAdminMay(perms, method, path) {
  const seg = path.split('/').filter(Boolean)[0];
  if (!seg || ALWAYS.has(seg)) return true;
  if (OWNER[seg]) return false;
  if (['GET', 'HEAD'].includes(method) && LOOKUPS.has(seg)) return true;
  // the Approvals page opens for anyone who decides one of the kinds listed on it (leave, marks); the page shows only their kinds, and every decision is checked on its own route
  if (seg === 'approvals' && ['GET', 'HEAD'].includes(method) && perms.some((k) => APPROVAL_KINDS.includes(k))) return true;
  return perms.some((k) => PERMISSIONS[k]?.paths.includes(seg));
}

/** Sits in front of the School Admin routes. A full admin passes untouched. `segment` is given for the view-only windows (finance, library, transport). */
export const subAdminGate = (segment) => (req, _res, next) => {
  const u = req.user;
  if (u.role === 'school_admin' && u.adminLevel === 'sub' && !subAdminMay(u.permissions || [], req.method, segment || req.path)) {
    throw forbidden('Your sub-admin account does not include this part of the school portal');
  }
  next();
};
