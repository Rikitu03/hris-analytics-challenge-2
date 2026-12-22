import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  canViewMembers, defaultGoalListFilters, filterGoalMembers, filterGoalTeams, goalContext, goalMetrics, goalMonthLabel, goalStatusLabel, goalTarget, goalValue, hasGoalListFilters,
  goalsHref, isGoalRole, manilaGoalMonth, parseGoalFilters, personalGoalResults, selectedGoalTeam,
  summarizeGoals, validGoalMonth, visibleGoalTeams,
  type GoalMember, type GoalResult, type GoalsResponse, type GoalViewer,
} from '../lib/goals';
import { GoalBreakdownSection, GoalSkeleton } from '../app/(app)/goals/goal-breakdown-section';
import { GoalMemberList } from '../app/(app)/goals/goal-member-list';
import { GoalSummarySection } from '../app/(app)/goals/goal-summary-section';
import { GoalWorkspace } from '../app/(app)/goals/goal-workspace';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));

const viewer: GoalViewer = { employeeNo: 'SYN-001', name: 'Sample Agent', initials: 'SA', role: 'employee' };
const attendance: GoalResult = { metric: 'attendance_rate', actual: 95, target: 95, status: 'on_track', attendance: { workedDays: 19, expectedDays: 20 } };
const late: GoalResult = { metric: 'late_days', actual: 3, target: 2, status: 'behind' };
const missing: GoalResult = { metric: 'avg_reply_time', actual: null, target: 120, status: 'no_data' };
const data: GoalsResponse = {
  month: '2026-11',
  availableMonths: ['2026-11'],
  personal: { employeeNo: 'SYN-001', name: 'Sample Agent', goals: [attendance, late, missing] },
  teams: [
    { id: 10, name: 'Synthetic Team A', goals: [attendance], members: [{ employeeNo: 'SYN-002', name: 'Sample Coworker', goals: [late] }] },
    { id: 20, name: 'Synthetic Team B', goals: [late] },
  ],
};

