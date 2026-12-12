import type { ReactNode } from 'react';
import { countsTowardGoal, goalByOwner, goalProgress, personGoal, personKey, signedByNow, signedBetween } from '../../domain/lta';
import type { Agreement, Employee } from '../../domain/types';
import { useLookups } from '../../state/hooks';
import { useData } from '../../state/store';
import { setUI, useUI, type LtaGoalView } from '../../state/ui';
import { Donut, Legend } from '../../ui/charts';
import { GoalBar } from '../../ui/LtaParts';
import { Avatar, Segmented, cx } from '../../ui/primitives';
import type { AnalyticsScope } from '../Analytics';
import { Delta, KpiTile, MiniDonut, Panel } from './shared';

export const LTA_COLOR = '#1F3F66';
const REST_OF_TEAM = '#9DB6D4';
const OTHERS_COLOR = '#7B8490';
const TO_GO = '#E3E6EB';

const scrollToGoal = () => document.getElementById('sec-lta-goal')?.scrollIntoView({ behavior: 'smooth', block: 'center' });

/** Yearly (team) or individual goal. Each Analytics view remembers its own choice for the session. */
export function useGoalView(page: 'team' | 'individual'): [LtaGoalView, (v: LtaGoalView) => void] {
  const view = useUI((s) => s.ltaGoalView[page]);
  return [view, (v) => setUI((s) => ({ ltaGoalView: { ...s.ltaGoalView, [page]: v } }))];
}

export function GoalSwitch({ page }: { page: 'team' | 'individual' }) {
  const [view, setView] = useGoalView(page);
  return (
    <Segmented
      size="sm"
      label="LTA goal"
      value={view}
      onChange={setView}
      options={[
        { value: 'yearly', label: 'Yearly goal' },
        { value: 'individual', label: 'Individual goal' },
      ]}
    />
  );
}

/** Two panes side by side that slide between each other. The hidden one can't be focused or read. */
function GoalPanes({ view, yearly, individual }: { view: LtaGoalView; yearly: ReactNode; individual: ReactNode }) {
  return (
    <div className="goal-panes">
      <div className={cx('goal-track', view === 'individual' && 'is-second')}>
        <div className={cx('goal-pane', view !== 'yearly' && 'is-off')} inert={view !== 'yearly'}>
          {yearly}
        </div>
        <div className={cx('goal-pane', view !== 'individual' && 'is-off')} inert={view !== 'individual'}>
          {individual}
        </div>
      </div>
    </div>
  );
}

/** LTAs counted toward the goal for the selected year. With an employee filter, only theirs. */
function useGoalData(scope: AnalyticsScope) {
  const L = useLookups();
  const all = useData((d) => d.agreements);
  const settings = useData((d) => d.settings);
  const ids = scope.dims.employeeIds;
  const list = ids.length ? all.filter((a) => ids.some((id) => personKey(a.owner) === `emp:${id}`)) : all;
  return { L, all, list, settings, goalFor: (id: string) => personGoal(settings, L.employees, id) };
}

function GoalDelta({ list, scope }: { list: Agreement[]; scope: AnalyticsScope }) {
  const { year, today } = scope;
  if (String(year) > today.slice(0, 4) || !signedBetween(list, `${year - 1}-01-01`, `${year - 1}-12-31`).length) return null;
  const current = String(year) === today.slice(0, 4);
  return <Delta cur={signedByNow(list, year, today)} prev={signedByNow(list, year - 1, today, current)} kind="count" label={current ? `vs same point ${year - 1}` : `vs ${year - 1}`} />;
}

const toGo = (n: number, goal: number) => (n >= goal ? (n > goal ? `Goal met, ${n - goal} over` : 'Goal met') : `${goal - n} to go`);

