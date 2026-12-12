/**
 * Contract shared between the status email panel and its server actions. A
 * `'use server'` module may only export async functions, so the constants and
 * types live here instead.
 */

import type { EquipmentStage } from '@/lib/types'
import type { RecipientKind } from '@/lib/email/status-update'

/** Guard rail on a single send. */
export const MAX_EMAIL_DEVICES = 200

export type StatusEmailDevice = {
  id: string
  internalId: string
  /** "Dell Latitude 7490", or null when neither make nor model is recorded. */
  name: string | null
  stage: EquipmentStage
  /** Last successful status email to this recipient while the device was at its current stage. */
  lastSentAt: string | null
}

export type StatusEmailRecipient = {
  /** Lowercased: the grouping key and the allow-list value sent back on send. */
  email: string
  name: string | null
  kind: RecipientKind
  devices: StatusEmailDevice[]
  subject: string
  text: string
  /** Every device in this email was already reported at its current stage. */
  alreadySent: boolean
}

export type StatusEmailPreview = {
  error: string | null
  recipients: StatusEmailRecipient[]
  skipped: { id: string; internalId: string; reason: string }[]
  bcc: string
  /** Set when EMAIL_OVERRIDE_TO redirects every email (dev testing). */
  overrideTo: string | null
}

export type StatusEmailResult = {
  error: string | null
  message: string | null
  failures: { email: string; error: string }[]
}