describe('Goals frontend', () => {
  const members: GoalMember[] = [
    { employeeNo: 'SYN-3', name: 'Zara Cruz', isTeamLead: true, goals: [] },
    { employeeNo: 'SYN-2', name: 'Bea Reyes', goals: [] },
    { employeeNo: 'SYN-1', name: 'Ana Peña', goals: [] },
  ];
  const rankedMembers: GoalMember[] = [
    { employeeNo: 'SYN-Z', name: 'Zara', isTeamLead: true, goals: [attendance] },
    { employeeNo: 'SYN-B', name: 'Bea', goals: [late, { ...attendance, actual: 90, status: 'behind' }, missing] },
    { employeeNo: 'SYN-A', name: 'Ana', goals: [late] },
    { employeeNo: 'SYN-N', name: 'Nia', goals: [missing] },
  ];

  it('combines name and status filters and keeps missing data separate from behind goals', () => {
    expect(filterGoalMembers(rankedMembers, '', 'behind').map(member => member.name)).toEqual(['Ana', 'Bea']);
    expect(filterGoalMembers(rankedMembers, 'BEA', 'behind').map(member => member.name)).toEqual(['Bea']);
    expect(filterGoalMembers(rankedMembers, 'Zara', 'behind')).toEqual([]);
    expect(filterGoalMembers(rankedMembers, '', 'no_data').map(member => member.name)).toEqual(['Bea', 'Nia']);
    expect(filterGoalMembers(rankedMembers, '', 'on_track').map(member => member.name)).toEqual(['Zara']);
    expect(filterGoalMembers(members, '', 'on_track')).toEqual([]);
  });

  it('ranks by goal counts with alphabetical ties and overrides leader pinning only for explicit sorts', () => {
    expect(filterGoalMembers(rankedMembers, '', 'all', 'behind').map(member => member.name)).toEqual(['Bea', 'Ana', 'Nia', 'Zara']);
    expect(filterGoalMembers(rankedMembers, '', 'all', 'on_track').map(member => member.name)).toEqual(['Zara', 'Ana', 'Bea', 'Nia']);
    expect(filterGoalMembers(rankedMembers, '', 'all', 'name').map(member => member.name)).toEqual(['Ana', 'Bea', 'Nia', 'Zara']);
    expect(filterGoalMembers(rankedMembers, '')[0].name).toBe('Zara');
    expect(rankedMembers.map(member => member.name)).toEqual(['Zara', 'Bea', 'Ana', 'Nia']);
  });

  it('applies the same status and ranking rules to teams without changing goal actuals or scope', () => {
    const teams = rankedMembers.map((member, index) => ({ id: index + 1, name: member.name, goals: member.goals }));
    expect(filterGoalTeams(teams, '', 'behind', 'behind').map(team => team.name)).toEqual(['Bea', 'Ana']);
    expect(filterGoalTeams(teams, '', 'on_track').map(team => team.name)).toEqual(['Zara']);
    expect(filterGoalTeams(teams, '', 'no_data').map(team => team.name)).toEqual(['Bea', 'Nia']);
    expect(filterGoalTeams([], '', 'behind', 'behind')).toEqual([]);
    expect(filterGoalTeams(teams, '', 'all', 'name').map(team => team.name)).toEqual(['Ana', 'Bea', 'Nia', 'Zara']);
    expect(teams[1].goals[1].actual).toBe(90);
  });

  it('detects each non-default filter and restores the exact default state', () => {
    expect(hasGoalListFilters(defaultGoalListFilters)).toBe(false);
    expect(defaultGoalListFilters).toEqual({ query: '', status: 'all', sort: 'default' });
    expect(hasGoalListFilters({ ...defaultGoalListFilters, query: ' ' })).toBe(true);
    expect(hasGoalListFilters({ ...defaultGoalListFilters, status: 'behind' })).toBe(true);
    expect(hasGoalListFilters({ ...defaultGoalListFilters, sort: 'name' })).toBe(true);
  });

  it('places the assigned leader first then sorts by displayed full name without mutating the response', () => {
    expect(filterGoalMembers(members, '').map(member => member.name)).toEqual(['Zara Cruz', 'Ana Peña', 'Bea Reyes']);
    expect(members.map(member => member.name)).toEqual(['Zara Cruz', 'Bea Reyes', 'Ana Peña']);
  });

  it('matches member names immediately regardless of case, accents, spacing or name order', () => {
    expect(filterGoalMembers(members, '  PENA   aNA ').map(member => member.employeeNo)).toEqual(['SYN-1']);
    expect(filterGoalMembers(members, 'cruz').map(member => member.employeeNo)).toEqual(['SYN-3']);
    expect(filterGoalMembers(members, 'not a member')).toEqual([]);
    expect(filterGoalMembers(members, '  ')).toHaveLength(3);
  });

  it('does not guess leadership from job titles or add a leader absent from the member list', () => {
    const supplied = members.slice(1).map(member => ({ ...member, position: 'Team lead' }));
    expect(filterGoalMembers(supplied, '').map(member => member.name)).toEqual(['Ana Peña', 'Bea Reyes']);
    expect(filterGoalMembers([], '')).toEqual([]);
  });

  it('searches only supplied teams without changing their order, memberships or goal values', () => {
    expect(filterGoalTeams(data.teams, ' TEAM   b ')).toEqual([data.teams[1]]);
    expect(filterGoalTeams(data.teams, '')).toEqual(data.teams);
    expect(filterGoalTeams(data.teams, 'unavailable team')).toEqual([]);
    expect(filterGoalTeams(visibleGoalTeams(data, 'employee'), 'Team')).toEqual([]);
    expect(filterGoalTeams(visibleGoalTeams(data, 'admin'), 'Team A')[0]).not.toHaveProperty('members');
  });

  it('renders the shared member search with an accessible label, leader badge and alphabetical rows', () => {
    const html = renderToStaticMarkup(createElement(GoalMemberList, { members, teamName: 'Sample team' }));
    expect(html).toContain('type="search"');
    expect(html).toContain('for="goal-member-search"');
    expect(html).toContain('aria-controls="goal-member-results"');
    expect(html).toContain('goal-member-search-status');
    expect(html).toContain('goal-member-search-sort');
    expect(html).toMatch(/disabled=""[^>]*>Clear filters/);
    expect(html).toContain('Team lead');
    expect(html.indexOf('Zara Cruz')).toBeLessThan(html.indexOf('Ana Peña'));
    expect(html.indexOf('Ana Peña')).toBeLessThan(html.indexOf('Bea Reyes'));
    expect(html).not.toContain('Apply');
  });
  it('labels all seven metrics with the documented units and directions', () => {
    expect(goalMetrics.map(metric => [metric.code, metric.unit, metric.higherIsBetter])).toEqual([
      ['attendance_rate', '%', true], ['late_days', 'days', false], ['avg_reply_time', 'sec', false],
      ['active_hours', 'hrs / day', true], ['restricted_messages', 'messages', false],
      ['restricted_app_minutes', 'min', false], ['approved_overtime_hours', 'hrs', false],
    ]);
  });

  it('uses Manila calendar months at the UTC date boundary', () => {
    expect(manilaGoalMonth(new Date('2026-06-30T15:59:59Z'))).toBe('2026-06');
    expect(manilaGoalMonth(new Date('2026-06-30T16:00:00Z'))).toBe('2026-07');
  });

  it('accepts calendar months and rejects invalid or incomplete dates', () => {
    expect(validGoalMonth('2026-02')).toBe(true);
    for (const value of ['2026-00', '2026-13', '2026-2', '0000-01', '2026-02-01', 'unknown']) expect(validGoalMonth(value)).toBe(false);
    expect(goalMonthLabel('2026-11')).toBe('November 2026');
    expect(goalMonthLabel('invalid')).toBe('Selected month');
  });

  it('falls back on invalid/repeated query values and unsafe team identifiers', () => {
    expect(parseGoalFilters({ month: ['2026-10'], team: '9007199254740992', view: 'other' }, 'hr', '2026-11'))
      .toEqual({ month: '2026-11', view: 'self', teamId: null });
    expect(parseGoalFilters({ team: '-1' }, 'hr', '2026-11').teamId).toBeNull();
  });

  it('prevents an employee query from selecting a team view or another team', () => {
    expect(parseGoalFilters({ month: '2026-10', view: 'team', team: '20' }, 'employee', '2026-11'))
      .toEqual({ month: '2026-10', view: 'self', teamId: null });
    expect(visibleGoalTeams(data, 'employee')).toEqual([]);
  });

  it('recognizes only the four established roles', () => {
    expect(['employee', 'team_lead', 'hr', 'admin'].every(isGoalRole)).toBe(true);
    expect(isGoalRole('manager')).toBe(false);
  });

  it('preserves month and the last team when forming personal/team navigation URLs', () => {
    expect(goalsHref({ month: '2026-10', view: 'team', teamId: 20 })).toBe('/goals?month=2026-10&view=team&team=20');
    expect(goalsHref({ month: '2026-10', view: 'self', teamId: 20 })).toBe('/goals?month=2026-10&team=20');
    expect(goalsHref({ month: '2026-10', view: 'team', teamId: null })).toBe('/goals?month=2026-10&view=team');
  });

  it('does not show a mismatched personal record', () => {
    expect(personalGoalResults(data, viewer)).toEqual([attendance, late, missing]);
    expect(personalGoalResults(data, { ...viewer, employeeNo: 'SYN-OTHER' })).toEqual([]);
  });

  function workspace(role: GoalViewer['role'], teamId: number | null, view: 'self' | 'team' = 'team') {
    const teams = [
      { ...data.teams[0], members: [members[1], members[0]] },
      { ...data.teams[1], members: [{ ...members[2], position: 'Team lead' }] },
    ];
    return renderToStaticMarkup(createElement(GoalWorkspace, {
      viewer: { ...viewer, role }, initialFilters: { month: data.month, view, teamId },
      result: { state: 'ready', data: { ...data, teams } },
    }));
  }

  it.each(['hr', 'team_lead'] as const)('identifies the assigned lead on cards and in the %s overview', role => {
    const cards = workspace(role, null);
    expect(cards).toContain('Zara Cruz');
    expect(cards).not.toContain('Bea Reyes');
    expect(cards).not.toContain('Ana Peña');
    const overview = workspace(role, 10).split('data-goal-results')[0];
    expect(overview).toContain('Team lead');
    expect(overview).toContain('Zara Cruz');
    expect(workspace(role, 20).split('data-goal-results')[0]).not.toContain('Ana Peña');
    expect(workspace(role, 10, 'self')).not.toContain('Zara Cruz');
  });

  it.each(['admin', 'employee'] as const)('keeps team lead names out of the %s view', role => {
    expect(workspace(role, null)).not.toContain('Zara Cruz');
    expect(workspace(role, 10)).not.toContain('Zara Cruz');
  });

  it('limits team selection to the list supplied by the server, including multi-team leads', () => {
    const permitted = visibleGoalTeams(data, 'team_lead');
    expect(selectedGoalTeam(permitted, 999)).toBeUndefined();
    expect(selectedGoalTeam(permitted, 20)?.name).toBe('Synthetic Team B');
    expect(selectedGoalTeam(permitted, null)).toBeUndefined();
    expect(selectedGoalTeam([permitted[0]], null)?.id).toBe(10);
  });

  it('removes member details from the proposed Admin view without mutating source data', () => {
    expect(canViewMembers('admin')).toBe(false);
    expect(visibleGoalTeams(data, 'admin')[0].members).toBeUndefined();
    expect(visibleGoalTeams(data, 'hr')[0].members).toHaveLength(1);
    expect(data.teams[0].members).toHaveLength(1);
  });

  it('keeps API assessments and does not calculate or round a result into a different status', () => {
    expect(goalStatusLabel({ ...attendance, actual: 94.999, status: 'behind' })).toBe('Behind');
    expect(goalStatusLabel(attendance)).toBe('On track');
    expect(goalStatusLabel({ ...late, actual: 2, status: 'on_track' })).toBe('On track');
  });

  it('separates missing measurements from a genuine zero', () => {
    expect(goalValue(missing)).toBe('—');
    expect(goalStatusLabel({ ...missing, status: 'on_track' })).toBe('No data');
    expect(goalContext(missing)).toBe('No eligible replies in this month');
    expect(goalValue({ ...missing, actual: 0, status: 'on_track' })).toBe('0 sec');
    expect(goalValue({ ...missing, actual: Number.NaN })).toBe('—');
  });

  it('displays percentage attendance with the provided numerator and denominator', () => {
    expect(goalValue(attendance)).toBe('95%');
    expect(goalTarget(attendance)).toBe('≥ 95%');
    expect(goalContext(attendance)).toBe('19 days worked / 20 expected');
    expect(goalTarget({ ...late, target: Number.NaN })).toBe('—');
  });

  it('labels per-member team measures and singular personal units correctly', () => {
    expect(goalValue({ ...late, actual: 1.8 }, true)).toBe('1.8 days / member');
    expect(goalValue({ ...late, actual: 1 })).toBe('1 day');
    expect(goalTarget(late, true)).toBe('≤ 2 days / member');
    expect(goalValue({ metric: 'active_hours', target: 6, actual: 6.2, status: 'on_track' }, true)).toBe('6.2 hrs / day');
  });

  it('counts no-data goals separately without inventing a total performance score', () => {
    expect(summarizeGoals([attendance, late, missing])).toEqual({ total: 3, on_track: 1, behind: 1, no_data: 1 });
    expect(summarizeGoals([])).toEqual({ total: 0, on_track: 0, behind: 0, no_data: 0 });
  });

  it('renders actuals, targets, units and text statuses in the real breakdown component', () => {
    const html = renderToStaticMarkup(createElement(GoalBreakdownSection, { goals: [attendance, late, missing], title: 'My monthly goals' }));
    expect(html).toContain('Attendance rate');
    expect(html).toContain('95%');
    expect(html).toContain('19 days worked / 20 expected');
    expect(html).not.toContain('Scheduled attendance');
    expect(html).toContain('3d');
    expect(html).toContain('On track');
    expect(html).toContain('Behind');
    expect(html).toContain('No data');
  });

  it('distinguishes the temporary not-connected placeholder, actual empty results and API failure', () => {
    const render = (state: 'not-connected' | 'ready' | 'error') => renderToStaticMarkup(createElement(GoalBreakdownSection, { title: 'My goals', goals: [], state }));
    expect(render('not-connected')).toContain('Goals data is not available yet.');
    expect(render('not-connected')).not.toContain('No goals for this month');
    expect(render('ready')).toContain('No goals for this month');
    expect(render('error')).toContain('role="alert"');
    expect(render('error')).not.toContain('Goals data is not available yet.');
  });

  it('renders a real loading skeleton with a status announcement', () => {
    const html = renderToStaticMarkup(createElement(GoalSkeleton));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Loading goals');
    expect(html).not.toContain('On track');
  });
});

