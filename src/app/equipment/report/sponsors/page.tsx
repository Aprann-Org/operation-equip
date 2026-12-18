import type { Metadata } from 'next'
import Link from 'next/link'
import { createClient } from '@/utils/supabase/server'
import { STAGE_LABELS, type EquipmentStage } from '@/lib/types'
import { formatDate } from '../../table-config'
import { MAX_REPORT_ROWS } from '../config'
import { ReportActions } from '../ReportActions'
import { parseIds, toCsv } from '../report-utils'
import shared from '../page.module.css'
import styles from './page.module.css'

export const metadata: Metadata = {
  title: 'Sponsorship Report · Operation Equip',
}

type EquipmentRow = {
  id: string
  internal_id: string
  make: string | null
  model: string | null
  stage: EquipmentStage
  sponsor_name: string | null
  sponsor_email: string | null
  source_detail: string | null
  date_received: string | null
  date_sent: string | null
  date_delivered: string | null
  donor_org: { name: string } | null
  destination_org: { name: string } | null
  equipment_type: { name: string } | null
}

type LogRow = {
  equipment_id: string
  recipient_email: string
  recipient_kind: 'sponsor' | 'donor'
  stage: EquipmentStage
  status: 'sent' | 'failed'
  sent_at: string
}

type EmailSummary = {
  /** Successful sends, any recipient. */
  sentCount: number
  last: LogRow | null
  /** A failed attempt newer than the last successful send. */
  failedSince: LogRow | null
  /** Emailed, but the device has moved stage since, so the sponsor hasn't heard the latest. */
  stale: boolean
}

type Device = {
  id: string
  internalId: string
  typeName: string
  name: string | null
  stage: EquipmentStage
  donorName: string | null
  sourceDetail: string | null
  destName: string | null
  dateReceived: string | null
  dateSent: string | null
  dateDelivered: string | null
  email: EmailSummary
}

type Group = {
  key: string
  sponsorName: string | null
  sponsorEmail: string | null
  devices: Device[]
}

const NO_SPONSOR = '__none__'

function summarizeEmails(logs: LogRow[], currentStage: EquipmentStage): EmailSummary {
  const sent = logs.filter((l) => l.status === 'sent')
  const last = sent.reduce<LogRow | null>((max, l) => (!max || l.sent_at > max.sent_at ? l : max), null)
  const failedSince = logs
    .filter((l) => l.status === 'failed' && (!last || l.sent_at > last.sent_at))
    .reduce<LogRow | null>((max, l) => (!max || l.sent_at > max.sent_at ? l : max), null)
  return {
    sentCount: sent.length,
    last,
    failedSince,
    stale: !!last && last.stage !== currentStage,
  }
}

