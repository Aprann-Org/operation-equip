/**
 * Minimal SendGrid v3 client: one fetch to /mail/send, no SDK.
 *
 * Server-only — reads SENDGRID_API_KEY. Import it from Server Actions or
 * Route Handlers, never from a Client Component.
 *
 * Env:
 *   SENDGRID_API_KEY    API key with Mail Send permission (required)
 *   EMAIL_FROM_ADDRESS  A sender verified in SendGrid (required)
 *   EMAIL_FROM_NAME     Display name, defaults to "Aprann"
 *   EMAIL_REPLY_TO      Optional Reply-To address
 *   EMAIL_OVERRIDE_TO   Dev safety valve: when set, every email goes here
 *                       instead of its real recipient (subject is tagged)
 */

/** Every outgoing email is BCC'd here, for now. */
export const ALWAYS_BCC = 'vince@aprann.org'

/**
 * Beta: only these signed-in accounts may preview or send sponsor emails,
 * whatever their role. Add addresses here to open it up.
 */
export const EMAIL_SENDERS = ['vince@aprann.org']

export function canSendEmails(email: string | null | undefined): boolean {
  return !!email && EMAIL_SENDERS.includes(email.trim().toLowerCase())
}

const SENDGRID_URL = 'https://api.sendgrid.com/v3/mail/send'

export type EmailConfig = {
  apiKey: string
  fromAddress: string
  fromName: string
  replyTo: string | null
  overrideTo: string | null
}

/** Returns the config, or a human-readable reason sending isn't set up. */
export function getEmailConfig(): { config: EmailConfig; error: null } | { config: null; error: string } {
  const apiKey = process.env.SENDGRID_API_KEY?.trim()
  const fromAddress = process.env.EMAIL_FROM_ADDRESS?.trim()
  const missing = [!apiKey && 'SENDGRID_API_KEY', !fromAddress && 'EMAIL_FROM_ADDRESS'].filter(Boolean)
  if (missing.length) {
    return { config: null, error: `Email is not configured: set ${missing.join(' and ')} in .env.local` }
  }
  return {
    config: {
      apiKey: apiKey!,
      fromAddress: fromAddress!,
      fromName: process.env.EMAIL_FROM_NAME?.trim() || 'Aprann',
      replyTo: process.env.EMAIL_REPLY_TO?.trim() || null,
      overrideTo: process.env.EMAIL_OVERRIDE_TO?.trim() || null,
    },
    error: null,
  }
}

export type OutgoingEmail = {
  to: { email: string; name?: string | null }
  subject: string
  text: string
  html: string
  /** SendGrid categories, for filtering in its activity feed. */
  categories?: string[]
}

export type SendResult = { ok: true; messageId: string | null } | { ok: false; error: string }

export async function sendEmail(config: EmailConfig, email: OutgoingEmail): Promise<SendResult> {
  const to = config.overrideTo
    ? { email: config.overrideTo, name: email.to.name ?? undefined }
    : { email: email.to.email, name: email.to.name ?? undefined }
  const subject = config.overrideTo ? `[TEST → ${email.to.email}] ${email.subject}` : email.subject

  // SendGrid rejects a request where one address appears in both To and Bcc.
  const bcc = to.email.toLowerCase() === ALWAYS_BCC.toLowerCase() ? [] : [{ email: ALWAYS_BCC }]

  const body = {
    personalizations: [{ to: [to], ...(bcc.length ? { bcc } : {}) }],
    from: { email: config.fromAddress, name: config.fromName },
    ...(config.replyTo ? { reply_to: { email: config.replyTo } } : {}),
    subject,
    content: [
      { type: 'text/plain', value: email.text },
      { type: 'text/html', value: email.html },
    ],
    ...(email.categories?.length ? { categories: email.categories } : {}),
  }

  let res: Response
  try {
    res = await fetch(SENDGRID_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
    })
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Network error contacting SendGrid' }
  }

  if (res.ok) return { ok: true, messageId: res.headers.get('x-message-id') }

  // Error bodies look like { errors: [{ message, field }] }
  let detail = `${res.status} ${res.statusText}`
  try {
    const json = (await res.json()) as { errors?: { message?: string }[] }
    const messages = json.errors?.map((e) => e.message).filter(Boolean)
    if (messages?.length) detail = `${res.status}: ${messages.join('; ')}`
  } catch {
    // Non-JSON error body — the status line will do.
  }
  return { ok: false, error: detail }
}
