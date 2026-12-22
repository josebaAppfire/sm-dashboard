import { type ScopeChangesResponse, type ScopeChange, type L3SupportIssue } from '../lib/types'
import { jiraIssueUrl } from '../lib/teams'
import { useI18n } from '../i18n/I18nContext'

const DELIVERED_STATUSES = new Set(['done', 'waiting for release'])

interface Props {
  data: ScopeChangesResponse
  jiraBaseUrl: string
}

export default function ScopeChangesPanel({ data, jiraBaseUrl }: Props) {
  const { t } = useI18n()
  const isRemoved = (c: ScopeChange) => c.type === 'removed' || c.type === 'added_removed'
  const inSprintChanges = data.changes.filter((c) => !isRemoved(c))
  const addedSp = inSprintChanges.reduce((sum, c) => sum + c.delta, 0)
  const removedSp = -data.changes.filter(isRemoved).reduce((sum, c) => sum + c.delta, 0)
  const hasAdded = addedSp !== 0
  const addedColor = addedSp > 0 ? '#b91c1c' : '#137333'
  const addedPrefix = addedSp > 0 ? '+' : ''
  // Completed/pending are measured over the SP added or changed during the sprint
  // that are still in it, using each issue's delta.
  const isDelivered = (status: string) => DELIVERED_STATUSES.has(status.toLowerCase())
  const completedSp = inSprintChanges.filter((c) => isDelivered(c.status)).reduce((sum, c) => sum + c.delta, 0)
  const pendingSp = inSprintChanges.filter((c) => !isDelivered(c.status)).reduce((sum, c) => sum + c.delta, 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, margin: '0 24px 24px', fontFamily: 'system-ui, sans-serif' }}>
      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
      <div style={{
        padding: '12px 20px',
        background: '#f8fafc',
        borderBottom: '1px solid #e2e8f0',
        display: 'flex',
        alignItems: 'baseline',
        gap: 24,
        flexWrap: 'wrap',
      }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: '#111' }}>
          {t('scope.title')}
        </span>
        <Stat label={t('scope.initialCommitment')} value={`${data.initialCommitment} SP`} />
        <Stat
          label={t('scope.scopeAdded')}
          value={hasAdded ? `${addedPrefix}${addedSp} SP` : t('common.dash')}
          color={hasAdded ? addedColor : '#9ca3af'}
        />
        <Stat
          label={t('scope.scopeRemoved')}
          value={removedSp !== 0 ? `−${removedSp} SP` : t('common.dash')}
          color={removedSp !== 0 ? '#137333' : '#9ca3af'}
        />
        <Stat label={t('scope.currentScope')} value={`${data.currentScope} SP`} bold />
        <Stat
          label={t('scope.completedSp')}
          value={completedSp !== 0 ? `${completedSp} SP` : t('common.dash')}
          color={completedSp !== 0 ? '#166534' : '#9ca3af'}
        />
        <Stat
          label={t('scope.pendingSp')}
          value={pendingSp !== 0 ? `${pendingSp} SP` : t('common.dash')}
          color={pendingSp > 0 ? '#b91c1c' : '#9ca3af'}
        />
      </div>

      {data.changes.length === 0 ? (
        <div style={{ padding: '16px 20px', fontSize: 13, color: '#6b7280' }}>
          {t('scope.noChanges')}
        </div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #e5e7eb', background: '#f8fafc' }}>
              <th style={th}>{t('initialIssues.colIssue')}</th>
              <th style={th}>{t('initialIssues.colSummary')}</th>
              <th style={{ ...th, textAlign: 'center' }}>{t('scope.colType')}</th>
              <th style={{ ...th, textAlign: 'center' }}>{t('initialIssues.colStatus')}</th>
              <th style={{ ...th, textAlign: 'right' }}>{t('scope.colInitialSp')}</th>
              <th style={{ ...th, textAlign: 'right' }}>{t('scope.colCurrentSp')}</th>
              <th style={{ ...th, textAlign: 'right' }}>Δ</th>
            </tr>
          </thead>
          <tbody>
            {data.changes.map((c) => (
              <ChangeRow key={c.key} change={c} jiraBaseUrl={jiraBaseUrl} />
            ))}
          </tbody>
        </table>
      )}

      </div>

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{
          padding: '12px 20px',
          background: '#fafafa',
          borderBottom: data.l3AllIssues.length > 0 ? '1px solid #e2e8f0' : undefined,
          display: 'flex',
          alignItems: 'baseline',
          gap: 24,
          flexWrap: 'wrap',
        }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: '#111' }}>
            {t('scope.l3Title')}
          </span>
          <Stat label={t('scope.totalIssues')} value={`${data.l3AllIssues.length}`} />
          <Stat label={t('scope.totalSp')} value={data.l3TotalSp > 0 ? `${data.l3TotalSp} SP` : t('common.dash')} color="#92400e" bold />
          <Stat label={t('scope.completedSp')} value={data.l3DoneSp > 0 ? `${data.l3DoneSp} SP` : t('common.dash')} color="#166534" />
          <Stat
            label={t('scope.pendingSp')}
            value={(data.l3TotalSp - data.l3DoneSp) > 0 ? `${data.l3TotalSp - data.l3DoneSp} SP` : t('common.dash')}
            color={(data.l3TotalSp - data.l3DoneSp) > 0 ? '#b91c1c' : '#9ca3af'}
          />
        </div>

        {data.l3AllIssues.length === 0 ? (
          <div style={{ padding: '16px 20px', fontSize: 13, color: '#6b7280' }}>
            {t('scope.noL3')}
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #e5e7eb', background: '#fafafa' }}>
                <th style={th}>{t('initialIssues.colIssue')}</th>
                <th style={th}>{t('initialIssues.colSummary')}</th>
                <th style={{ ...th, textAlign: 'center' }}>{t('initialIssues.colStatus')}</th>
                <th style={{ ...th, textAlign: 'right' }}>{t('common.sp')}</th>
              </tr>
            </thead>
            <tbody>
              {data.l3AllIssues.map((i) => (
                <L3Row key={i.key} issue={i} jiraBaseUrl={jiraBaseUrl} />
              ))}
            </tbody>
            <tfoot>
              <tr style={{ borderTop: '2px solid #e2e8f0', background: '#fafafa' }}>
                <td colSpan={2} style={{ ...td, fontWeight: 600, color: '#6b7280' }}>
                  {t('scope.l3Total')}
                </td>
                <td style={{ ...td, textAlign: 'center', fontSize: 11, color: '#6b7280' }}>
                  {t('scope.l3Closed', { done: data.l3DoneIssues.length, total: data.l3AllIssues.length })}
                </td>
                <td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>
                  {data.l3TotalSp} SP
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </div>
    </div>
  )
}

