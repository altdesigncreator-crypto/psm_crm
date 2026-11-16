import type { UnqualifiedReason } from '@/types';

/** Why an enquiry is unqualified — the list public.mark_enquiry_unqualified
 * accepts, in the order the dialog shows them. Labels: `unqualified.reason.<key>`. */
export const UNQUALIFIED_REASONS: UnqualifiedReason[] = [
  'wrong_number', 'unreachable', 'fake_info', 'just_browsing', 'duplicate', 'other',
];

/** Mirrors the server's minimums, so the form says what's missing before it's sent. */
export const UNQUALIFIED_NOTE_MIN = 10;
export const REJECT_NOTE_MIN = 3;
