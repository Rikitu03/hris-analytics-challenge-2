export type GoalRole = 'employee' | 'team_lead' | 'hr' | 'admin';
export type GoalView = 'self' | 'team';
export type GoalStatus = 'on_track' | 'behind' | 'no_data';
export type GoalListStatus = 'all' | GoalStatus;
export type GoalListSort = 'default' | 'behind' | 'on_track' | 'name';
export interface GoalListFilters { query: string; status: GoalListStatus; sort: GoalListSort }
export const defaultGoalListFilters: GoalListFilters = { query: '', status: 'all', sort: 'default' };
export function hasGoalListFilters(filters: GoalListFilters): boolean {
  return filters.query !== '' || filters.status !== 'all' || filters.sort !== 'default';
}

export const goalMetrics = [
  { code: 'attendance_rate', name: 'Attendance rate', shortName: 'Attendance', unit: '%', higherIsBetter: true, perMember: false },
  { code: 'late_days', name: 'Late days', shortName: 'Late days', unit: 'days', higherIsBetter: false, perMember: true },
  { code: 'avg_reply_time', name: 'Average reply time', shortName: 'Reply time', unit: 'sec', higherIsBetter: false, perMember: false },
  { code: 'active_hours', name: 'Active hours per worked day', shortName: 'Active hours', unit: 'hrs / day', higherIsBetter: true, perMember: false },
  { code: 'restricted_messages', name: 'Restricted messages', shortName: 'Restricted messages', unit: 'messages', higherIsBetter: false, perMember: true },
  { code: 'restricted_app_minutes', name: 'Restricted app usage', shortName: 'Restricted apps', unit: 'min', higherIsBetter: false, perMember: true },
  { code: 'approved_overtime_hours', name: 'Approved overtime', shortName: 'Approved OT', unit: 'hrs', higherIsBetter: false, perMember: true },
] as const;

export type GoalMetricCode = typeof goalMetrics[number]['code'];

/** Frontend handoff shape. Actuals, targets and assessment come from M4's API. */
export interface GoalResult {
  metric: GoalMetricCode;
  target: number;
  actual: number | null;
  status: GoalStatus;
  attendance?: {
    workedDays: number;
    expectedDays: number;
    scheduledDaysAttended?: number;
    missedScheduledDays?: number;
    additionalWorkedDays?: number;
  };
  missingClockOutCount?: number;
}

export interface GoalMember {
  employeeNo: string;
  name: string;
  position?: string;
  isTeamLead?: boolean;
  goals: GoalResult[];
}

export interface GoalTeam {
  id: number;
  name: string;
  department?: string;
  memberCount?: number;
  goals: GoalResult[];
  members?: GoalMember[];
}

export interface GoalsResponse {
  month: string;
  availableMonths: string[];
  personal: GoalMember | null;
  /** Only teams authorized by the API. Do not derive lead access from teamId alone. */
  teams: GoalTeam[];
}

export type GoalDataState =
  | { state: 'not-connected' }
  | { state: 'error' }
  | { state: 'ready'; data: GoalsResponse };

export interface GoalViewer {
  name: string;
  initials: string;
  employeeNo: string;
  role: GoalRole;
}

export interface GoalFilters {
  month: string;
  view: GoalView;
  teamId: number | null;
}

export function isGoalRole(role: string): role is GoalRole {
  return ['employee', 'team_lead', 'hr', 'admin'].includes(role);
}

export function canViewTeams(role: GoalRole): boolean { return role !== 'employee'; }
export function canViewMembers(role: GoalRole): boolean { return role === 'hr' || role === 'team_lead'; }

export function validGoalMonth(value: string): boolean {
  return /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function manilaGoalMonth(date: Date): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit' }).formatToParts(date);
  return `${parts.find(part => part.type === 'year')!.value}-${parts.find(part => part.type === 'month')!.value}`;
}