function ChangeRow({ change: c, jiraBaseUrl }: { change: ScopeChange; jiraBaseUrl: string }) {
  const { t, dateLocale } = useI18n()
  const removed = c.type === 'removed' || c.type === 'added_removed'
  const deltaColor = c.delta > 0 ? '#b91c1c' : c.delta < 0 ? '#137333' : '#9ca3af'
  const deltaPrefix = c.delta > 0 ? '+' : c.delta === 0 ? '±' : ''
  const removedTitle = removed && c.removedAt
    ? t('initialIssues.removedOn', {
      date: new Date(c.removedAt).toLocaleDateString(dateLocale, { day: '2-digit', month: 'short' }),
    })
    : undefined

  return (
    <tr style={{ borderBottom: '1px solid #f3f4f6', background: removed ? '#fef2f2' : undefined }} title={removedTitle}>
      <td style={{ ...td, fontWeight: 600, whiteSpace: 'nowrap' }}>
        <a
          href={jiraIssueUrl(jiraBaseUrl, c.key)}
          target="_blank"
          rel="noreferrer"
          style={{ color: '#1a73e8', textDecoration: 'none' }}
        >
          {c.key}
        </a>
      </td>
      <td style={{ ...td, color: '#374151', maxWidth: 400 }}>
        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {c.summary}
        </span>
      </td>
      <td style={{ ...td, textAlign: 'center' }}>
        <TypeBadge type={c.type} />
      </td>
      <td style={{ ...td, textAlign: 'center' }}>
        <StatusBadge status={c.status} />
      </td>
      <td style={{ ...td, textAlign: 'right', color: '#9ca3af' }}>
        {c.initialSp > 0 ? `${c.initialSp} SP` : t('common.dash')}
      </td>
      <td style={{ ...td, textAlign: 'right' }}>{removed ? t('common.dash') : `${c.currentSp} SP`}</td>
      <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: deltaColor }}>
        {deltaPrefix}{c.delta} SP
      </td>
    </tr>
  )
}

