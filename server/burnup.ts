import { type Config, jiraFetch } from './jira-client.js'
import {
  type BurnupPoint,
  type BurnupResponse,
  type EpicOption,
  type InitialIssue,
  type L3SupportIssue,
  type ScopeChange,
  type ScopeChangesResponse,
  type SprintMeta,
} from './types.js'

// -----------------------------------------------------------------------
// Shared helpers
// -----------------------------------------------------------------------

export interface ChangelogItem {
  field: string
  from?: string | null
  to?: string | null
  fromString?: string | null
  toString?: string | null
}

export interface ChangelogHistory {
  created: string
  items: ChangelogItem[]
}

export interface JiraIssue {
  key: string
  fields?: Record<string, unknown>
  changelog?: { histories: ChangelogHistory[]; total?: number }
}

interface JiraSearchResponse {
  issues: JiraIssue[]
  nextPageToken?: string
  isLast: boolean
}

export async function paginateJql(
  config: Config,
  jql: string,
  fields: string[],
  expand?: string
): Promise<JiraIssue[]> {
  const allIssues: JiraIssue[] = []
  let nextPageToken: string | undefined

  do {
    const params: Record<string, string | number> = {
      jql,
      fields: fields.join(','),
      maxResults: 100,
    }
    if (nextPageToken) params.nextPageToken = nextPageToken
    if (expand) params.expand = expand

    const res = await jiraFetch(config, '/rest/api/3/search/jql', params)
    if (!res.ok) break

    const data = (await res.json()) as JiraSearchResponse
    allIssues.push(...data.issues)
    nextPageToken = data.isLast ? undefined : data.nextPageToken
  } while (nextPageToken)

  return allIssues
}

/** JQL clause for the statuses that count as delivered (DELIVERED_STATUSES). */
export function deliveredJql(config: Config): string {
  return `status in (${config.deliveredStatuses.map((s) => `"${s}"`).join(', ')})`
}

/** Delivered status names in lower case, to compare against changelog names. */
export function deliveredLc(config: Config): Set<string> {
  return new Set(config.deliveredStatuses.map((s) => s.toLowerCase()))
}

/** JQL clause that leaves out the issue type set in EXCLUDED_ISSUE_TYPE. */
export function excludedTypeJql(config: Config): string {
  return `issuetype != "${config.excludedIssueType}"`
}

function sumSp(issues: JiraIssue[], field: string): number {
  return issues.reduce((sum, i) => {
    const v = i.fields?.[field]
    return sum + (typeof v === 'number' ? v : 0)
  }, 0)
}

// -----------------------------------------------------------------------
// Epics in sprint
// Returns unique parent issues present in the sprint (excluding EXCLUDED_ISSUE_TYPE).
// Issues without a parent are represented by the sentinel key "__NO_PARENT__".
// -----------------------------------------------------------------------

const NO_PARENT_KEY = '__NO_PARENT__'

export async function fetchEpicsForSprint(
  config: Config,
  sprintId: number
): Promise<EpicOption[]> {
  const issues = await paginateJql(
    config,
    `sprint = ${sprintId} AND ${excludedTypeJql(config)}`,
    ['parent']
  )

  const epicsMap = new Map<string, string>() // key → summary
  let hasNoParent = false

  for (const issue of issues) {
    const parent = issue.fields?.['parent'] as
      | { key: string; fields?: { summary?: string } }
      | null
      | undefined

    if (parent?.key) {
      epicsMap.set(parent.key, parent.fields?.summary ?? parent.key)
    } else {
      hasNoParent = true
    }
  }

  const result: EpicOption[] = [...epicsMap.entries()]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name))

  if (hasNoParent) {
    result.push({ key: NO_PARENT_KEY, name: NO_PARENT_KEY })
  }

  return result
}

export function buildEpicFilter(epicKeys?: string[]): string {
  if (!epicKeys || epicKeys.length === 0) return ''

  const realKeys = epicKeys.filter((k) => k !== NO_PARENT_KEY)
  const includeNoParent = epicKeys.includes(NO_PARENT_KEY)

  const parts: string[] = []
  if (realKeys.length > 0) parts.push(`parent in (${realKeys.join(',')})`)
  if (includeNoParent) parts.push('parent is EMPTY')

  if (parts.length === 0) return ''
  return parts.length === 1 ? `AND ${parts[0]}` : `AND (${parts.join(' OR ')})`
}