export default async function SponsorReportPage({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string | string[] }>
}) {
  const params = await searchParams
  const requested = parseIds(params.ids)
  const ids = requested.slice(0, MAX_REPORT_ROWS)

  if (!ids.length) {
    return (
      <div className="page-container">
        <div className="card">
          <div className="empty-state">
            <span className="empty-icon">🤝</span>
            <span>No devices selected. Tick some rows on the equipment list, then choose “Sponsor report”.</span>
            <Link href="/equipment" className="btn btn-primary btn-sm" style={{ marginTop: 8 }}>
              Back to equipment
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const supabase = await createClient()

  const [{ data, error }, { data: logData, error: logError }] = await Promise.all([
    supabase
      .from('equipment')
      .select(`
        id, internal_id, make, model, stage, sponsor_name, sponsor_email, source_detail,
        date_received, date_sent, date_delivered,
        donor_org:organizations!donor_organization_id ( name ),
        destination_org:organizations!destination_organization_id ( name ),
        equipment_type:equipment_types!equipment_type_id ( name )
      `)
      .in('id', ids),
    supabase
      .from('email_log')
      .select('equipment_id, recipient_email, recipient_kind, stage, status, sent_at')
      .in('equipment_id', ids)
      .eq('template', 'status_update'),
  ])

  const rows = (data ?? []) as unknown as EquipmentRow[]

  const logsByDevice = new Map<string, LogRow[]>()
  for (const l of (logData ?? []) as LogRow[]) {
    const list = logsByDevice.get(l.equipment_id) ?? []
    list.push(l)
    logsByDevice.set(l.equipment_id, list)
  }

  // Group by sponsor email when there is one (it's what the emails go to),
  // otherwise by name, so "Jane Doe" with and without an address stay apart
  // only when they genuinely differ.
  const groupMap = new Map<string, Group>()
  for (const r of rows) {
    const sponsorName = r.sponsor_name?.trim() || null
    const sponsorEmail = r.sponsor_email?.trim() || null
    const key = sponsorEmail
      ? `e:${sponsorEmail.toLowerCase()}`
      : sponsorName
        ? `n:${sponsorName.toLowerCase()}`
        : NO_SPONSOR

    let group = groupMap.get(key)
    if (!group) {
      group = { key, sponsorName, sponsorEmail, devices: [] }
      groupMap.set(key, group)
    }
    group.sponsorName ??= sponsorName

    group.devices.push({
      id: r.id,
      internalId: r.internal_id,
      typeName: r.equipment_type?.name ?? 'Other',
      name: [r.make, r.model].filter(Boolean).join(' ') || null,
      stage: r.stage,
      donorName: r.donor_org?.name ?? null,
      sourceDetail: r.source_detail,
      destName: r.destination_org?.name ?? null,
      dateReceived: r.date_received,
      dateSent: r.date_sent,
      dateDelivered: r.date_delivered,
      email: summarizeEmails(logsByDevice.get(r.id) ?? [], r.stage),
    })
  }

  const byInternalId = (a: Device, b: Device) =>
    a.internalId.localeCompare(b.internalId, undefined, { numeric: true })
  const label = (g: Group) => (g.sponsorName ?? g.sponsorEmail ?? '').toLowerCase()

  // Named sponsors alphabetically; devices with no sponsor last
  const groups = Array.from(groupMap.values())
    .map((g) => ({ ...g, devices: g.devices.sort(byInternalId) }))
    .sort((a, b) =>
      a.key === NO_SPONSOR ? 1 : b.key === NO_SPONSOR ? -1 : label(a).localeCompare(label(b))
    )

  const allDevices = groups.flatMap((g) => g.devices)
  const sponsored = groups.filter((g) => g.key !== NO_SPONSOR)
  const sponsoredDevices = sponsored.flatMap((g) => g.devices)
  const counts = {
    sponsors: sponsored.length,
    sent: sponsoredDevices.filter((d) => d.dateSent).length,
    emailed: sponsoredDevices.filter((d) => d.email.last).length,
    needsEmail: sponsored
      .filter((g) => g.sponsorEmail)
      .flatMap((g) => g.devices)
      .filter((d) => !d.email.last || d.email.stale).length,
    noSponsor: allDevices.length - sponsoredDevices.length,
  }

  // ── CSV ──
  const csvHeader = [
    'Sponsor', 'Sponsor email', 'ID', 'Type', 'Make / Model', 'Stage', 'Donor org', 'Source detail',
    'Destination', 'Date received', 'Date sent', 'Date delivered',
    'Emails sent', 'Last emailed', 'Last email stage', 'Last email to', 'Failed attempt since',
  ]
  const csvRows = groups.flatMap((g) =>
    g.devices.map((d) => [
      g.sponsorName,
      g.sponsorEmail,
      d.internalId,
      d.typeName,
      d.name,
      STAGE_LABELS[d.stage],
      d.donorName,
      d.sourceDetail,
      d.destName,
      d.dateReceived,
      d.dateSent,
      d.dateDelivered,
      d.email.sentCount,
      d.email.last?.sent_at.slice(0, 10),
      d.email.last ? STAGE_LABELS[d.email.last.stage] : '',
      d.email.last?.recipient_email,
      d.email.failedSince?.sent_at.slice(0, 10),
    ])
  )
  const csv = toCsv([csvHeader, ...csvRows])

  const today = new Date().toISOString().slice(0, 10)
  const missing = ids.length - allDevices.length
  const truncated = requested.length - ids.length

  return (
    <div className={`page-container ${shared.container}`}>
      <div className="page-header">
        <div>
          <Link href="/equipment" className={`${shared.back} no-print`}>← Equipment</Link>
          <h1 className="page-title">Sponsorship Report</h1>
          <p className="page-subtitle">
            {allDevices.length} device{allDevices.length !== 1 ? 's' : ''} · generated {formatDate(today)}
          </p>
        </div>
        {allDevices.length > 0 && <ReportActions csv={csv} filename={`sponsor-report-${today}.csv`} />}
      </div>

      {error && <p className="form-error">{error.message}</p>}
      {logError && <p className="form-error">Email history unavailable: {logError.message}</p>}
      {truncated > 0 && (
        <p className={shared.notice}>
          Showing the first {MAX_REPORT_ROWS} of {requested.length} selected devices.
        </p>
      )}
      {missing > 0 && (
        <p className={shared.notice}>
          {missing} selected device{missing !== 1 ? 's' : ''} could not be loaded — deleted, or
          outside your organization.
        </p>
      )}

      {allDevices.length > 0 && (
        <div className={shared.summary}>
          <Tile label="Devices" value={allDevices.length} />
          <Tile label="Sponsors" value={counts.sponsors} />
          <Tile label="Sponsored & sent" value={counts.sent} />
          <Tile label="Sponsor emailed" value={counts.emailed} tone="good" />
          <Tile label="Update due" value={counts.needsEmail} tone="warn" hint="Has a sponsor email but no update at its current stage" />
          <Tile label="No sponsor" value={counts.noSponsor} />
        </div>
      )}

      {groups.map((g) => (
        <div key={g.key} className={`card ${shared.section}`}>
          <div className="card-header">
            <span className="card-title">
              {g.key === NO_SPONSOR ? 'No sponsor recorded' : g.sponsorName ?? g.sponsorEmail}
              {g.sponsorName && g.sponsorEmail && (
                <span className={styles.email}>{g.sponsorEmail}</span>
              )}
              {g.key !== NO_SPONSOR && !g.sponsorEmail && (
                <span className={styles.noEmail}>no email on file</span>
              )}
            </span>
            <span className="table-muted">
              {g.devices.length} device{g.devices.length !== 1 ? 's' : ''}
            </span>
          </div>
          <div className="table-wrapper">
            <table className={`table ${shared.table}`}>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Device</th>
                  <th>Stage</th>
                  <th>Donor / Source</th>
                  <th>Destination</th>
                  <th>Received</th>
                  <th>Sent</th>
                  <th>Delivered</th>
                  <th>Status emails</th>
                </tr>
              </thead>
              <tbody>
                {g.devices.map((d) => (
                  <tr key={d.id}>
                    <td className={shared.nowrap}>
                      <a href={`/equipment/${d.id}`} className="table-link">{d.internalId}</a>
                    </td>
                    <td className={shared.nowrap}>
                      {d.name ?? <span className="table-muted">—</span>}
                      <span className={shared.sub}>{d.typeName}</span>
                    </td>
                    <td>
                      <span className={`badge badge-${d.stage}`}>{STAGE_LABELS[d.stage]}</span>
                    </td>
                    <td className="table-muted">
                      {d.donorName ?? '—'}
                      {d.sourceDetail && <span className={shared.sub}>{d.sourceDetail}</span>}
                    </td>
                    <td className="table-muted">{d.destName ?? '—'}</td>
                    <td className={`table-muted ${shared.nowrap}`}>{formatDate(d.dateReceived) ?? '—'}</td>
                    <td className={`table-muted ${shared.nowrap}`}>{formatDate(d.dateSent) ?? '—'}</td>
                    <td className={`table-muted ${shared.nowrap}`}>{formatDate(d.dateDelivered) ?? '—'}</td>
                    <td className={shared.nowrap}>
                      <EmailCell email={d.email} canEmail={!!g.sponsorEmail} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  )
}

function Tile({
  label,
  value,
  tone,
  hint,
}: {
  label: string
  value: number
  tone?: 'good' | 'warn'
  hint?: string
}) {
  return (
    <div className={shared.tile} title={hint}>
      <span className={`${shared.tileValue} ${tone && value ? styles[`tone_${tone}`] : ''}`}>{value}</span>
      <span className={shared.tileLabel}>{label}</span>
    </div>
  )
}

function EmailCell({ email, canEmail }: { email: EmailSummary; canEmail: boolean }) {
  const failed = email.failedSince && (
    <span className={`${shared.sub} ${styles.failed}`}>
      Failed attempt {formatDate(email.failedSince.sent_at)}
    </span>
  )

  if (!email.last) {
    return (
      <>
        <span className={canEmail ? styles.notSent : 'table-muted'}>
          {canEmail ? 'Not emailed' : '—'}
        </span>
        {failed}
      </>
    )
  }

  return (
    <>
      <span className={styles.sent}>✓ {formatDate(email.last.sent_at)}</span>
      <span className={shared.sub}>
        “{STAGE_LABELS[email.last.stage]}” update
        {email.last.recipient_kind === 'donor' ? ' · to donor' : ''}
        {email.sentCount > 1 ? ` · ${email.sentCount} total` : ''}
      </span>
      {email.stale && <span className={`${shared.sub} ${styles.stale}`}>Stage changed since</span>}
      {failed}
    </>
  )
}