export function goalMonthLabel(month: string): string {
  if (!validGoalMonth(month)) return 'Selected month';
  const [year, value] = month.split('-').map(Number);
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${names[value - 1]} ${year}`;
}

export function parseGoalFilters(params: Record<string, string | string[] | undefined>, role: GoalRole, fallbackMonth: string): GoalFilters {
  const month = typeof params.month === 'string' && validGoalMonth(params.month) ? params.month : fallbackMonth;
  const teamValue = typeof params.team === 'string' && /^[1-9]\d*$/.test(params.team) ? Number(params.team) : null;
  return {
    month,
    view: canViewTeams(role) && params.view === 'team' ? 'team' : 'self',
    teamId: canViewTeams(role) && teamValue !== null && Number.isSafeInteger(teamValue) ? teamValue : null,
  };
}

export function goalsHref(filters: GoalFilters): string {
  const params = new URLSearchParams({ month: filters.month });
  if (filters.view === 'team') params.set('view', 'team');
  if (filters.teamId !== null) params.set('team', String(filters.teamId));
  return `/goals?${params}`;
}

export function personalGoalResults(data: GoalsResponse, viewer: GoalViewer): GoalResult[] {
  return data.personal?.employeeNo === viewer.employeeNo ? data.personal.goals : [];
}

/** Presentation filtering is defense in depth; backend authorization remains required. */
export function visibleGoalTeams(data: GoalsResponse, role: GoalRole): GoalTeam[] {
  if (!canViewTeams(role)) return [];
  return canViewMembers(role) ? data.teams : data.teams.map(team => { const visible = { ...team }; delete visible.members; return visible; });
}

export function selectedGoalTeam(teams: GoalTeam[], teamId: number | null): GoalTeam | undefined {
  if (teamId !== null) return teams.find(team => team.id === teamId);
  return teams.length === 1 ? teams[0] : undefined;
}

function matchesGoalSearch(name: string, query: string): boolean {
  const normalize = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-PH');
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  const normalizedName = normalize(name);
  return words.every(word => normalizedName.includes(word));
}

function matchesGoalListStatus(goals: GoalResult[], status: GoalListStatus): boolean {
  const counts = summarizeGoals(goals);
  if (status === 'all') return true;
  if (status === 'on_track') return counts.total > 0 && counts.on_track === counts.total;
  return counts[status] > 0;
}

function compareGoalRows(left: { name: string; goals: GoalResult[] }, right: { name: string; goals: GoalResult[] }, sort: GoalListSort): number {
  if (sort === 'behind' || sort === 'on_track') {
    const difference = summarizeGoals(right.goals)[sort] - summarizeGoals(left.goals)[sort];
    if (difference) return difference;
  }
  return left.name.localeCompare(right.name, 'en-PH', { sensitivity: 'base', numeric: true });
}

export function filterGoalTeams(teams: GoalTeam[], query: string, status: GoalListStatus = 'all', sort: GoalListSort = 'default'): GoalTeam[] {
  const filtered = teams.filter(team => matchesGoalSearch(team.name, query) && matchesGoalListStatus(team.goals, status));
  return sort === 'default' ? filtered : filtered.sort((left, right) => compareGoalRows(left, right, sort) || left.id - right.id);
}

/** Only sort/filter supplied members; leadership never adds a person to the team. */
export function filterGoalMembers(members: GoalMember[], query: string, status: GoalListStatus = 'all', sort: GoalListSort = 'default'): GoalMember[] {
  return members.filter(member => matchesGoalSearch(member.name, query) && matchesGoalListStatus(member.goals, status)).sort((left, right) =>
    (sort === 'default' ? Number(Boolean(right.isTeamLead)) - Number(Boolean(left.isTeamLead)) : 0)
    || compareGoalRows(left, right, sort)
    || left.employeeNo.localeCompare(right.employeeNo, 'en-PH', { numeric: true }));
}

export function goalStatus(goal: GoalResult): GoalStatus {
  return goal.actual === null || !Number.isFinite(goal.actual) ? 'no_data' : goal.status;
}

export function goalStatusLabel(goal: GoalResult): string {
  const labels: Record<GoalStatus, string> = { on_track: 'On track', behind: 'Behind', no_data: 'No data' };
  return labels[goalStatus(goal)];
}

export function summarizeGoals(goals: GoalResult[]) {
  return goals.reduce((result, goal) => {
    result[goalStatus(goal)]++;
    result.total++;
    return result;
  }, { on_track: 0, behind: 0, no_data: 0, total: 0 });
}

const numberFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 });
const preciseFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 6 });

export function goalNumber(value: number): string {
  return numberFormat.format(value);
}

// Targets are numeric(10,2). Avoid displaying a false tie or hiding a small nonzero value.
function actualNumber(value: number, target: number): string {
  const rounded = goalNumber(value);
  const matchesTarget = rounded === goalNumber(target) && value !== target;
  const hidesSmallValue = (rounded === '0' || rounded === '-0') && value !== 0;
  if (!matchesTarget && !hidesSmallValue) return rounded;
  const precise = preciseFormat.format(value);
  if (precise !== rounded) return precise;
  const boundary = matchesTarget ? target : 0;
  return (value < boundary ? '< ' : '> ') + goalNumber(boundary);
}

export function goalUnit(code: GoalMetricCode, team = false, value?: number): string {
  const metric = goalMetrics.find(item => item.code === code)!;
  const singular: Record<string, string> = { days: 'day', messages: 'message', hrs: 'hr' };
  const unit = value === 1 ? singular[metric.unit] ?? metric.unit : metric.unit;
  return unit + (team && metric.perMember ? ' / member' : '');
}

export function goalValueParts(goal: GoalResult, team = false): [string, string] {
  if (goalStatus(goal) === 'no_data' || goal.actual === null) return ['—', ''];
  const value = actualNumber(goal.actual, goal.target);
  return goal.metric === 'attendance_rate' ? [`${value}%`, '']
    : [value, goalUnit(goal.metric, team, goal.actual)];
}

export function goalValue(goal: GoalResult, team = false): string {
  return goalValueParts(goal, team).filter(Boolean).join(' ');
}

function readableDuration(value: number, secondsPerUnit: number, includeSeconds: boolean) {
  const seconds = Math.abs(value) * secondsPerUnit;
  const step = includeSeconds ? 1 : 60;
  let remaining = Math.round(seconds / step) * step;
  if (!Number.isSafeInteger(remaining)) return null;
  const rounded = Math.sign(value) * remaining / secondsPerUnit;
  const days = Math.floor(remaining / 86400); remaining %= 86400;
  const hours = Math.floor(remaining / 3600); remaining %= 3600;
  const minutes = Math.floor(remaining / 60); remaining %= 60;
  const parts = [days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}m`, includeSeconds && remaining && `${remaining}s`].filter(Boolean);
  const unit = includeSeconds ? 's' : 'm';
  return { text: (value < 0 && rounded !== 0 ? '-' : '') + (parts.join(' ') || `0${unit}`), rounded, smallest: `1${unit}` };
}