// -----------------------------------------------------------------------
// REST burnup: current totals + simplified two-point series.
// Issues of the EXCLUDED_ISSUE_TYPE type (default "L3 Support") are always excluded.
// When epicKeys is provided (non-empty), only those epics are counted.
// -----------------------------------------------------------------------

export async function fetchBurnup(
  config: Config,
  epicKeys?: string[]
): Promise<BurnupResponse> {
  const sprintRes = await jiraFetch(
    config,
    `/rest/agile/1.0/sprint/${config.sprintId}`
  )
  if (!sprintRes.ok) {
    throw new Error(
      `Jira sprint endpoint returned ${sprintRes.status}. Check JIRA_API_TOKEN and SPRINT_ID in .env.`
    )
  }
  const sprint = (await sprintRes.json()) as SprintMeta

  const EXCLUDE_L3 = `AND ${excludedTypeJql(config)}`
  const EPIC_FILTER = buildEpicFilter(epicKeys)

  const all = await paginateJql(
    config,
    `sprint = ${config.sprintId} ${EXCLUDE_L3} ${EPIC_FILTER}`,
    [config.estimateField, 'status']
  )

  const doneIssues = all.filter((i) => {
    const status = (i.fields as { status?: { statusCategory?: { key: string } } } | undefined)?.status
    return status?.statusCategory?.key === 'done'
  })

  const wfrIssues = await paginateJql(
    config,
    `sprint = ${config.sprintId} AND ${deliveredJql(config)} ${EXCLUDE_L3} ${EPIC_FILTER}`,
    [config.estimateField]
  )

  const scopeSp = sumSp(all, config.estimateField)
  const completedSp = sumSp(doneIssues, config.estimateField)
  const wfrSp = sumSp(wfrIssues, config.estimateField)

  const startDate = sprint.startDate ?? new Date().toISOString()
  const series: BurnupPoint[] = [
    { date: startDate, scope: scopeSp, completed: 0 },
    { date: new Date().toISOString(), scope: scopeSp, completed: completedSp },
  ]

  return {
    sprint,
    series,
    totals: { scope: scopeSp, completed: completedSp, completedIncludingWfR: wfrSp },
    dataSource: 'rest',
  }
}

// -----------------------------------------------------------------------
// Scope changes: initial commitment vs. scope added/modified during sprint
// -----------------------------------------------------------------------

export function toSp(val: string | null | undefined): number {
  if (val == null || val === '') return 0
  const n = parseFloat(val)
  return isNaN(n) ? 0 : n
}

function parseSprintIds(raw: string | null | undefined): Set<number> {
  if (!raw?.trim()) return new Set()
  return new Set(
    raw
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n))
  )
}

/** Creation time of an issue in ms, or undefined if the `created` field was not fetched. */
export function createdAtMs(issue: JiraIssue): number | undefined {
  const raw = issue.fields?.['created']
  if (typeof raw !== 'string') return undefined
  const ms = new Date(raw).getTime()
  return Number.isNaN(ms) ? undefined : ms
}

/**
 * Reconstruct whether the issue was in the sprint at sprint start (uses sprint IDs, not names).
 *
 * Pass `createdMs` (the issue's creation time): an issue created after the sprint started
 * cannot have been planned. This matters because sub-tasks, and issues created directly in
 * the sprint, are born in it and have no "Sprint" entry in their changelog, so without this
 * check they would be taken for planned work.
 */
export function wasInSprintAtStart(
  histories: ChangelogHistory[],
  sprintId: number,
  sprintStartMs: number,
  createdMs?: number
): boolean {
  if (createdMs !== undefined && createdMs > sprintStartMs) return false

  const events = histories
    .flatMap((h) =>
      h.items
        .filter((i) => i.field === 'Sprint' && (i.to || i.from))
        .map((item) => ({
          at: new Date(h.created).getTime(),
          from: item.from ?? '',
          to: item.to ?? '',
        }))
    )
    .sort((a, b) => a.at - b.at)

  let inSprint = false
  let sawEventOnOrBeforeStart = false
  for (const ev of events) {
    if (ev.at > sprintStartMs) break
    inSprint = parseSprintIds(ev.to).has(sprintId)
    sawEventOnOrBeforeStart = true
  }

  if (sawEventOnOrBeforeStart) return inSprint

  // Changelog may not include pre-start history — infer from first post-start sprint change
  const firstAfter = events.find((ev) => ev.at > sprintStartMs)
  if (!firstAfter) {
    // No sprint changes in changelog; issue is in sprint via JQL → treat as initial planning
    return true
  }
  if (parseSprintIds(firstAfter.from).has(sprintId)) {
    return true
  }
  if (parseSprintIds(firstAfter.to).has(sprintId)) {
    return false
  }
  return true
}