export function TeamLtaKpi({ scope }: { scope: AnalyticsScope }) {
  const { list, settings } = useGoalData(scope);
  const g = goalProgress(list, scope.year, settings.ltaGoal, scope.today);
  return <KpiTile label="LTAs" value={<OfGoal n={g.signed} goal={settings.ltaGoal} />} delta={<GoalDelta list={list} scope={scope} />} sub={`${scope.year} goal · ${toGo(g.signed, settings.ltaGoal)}`} onClick={scrollToGoal} />;
}

export function PersonLtaKpi({ scope, employeeId }: { scope: AnalyticsScope; employeeId: string }) {
  const { all, goalFor } = useGoalData(scope);
  const mine = all.filter((a) => personKey(a.owner) === `emp:${employeeId}`);
  const n = goalProgress(mine, scope.year, 1, scope.today).signed;
  const goal = goalFor(employeeId);
  return <KpiTile label="LTAs" value={<OfGoal n={n} goal={goal} />} delta={<GoalDelta list={mine} scope={scope} />} sub={`${scope.year} individual goal · ${toGo(n, goal)}`} onClick={scrollToGoal} />;
}

function OfGoal({ n, goal }: { n: number; goal: number }) {
  return (
    <>
      {n}
      <span className="kpi-of">/ {goal}</span>
    </>
  );
}

/** Headline panel beside on-time and first-pass: the team's year, or each person against their own goal. */
export function TeamLtaPanel({ scope, onEmployee }: { scope: AnalyticsScope; onEmployee: (id: string) => void }) {
  const { L, list, settings, goalFor } = useGoalData(scope);
  const [view] = useGoalView('team');
  const { year, today } = scope;
  const goal = settings.ltaGoal;
  const g = goalProgress(list, year, goal, today);
  const owners = goalByOwner(list, year);
  const ids = scope.dims.employeeIds;
  const count = (e: Employee) => owners.get(`emp:${e.id}`) ?? 0;
  const team = L.employees.filter((e) => (ids.length ? ids.includes(e.id) : e.active || count(e) > 0));
  const others = g.signed - team.reduce((n, e) => n + count(e), 0);
  const met = team.filter((e) => count(e) >= goalFor(e.id)).length;
  const slices = [
    ...team.map((e) => ({ key: e.id, label: e.displayName, color: e.color, value: count(e) })),
    ...(others > 0 ? [{ key: '__others', label: 'Supply Chain PMs and others', color: OTHERS_COLOR, value: others }] : []),
    { key: '__togo', label: 'To go', color: TO_GO, value: g.remaining },
  ];
  return (
    <Panel title="LTAs" id="sec-lta-goal" actions={<GoalSwitch page="team" />}>
      <GoalPanes
        view={view}
        yearly={
          <div className="outcome-block">
            <Donut slices={slices} centerValue={g.signed} centerLabel={`of ${goal}`} size={210} ariaLabel={`${g.signed} of ${goal} LTAs toward the ${year} goal, by owner`} />
            <div className="outcome-stats">
              <Legend layout="column" items={slices} />
              <dl className="stat-list">
                {String(year) === today.slice(0, 4) && <div><dt>Even pace by today</dt><dd>{Math.round(g.pace)}</dd></div>}
                {g.offGoal > 0 && <div><dt>Made but not in goal</dt><dd>{g.offGoal}</dd></div>}
              </dl>
            </div>
          </div>
        }
        individual={
          <div className="goal-people">
            {team.map((e) => (
              <div key={e.id} className="goal-person" style={{ ['--bar' as string]: e.color }}>
                <div className="goal-person-head">
                  <button type="button" className="emp-link" onClick={() => onEmployee(e.id)}>
                    <Avatar employee={e} size={26} />
                    {e.displayName}
                  </button>
                  <span>
                    <b>{count(e)}</b> <span className="muted">of {goalFor(e.id)}</span>
                  </span>
                </div>
                <GoalBar signed={count(e)} goal={goalFor(e.id)} label={`${e.displayName}: LTAs toward the ${year} individual goal`} scale={false} />
                <span className="muted small">{toGo(count(e), goalFor(e.id))}</span>
              </div>
            ))}
            <dl className="stat-list">
              <div><dt>Met their goal</dt><dd>{met} of {team.length}</dd></div>
              {others > 0 && <div><dt>Made by Supply Chain PMs and others</dt><dd>{others}</dd></div>}
            </dl>
          </div>
        }
      />
      <GoalNote year={year} />
    </Panel>
  );
}

