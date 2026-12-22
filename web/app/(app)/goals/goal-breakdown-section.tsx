'use client';

import { useState } from 'react';
import { AlertCircle, Check, Inbox, Info, Target } from 'lucide-react';
import {
  goalActualValue, goalContext, goalMetrics, goalNumber, goalStatus, goalStatusLabel, goalTarget, overtimeLimit,
  scheduledAttendance, summarizeGoals, type GoalMember, type GoalResult,
} from '@/lib/goals';
import { cn } from '@/lib/utils';
import styles from './goals.module.css';

export function GoalStatusBadge({ goal }: { goal: GoalResult }) {
  const status = goalStatus(goal);
  const Icon = status === 'on_track' ? Check : status === 'behind' ? AlertCircle : Info;
  return <span className={cn(styles['status-badge'], styles[status])}><Icon aria-hidden="true" /><span>{goalStatusLabel(goal)}</span></span>;
}

export function GoalProgress({ goals, compact = false }: { goals: GoalResult[]; compact?: boolean }) {
  const counts = summarizeGoals(goals);
  if (!counts.total) return <div className={styles['progress-placeholder']}><span>No results available</span></div>;
  const label = `${counts.on_track} on track, ${counts.behind} behind, ${counts.no_data} no data; ${counts.total} goals`;
  return (
    <div className={styles['goal-progress']}>
      <div className={styles['progress-track']} role="img" aria-label={label}>
        {(['on_track', 'behind', 'no_data'] as const).map(status => counts[status] > 0
          ? <span key={status} className={styles[status]} style={{ width: `${counts[status] / counts.total * 100}%` }} /> : null)}
      </div>
      {!compact && <div className={styles['progress-legend']}>
        <span><i className={styles['good-dot']} /><strong>{counts.on_track}</strong> on track</span>
        <span><i className={styles['behind-dot']} /><strong>{counts.behind}</strong> behind</span>
        {counts.no_data > 0 && <span><i className={styles['neutral-dot']} /><strong>{counts.no_data}</strong> no data</span>}
        <span className={styles['progress-total']}>{counts.total} monthly goals</span>
      </div>}
    </div>
  );
}

export function GoalSkeleton() {
  return <section className={cn(styles.panel, styles['loading-panel'])} aria-busy="true" aria-label="Loading goals">
    <span role="status" className="sr-only">Loading goals…</span>
    <div className={cn(styles.skeleton, styles['loading-heading'])} />
    {goalMetrics.map(metric => <div className={styles['skeleton-row']} key={metric.code} aria-hidden="true">
      {[0, 1, 2, 3].map(index => <span className={styles.skeleton} key={index} />)}
    </div>)}
  </section>;
}

function AttendanceDetails({ attendance }: { attendance: NonNullable<GoalResult['attendance']> }) {
  const { expectedDays, scheduledDaysAttended, missedScheduledDays, additionalWorkedDays } = attendance;
  if (scheduledDaysAttended === undefined || missedScheduledDays === undefined || additionalWorkedDays === undefined) return null;
  const rate = scheduledAttendance(attendance);
  return <tr className={styles['attendance-row']}><td colSpan={4}>
    <dl className={styles['attendance-details']}>
      <div>
        <dt>Scheduled attendance</dt>
        <dd>{rate ?? 'No data'}{rate && <span> {goalNumber(scheduledDaysAttended)} of {goalNumber(expectedDays)} {expectedDays === 1 ? 'day' : 'days'}</span>}</dd>
      </div>
      <div><dt>Missed days</dt><dd>{goalNumber(missedScheduledDays)}</dd></div>
      <div><dt>Extra days worked</dt><dd>{goalNumber(additionalWorkedDays)}</dd></div>
    </dl>
  </td></tr>;
}

