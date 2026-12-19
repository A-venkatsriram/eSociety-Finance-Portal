export const PAYMENT_MODES = ['UPI', 'BANK_TRANSFER', 'CASH', 'CHEQUE', 'CARD'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const PAYMENT_MODE_LABELS: Record<PaymentMode, string> = {
  UPI: 'UPI',
  BANK_TRANSFER: 'Bank transfer',
  CASH: 'Cash',
  CHEQUE: 'Cheque',
  CARD: 'Card',
};

export const EXPENSE_CATEGORIES = [
  'Security Services',
  'Housekeeping',
  'Repairs & Maintenance',
  'Utilities',
  'Landscaping',
  'Professional Fees',
  'Community Events',
  'Compliance & Audit',
  'Insurance',
  'Staff Salaries',
  'Other',
] as const;

export const ACTIVITY_CATEGORIES = [
  'Repairs & Maintenance',
  'Security',
  'Housekeeping',
  'Landscaping',
  'Community Events',
  'Compliance',
  'Utilities',
  'Amenities',
  'Other',
] as const;

export const OCCUPANCY_TYPES = ['OWNER', 'TENANT'] as const;
export type OccupancyType = (typeof OCCUPANCY_TYPES)[number];

export const DEFAULT_SETTINGS: Record<string, string> = {
  society_name: 'Green Meadows Residency',
  monthly_maintenance_paise: '1130000',
  corpus_funds_paise: '120000000',
  cash_in_hand_paise: '35000000',
  planned_annual_expenses_paise: '480000000',
  fine_paise: '10000',
  due_day: '10',
  reminder_start_day: '5',
  reminder_end_day: '10',
  financial_year_start_month: '4',
  currency: 'INR',
};

export interface NumericSettings {
  society_name: string;
  monthly_maintenance_paise: number;
  corpus_funds_paise: number;
  cash_in_hand_paise: number;
  planned_annual_expenses_paise: number;
  fine_paise: number;
  due_day: number;
  reminder_start_day: number;
  reminder_end_day: number;
  financial_year_start_month: number;
}
