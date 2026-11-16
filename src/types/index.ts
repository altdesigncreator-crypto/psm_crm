import type { Department, RoleKey } from '@/lib/permissions';

export type LeadStage = 'new' | 'contacted' | 'qualified' | 'appointment' | 'site_visit' | 'negotiation' | 'booking' | 'sold' | 'lost';
export type FollowUpState = 'active' | 'cold';
export type LeadGrade = 'A' | 'B' | 'C';
export type FollowUpType = 'phone' | 'messenger' | 'whatsapp' | 'viber' | 'email' | 'meeting' | 'site_visit';
export type FollowUpStatus = 'interested' | 'not_interested' | 'busy' | 'no_answer' | 'call_later' | 'site_visit' | 'booking' | 'lost';
export type WarningReason = 'followup_overdue' | 'customer_complaint' | 'no_activity' | 'pipeline_stalled' | 'missed_appointment';
export type NotificationType = 'new_lead_assigned' | 'followup_reminder' | 'appointment_reminder' | 'site_visit_reminder' | 'booking_confirmation' | 'warning_notification' | 'new_enquiry_assigned' | 'enquiry_accepted' | 'enquiry_completed'
  | 'enquiry_unqualified_requested' | 'enquiry_unqualified_reviewed';
export type ApptStatus = 'scheduled' | 'completed' | 'missed' | 'cancelled';
export type SystemMessageType = 'info' | 'warning' | 'maintenance' | 'critical';
/** 'accepted' is shown as "Contacted". The two unqualified states change only
 * through mark_enquiry_unqualified / review_enquiry_unqualified. */
export type EnquiryStatus = 'pending' | 'accepted' | 'unqualified_pending' | 'unqualified' | 'completed';
export type UnqualifiedReason = 'wrong_number' | 'unreachable' | 'fake_info' | 'just_browsing' | 'duplicate' | 'other';
export type EnquiryCategory = 'condo' | 'house_land';