function MembersBehind({ goal, members }: { goal: GoalResult; members: GoalMember[] }) {
  const results = members.flatMap(member => member.goals.filter(item => item.metric === goal.metric));
  const { behind, on_track } = summarizeGoals(results);
  if (!behind) return null;
  const measured = behind + on_track;
  return <span className={styles['members-behind']}>
    {behind} of {measured} {measured === 1 ? 'member' : 'members'} behind
  </span>;
}

function PreciseToggle({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className={styles['precise-toggle']} title="Show the original decimal Actual values">
    <input type="checkbox" role="switch" aria-label="Precise actual values" checked={checked} onChange={event => onChange(event.currentTarget.checked)} />
    <span className={styles['precise-switch']} aria-hidden="true" /><span>Precise</span>
  </label>;
}

export function GoalBreakdownSection({
  goals, title, subtitle, team = false, members, compact = false, state = 'ready', onRetry,
}: {
  goals: GoalResult[];
  title: string;
  subtitle?: string;
  team?: boolean;
  members?: GoalMember[];
  compact?: boolean;
  state?: 'ready' | 'not-connected' | 'error' | 'empty';
  onRetry?: () => void;
}) {
  const [precise, setPrecise] = useState(false);
  const empty = state !== 'ready' || goals.length === 0;
  return <section className={cn(compact ? styles['member-goals'] : [styles.panel, styles['goals-panel']])} aria-label={title}>
    {!compact && <div className={styles['section-heading']}><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
      {!empty && <span className={styles['section-count']}>{goals.length} goals</span>}
    </div>}
    {empty ? <div className={styles['empty-state']} role={state === 'error' ? 'alert' : undefined}>
      {state === 'error' ? <AlertCircle aria-hidden="true" /> : state === 'not-connected' ? <Target aria-hidden="true" /> : <Inbox aria-hidden="true" />}
      <h3>{state === 'not-connected' ? 'Goals data is not available yet.' : state === 'error' ? 'We couldn’t load these goals' : 'No goals for this month'}</h3>
      {state !== 'not-connected' && <p>{state === 'error' ? 'Your selected month and team are saved. Please try again.' : 'Choose another month to review its results.'}</p>}
      {state === 'error' && onRetry && <button type="button" onClick={onRetry} className={styles['primary-button']}>Try again</button>}
    </div> : <>
      <div className={styles['mobile-actual-control']}><span>Actual</span><PreciseToggle checked={precise} onChange={setPrecise} /></div>
      <div className={styles['table-wrap']}><table className={styles['goals-table']}>
        <caption className="sr-only">{title}: actual results, targets and statuses.</caption>
        <thead><tr><th scope="col">Metric</th><th scope="col"><span className={styles['actual-heading']}>Actual<PreciseToggle checked={precise} onChange={setPrecise} /></span></th><th scope="col">Target</th><th scope="col">Status</th></tr></thead>
        {goals.map(goal => <tbody key={goal.metric}>
          <tr>
            <th scope="row"><span className={styles['metric-name']}>{goalMetrics.find(metric => metric.code === goal.metric)!.name}</span><span className={styles['metric-context']}>{goalContext(goal, team)}</span></th>
            <td data-label="Actual" className={styles['actual-value']}>{goalActualValue(goal, precise)}</td>
            <td data-label="Target" className={styles['target-value']}>{goalTarget(goal)}</td>
            <td className={styles['status-cell']}>
              <GoalStatusBadge goal={goal} />
              {goal.metric === 'approved_overtime_hours' && <span className={styles['metric-context']}>{overtimeLimit(goal, team)}</span>}
              {team && members && <MembersBehind goal={goal} members={members} />}
            </td>
          </tr>
          {goal.metric === 'attendance_rate' && goal.attendance && <AttendanceDetails attendance={goal.attendance} />}
        </tbody>)}
      </table></div>
      {!compact && <div className={styles['table-footer']}><Info aria-hidden="true" /><span>Meeting the exact target counts as on track.</span><span>Asia/Manila</span></div>}
    </>}
  </section>;
}