function StatusBadge({ status }: { status: string }) {
  const s = status.toLowerCase()
  const isDone = s === 'done'
  const isWfr = s.includes('waiting')
  const isInProgress = s.includes('progress')
  const bg = isDone || isWfr ? '#dcfce7' : isInProgress ? '#dbeafe' : '#f3f4f6'
  const color = isDone || isWfr ? '#166534' : isInProgress ? '#1e40af' : '#374151'
  return (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 10,
      fontSize: 11, fontWeight: 600, background: bg, color, whiteSpace: 'nowrap',
    }}>
      {status}
    </span>
  )
}

function TypeBadge({ type }: { type: ScopeChange['type'] }) {
  const { t } = useI18n()
  const [label, bg, color] =
    type === 'added' ? [t('scope.typeAdded'), '#fef3c7', '#92400e']
      : type === 'removed' ? [t('scope.typeRemoved'), '#fee2e2', '#b91c1c']
        : type === 'added_removed' ? [t('scope.typeAddedRemoved'), '#f3f4f6', '#374151']
          : [t('scope.typeUpdated'), '#e0e7ff', '#3730a3']
  return (
    <span style={{
      display: 'inline-block',
      padding: '2px 8px',
      borderRadius: 10,
      fontSize: 11,
      fontWeight: 600,
      background: bg,
      color,
      whiteSpace: 'nowrap',
    }}>
      {label}
    </span>
  )
}

function Stat({ label, value, color, bold }: { label: string; value: string; color?: string; bold?: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <span style={{ fontSize: 11, color: '#9ca3af' }}>{label}</span>
      <span style={{ fontSize: 15, fontWeight: bold ? 700 : 600, color: color ?? '#111' }}>{value}</span>
    </div>
  )
}

function L3Row({ issue: i, jiraBaseUrl }: { issue: L3SupportIssue; jiraBaseUrl: string }) {
  const { t } = useI18n()
  return (
    <tr style={{ borderBottom: '1px solid #f3f4f6' }}>
      <td style={{ ...td, fontWeight: 600, whiteSpace: 'nowrap' }}>
        <a
          href={jiraIssueUrl(jiraBaseUrl, i.key)}
          target="_blank"
          rel="noreferrer"
          style={{ color: '#1a73e8', textDecoration: 'none' }}
        >
          {i.key}
        </a>
      </td>
      <td style={{ ...td, color: '#374151', maxWidth: 400 }}>
        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {i.summary}
        </span>
      </td>
      <td style={{ ...td, textAlign: 'center' }}>
        <span style={{
          display: 'inline-block', padding: '2px 8px', borderRadius: 10,
          fontSize: 11, fontWeight: 600,
          background: i.status === 'Done' ? '#dcfce7' : '#fef3c7',
          color: i.status === 'Done' ? '#166534' : '#92400e',
          whiteSpace: 'nowrap',
        }}>
          {i.status}
        </span>
      </td>
      <td style={{ ...td, textAlign: 'right', fontWeight: 600 }}>
        {i.sp > 0 ? `${i.sp} SP` : t('common.dash')}
      </td>
    </tr>
  )
}

const th: React.CSSProperties = {
  padding: '8px 16px',
  textAlign: 'left',
  color: '#6b7280',
  fontWeight: 500,
  fontSize: 12,
}

const td: React.CSSProperties = {
  padding: '8px 16px',
  color: '#111',
}
