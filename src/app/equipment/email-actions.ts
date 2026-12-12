'use server'

import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { getCurrentUserContext } from '@/lib/auth'
import { ALWAYS_BCC, canSendEmails, getEmailConfig, sendEmail } from '@/lib/email/sendgrid'
import {
  buildStatusUpdateEmail,
  isEmailableStage,
  laptopName,
  type RecipientKind,
  type TemplateDevice,
} from '@/lib/email/status-update'
import type { EquipmentStage } from '@/lib/types'
import {
  MAX_EMAIL_DEVICES,
  type StatusEmailPreview,
  type StatusEmailRecipient,
  type StatusEmailResult,
} from './status-email'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Deliberately loose — SendGrid does the real validation; this just keeps
// obvious junk ("n/a", "call him") out of the request.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type DeviceRow = {
  id: string
  organization_id: string
  internal_id: string
  stage: EquipmentStage
  make: string | null
  model: string | null
  processor: string | null
  ram_gb: number | null
  disk_capacity_gb: number | null
  specs: Record<string, unknown> | null
  sponsor_name: string | null
  sponsor_email: string | null
  donor_org: { name: string; key_contact_name: string | null; key_contact_email: string | null } | null
}

type PlannedRecipient = StatusEmailRecipient & {
  html: string
  rows: DeviceRow[]
}

type Plan = {
  error: string | null
  recipients: PlannedRecipient[]
  skipped: StatusEmailPreview['skipped']
}

async function authorize(): Promise<{ userId: string } | { error: string }> {
  const ctx = await getCurrentUserContext()
  if (!ctx) return { error: 'Not authenticated' }
  // Server Actions are reachable by direct POST, so the role is re-checked
  // here rather than relying on the UI having hidden the button.
  // Beta: an explicit allow-list of accounts, not a role.
  if (!canSendEmails(ctx.email)) {
    return { error: 'Sponsor emails are in beta and limited to specific accounts' }
  }
  return { userId: ctx.userId }
}

function cleanIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return []
  return Array.from(new Set(ids.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v))))
}

function toTemplateDevice(r: DeviceRow): TemplateDevice {
  const diskType = r.specs?.disk_type
  return {
    internalId: r.internal_id,
    stage: r.stage,
    make: r.make,
    model: r.model,
    processor: r.processor,
    ramGb: r.ram_gb,
    diskGb: r.disk_capacity_gb,
    diskType: typeof diskType === 'string' ? diskType : null,
  }
}

/**
 * Works out who gets which email. Run for the preview and again, from
 * scratch, on send — the client only ever sends back device ids and an
 * allow-list of addresses, never email content.
 */
async function plan(ids: string[], includeDonors: boolean): Promise<Plan> {
  const empty = { recipients: [], skipped: [] }
  if (!ids.length) return { error: 'No equipment selected', ...empty }
  if (ids.length > MAX_EMAIL_DEVICES) {
    return { error: `Select at most ${MAX_EMAIL_DEVICES} devices at a time`, ...empty }
  }

  const supabase = await createClient()
  const [{ data, error }, { data: logs, error: logError }] = await Promise.all([
    supabase
      .from('equipment')
      .select(`
        id, organization_id, internal_id, stage, make, model, processor,
        ram_gb, disk_capacity_gb, specs, sponsor_name, sponsor_email,
        donor_org:organizations!donor_organization_id ( name, key_contact_name, key_contact_email )
      `)
      .in('id', ids)
      .order('internal_id'),
    supabase
      .from('email_log')
      .select('equipment_id, recipient_email, stage, sent_at')
      .in('equipment_id', ids)
      .eq('template', 'status_update')
      .eq('status', 'sent'),
  ])

  if (error) return { error: error.message, ...empty }
  if (logError) return { error: logError.message, ...empty }
  const rows = (data ?? []) as unknown as DeviceRow[]
  if (!rows.length) return { error: 'No matching equipment found', ...empty }

  // Latest successful send per device + address + stage.
  const lastSent = new Map<string, string>()
  for (const l of logs ?? []) {
    const key = `${l.equipment_id}|${l.recipient_email.toLowerCase()}|${l.stage}`
    const prev = lastSent.get(key)
    if (!prev || l.sent_at > prev) lastSent.set(key, l.sent_at)
  }

  const groups = new Map<string, { email: string; name: string | null; kind: RecipientKind; rows: DeviceRow[] }>()
  const skipped: Plan['skipped'] = []

  function add(email: string, name: string | null, kind: RecipientKind, row: DeviceRow) {
    const key = email.toLowerCase()
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { email: key, name, kind, rows: [row] })
      return
    }
    if (!g.rows.some((r) => r.id === row.id)) g.rows.push(row)
    g.name ??= name
    // Someone who is both a sponsor and a donor contact is thanked as a sponsor.
    if (kind === 'sponsor') g.kind = 'sponsor'
  }

  for (const row of rows) {
    if (!isEmailableStage(row.stage)) {
      skipped.push({ id: row.id, internalId: row.internal_id, reason: 'Retired — not emailed' })
      continue
    }

    let added = false
    const sponsorEmail = row.sponsor_email?.trim()
    if (sponsorEmail && EMAIL_RE.test(sponsorEmail)) {
      add(sponsorEmail, row.sponsor_name?.trim() || null, 'sponsor', row)
      added = true
    }

    const donorEmail = row.donor_org?.key_contact_email?.trim()
    if (includeDonors && donorEmail && EMAIL_RE.test(donorEmail)) {
      add(donorEmail, row.donor_org?.key_contact_name?.trim() || null, 'donor', row)
      added = true
    }

    if (!added) {
      skipped.push({
        id: row.id,
        internalId: row.internal_id,
        reason: sponsorEmail
          ? `Sponsor email "${sponsorEmail}" doesn't look valid`
          : includeDonors
            ? 'No sponsor email or donor contact email'
            : 'No sponsor email',
      })
    }
  }

  const recipients: PlannedRecipient[] = Array.from(groups.values())
    .sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email))
    .map((g) => {
      const built = buildStatusUpdateEmail({
        name: g.name,
        kind: g.kind,
        devices: g.rows.map(toTemplateDevice),
      })
      const devices = g.rows.map((r) => ({
        id: r.id,
        internalId: r.internal_id,
        name: laptopName(toTemplateDevice(r)),
        stage: r.stage,
        lastSentAt: lastSent.get(`${r.id}|${g.email}|${r.stage}`) ?? null,
      }))
      return {
        email: g.email,
        name: g.name,
        kind: g.kind,
        devices,
        subject: built.subject,
        text: built.text,
        html: built.html,
        alreadySent: devices.every((d) => d.lastSentAt !== null),
        rows: g.rows,
      }
    })

  return { error: null, recipients, skipped }
}