/** Story points the issue had at `atMs`, rebuilt backwards from the current value. */
export function spAt(histories: ChangelogHistory[], atMs: number, currentSp: number): number {
  const firstChangeAfter = histories
    .filter((h) => new Date(h.created).getTime() > atMs)
    .flatMap((h) =>
      h.items
        .filter((item) => item.field === 'Story Points')
        .map((item) => ({ at: new Date(h.created).getTime(), item }))
    )
    .sort((a, b) => a.at - b.at)[0]
  return firstChangeAfter ? toSp(firstChangeAfter.item.fromString) : currentSp
}

/** Last time the issue left the sprint, or undefined if the changelog does not show it. */
export function removedFromSprintAtMs(histories: ChangelogHistory[], sprintId: number): number | undefined {
  let last: number | undefined
  for (const h of histories) {
    for (const item of h.items) {
      if (item.field !== 'Sprint') continue
      if (parseSprintIds(item.from).has(sprintId) && !parseSprintIds(item.to).has(sprintId)) {
        const at = new Date(h.created).getTime()
        if (last === undefined || at > last) last = at
      }
    }
  }
  return last
}

/**
 * Keys of the issues taken out of the sprint after it started, from Jira's sprint report.
 * JQL cannot find them: `sprint = X` only matches issues still in the sprint and
 * `sprint was X` is not supported for the Sprint field.
 */
export async function fetchRemovedIssueKeys(
  config: Config,
  boardId: number,
  sprintId: number
): Promise<string[]> {
  const res = await jiraFetch(config, '/rest/greenhopper/1.0/rapid/charts/sprintreport', {
    rapidViewId: boardId,
    sprintId,
  })
  if (!res.ok) return []
  const data = (await res.json()) as { contents?: { puntedIssues?: { key: string }[] } }
  return (data.contents?.puntedIssues ?? []).map((i) => i.key)
}

/** Issues removed from the sprint, with the same fields and expand as the in-sprint query. */
export async function fetchRemovedIssues(
  config: Config,
  boardId: number,
  sprintId: number,
  inSprintKeys: Set<string>,
  fields: string[],
  expand?: string
): Promise<JiraIssue[]> {
  const keys = (await fetchRemovedIssueKeys(config, boardId, sprintId)).filter((k) => !inSprintKeys.has(k))
  if (keys.length === 0) return []
  return paginateJql(config, `key in (${keys.join(',')})`, fields, expand)
}

