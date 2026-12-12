/**
 * Compact top card of the Memory duplicates view: the latest semantic check of the chosen corpus (date, models that actually
 * judged, pairs reviewed, confirmed duplicates), its state, and the one manual "measure again" control.
 *
 * Nothing starts by itself. The start button exists only after the user presses it, is enabled only when the Hub says
 * `canStart`, and is disabled while any check is in flight or a request of this page is still outstanding.
 */
import { useContext, useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { DuplicateCheck, DuplicateCheckStarted, DuplicateCorpus } from '@agent-hub/domain';
import { DUPLICATE_CORPORA } from '@agent-hub/domain';
import { actualModels, checkInFlight, checkSignature, checkTone, confirmedDuplicates, duplicateCard, duplicateStartGate, type DuplicateCheckCardInput } from '../../packages/view-model/src/index';
import type { DuplicateCheckView } from '../../packages/client/src/duplicates';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Panel } from '../components/hub-primitives';
import { HubHttpError } from './client';
import { LiveContext, duplicatesClient, useRead } from './data';
import { Loading } from './loading';
import { ReadState, SegmentedFilter, useWebText } from './ui';

/** A running check moves as its agents finish; the card reads on this period while one is in flight. */
const RUNNING_POLL_MS = 10_000;
/** An idle card re-reads this often, in case someone else started a check. */
const IDLE_POLL_MS = 30_000;
/** How long an accepted start keeps the button disabled while the read has not yet shown the new check. */
const ACCEPT_HOLD_MS = 120_000;

/** Request codes of the Hub mapped to the localized reason; every other code reads as a generic refusal. */
const START_REASONS: Record<string, string> = {
  forbidden: 'forbidden', unsupported_capability: 'unsupported', saturated: 'saturated', invalid_request: 'invalid',
  check_busy: 'running', stale_boundary: 'running', conflict: 'running', already_running: 'running', busy: 'running',
  check_disabled: 'disabled', check_unavailable: 'unavailable', check_no_candidates: 'candidates', check_not_startable: 'forbidden',
};
/** Codes after which the check may or may not have started: the page waits for the read instead of offering a retry. */
const START_UNKNOWN = new Set(['outcome_unknown']);

/** Progress of the one start request of this page. */
export type StartState =
  | { phase: 'idle' }
  | { phase: 'working' }
  | { phase: 'held'; kind: 'accepted' | 'unknown'; baseline: string }
  | { phase: 'failed'; reason: string };

/** The state after a failed start: a Hub refusal names its reason; a lost answer or `outcome_unknown` holds the button, as the check may have started. */
export function startFailure(error: unknown, baseline: string): StartState {
  return error instanceof HubHttpError && error.status > 0 && !START_UNKNOWN.has(error.code)
    ? { phase: 'failed', reason: START_REASONS[error.code] ?? 'other' } : { phase: 'held', kind: 'unknown', baseline };
}

/** The state after an accepted start, read from the check the Hub recorded: a check that already failed is shown as failed, any other status holds the button until the read moves. */
export function startAccepted(started: Pick<DuplicateCheckStarted, 'check'>, baseline: string): StartState {
  return started.check.status === 'failed' ? { phase: 'failed', reason: 'other' } : { phase: 'held', kind: 'accepted', baseline };
}

