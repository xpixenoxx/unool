/**
 * Canonical Corporate, Non-GST & Tax Compliance Configuration
 *
 * Dual-match naming satisfies Companies Act §12(3)(c) ("Pixenox Solutions Private Limited")
 * while remaining consistent with Meta Business Info ("operating as Pixenox Solutions").
 */

export const LEGAL_ENTITY_FULL = 'Pixenox Solutions Private Limited' as const;
export const LEGAL_ENTITY_TRADE = 'Pixenox Solutions' as const;
export const LEGAL_ENTITY_DUAL = 'Pixenox Solutions Private Limited (operating as Pixenox Solutions)' as const;

export const LEGAL_CIN_DISPLAY =
  process.env.NEXT_PUBLIC_COMPANY_CIN?.trim() ||
  'Corporate Identification Number (CIN) registered under the Companies Act, 2013 — MCA India';

export const LEGAL_REGISTERED_OFFICE =
  'Prathipadu, Kakinada District, Andhra Pradesh, India' as const;

/**
 * Exempt below ₹20,00,000 aggregate FY turnover under Notification No. 10/2017–Integrated Tax (Rate).
 * Flip to `true` only after GST REG-01 registration & GSTIN activation.
 */
export const GST_ENABLED = false as const;

export const GST_MANDATORY_THRESHOLD_INR = 2_000_000 as const;
export const GST_READINESS_ALERT_INR = 1_600_000 as const;

export const GST_EXEMPTION_NOTE =
  '0% GST collected today: supplier currently exempt below ₹20,00,000 aggregate financial-year turnover under Notification No. 10/2017–Integrated Tax (Rate). Receipts are issued as Commercial Invoices / Bills of Supply; statutory GST Tax Invoices activate automatically upon GSTIN registration.';

export function getInvoiceDocumentLabel(): string {
  return GST_ENABLED ? 'Tax Invoice' : 'Commercial Invoice / Bill of Supply';
}
