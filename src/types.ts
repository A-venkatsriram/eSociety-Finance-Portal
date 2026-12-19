export type Role = 'ADMIN' | 'MAKER' | 'CHECKER';

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  role: Role;
}

export interface User extends AuthUser {
  email: string;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Settings {
  society_name: string;
  monthly_maintenance_paise: number;
  fine_paise: number;
  due_day: number;
  reminder_start_day: number;
  reminder_end_day: number;
  financial_year_start_month: number;
  currency: string;
}

export interface Family {
  id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  email: string;
  phone: string;
  members_count: number;
  occupancy: 'OWNER' | 'TENANT';
  move_in_date: string | null;
  billing_start_period: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface FamiliesResponse {
  families: Family[];
  total: number;
  active: number;
}

export type DueStatus = 'PENDING' | 'PARTIAL' | 'PAID' | 'OVERDUE';

export interface DueRow {
  id: number;
  family_id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  period: string;
  base_amount_paise: number;
  due_date: string;
  fine_paise: number;
  total_payable_paise: number;
  paid_paise: number;
  base_paid_paise: number;
  fine_paid_paise: number;
  balance_paise: number;
  status: DueStatus;
  last_payment_date: string | null;
  days_overdue: number;
  reminders_sent: number;
}

export interface DuesSummary {
  families: number;
  paid_families: number;
  defaulter_families: number;
  pending_families: number;
  partial_families: number;
  base_billed_paise: number;
  fines_paise: number;
  total_billed_paise: number;
  collected_paise: number;
  base_collected_paise: number;
  fine_collected_paise: number;
  outstanding_paise: number;
  collection_rate_pct: number;
}

export interface ReminderWindow {
  startDay: number;
  endDay: number;
  openToday: boolean;
}

export interface MaintenanceResponse {
  period: string;
  period_label: string;
  month_long_label: string;
  due_date: string;
  due_date_label: string;
  fine_paise: number;
  rows: DueRow[];
  summary: DuesSummary;
  reminder_window: ReminderWindow;
}

export interface ReminderView {
  id: number;
  due_id: number;
  family_id: number;
  unit_no: string;
  family_name: string;
  period: string;
  reminder_date: string;
  recipient_masked: string;
  channel: string;
  status: 'SENT' | 'LOGGED' | 'FAILED';
  subject: string;
  body: string;
  error: string | null;
  created_at: string;
}

export interface RemindersResponse {
  period: string;
  reminders: ReminderView[];
  reminder_window: ReminderWindow;
}

export interface RecordedPayment {
  id: number;
  receipt_no: string;
  due_id: number;
  family_id: number;
  unit_no: string;
  family_name: string;
  period: string;
  amount_paise: number;
  base_component_paise: number;
  fine_component_paise: number;
  paid_on: string;
  mode: string;
  reference: string | null;
  notes: string | null;
  created_at: string;
  due: DueRow;
}

export interface ReminderRunResult {
  skipped: boolean;
  reason?: string;
  period: string;
  date: string;
  eligible: number;
  reminders_created: number;
  sent: number;
  logged: number;
  failed: number;
  skipped_existing: number;
}

export type ActivityStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'REJECTED'
  | 'CANCELLED';

export interface Activity {
  id: number;
  title: string;
  description: string | null;
  category: string;
  type: 'COST' | 'NON_COST';
  estimated_cost_paise: number;
  actual_cost_paise: number;
  vendor: string | null;
  planned_start: string | null;
  planned_end: string | null;
  status: ActivityStatus;
  progress_note: string | null;
  created_by: number;
  created_by_name: string | null;
  approved_by: number | null;
  approved_by_name: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
  committed_paise: number;
  paid_paise: number;
}

export type PaymentRequestStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'PAID' | 'CANCELLED';

export interface PaymentRequest {
  id: number;
  request_no: string;
  activity_id: number | null;
  activity_title: string | null;
  vendor_name: string;
  invoice_no: string;
  invoice_date: string;
  invoice_amount_paise: number;
  request_amount_paise: number;
  category: string;
  description: string | null;
  due_date: string | null;
  status: PaymentRequestStatus;
  paid_at: string | null;
  payment_reference: string | null;
  payment_mode: string | null;
  created_by_name: string | null;
  approved_by_name: string | null;
  paid_by_name: string | null;
  created_by: number;
  approved_by: number | null;
  approved_at: string | null;
  rejection_reason: string | null;
  paid_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentRequestsResponse {
  requests: PaymentRequest[];
  pending_summary: { count: number; total_paise: number };
}

export interface BudgetSnapshot {
  active_families: number;
  corpus_funds_paise: number;
  cash_in_hand_paise: number;
  planned_annual_expenses_paise: number;
  available_funds_paise: number;
  funding_gap_paise: number;
  monthly_requirement_paise: number;
  raw_per_family_paise: number;
  suggested_monthly_paise: number;
  current_monthly_paise: number;
  formula_note: string;
}

export interface DashboardPayload {
  as_of: string;
  period: string;
  period_label: string;
  society_name: string;
  maintenance: DuesSummary;
  details: { paid_paise: number; pending_paise: number; fine_collected_paise: number };
  financial: {
    fy: string;
    fy_start_date: string;
    fy_end_date: string;
    fy_income_paise: number;
    fy_spending_paise: number;
    fy_net_paise: number;
    planned_annual_paise: number;
    plan_utilization_pct: number;
  };
  pending_approvals: {
    payment_requests: number;
    payment_requests_paise: number;
    activities: number;
    total_items: number;
  };
  trend: Array<{ period: string; label: string; collected_paise: number; spent_paise: number }>;
  spending_by_category: Array<{ category: string; total_paise: number; count: number; share_pct: number }>;
  recent_payments: Array<{
    id: number;
    receipt_no: string;
    paid_on: string;
    unit_no: string;
    family_name: string;
    period: string;
    amount_paise: number;
    mode: string;
  }>;
  top_defaulters: Array<{
    family_id: number;
    unit_no: string;
    family_name: string;
    balance_paise: number;
    days_overdue: number;
    period: string;
  }>;
  upcoming_payables: Array<{
    id: number;
    request_no: string;
    vendor_name: string;
    category: string;
    due_date: string | null;
    request_amount_paise: number;
    status: PaymentRequestStatus;
  }>;
  activities_summary: { pending_approval: number; approved: number; in_progress: number; completed: number };
}

export interface InwardPaymentRow {
  id: number;
  receipt_no: string;
  paid_on: string;
  family_id: number;
  unit_no: string;
  family_name: string;
  period: string;
  amount_paise: number;
  base_component_paise: number;
  fine_component_paise: number;
  mode: string;
  reference: string | null;
  notes: string | null;
}

export interface InwardReport {
  from: string;
  to: string;
  family_id: number | null;
  rows: InwardPaymentRow[];
  totals: { count: number; amount_paise: number; base_paise: number; fine_paise: number };
}

export interface DefaulterRow {
  family_id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  due_months: number;
  on_time_months: number;
  delayed_months: number;
  delayed_paid_months: number;
  currently_unpaid_delayed_months: number;
  total_delay_days: number;
  max_delay_days: number;
  avg_delay_days: number;
  fines_paise: number;
  outstanding_paise: number;
  delay_rate_pct: number;
  last_delayed_period: string;
}

export interface DefaultersReport {
  from: string;
  to: string;
  as_of: string;
  rows: DefaulterRow[];
  summary: {
    families_with_delays: number;
    chronic_families: number;
    total_delayed_months: number;
    total_fines_paise: number;
    total_outstanding_paise: number;
  };
}

export interface SpendingRequestRow {
  id: number;
  request_no: string;
  vendor_name: string;
  invoice_no: string;
  invoice_date: string;
  invoice_amount_paise: number;
  request_amount_paise: number;
  category: string;
  description: string | null;
  activity_id: number | null;
  activity_title: string | null;
  status: PaymentRequestStatus;
  due_date: string | null;
  paid_at: string | null;
  payment_reference: string | null;
  payment_mode: string | null;
  created_by_name: string | null;
  approved_by_name: string | null;
  paid_by_name: string | null;
}

export interface CategorySpend {
  category: string;
  total_paise: number;
  count: number;
  share_pct: number;
}

export interface YearlySpendingReport {
  fy: string;
  start_date: string;
  end_date: string;
  effective_end_date: string;
  is_current: boolean;
  as_of: string;
  total_spent_paise: number;
  paid_count: number;
  categories: CategorySpend[];
  months: Array<{ period: string; label: string; total_paise: number }>;
  requests: SpendingRequestRow[];
  approved_unpaid_paise: number;
  approved_unpaid_count: number;
  pending_approval_paise: number;
  pending_approval_count: number;
}

export interface YoyRow {
  fy: string;
  start_date: string;
  end_date: string;
  is_current: boolean;
  period_label: string;
  total_paise: number;
  comparison_period_label: string;
  comparison_paise: number;
  change_paise: number;
  change_pct: number | null;
  direction: 'up' | 'down' | 'flat';
}

export interface YoyReport {
  years: number;
  as_of: string;
  rows: YoyRow[];
  note: string;
}

export interface MonthlyPayablesReport {
  month: string;
  month_label: string;
  start_date: string;
  end_date: string;
  rows: SpendingRequestRow[];
  categories: Array<{
    category: string;
    total_paise: number;
    paid_paise: number;
    unpaid_paise: number;
    count: number;
  }>;
  totals: {
    total_paise: number;
    paid_paise: number;
    approved_unpaid_paise: number;
    pending_paise: number;
    count: number;
    paid_count: number;
    approved_count: number;
    pending_count: number;
  };
}

export interface AuditLog {
  id: number;
  user_id: number | null;
  username: string | null;
  full_name: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
  details: string | null;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface AuditResponse {
  logs: AuditLog[];
  total: number;
  limit: number;
  offset: number;
  actions: string[];
}