export async function fetchScopeChanges(
  config: Config
): Promise<ScopeChangesResponse> {
  // Sprint metadata
  const sprintRes = await jiraFetch(config, `/rest/agile/1.0/sprint/${config.sprintId}`)
  if (!sprintRes.ok) throw new Error(`Sprint ${config.sprintId} not found`)
  const sprint = (await sprintRes.json()) as SprintMeta & { originBoardId?: number }
  const sprintStartMs = new Date(sprint.startDate).getTime()

  // All issues with changelog (including the excluded type — needed for initialIssues)
  const fields = ['summary', config.estimateField, 'status', 'issuetype', 'created']
  const issues = await paginateJql(config, `sprint = ${config.sprintId}`, fields, 'changelog')
  const removedIssues = await fetchRemovedIssues(
    config,
    sprint.originBoardId ?? config.boardId,
    config.sprintId,
    new Set(issues.map((i) => i.key)),
    fields,
    'changelog'
  )

  const DONE_SET_LC = deliveredLc(config)
  const changes: ScopeChange[] = []
  const initialIssues: InitialIssue[] = []
  const l3AllIssuesMap: L3SupportIssue[] = []
  let initialCommitment = 0
  let currentScope = 0

  for (const issue of issues) {
    const issuetypeName = (issue.fields?.['issuetype'] as { name?: string } | undefined)?.name ?? ''
    const isL3 = issuetypeName === config.excludedIssueType

    const currentSp = typeof issue.fields?.[config.estimateField] === 'number'
      ? (issue.fields[config.estimateField] as number)
      : 0

    const histories = issue.changelog?.histories ?? []
    const summary = typeof issue.fields?.['summary'] === 'string'
      ? issue.fields['summary']
      : issue.key

    const status = (issue.fields?.['status'] as { name?: string } | undefined)?.name ?? '—'

    const plannedAtStart = wasInSprintAtStart(histories, config.sprintId, sprintStartMs, createdAtMs(issue))
    const initialSp = plannedAtStart ? spAt(histories, sprintStartMs, currentSp) : 0

    // Collect L3 issues for the L3 panel
    if (isL3) {
      l3AllIssuesMap.push({
        key: issue.key,
        summary,
        sp: currentSp,
        status,
        done: DONE_SET_LC.has(status.toLowerCase()),
      })
      if (plannedAtStart) {
        initialIssues.push({ key: issue.key, summary, sp: initialSp, status })
      }
      continue
    }

    initialCommitment += initialSp
    currentScope += currentSp

    if (plannedAtStart) {
      initialIssues.push({ key: issue.key, summary, sp: initialSp, status })
    }

    const delta = currentSp - initialSp
    if (delta !== 0) {
      changes.push({
        key: issue.key,
        summary,
        type: !plannedAtStart ? 'added' : delta > 0 ? 'sp_increased' : 'sp_decreased',
        initialSp,
        currentSp,
        delta,
        status,
      })
    }
  }

  // Issues taken out of the sprint: they still count towards the initial commitment
  // if they were planned, but not towards the current scope.
  for (const issue of removedIssues) {
    const issuetypeName = (issue.fields?.['issuetype'] as { name?: string } | undefined)?.name ?? ''
    const isL3 = issuetypeName === config.excludedIssueType
    const currentSp = typeof issue.fields?.[config.estimateField] === 'number'
      ? (issue.fields[config.estimateField] as number)
      : 0
    const histories = issue.changelog?.histories ?? []
    const summary = typeof issue.fields?.['summary'] === 'string' ? issue.fields['summary'] : issue.key
    const status = (issue.fields?.['status'] as { name?: string } | undefined)?.name ?? '—'

    const plannedAtStart = wasInSprintAtStart(histories, config.sprintId, sprintStartMs, createdAtMs(issue))
    const initialSp = plannedAtStart ? spAt(histories, sprintStartMs, currentSp) : 0
    const removedAtMs = removedFromSprintAtMs(histories, config.sprintId)
    const removedAt = removedAtMs !== undefined ? new Date(removedAtMs).toISOString() : undefined

    if (plannedAtStart) {
      initialIssues.push({ key: issue.key, summary, sp: initialSp, status, removed: true, removedAt })
    }
    if (isL3) continue

    initialCommitment += initialSp
    changes.push({
      key: issue.key,
      summary,
      type: plannedAtStart ? 'removed' : 'added_removed',
      initialSp,
      currentSp: 0,
      delta: -initialSp,
      status,
      removedAt,
    })
  }

  // Sort initial issues: by project key alphabetically, then by issue number numerically
  initialIssues.sort((a, b) => {
    const [aPrj, aNum] = a.key.split('-')
    const [bPrj, bNum] = b.key.split('-')
    const prjCmp = aPrj.localeCompare(bPrj)
    if (prjCmp !== 0) return prjCmp
    return parseInt(aNum, 10) - parseInt(bNum, 10)
  })

  // Sort L3 issues: open first, then by SP desc
  l3AllIssuesMap.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1
    return b.sp - a.sp
  })

  // Sort scope changes: added, then removed, then SP updates; each group by |delta|
  const typeRank: Record<ScopeChange['type'], number> = {
    added: 0,
    removed: 1,
    added_removed: 2,
    sp_increased: 3,
    sp_decreased: 3,
  }
  changes.sort((a, b) => {
    const rankCmp = typeRank[a.type] - typeRank[b.type]
    if (rankCmp !== 0) return rankCmp
    return Math.abs(b.delta) - Math.abs(a.delta)
  })

  const l3DoneIssues = l3AllIssuesMap.filter((i) => i.done)
  const l3DoneSp = l3DoneIssues.reduce((sum, i) => sum + i.sp, 0)
  const l3TotalSp = l3AllIssuesMap.reduce((sum, i) => sum + i.sp, 0)

  return {
    sprintId: config.sprintId,
    sprintName: sprint.name ?? `Sprint ${config.sprintId}`,
    sprintStart: sprint.startDate,
    initialCommitment,
    currentScope,
    scopeDelta: currentScope - initialCommitment,
    changes,
    initialIssues,
    l3DoneIssues,
    l3AllIssues: l3AllIssuesMap,
    l3DoneSp,
    l3TotalSp,
  }
}