export interface SystemMessage {
  id: string;
  message: string;
  type: SystemMessageType;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

/** Site-wide, blocking maintenance gate — distinct from SystemMessage, which
 * is just a dismissible banner alongside the still-working app. Singleton
 * row (id is always 1). */
export interface MaintenanceSettings {
  id: number;
  is_enabled: boolean;
  title: string;
  message: string;
  image_url: string | null;
  updated_at: string;
}

export interface Profile {
  id: string;
  email: string;
  name: string;
  phone?: string | null;
  role: RoleKey;
  department_code: Department | null;
  status: 'active' | 'inactive';
  avatar_url?: string | null;
  created_at: string;
}

export interface Team {
  id: string;
  name: string;
  department_code: Department;
  manager_id: string | null;
  is_active: boolean;
  created_at: string;
}

export interface TeamMember {
  team_id: string;
  sale_person_id: string;
  added_at: string;
}

export interface Lead {
  id: string;
  name: string;
  phone: string;
  email?: string | null;
  current_location?: string | null;
  interest_type?: string | null;
  property_type?: string | null;
  preferred_project?: string | null;
  budget_range?: string | null;
  purpose?: string | null;
  lead_source?: string | null;
  /** The enquiry this lead was converted from. Server-owned: while set, the
   * database keeps lead_source equal to that enquiry's source. */
  source_enquiry_id?: string | null;
  department_code: Department;
  team_id?: string | null;
  status: LeadStage;
  lead_grade?: LeadGrade | null;
  lead_grade_reason?: string | null;
  owner_id?: string | null;
  created_by?: string | null;
  /** Sale value in MMK — required (with commission_rate) to enter Sold. */
  sale_amount?: number | null;
  /** Company commission, percent 0–100. */
  commission_rate?: number | null;
  /** Company income from the sale — DB-generated from the two above; read-only. */
  commission_amount?: number | null;
  /** When the lead entered Sold — server-stamped; read-only. */
  sold_at?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  next_follow_up_at?: string | null;
  follow_up_state?: FollowUpState;
  remarks?: string | null;
  visit_photo_url?: string | null;
  appointment_photo_url?: string | null;
  created_at: string;
  updated_at: string;
  // Joined convenience fields (populated by some queries, not columns)
  owner_name?: string | null;
}

export interface Enquiry {
  id: string;
  enquiry_no: string;
  name: string;
  phone: string;
  budget?: string | null;
  source?: string | null;
  category?: EnquiryCategory | null;
  /** Picked from Settings → Projects; free text so list edits never rewrite it. */
  preferred_project?: string | null;
  message?: string | null;
  assigned_to: string;
  assigned_by?: string | null;
  status: EnquiryStatus;
  accepted_at?: string | null;
  /** The latest Unqualified request and its review (server-written). */
  unqualified_reason?: UnqualifiedReason | null;
  unqualified_note?: string | null;
  unqualified_requested_by?: string | null;
  unqualified_requested_at?: string | null;
  unqualified_reviewed_by?: string | null;
  unqualified_reviewed_at?: string | null;
  unqualified_review_note?: string | null;
  completed_at?: string | null;
  converted_lead_id?: string | null;
  created_at: string;
  updated_at: string;
  // Joined convenience fields (populated by some queries, not columns)
  assigned_to_name?: string | null;
  assigned_by_name?: string | null;
}

export interface LeadAssignment {
  id: string;
  lead_id: string;
  assigned_to: string;
  assigned_by: string | null;
  note?: string | null;
  assigned_at: string;
}

export interface FollowUp {
  id: string;
  lead_id: string;
  created_by?: string | null;
  type: FollowUpType;
  status: FollowUpStatus;
  notes?: string | null;
  next_follow_up_at?: string | null;
  created_at: string;
}

export interface PipelineHistoryEntry {
  id: string;
  lead_id: string;
  from_stage: LeadStage | null;
  to_stage: LeadStage;
  changed_by?: string | null;
  changed_at: string;
}

export interface Appointment {
  id: string;
  lead_id: string;
  scheduled_by?: string | null;
  scheduled_at: string;
  location?: string | null;
  notes?: string | null;
  status: ApptStatus;
  created_at: string;
}

export type SiteVisit = Omit<Appointment, never>;

export interface Warning {
  id: string;
  lead_id?: string | null;
  issued_to: string;
  issued_by: string;
  reason: WarningReason;
  message?: string | null;
  created_at: string;
}

export interface AppNotification {
  id: string;
  recipient_id: string;
  type: NotificationType;
  title: string;
  body?: string | null;
  related_lead_id?: string | null;
  related_enquiry_id?: string | null;
  is_read: boolean;
  created_at: string;
}

export const LEAD_STAGES: { value: LeadStage; label: string }[] = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'qualified', label: 'Qualified' },
  { value: 'appointment', label: 'Appointment' },
  { value: 'site_visit', label: 'Site Visit' },
  { value: 'negotiation', label: 'Negotiation' },
  { value: 'booking', label: 'Booking' },
  { value: 'sold', label: 'Sold' },
  { value: 'lost', label: 'Lost' },
];

export const FOLLOWUP_TYPES: { value: FollowUpType; label: string }[] = [
  { value: 'phone', label: 'Phone' },
  { value: 'messenger', label: 'Messenger' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'viber', label: 'Viber' },
  { value: 'email', label: 'Email' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'site_visit', label: 'Site Visit' },
];

export const FOLLOWUP_STATUSES: { value: FollowUpStatus; label: string }[] = [
  { value: 'interested', label: 'Interested' },
  { value: 'not_interested', label: 'Not Interested' },
  { value: 'busy', label: 'Busy' },
  { value: 'no_answer', label: 'No Answer' },
  { value: 'call_later', label: 'Call Later' },
  { value: 'site_visit', label: 'Site Visit' },
  { value: 'booking', label: 'Booking' },
  { value: 'lost', label: 'Lost' },
];

export const FOLLOWUP_STATUS_TO_GRADE: Record<FollowUpStatus, LeadGrade> = {
  booking: 'A',
  site_visit: 'A',
  interested: 'B',
  call_later: 'B',
  busy: 'C',
  no_answer: 'C',
  not_interested: 'C',
  lost: 'C',
};