describe('Goal explanations', () => {
  const active: GoalResult = { metric: 'active_hours', actual: 7, target: 7, status: 'on_track' };
  const overtime: GoalResult = { metric: 'approved_overtime_hours', actual: 8, target: 10, status: 'on_track' };
  function breakdown(goal: GoalResult, team = false) {
    return renderToStaticMarkup(createElement(GoalBreakdownSection, { title: 'Goals', goals: [goal], team }));
  }

  it('shows a missed day even when holiday work brings the rate to 100%', () => {
    const html = breakdown({ ...attendance, actual: 100, attendance: { workedDays: 17, expectedDays: 17,
      scheduledDaysAttended: 16, missedScheduledDays: 1, additionalWorkedDays: 1 } });
    expect(html).toContain('17 days worked / 17 expected');
    expect(html).toContain('Scheduled attendance');
    expect(html).toContain('94.12%');
    expect(html).toContain('16 of 17 days');
    expect(html).toContain('Missed days</dt><dd>1</dd>');
    expect(html).toContain('Extra days worked</dt><dd>1</dd>');
    expect(html).toContain('100%');
    expect(html).toContain('On track');
  });

  it('explains extra days with no expected days without inventing a rate', () => {
    const html = breakdown({ ...attendance, actual: null, status: 'no_data', attendance: { workedDays: 1,
      expectedDays: 0, scheduledDaysAttended: 0, missedScheduledDays: 0, additionalWorkedDays: 1 } });
    expect(html).toContain('1 day worked / 0 expected');
    expect(html).toContain('Extra days worked</dt><dd>1</dd>');
    expect(html).toContain('Scheduled attendance</dt><dd>No data</dd>');
    expect(html).not.toMatch(/NaN|Infinity|0%/);
    expect(html).toContain('No data');
  });

  it('shows zero scheduled attendance when the only worked day was extra', () => {
    const html = breakdown({ ...attendance, actual: 100, attendance: { workedDays: 1, expectedDays: 1,
      scheduledDaysAttended: 0, missedScheduledDays: 1, additionalWorkedDays: 1 } });
    expect(html).toContain('Scheduled attendance</dt><dd>0%');
    expect(html).toContain('0 of 1 day');
    expect(html).toContain('100%');
    expect(html).not.toContain('No data');
  });

  it('separates scheduled attendance from the all-days result without adding another goal', () => {
    const goal = { ...attendance, actual: 105, attendance: { workedDays: 21, expectedDays: 20,
      scheduledDaysAttended: 19, missedScheduledDays: 1, additionalWorkedDays: 2 } };
    const html = breakdown(goal, true);
    expect(html).toContain('105%');
    expect(html).toContain('Scheduled attendance</dt><dd>95%');
    expect(html).toContain('19 of 20 days');
    expect(html).toContain('Missed days</dt><dd>1</dd>');
    expect(html).toContain('Extra days worked</dt><dd>2</dd>');
    expect(html.match(/data-label="Actual"/g)).toHaveLength(1);
    expect(html.match(/On track/g)).toHaveLength(1);
    const overview = renderToStaticMarkup(createElement(GoalSummarySection, {
      goals: [goal], title: 'Goals', description: '', identity: 'My goals', controls: null,
    }));
    expect(overview).toContain('105%');
    expect(overview).toContain('95% scheduled');
  });

  it('keeps team units short and labels only the per-member averages', () => {
    const html = renderToStaticMarkup(createElement(GoalSummarySection, {
      goals: [{ metric: 'restricted_messages', actual: 30.22, target: 45, status: 'on_track' }, late, active],
      title: 'Team overview', description: '', identity: 'Test', team: true, controls: null,
    }));
    expect(html.replace(/<[^>]+>/g, '')).toContain('30.22 messages');
    expect(html).not.toContain('/ member');
    expect(html.match(/Average per member/g)).toHaveLength(2);
  });

  it('shows individual misses under an on-track team average only for authorized member results', () => {
    const goals: GoalResult[] = [{ ...late, actual: 2, status: 'on_track' }];
    const members: GoalMember[] = [10, 0, 0, 0, 0].map((actual, i) => ({
      employeeNo: `SYN-${i}`, name: `Test ${i}`,
      goals: [{ ...late, actual, status: actual > 2 ? 'behind' : 'on_track' }],
    }));
    members.push({ employeeNo: 'SYN-5', name: 'Missing', goals: [{ ...late, actual: null, status: 'no_data' }] },
      { employeeNo: 'SYN-6', name: 'Other goal', goals: [{ ...attendance, actual: 90, status: 'behind' }] });
    const response = { ...data, teams: [{ id: 1, name: 'Test', goals, members }] };
    function render(role: GoalViewer['role']) {
      const team = visibleGoalTeams(response, role)[0];
      return renderToStaticMarkup(createElement(GoalBreakdownSection, {
        title: 'Team goals', team: true, goals, members: team.members,
      }));
    }
    expect(render('hr')).toContain('On track');
    expect(render('hr')).toContain('1 of 5 members behind');
    expect(render('team_lead')).toContain('1 of 5 members behind');
    expect(render('admin')).not.toContain('members behind');
  });

  it('labels only active hours with estimated clock-outs and preserves the count', () => {
    expect(breakdown(active)).not.toContain('clock-out');
    expect(breakdown({ ...active, missingClockOutCount: 0 })).not.toContain('clock-out');
    expect(breakdown({ ...active, missingClockOutCount: 1 })).toContain('1 missing clock-out.');
    expect(breakdown({ ...active, missingClockOutCount: 2 }, true)).toContain('2 missing clock-outs.');
    expect(breakdown({ ...late, missingClockOutCount: 2 })).not.toContain('clock-out');
  });

  it.each([
    [8, 'on_track', 'Within overtime limit'],
    [10, 'on_track', 'At overtime limit'],
    [11, 'behind', '1 hour over the limit'],
    [15, 'behind', '5 hours over the limit'],
  ] as const)('explains %i hours against the 10-hour overtime limit', (actual, status, explanation) => {
    const html = breakdown({ ...overtime, actual, status });
    expect(html).toContain(explanation);
    expect(html).toContain(status === 'behind' ? 'Behind' : 'On track');
  });

  it('retains per-member overtime units and omits the comparison for missing data', () => {
    const html = breakdown({ ...overtime, actual: 10.25, status: 'behind' }, true);
    expect(html).toContain('Average per team member');
    expect(html).toContain('10h 15m</td>');
    expect(html).toContain('≤ 10 hrs</td>');
    expect(html).not.toContain('/ member');
    expect(html).toContain('0.25 hours per member over the limit');
    expect(breakdown({ ...overtime, actual: null, status: 'no_data' })).not.toContain('overtime limit');
  });

  it.each([
    [active, 6.98, '6.98 hrs / day', '6h 59m', 'behind'],
    [active, 6.999, '6.999 hrs / day', '< 7h', 'behind'],
    [active, 7, '7 hrs / day', '7h', 'on_track'],
    [overtime, 7.001, '7.001 hrs', '> 7h', 'behind'],
    [overtime, 6.999, '6.999 hrs', '< 7h', 'on_track'],
  ] as const)('preserves target distinctions across views for $0.metric at $1', (metric, actual, value, readable, status) => {
    const goal = { ...metric, target: 7, actual, status };
    const member = { employeeNo: 'SYN-2', name: 'Test member', goals: [goal] };
    const views = [
      breakdown(goal), breakdown(goal, true),
      renderToStaticMarkup(createElement(GoalMemberList, { members: [member], teamName: 'Test' })),
    ];
    for (const html of views) {
      expect(html).toContain(readable.replace('<', '&lt;').replace('>', '&gt;'));
      expect(html).toContain(status === 'behind' ? 'Behind' : 'On track');
    }
    const summary = renderToStaticMarkup(createElement(GoalSummarySection, {
      goals: [goal], title: 'Goals', description: '', identity: 'My goals', controls: null,
    }));
    expect(summary.replace(/<[^>]+>/g, '')).toContain(value);
  });

  it('uses an inequality when six decimals would still hide the difference', () => {
    expect(goalValue({ ...active, actual: 6.99999999, status: 'behind' })).toBe('< 7 hrs / day');
    expect(goalValue({ ...overtime, actual: 10.0000001, status: 'behind' })).toBe('> 10 hrs');
  });
});
