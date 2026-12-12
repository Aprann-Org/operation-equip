-- =============================================================
-- Sponsor / donor email log
--
-- Status update emails ("your laptop has been shipped to Haiti")
-- are sent by hand from the Equipment list: select devices, review
-- the preview, send. One row is written per device per recipient,
-- so the preview can warn before the same person is told the same
-- news twice, and there is a record of who was told what, and when.
--
-- `stage` is the stage the device was in when the email went out,
-- which is what the email described. Failed sends are logged too
-- (status = 'failed', with the provider's error) so they can be
-- retried knowingly.
--
-- Append-only like stage_history: select and insert policies only.
-- Admins may insert. Who may actually *send* is narrower and is
-- decided in the app (EMAIL_SENDERS in src/lib/email/sendgrid.ts).
-- =============================================================

create table email_log (
  id                  uuid            primary key default gen_random_uuid(),
  organization_id     uuid            not null references organizations(id),
  equipment_id        uuid            not null references equipment(id) on delete cascade,

  -- Which email this was. Only 'status_update' today; a text column
  -- so later templates don't need a migration.
  template            text            not null default 'status_update',
  stage               equipment_stage not null,

  recipient_email     text            not null,
  recipient_name      text,
  recipient_kind      text            not null check (recipient_kind in ('sponsor', 'donor')),

  subject             text            not null,
  status              text            not null check (status in ('sent', 'failed')),
  error               text,
  provider_message_id text,

  sent_by_user_id     uuid            references users(id),
  sent_at             timestamptz     not null default now()
);

create index email_log_equipment_id_idx on email_log (equipment_id);
create index email_log_sent_at_idx      on email_log (sent_at);

alter table email_log enable row level security;

create policy "Members see email log in their org"
  on email_log for select using (
    is_super_admin()
    or organization_id in (select my_organization_ids())
  );

create policy "Admins can insert email log"
  on email_log for insert with check (
    is_super_admin()
    or has_role_in_org(organization_id, 'org_admin')
  );