/** One person: their own goal, or their part of the team's year. */
export function PersonLtaPanel({ scope, employeeId }: { scope: AnalyticsScope; employeeId: string }) {
  const { L, all, settings, goalFor } = useGoalData(scope);
  const [view] = useGoalView('individual');
  const { year, today } = scope;
  const emp = L.empById.get(employeeId);
  const key = `emp:${employeeId}`;
  const name = emp?.displayName ?? '';
  const g = goalProgress(all, year, settings.ltaGoal, today);
  const own = goalByOwner(all, year).get(key) ?? 0;
  const goal = goalFor(employeeId);
  const inYear = signedBetween(all, `${year}-01-01`, `${year}-12-31`);
  const collaborated = inYear.filter((a) => a.collaborators.some((p) => personKey(p) === key)).length;
  const offGoal = inYear.filter((a) => personKey(a.owner) === key && !countsTowardGoal(a)).length;
  const mine = [
    { key: 'own', label: 'Owned, in goal', color: LTA_COLOR, value: own },
    { key: 'togo', label: 'To go', color: TO_GO, value: Math.max(0, goal - own) },
  ];
  const team = [
    { key: 'own', label: name, color: LTA_COLOR, value: own },
    { key: 'rest', label: 'Everyone else', color: REST_OF_TEAM, value: g.signed - own },
    { key: 'togo', label: 'To go', color: TO_GO, value: g.remaining },
  ];
  return (
    <Panel title="LTAs" id="sec-lta-goal" actions={<GoalSwitch page="individual" />}>
      <GoalPanes
        view={view}
        yearly={
          <div className="outcome-block">
            <Donut slices={team} centerValue={g.signed} centerLabel={`of ${settings.ltaGoal}`} size={190} ariaLabel={`${g.signed} of ${settings.ltaGoal} LTAs toward the ${year} goal, ${own} by ${name}`} />
            <div className="outcome-stats">
              <Legend layout="column" items={team} />
            </div>
          </div>
        }
        individual={
          <div className="outcome-block">
            <Donut slices={mine} centerValue={own} centerLabel={`of ${goal}`} size={190} ariaLabel={`${own} of ${goal} LTAs toward ${name}'s ${year} goal`} />
            <div className="outcome-stats">
              <Legend layout="column" items={mine} />
              <dl className="stat-list">
                <div><dt>As collaborator</dt><dd>{collaborated}</dd></div>
                {offGoal > 0 && <div><dt>Owned, not in goal</dt><dd>{offGoal}</dd></div>}
              </dl>
            </div>
          </div>
        }
      />
      <GoalNote year={year} />
    </Panel>
  );
}

function GoalNote({ year }: { year: number }) {
  return (
    <p className="muted small goal-note">
      All of {year}, credited to the owner.{' '}
      <a className="link-btn" href="#/config?section=ltas" data-pdf-skip>
        Change goals
      </a>
    </p>
  );
}

/** Comparison table cell: owned LTAs against the yearly or the individual goal. */
export function LtaGoalCell({ scope, employeeId }: { scope: AnalyticsScope; employeeId: string }) {
  const { all, settings, goalFor } = useGoalData(scope);
  const [view] = useGoalView('team');
  const n = goalByOwner(all, scope.year).get(`emp:${employeeId}`) ?? 0;
  const goal = view === 'yearly' ? settings.ltaGoal : goalFor(employeeId);
  return (
    <span className="cell-donut">
      <MiniDonut value={Math.min(1, n / goal)} size={34} color={LTA_COLOR} rest={TO_GO} />
      <span className="cell-goal">
        {n} <span className="muted">/ {goal}</span>
      </span>
    </span>
  );
}