function readableActual(metric: GoalMetricCode, value: number) {
  if (metric === 'late_days' || metric === 'restricted_messages') {
    const rounded = Math.sign(value) * Math.round(Math.abs(value));
    const unit = metric === 'late_days' ? 'd' : Math.abs(rounded) === 1 ? ' message' : ' messages';
    return { text: `${rounded}${unit}`, rounded, smallest: metric === 'late_days' ? '1d' : '1 message' };
  }
  if (metric === 'avg_reply_time') return readableDuration(value, 1, true);
  if (metric === 'restricted_app_minutes') return readableDuration(value, 60, false);
  return readableDuration(value, 3600, false);
}

/** Actual-column presentation only; the API assessment and original formatter stay unchanged. */
export function goalActualValue(goal: GoalResult, precise = false): string {
  if (precise || goal.metric === 'attendance_rate' || goalStatus(goal) === 'no_data' || goal.actual === null) return goalValue(goal);
  const result = readableActual(goal.metric, goal.actual);
  if (!result) return goalValue(goal);
  // Keep the existing no-false-tie rule when a compact value rounds onto its target.
  const target = Number.isFinite(goal.target) ? readableActual(goal.metric, goal.target) : null;
  if (target && goal.actual !== goal.target && result.text === target.text) {
    if (target.rounded !== goal.target) return goalValue(goal);
    return `${goal.actual < goal.target ? '<' : '>'} ${target.text}`;
  }
  if (result.rounded === 0 && goal.actual !== 0) {
    return goal.actual > 0 ? `< ${result.smallest}` : `< ${result.text}`;
  }
  return result.text;
}

// Descriptive only. The API assesses the goal using all worked days.
export function scheduledAttendance(attendance: NonNullable<GoalResult['attendance']>): string | null {
  const { expectedDays, scheduledDaysAttended } = attendance;
  if (expectedDays <= 0 || scheduledDaysAttended === undefined) return null;
  return `${goalNumber(scheduledDaysAttended / expectedDays * 100)}%`;
}

export function goalTarget(goal: GoalResult, team = false): string {
  if (!Number.isFinite(goal.target)) return '—';
  const metric = goalMetrics.find(item => item.code === goal.metric)!;
  return `${metric.higherIsBetter ? '≥' : '≤'} ${goalNumber(goal.target)}${metric.unit === '%' ? '%' : ` ${goalUnit(goal.metric, team, goal.target)}`}`;
}

export function goalContext(goal: GoalResult, team = false): string {
  if (goal.metric === 'attendance_rate' && goal.attendance) {
    const { workedDays, expectedDays } = goal.attendance;
    return `${goalNumber(workedDays)} ${workedDays === 1 ? 'day' : 'days'} worked / ${goalNumber(expectedDays)} expected`;
  }
  const count = goal.missingClockOutCount ?? 0;
  if (goal.metric === 'active_hours' && count > 0) {
    return count === 1 ? '1 missing clock-out. Active hours use the scheduled end time for that shift.'
      : `${count} missing clock-outs. Active hours use the scheduled end times for those shifts.`;
  }
  if (goal.metric === 'avg_reply_time') return goalStatus(goal) === 'no_data' ? 'No eligible replies in this month' : 'Replies to coworkers while clocked in';
  const metric = goalMetrics.find(item => item.code === goal.metric)!;
  if (team && metric.perMember) return 'Average per team member';
  return metric.higherIsBetter ? 'At least the monthly target' : 'At most the monthly target';
}

export function overtimeLimit(goal: GoalResult, team: boolean): string | null {
  if (goal.metric !== 'approved_overtime_hours' || goal.actual === null || goalStatus(goal) === 'no_data') return null;
  if (goal.actual < goal.target) return 'Within overtime limit';
  if (goal.actual === goal.target) return 'At overtime limit';
  const excess = goal.actual - goal.target;
  const hours = actualNumber(excess, 0);
  return `${hours} ${hours === '1' ? 'hour' : 'hours'}${team ? ' per member' : ''} over the limit`;
}