export async function previewStatusEmails(
  ids: string[],
  includeDonors: boolean
): Promise<StatusEmailPreview> {
  const base = { recipients: [], skipped: [], bcc: ALWAYS_BCC, overrideTo: null }
  const auth = await authorize()
  if ('error' in auth) return { ...base, error: auth.error }

  const { config, error: configError } = getEmailConfig()
  const p = await plan(cleanIds(ids), !!includeDonors)
  if (p.error) return { ...base, error: p.error }

  return {
    // Still show the preview when unconfigured, so the wording can be checked.
    error: configError,
    // Strip the server-only fields before they cross to the client.
    recipients: p.recipients.map((r) => ({
      email: r.email,
      name: r.name,
      kind: r.kind,
      devices: r.devices,
      subject: r.subject,
      text: r.text,
      alreadySent: r.alreadySent,
    })),
    skipped: p.skipped,
    bcc: ALWAYS_BCC,
    overrideTo: config?.overrideTo ?? null,
  }
}

/**
 * Sends one email per approved recipient and logs one email_log row per
 * device in it. `approvedEmails` is an allow-list: a recipient the preview
 * didn't show (say, a sponsor email edited in the meantime) is never mailed.
 */
export async function sendStatusEmails(
  ids: string[],
  includeDonors: boolean,
  approvedEmails: string[]
): Promise<StatusEmailResult> {
  const auth = await authorize()
  if ('error' in auth) return { error: auth.error, message: null, failures: [] }

  const { config, error: configError } = getEmailConfig()
  if (!config) return { error: configError, message: null, failures: [] }

  const approved = new Set(
    (Array.isArray(approvedEmails) ? approvedEmails : [])
      .filter((e): e is string => typeof e === 'string')
      .map((e) => e.toLowerCase())
  )
  if (!approved.size) return { error: 'No recipients selected', message: null, failures: [] }

  const p = await plan(cleanIds(ids), !!includeDonors)
  if (p.error) return { error: p.error, message: null, failures: [] }

  const toSend = p.recipients.filter((r) => approved.has(r.email))
  if (!toSend.length) {
    return { error: 'None of the selected recipients are on these devices any more', message: null, failures: [] }
  }

  const supabase = await createClient()
  const failures: StatusEmailResult['failures'] = []
  let sent = 0
  let logWarning = ''

  // Sequential: volumes are small, and it keeps well clear of rate limits.
  for (const r of toSend) {
    const result = await sendEmail(config, {
      to: { email: r.email, name: r.name },
      subject: r.subject,
      text: r.text,
      html: r.html,
      categories: ['status_update'],
    })

    if (result.ok) sent++
    else failures.push({ email: r.email, error: result.error })

    const { error: logError } = await supabase.from('email_log').insert(
      r.rows.map((row) => ({
        organization_id: row.organization_id,
        equipment_id: row.id,
        template: 'status_update',
        stage: row.stage,
        recipient_email: r.email,
        recipient_name: r.name,
        recipient_kind: r.kind,
        subject: r.subject,
        status: result.ok ? 'sent' : 'failed',
        error: result.ok ? null : result.error,
        provider_message_id: result.ok ? result.messageId : null,
        sent_by_user_id: auth.userId,
      }))
    )
    if (logError && !logWarning) logWarning = ` The send log could not be written: ${logError.message}`
  }

  revalidatePath('/equipment/[id]', 'page')

  const parts = [`Sent ${sent} email${sent !== 1 ? 's' : ''}.`]
  if (failures.length) parts.push(`${failures.length} failed.`)
  if (config.overrideTo) parts.push(`(Test mode: all delivered to ${config.overrideTo}.)`)

  return {
    error: sent === 0 ? 'No emails were sent.' : null,
    message: parts.join(' ') + logWarning,
    failures,
  }
}
