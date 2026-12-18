/**
 * The sponsor / donor status update email. Pure: no I/O, no secrets, so the
 * same text the preview shows is exactly what gets sent.
 *
 * One email per recipient. A sponsor with several laptops in the selection
 * gets a single email listing each one with its own status.
 */

import type { EquipmentStage } from '@/lib/types'

export type RecipientKind = 'sponsor' | 'donor'

/**
 * How each stage reads to a sponsor. `sentence` completes "the laptop you
 * sponsored …"; `short` is the per-laptop status line in a multi-laptop email;
 * `subject` completes "Your laptop …" in a single-laptop subject line.
 * Retired is deliberately absent — that's not news to send in a form email.
 *
 * In practice the email goes out at `shipped`; the other stages are kept so a
 * send at any stage still reads correctly.
 */
export const STATUS_PHRASES: Partial<
  Record<EquipmentStage, { sentence: string; short: string; subject: string }>
> = {
  acquired: {
    sentence: 'has been acquired and will soon be refurbished for a student in Haiti',
    short: 'Acquired, waiting to be refurbished',
    subject: 'is on its way to our workshop',
  },
  received: {
    sentence: 'has arrived at our workshop and is waiting to be refurbished',
    short: 'Received at our workshop',
    subject: 'has arrived at our workshop',
  },
  in_process: {
    sentence: 'is being refurbished and tested by our team',
    short: 'Being refurbished and tested',
    subject: 'is being refurbished',
  },
  ready_for_distribution: {
    sentence: 'has been refurbished and tested, and is ready to ship to Haiti',
    short: 'Ready to ship to Haiti',
    subject: 'is ready to ship to Haiti',
  },
  shipped: {
    sentence: 'has been refurbished, tested and shipped to Haiti',
    short: 'Shipped to Haiti',
    subject: 'is on its way to Haiti',
  },
  in_country: {
    sentence: 'has arrived in Haiti',
    short: 'Arrived in Haiti',
    subject: 'has arrived in Haiti',
  },
  distributed: {
    sentence: 'has been delivered to its new user in Haiti',
    short: 'Delivered in Haiti',
    subject: 'has been delivered in Haiti',
  },
  in_support: {
    sentence: 'is in use in Haiti, and our team is helping keep it running',
    short: 'In use in Haiti',
    subject: 'is in use in Haiti',
  },
}

export function isEmailableStage(stage: EquipmentStage): boolean {
  return stage in STATUS_PHRASES
}

export type TemplateDevice = {
  internalId: string
  stage: EquipmentStage
  make: string | null
  model: string | null
  processor: string | null
  ramGb: number | null
  diskGb: number | null
  diskType: string | null
}

/** "Dell Latitude 7490", or null when neither is recorded. */
export function laptopName(d: TemplateDevice): string | null {
  return [d.make, d.model].filter(Boolean).join(' ') || null
}

function formatDisk(gb: number): string {
  return gb >= 1000 && gb % 1000 === 0 ? `${gb / 1000} TB` : `${gb} GB`
}

/** "Intel Core i5-8350U · 16 GB RAM · 256 GB SSD", or null when nothing is recorded. */
export function laptopSpecs(d: TemplateDevice): string | null {
  const parts: string[] = []
  if (d.processor) parts.push(d.processor)
  if (d.ramGb) parts.push(`${d.ramGb} GB RAM`)
  if (d.diskGb) {
    parts.push(`${formatDisk(d.diskGb)}${d.diskType ? ` ${d.diskType.toUpperCase()}` : ''}`)
  }
  return parts.join(' · ') || null
}

export type BuiltEmail = { subject: string; text: string; html: string }

export function buildStatusUpdateEmail(input: {
  name: string | null
  kind: RecipientKind
  devices: TemplateDevice[]
}): BuiltEmail {
  const { kind, devices } = input
  const multiple = devices.length > 1
  const verb = kind === 'sponsor' ? 'sponsored' : 'donated'
  const gerund = kind === 'sponsor' ? 'sponsoring' : 'donating'
  const greeting = `Dear ${input.name?.trim() || 'friend'},`

  const subject = multiple
    ? `An update on your ${devices.length} laptops`
    : `Your laptop ${STATUS_PHRASES[devices[0].stage]?.subject ?? 'has an update'}`

  const delivered = !multiple && devices[0].stage === 'distributed'
  const intro = multiple
    ? `Thank you again for ${gerund} these laptops. We wanted to let you know where each of them is:`
    : delivered
      ? `This is the update we've been looking forward to sending: the laptop you ${verb} has ` +
        `been delivered to its new user in Haiti. Thank you for making that possible.`
      : `Thank you again for ${gerund} a laptop. We wanted to let you know that it ${
          STATUS_PHRASES[devices[0].stage]?.sentence ?? 'has an update'
        }.`

  // No promise of further form emails: the next news, if any, is a personal
  // note or photo, sent when there's one to share.
  const closing = multiple
    ? 'We hope to be able to share more down the line, perhaps a note or photo from Haiti.'
    : 'We hope to be able to share more about it down the line, perhaps a note or photo from Haiti.'
  const signoff = ['With gratitude,', 'Vince and the Aprann team']

  // ── Plain text ──────────────────────────────────────────
  const textBlocks = devices.map((d) => {
    const lines = [`Laptop ID: ${d.internalId}`]
    const name = laptopName(d)
    const specs = laptopSpecs(d)
    if (name) lines.push(`Laptop: ${name}`)
    if (specs) lines.push(`Specs: ${specs}`)
    if (multiple) lines.push(`Status: ${STATUS_PHRASES[d.stage]?.short ?? d.stage}`)
    return lines.join('\n')
  })

  const text = [greeting, intro, ...textBlocks, closing, signoff.join('\n')].join('\n\n') + '\n'

  // ── HTML ────────────────────────────────────────────────
  const row = (label: string, value: string) =>
    `<tr><td style="padding:2px 12px 2px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${esc(label)}</td>` +
    `<td style="padding:2px 0;color:#111827">${esc(value)}</td></tr>`

  const htmlBlocks = devices
    .map((d) => {
      const name = laptopName(d)
      const specs = laptopSpecs(d)
      const rows = [
        row('Laptop ID', d.internalId),
        name ? row('Laptop', name) : '',
        specs ? row('Specs', specs) : '',
        multiple ? row('Status', STATUS_PHRASES[d.stage]?.short ?? d.stage) : '',
      ].join('')
      return (
        `<table role="presentation" style="margin:0 0 16px;padding:12px 16px;border:1px solid #e5e7eb;` +
        `border-radius:8px;border-collapse:separate;font-size:14px">${rows}</table>`
      )
    })
    .join('')

  const p = (s: string) => `<p style="margin:0 0 16px">${s}</p>`

  const html =
    `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#ffffff">` +
    `<div style="max-width:560px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;` +
    `font-size:15px;line-height:1.5;color:#111827">` +
    p(esc(greeting)) +
    p(esc(intro)) +
    htmlBlocks +
    p(esc(closing)) +
    p(signoff.map(esc).join('<br>')) +
    `</div></body></html>`

  return { subject, text, html }
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
