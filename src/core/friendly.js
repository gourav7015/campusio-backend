/**
 * Plain-language messages for validation failures. zod's own wording ("Too small: expected string to have >=1 characters") means nothing to a
 * school office, so every issue is rewritten to say which field is wrong and what is expected ("Name is required", "Phone number can be at most 15
 * digits"). A message we wrote ourselves in a schema ("Use YYYY-MM-DD", "At least one guardian is required") is kept, with the field name in front
 * when the message does not already name it.
 */
const LABELS = {
  name: 'Name', dob: 'Date of birth', phone: 'Phone number', mobile: 'Mobile number', email: 'Email', address: 'Address', gender: 'Gender', house: 'House',
  rollNo: 'Roll number', admissionNo: 'Admission number', admissionDate: 'Admission date', sectionId: 'Section', classId: 'Class', yearId: 'Academic year',
  subjectId: 'Subject', teacherId: 'Teacher', studentId: 'Student', loginId: 'Login id', password: 'Password', reason: 'Reason', remark: 'Remark', note: 'Note',
  title: 'Title', body: 'Message', subject: 'Subject', description: 'Description', amount: 'Amount', date: 'Date', startDate: 'Start date', endDate: 'End date',
  fromDate: 'From date', toDate: 'To date', dueDate: 'Due date', effectiveDate: 'Effective date', effectiveFrom: 'Effective from', employeeId: 'Employee id',
  staffId: 'Staff id', designation: 'Designation', designationId: 'Designation', qualification: 'Qualification', relationship: 'Relationship', pan: 'PAN', gstin: 'GSTIN',
  ifsc: 'IFSC code', accountNo: 'Account number', weeklyPeriods: 'Periods per week', capacity: 'Seats', room: 'Room', code: 'Code', leaveType: 'Leave type',
  gName: 'Guardian name', gPhone: 'Guardian mobile number', gEmail: 'Guardian email', gRel: 'Relationship', pincode: 'Pincode', page: 'Page', limit: 'Page size',
  q: 'Search text', halfSession: 'Half-day session', percentage: 'Percentage', marks: 'Marks', maxMarks: 'Maximum marks', passMarks: 'Pass marks',
};
const DEFAULT_START = /^(Too small|Too big|Invalid input|Invalid string|Invalid option|Invalid email|Invalid number|Invalid date|Invalid url|Invalid uuid|Invalid value|Unrecognized key|Invalid format|Invalid ISO)/i;

const words = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** The name of the field an issue is about: its own label, else the parent list's singular ("guardians.0.phone" → "Guardian phone number"). */
export function fieldLabel(path = []) {
  const keys = path.filter((p) => typeof p === 'string');
  if (!keys.length) return 'This value';
  const last = keys[keys.length - 1];
  const own = LABELS[last] || sentence(words(last));
  const hadIndex = path.some((p) => typeof p === 'number');
  const parent = keys.length > 1 && hadIndex ? keys[keys.length - 2] : null;
  if (parent && !['items', 'entries', 'rows'].includes(parent)) {
    const one = words(parent).replace(/ies$/, 'y').replace(/s$/, '');
    if (!own.toLowerCase().startsWith(one)) return `${sentence(one)} ${own.toLowerCase()}`;
  }
  return own;
}

const countable = (origin, n) => (origin === 'array' ? `${n} item${n === 1 ? '' : 's'}` : origin === 'string' ? `${n} character${n === 1 ? '' : 's'}` : String(n));

export function friendlyIssue(i) {
  const label = fieldLabel(i.path);
  const mine = i.message && !DEFAULT_START.test(i.message);
  if (mine) {
    // our own message: keep it, and put the field in front unless the message already names it
    const m = String(i.message);
    return m.toLowerCase().includes(label.toLowerCase().split(' ')[0]) || /^(use|enter|choose|select|at least|at most|a |an |the )/i.test(m) ? m : `${label}: ${m.charAt(0).toLowerCase()}${m.slice(1)}`;
  }
  switch (i.code) {
    case 'invalid_type':
      return i.input === undefined || /received undefined|received null/.test(i.message || '') ? `${label} is required` : i.expected === 'number' ? `${label} must be a number` : i.expected === 'array' ? `${label} must be a list` : i.expected === 'boolean' ? `${label} must be yes or no` : `${label} is not in the right form`;
    case 'too_small':
      if (i.origin === 'string') return i.minimum <= 1 ? `${label} is required` : `${label} must be at least ${countable('string', i.minimum)}`;
      if (i.origin === 'array') return i.minimum <= 1 ? `Choose at least one ${label.toLowerCase()}` : `${label} needs at least ${countable('array', i.minimum)}`;
      return `${label} must be ${i.inclusive === false ? 'more than' : 'at least'} ${i.minimum}`;
    case 'too_big':
      if (i.origin === 'string') return `${label} is too long: at most ${countable('string', i.maximum)} are allowed`;
      if (i.origin === 'array') return `${label} has too many entries: at most ${i.maximum} are allowed`;
      return `${label} must be ${i.inclusive === false ? 'less than' : 'at most'} ${i.maximum}`;
    case 'invalid_format':
      if (i.format === 'email') return `${label} must be a valid email address, like name@example.com`;
      if (i.format === 'url') return `${label} must be a valid web address`;
      return `${label} is not in the right form`;
    case 'invalid_value': return `${label} is not one of the allowed choices`;
    case 'unrecognized_keys': return `${label === 'This value' ? 'The form' : label} contains something that is not allowed`;
    default: return `${label} is not valid`;
  }
}

/** The answer sent for a failed validation: one readable sentence, plus every issue with its field for forms that want to mark them. */
export function friendlyValidation(zodError) {
  const seen = new Set();
  const details = [];
  for (const i of zodError.issues) {
    const message = friendlyIssue(i);
    const path = i.path.join('.');
    const key = `${path}|${message}`;
    if (seen.has(key)) continue;
    seen.add(key); details.push({ path, message });
  }
  const error = details.length === 1 ? details[0].message : `${details.length} things need fixing: ${details.slice(0, 4).map((d) => d.message).join('; ')}${details.length > 4 ? `; and ${details.length - 4} more` : ''}`;
  return { error, code: 'VALIDATION', details };
}
