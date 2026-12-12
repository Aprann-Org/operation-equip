'use client'

import { useState, useTransition } from 'react'
import { STAGE_LABELS } from '@/lib/types'
import { previewStatusEmails, sendStatusEmails } from './email-actions'
import {
  MAX_EMAIL_DEVICES,
  type StatusEmailPreview,
  type StatusEmailResult,
} from './status-email'
import styles from './StatusEmailPanel.module.css'

type Props = {
  ids: string[]
  onClose: () => void
}

function formatSentAt(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Review-then-send for sponsor status emails. Nothing is sent until the
 * button at the bottom is pressed, and only to the recipients still checked.
 *
 * Not a <form>: for super admins it renders next to the batch edit form, and
 * forms can't nest. The actions take plain arguments instead.
 */
export function StatusEmailPanel({ ids, onClose }: Props) {
  const [includeDonors, setIncludeDonors] = useState(false)
  const [preview, setPreview] = useState<StatusEmailPreview | null>(null)
  // The ids the preview was built from — the send uses these, not the live
  // selection, so it always matches what was reviewed.
  const [previewIds, setPreviewIds] = useState<string[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [result, setResult] = useState<StatusEmailResult | null>(null)
  const [loading, startLoading] = useTransition()
  const [sending, startSending] = useTransition()

  function load(donors: boolean) {
    const snapshot = [...ids]
    setResult(null)
    startLoading(async () => {
      const p = await previewStatusEmails(snapshot, donors)
      setPreview(p)
      setPreviewIds(snapshot)
      // People already told this news at this stage start unchecked.
      setChecked(new Set(p.recipients.filter((r) => !r.alreadySent).map((r) => r.email)))
    })
  }

  function send() {
    const approved = Array.from(checked)
    startSending(async () => {
      const r = await sendStatusEmails(previewIds, includeDonors, approved)
      setResult(r)
      // Refresh "last emailed" markers so a second click can't double-send blindly.
      if (r.message) {
        const p = await previewStatusEmails(previewIds, includeDonors)
        setPreview(p)
        setChecked(new Set(p.recipients.filter((x) => !x.alreadySent).map((x) => x.email)))
      }
    })
  }

  function toggle(email: string) {
    setChecked((prev) => {
      const next = new Set(prev)
      if (next.has(email)) next.delete(email)
      else next.add(email)
      return next
    })
  }

  const stale = preview !== null && (ids.length !== previewIds.length || ids.some((id) => !previewIds.includes(id)))
  const tooMany = ids.length > MAX_EMAIL_DEVICES
  const recipients = preview?.recipients ?? []
  const checkedCount = recipients.filter((r) => checked.has(r.email)).length
  // A config error still returns a full preview; a planning error returns none.
  const canSend = !!preview && !preview.error && !stale && checkedCount > 0

  return (
    <section className={styles.panel} aria-label="Email sponsors">
      <div className={styles.header}>
        <h2 className={styles.title}>Email status update</h2>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={sending}>
          Close
        </button>
      </div>

      <p className={styles.hint}>
        Sends each sponsor one email with the current status of their laptops from this selection.
        You can review every email before anything is sent.
      </p>

      <div className={styles.controls}>
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={includeDonors}
            onChange={(e) => {
              setIncludeDonors(e.target.checked)
              if (preview) load(e.target.checked)
            }}
            disabled={loading || sending}
          />
          Also email donor organization contacts
        </label>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => load(includeDonors)}
          disabled={loading || sending || tooMany || !ids.length}
        >
          {loading ? 'Loading…' : preview ? 'Refresh preview' : `Preview emails for ${ids.length} device${ids.length !== 1 ? 's' : ''}`}
        </button>
      </div>

      {tooMany && (
        <p className="form-error">Select at most {MAX_EMAIL_DEVICES} devices to email at a time.</p>
      )}
      {stale && (
        <p className={styles.warning}>The selection has changed since this preview — refresh it before sending.</p>
      )}
      {preview?.error && <p className="form-error">{preview.error}</p>}
      {preview?.overrideTo && (
        <p className={styles.warning}>
          Test mode: EMAIL_OVERRIDE_TO is set, so every email will go to {preview.overrideTo} instead of the
          recipient.
        </p>
      )}

      {preview && !loading && (
        <>
          {recipients.length === 0 ? (
            <p className={styles.empty}>No one to email for these devices.</p>
          ) : (
            <ul className={styles.recipients}>
              {recipients.map((r) => (
                <li key={r.email} className={styles.recipient}>
                  <label className={styles.recipientHead}>
                    <input
                      type="checkbox"
                      checked={checked.has(r.email)}
                      onChange={() => toggle(r.email)}
                      disabled={sending}
                    />
                    <span className={styles.recipientName}>{r.name ?? r.email}</span>
                    {r.name && <span className={styles.recipientEmail}>{r.email}</span>}
                    <span className={styles.kind}>{r.kind === 'sponsor' ? 'Sponsor' : 'Donor contact'}</span>
                  </label>

                  <ul className={styles.devices}>
                    {r.devices.map((d) => (
                      <li key={d.id}>
                        <a href={`/equipment/${d.id}`} target="_blank" rel="noopener" className="table-link">
                          {d.internalId}
                        </a>
                        {d.name && <span className={styles.deviceName}> {d.name}</span>}
                        {' · '}
                        <span className={`badge badge-${d.stage}`}>{STAGE_LABELS[d.stage]}</span>
                        {d.lastSentAt && (
                          <span className={styles.sentNote}>
                            already emailed at this stage on {formatSentAt(d.lastSentAt)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>

                  <details className={styles.emailPreview}>
                    <summary>Preview: {r.subject}</summary>
                    <pre className={styles.emailBody}>{r.text}</pre>
                  </details>
                </li>
              ))}
            </ul>
          )}

          {preview.skipped.length > 0 && (
            <details className={styles.skipped}>
              <summary>
                {preview.skipped.length} device{preview.skipped.length !== 1 ? 's' : ''} won’t be emailed
              </summary>
              <ul>
                {preview.skipped.map((s) => (
                  <li key={s.id}>
                    <a href={`/equipment/${s.id}`} target="_blank" rel="noopener" className="table-link">
                      {s.internalId}
                    </a>{' '}
                    — {s.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {result?.error && <p className="form-error">{result.error}</p>}
          {result?.message && <p className={styles.success} aria-live="polite">{result.message}</p>}
          {result?.failures.length ? (
            <ul className={styles.failures}>
              {result.failures.map((f) => (
                <li key={f.email}>
                  {f.email}: {f.error}
                </li>
              ))}
            </ul>
          ) : null}

          {recipients.length > 0 && (
            <div className={styles.footer}>
              <span className={styles.bcc}>Each email is BCC’d to {preview.bcc}.</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={send} disabled={!canSend || sending}>
                {sending ? 'Sending…' : `Send ${checkedCount} email${checkedCount !== 1 ? 's' : ''}`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