export function getGradeForFollowUpStatus(status: FollowUpStatus): LeadGrade {
  return FOLLOWUP_STATUS_TO_GRADE[status];
}

export const WARNING_REASONS: { value: WarningReason; label: string }[] = [
  { value: 'followup_overdue', label: 'Follow-up Overdue' },
  { value: 'customer_complaint', label: 'Customer Complaint' },
  { value: 'no_activity', label: 'No Activity' },
  { value: 'pipeline_stalled', label: 'Pipeline Stalled' },
  { value: 'missed_appointment', label: 'Missed Appointment' },
];

export const ENQUIRY_STATUSES: { value: EnquiryStatus; label: string }[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'accepted', label: 'Contacted' },
  { value: 'unqualified_pending', label: 'Unqualified – pending review' },
  { value: 'unqualified', label: 'Unqualified' },
  { value: 'completed', label: 'Completed' },
];

export const SYSTEM_MESSAGE_TYPES: { value: SystemMessageType; label: string }[] = [
  { value: 'info', label: 'Info' },
  { value: 'warning', label: 'Warning' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'critical', label: 'Critical' },
];

export const LEAD_GRADES: { value: LeadGrade; label: string }[] = [
  { value: 'A', label: 'Level A (Hot/Ready)' },
  { value: 'B', label: 'Level B (Warm/Considering)' },
  { value: 'C', label: 'Level C (Cold/Inquiring)' },
];

export const INTEREST_TYPES = ['ဝယ်ရန်', 'ငှားရန်', 'ရောင်းရန်'];
export const PROPERTY_TYPES = ['ကွန်ဒို', 'လုံးချင်း', 'တိုက်ခန်း', 'မြေကွက်', 'Commercial Area', 'Hotel'];
export const BUDGET_RANGES = ['သိန်း ၁၀၀၀ အောက်', 'သိန်း ၁၀၀၀ မှ ၃၀၀၀ ကြား', 'သိန်း ၃၀၀၀ မှ ၅၀၀၀ ကြား', 'သိန်း ၅၀၀၀ မှ ၁၀၀၀၀ ကြား', 'သိန်း ၁၀၀၀၀ အထက်'];
export const PURPOSES = ['ကိုယ်တိုင်နေထိုင်ရန်', 'ရင်းနှီးမြှုပ်နှံရန်', 'စီးပွားရေး'];

/** Lead and enquiry sources are one list, managed in Settings → Lead sources
 * (public.enquiry_sources, read via useEnquirySources). These two lists are
 * only the fallback used if that table can't be read — they match its seed. */
export const CONDO_SOURCES = [
  'Condo Channel Facebook',
  'Condo Listing Facebook',
  'PSM Properties Original Facebook',
  'PSM Properties New Facebook',
  'DLM Facebook',
  'BHG Facebook',
  'Property Seeker Facebook',
  'ACTY Facebook',
  'Condo Channel Tiktok',
  'PSM Properties Original Tiktok',
  'Property Seeker Tiktok',
  'ACTY TikTok',
  'Boss Phone',
  'Boss Viber',
  'DLM WalkIn',
  'BHG WalkIn',
  'DLM Hotline',
  'BHG Hotline',
  'House Hotline',
  'Condo Hotline',
  'PTZ Hotline',
  'ACTY Hotline',
  'Production Department',
  'Marketing Department',
  'AI Department',
  'Open Verse',
  'Own Enquiry',
  'From Latt Latt Aung',
  'From Min Pyae',
];
export const HOUSE_LAND_SOURCES = [
  'House&Land Listing',
  'House Channel',
  'PSM Property (BL)',
  'PSM Property',
  'Property Seeker',
  'House Channel Tiktok',
  'PSM Property Tiktok',
  'IMyanmarHouse',
  'Office Ph Call',
  'Boss Ph Call',
  'Boss Viber',
  'Production Department',
  'Marketing Department',
  'AI Department',
  'Open Verse',
  'Own Enquiry',
  'From Latt Latt Aung',
  'From Min Pyae',
];