/** Owns the single start request: one POST per click, then a hold until the read shows the new check (or a bounded time passes). */
export function useDuplicateStart(workspace: string, page: DuplicateCheckCardInput | null) {
  const { requestRefresh } = useContext(LiveContext);
  const [state, setState] = useState<StartState>({ phase: 'idle' });
  const controller = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const signature = checkSignature(page?.check ?? null);
  // Leaving the view stops waiting; a started check continues in Agent Memory and is read again later.
  useEffect(() => () => controller.current?.abort(), []);
  // The read shows a different latest check: the hold has served its purpose.
  useEffect(() => { if (state.phase === 'held' && state.baseline !== signature) setState({ phase: 'idle' }); }, [state, signature]);
  useEffect(() => {
    if (state.phase !== 'held') return;
    const timer = window.setTimeout(() => setState({ phase: 'idle' }), ACCEPT_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  /** Sends the request for the chosen corpus; a second call while one is outstanding is ignored. */
  async function start(corpus: DuplicateCorpus) {
    if (sending.current) return;
    sending.current = true;
    const own = new AbortController();
    controller.current = own;
    const baseline = signature;
    setState({ phase: 'working' });
    let next: StartState;
    try {
      next = startAccepted(await duplicatesClient.start(workspace, corpus, own.signal), baseline);
    } catch (error) {
      if (own.signal.aborted) { sending.current = false; return; }
      next = startFailure(error, baseline);
    }
    sending.current = false;
    setState(next);
    requestRefresh?.();
  }
  return { state, start };
}

/** Compact facts of one check: when, which models, how many pairs were reviewed and how many are confirmed duplicates. */
function CheckFacts({ check }: { check: DuplicateCheck }) {
  const { label, n, clock } = useWebText();
  const when = check.finishedAtMs ?? check.startedAtMs;
  const models = actualModels(check);
  const confirmed = confirmedDuplicates(check);
  return <dl className="web-facts dup-card-facts">
    <div><dt>{label('Duplicates measure date')}</dt><dd>{clock(when)}</dd></div>
    <div><dt>{label('Duplicates measure model')}</dt><dd>{models.length ? models.join(' → ') : '—'}</dd></div>
    <div><dt>{label('Duplicates measure reviewed')}</dt><dd>{n(check.labelled)}{check.labelled < check.pairs && <span className="web-muted"> / {n(check.pairs)}</span>}</dd></div>
    <div><dt>{label('Duplicates measure confirmed')}</dt><dd>{confirmed === null ? '—' : n(confirmed)}</dd></div>
  </dl>;
}

/** The status badge of a check; in flight it reads as the shared "in progress" badge. */
export function CheckState({ check }: { check: Pick<DuplicateCheck, 'status'> }) {
  const { label } = useWebText();
  return <Badge variant="outline" className="web-status" data-tone={checkTone(check.status)}>
    {label(checkInFlight(check) ? 'Duplicates measure in progress' : 'Duplicates check ' + check.status)}</Badge>;
}

/** The card for one read of the latest check; the parent owns the corpus choice and the start request. */
export function CheckCardView({ page, corpus, setCorpus, start, onStart }: {
  page: DuplicateCheckView; corpus: DuplicateCorpus; setCorpus: (corpus: DuplicateCorpus) => void; start: StartState; onStart: () => void;
}) {
  const { label } = useWebText();
  const card = duplicateCard(page, corpus);
  const gate = duplicateStartGate(page, start.phase === 'working' || start.phase === 'held');
  // The state of the latest attempt of this corpus, or of the completed check when the latest belongs to the other corpus.
  const shown = card.latest ?? card.completed;
  const showing = card.latest && card.latest.status !== 'done' ? card.latest : null;
  const note = (key: string, tone = 'web-muted') => <p className={tone + ' dup-card-note'} role="status">{label(key)}</p>;
  const badge = page.check && checkInFlight(page.check) ? <CheckState check={page.check} /> : undefined;
  return <Panel title={label('Duplicates measure')} extra={<>{badge}<SegmentedFilter label={label('Duplicates corpus')} value={corpus}
    options={DUPLICATE_CORPORA.map((name): [string, string] => [name, label('Duplicates corpus ' + name)])} onChange={value => setCorpus(value === 'docs' ? 'docs' : 'code')} /></>} className="dup-card">
    <div className="web-panel-body" aria-busy={gate === 'busy' || undefined}>
      {shown && <div className="dup-card-state">
        {!checkInFlight(shown) && <CheckState check={shown} />}
        <span className="web-muted">{label('Duplicates check corpus ' + shown.corpus)}</span>
        {showing?.error && <span className="web-warning dup-card-error">{showing.error}</span>}
      </div>}
      {card.completed
        ? <>{showing && <h3 className="dup-card-completed">{label('Duplicates measure completed')}</h3>}<CheckFacts check={card.completed} /></>
        : !showing && note('Duplicates measure none')}
      {card.busyElsewhere && note('Duplicates measure elsewhere')}
      <div className="dup-card-actions">
        <Button type="button" variant="outline" size="sm" disabled={gate !== 'ready'} aria-busy={start.phase === 'working' || undefined} onClick={onStart}>
          {start.phase === 'working' && <LoaderCircle className="web-spin" aria-hidden="true" />}{label('Duplicates measure retry')}</Button>
        <span className="web-muted dup-card-cost">{label(gate === 'old' ? 'Duplicates measure old' : gate === 'denied' ? 'Duplicates measure denied' : gate === 'busy' && checkInFlight(page.check) ? 'Duplicates measure busy' : 'Duplicates measure cost')}</span>
      </div>
      {start.phase === 'held' && note(start.kind === 'accepted' ? 'Duplicates measure accepted' : 'Duplicates measure unknown')}
      {start.phase === 'failed' && note('Duplicates measure error ' + start.reason, 'web-warning')}
    </div>
  </Panel>;
}

/** Reads the latest check (with `canStart` and the last completed one) and renders the card; polls faster while a check is in flight. */
export function DuplicateCheckCard({ workspace, corpus, setCorpus }: { workspace: string; corpus: DuplicateCorpus; setCorpus: (corpus: DuplicateCorpus) => void }) {
  const [fast, setFast] = useState(false);
  const read = useRead('memory-duplicate-check-card:' + workspace, signal => duplicatesClient.check({ workspace }, signal), undefined, fast ? RUNNING_POLL_MS : IDLE_POLL_MS);
  const data = read.value?.data ?? null;
  const usable = data && data.support === 'ok' ? data : null;
  const { state, start } = useDuplicateStart(workspace, usable);
  const busy = checkInFlight(usable?.check) || state.phase === 'held';
  useEffect(() => setFast(busy), [busy]);
  return <ReadState read={read} pending={<Loading />}>
    {() => usable ? <CheckCardView page={usable} corpus={corpus} setCorpus={setCorpus} start={state} onStart={() => void start(corpus)} /> : null}
  </ReadState>;
}
