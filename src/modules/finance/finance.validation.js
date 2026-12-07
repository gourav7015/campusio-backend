import { z } from 'zod';
import { isDateStr } from '../../core/utils.js';

const id = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const date = z.string().refine(isDateStr, 'Use YYYY-MM-DD');
const money = z.number().positive().max(10_000_000);
export const MODES = ['cash', 'upi', 'cheque', 'bank_transfer', 'card', 'other'];

const MONTHLY_AFTER = ['once', 'monthly', 'yearly'];
export const structureBody = z.object({
  yearId: id.optional(), classId: id.nullable().optional(), name: z.string().trim().min(3).max(80), autoAssign: z.boolean().default(true),
  admissionFee: z.number().min(0).max(1_000_000).default(0), monthlyFee: z.number().positive().max(1_000_000), dueDay: z.number().int().min(1).max(28).optional(),
  extras: z.array(z.object({ head: z.string().trim().min(2).max(40), amount: money, frequency: z.enum(MONTHLY_AFTER).default('once') })).max(8).default([]),
});
export const structurePatch = z.object({ name: z.string().trim().min(3).max(80), autoAssign: z.boolean(), status: z.enum(['active', 'archived']) }).partial();

export const policyBody = z.object({
  dueDay: z.number().int().min(1).max(28),
  advanceDiscount: z.object({ enabled: z.boolean(), minMonths: z.number().int().min(1).max(12), type: z.enum(['months', 'percent']), value: z.number().positive().max(100) })
    .refine((d) => d.type !== 'months' || d.value <= 6, { message: 'Free months cannot be more than 6', path: ['value'] }),
});
export const advanceBody = z.object({ mode: z.enum(MODES), reference: z.string().trim().max(60).optional(), paidOn: date.optional(), note: z.string().max(200).optional() });

export const assignBody = z.object({
  structureId: id, studentIds: z.array(id).max(1000).optional(), sectionId: id.optional(), all: z.boolean().optional(),
  concession: z.object({ type: z.enum(['percent', 'amount']), value: z.number().positive().max(100_000_000), reason: z.string().trim().min(3).max(200) }).optional(),
}).refine((b) => b.studentIds?.length || b.sectionId || b.all, { message: 'Choose students, a section, or everyone the structure applies to' });

export const chargeBody = z.object({ studentId: id, label: z.string().trim().min(3).max(80), amount: money, dueDate: date.optional() });
/** One extra charge for many students: everyone in a section or a class, or exactly the students given. `preview` only shows who would get it. */
export const bulkChargeBody = z.object({
  sectionId: id.optional(), classId: id.optional(), studentIds: z.array(id).min(1).max(1000).optional(),
  label: z.string().trim().min(3).max(80), amount: money, dueDate: date.optional(), preview: z.boolean().default(false),
}).refine((b) => b.sectionId || b.classId || b.studentIds?.length, { message: 'Choose a section, a class or some students', path: ['sectionId'] });
export const concessionBody = z.object({ amount: money, reason: z.string().trim().min(3).max(200) });
/** A concession given at the counter, on the dues this receipt pays (the ticked ones, or everything outstanding). */
export const discountBody = z.object({ type: z.enum(['amount', 'percent']), value: z.number().positive().max(100_000_000), reason: z.string().trim().min(3).max(200) })
  .refine((d) => d.type !== 'percent' || d.value <= 100, { message: 'A percentage must be between 0 and 100', path: ['value'] });
export const paymentBody = z.object({
  studentId: id, amount: money.optional(), mode: z.enum(MODES), reference: z.string().trim().max(60).optional(), paidOn: date.optional(), note: z.string().max(200).optional(), chargeIds: z.array(id).max(50).optional(),
  discount: discountBody.optional(),
}).refine((b) => b.amount != null || b.discount, { message: 'Enter the amount received', path: ['amount'] });
export const reverseBody = z.object({ reason: z.string().trim().min(3).max(200) });
export const duesQuery = z.object({
  q: z.string().max(100).optional(), sectionId: id.optional(), classId: id.optional(), status: z.enum(['all', 'overdue', 'pending', 'clear']).default('all'),
  page: z.coerce.number().int().min(1).max(100000).default(1), limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const rangeQuery = z.object({ from: date.optional(), to: date.optional(), mode: z.enum([...MODES, 'online']).optional(), q: z.string().max(100).optional(), sectionId: id.optional(), classId: id.optional(), limit: z.coerce.number().int().min(1).max(500).default(200) });
export const remindBody = z.object({ studentIds: z.array(id).max(1000).optional(), onlyOverdue: z.boolean().default(true) });
