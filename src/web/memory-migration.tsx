/** Read-only status, explicit scans, and confirmed application of Markdown migration plans. */
import { migrationMetadata, type MigrationMetadata } from '@agent-hub/domain';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import './memory-migration.css';

const endpoint = '/api/v1/memory/migration';
const pollIntervalMs = 3_000;
const requestTimeoutMs = 15_000;
const counts = ['files', 'sections', 'adds', 'duplicates', 'review', 'protected'] as const;
const failedCounts = ['files', 'sections'] as const;
const states = ['idle', 'running', 'ready', 'applied', 'failed'] as const;
const actions = ['add', 'duplicate', 'review'] as const;
const planToken = /^[0-9a-f]{64}$/i;

/** Evidence for one Markdown section and the proposed disposition. */
interface MigrationRow {
  repo: string;
  path: string;
  line: number;
  heading: string;
  category: string;
  status?: string | null;
  title: string;
  action: typeof actions[number];
  reason: string;
  note: string | null;
  protected: boolean;
}

/** One status snapshot and its evidence page. Offsets belong to the returned plan. */
interface MigrationPage extends MigrationMetadata {
  workspace: string;
  state: typeof states[number];
  plan: string | null;
  can_scan: boolean;
  can_apply: boolean;
  files: number;
  sections: number;
  adds: number;
  duplicates: number;
  review: number;
  protected: number;
  rows: MigrationRow[];
  next: number | null;
  failure?: keyof typeof copy.en.failures;
  section_limit?: number;
  error: null;
}

/** A read or one explicitly authorized write. */
type MigrationRequest = { offset: number } | { action: 'scan' } | { action: 'apply'; plan: string };

const copy = {
  en: {
    title: 'Markdown migration', warning: 'An analysis scan may use model quota.',
    scan: 'Start migration', apply: 'Apply eligible rows', confirm: 'Confirm application', cancel: 'Cancel',
    confirmTitle: 'Apply this migration plan?', confirmDescription: 'Eligible rows will create notes in Agent Memory. Markdown files will be kept.',
    writeAllowance: 'The write-limit exception applies only to this approved migration plan.',
    capacity: (projected: string, limit: string, applied: boolean) => applied
      ? `Live notes: ${projected} / ${limit}. Regular note writes may be limited.`
      : `After import: ${projected} / ${limit} live notes. Regular note writes may be limited.`,
    loading: 'Reading migration status…', sending: 'Submitting migration request…',
    readError: 'Could not read the migration status.', writeError: 'Could not confirm the request outcome. Refresh the status to see the current plan.',
    changed: 'The migration plan changed. Refresh the status to see the current plan.',
    refresh: 'Refresh status',
    progress: 'Sections analyzed', jobs: 'Model jobs finished', writes: 'Proposed writes', approximate: (time: string) => `About ${time} left`,
    rowRange: (start: string, end: string, total: string) => `Rows ${start}–${end} of ${total}`,
    empty: 'No evidence rows on this page.', previous: 'Previous page', next: 'Next page',
    unavailable: 'Scanning is unavailable. Check the workspace migration policy, note write permissions, and Agent Run access.',
    evidence: 'Review evidence', close: 'Close', protectedRow: 'Protected', page: 'Evidence page', note: 'Note',
    cleanup: 'Plan token for file cleanup',
    sectionLimit: 'Section limit',
    previousSectionLimit: 'The previous scan exceeded the old section limit.',
    retryScan: 'Start a new scan to retry.',
    failures: {
      section_limit: 'The scan found more sections than the migration limit allows.',
      inventory: 'Could not list the Markdown source files.',
      policy: 'Could not use the workspace migration policy.',
      classification: 'Could not classify the Markdown sections.',
      matching: 'Could not match sections against existing notes.',
      source_changed: 'The Markdown sources changed during migration.',
      validation: 'The migration plan did not pass validation.',
      quota: 'Note write limit reached. Check the limits and retry applying the saved plan.',
      commit: 'Could not save the migration changes.',
      coverage: 'The migration could not account for all source sections.',
      interrupted: 'The migration was interrupted.',
      storage: 'Could not access migration storage.',
    },
    states: { idle: 'Ready to scan', running: 'Analysis running', ready: 'Preview ready', applied: 'Plan applied', failed: 'Migration failed' },
    counts: { files: 'Files', sections: 'Sections', adds: 'Eligible', duplicates: 'Duplicates', review: 'Review', protected: 'Protected' },
    actions: { add: 'Add', duplicate: 'Duplicate', review: 'Review' },
  },
  ru: {
    title: 'Миграция Markdown', warning: 'Анализ может расходовать квоту моделей.',
    scan: 'Начать миграцию', apply: 'Применить подходящие записи', confirm: 'Подтвердить применение', cancel: 'Отмена',
    confirmTitle: 'Применить этот план миграции?', confirmDescription: 'Для подходящих записей будут созданы заметки в Agent Memory. Файлы Markdown сохранятся.',
    writeAllowance: 'Исключение из лимита записи действует только для этого утверждённого плана.',
    capacity: (projected: string, limit: string, applied: boolean) => applied
      ? `Активные и непроверенные заметки: ${projected} / ${limit}. Обычная запись может быть ограничена.`
      : `После импорта: ${projected} / ${limit} активных и непроверенных заметок. Обычная запись может быть ограничена.`,
    loading: 'Загрузка статуса миграции…', sending: 'Отправка запроса на миграцию…',
    readError: 'Не удалось получить статус миграции.', writeError: 'Не удалось подтвердить результат запроса. Обновите статус, чтобы увидеть текущий план.',
    changed: 'План миграции изменился. Обновите статус, чтобы увидеть текущий план.',
    refresh: 'Обновить статус',
    progress: 'Разделов обработано', jobs: 'Задач для моделей завершено', writes: 'Записей к добавлению', approximate: (time: string) => `Осталось около ${time}`,
    rowRange: (start: string, end: string, total: string) => `Строки ${start}–${end} из ${total}`,
    empty: 'На этой странице нет результатов.', previous: 'Предыдущая страница', next: 'Следующая страница',
    unavailable: 'Анализ недоступен. Проверьте политику миграции проекта, разрешение на запись заметок и доступ к Agent Run.',
    evidence: 'Посмотреть результаты', close: 'Закрыть', protectedRow: 'Защищено', page: 'Страница результатов', note: 'Заметка',
    cleanup: 'Идентификатор плана для очистки файлов',
    sectionLimit: 'Лимит разделов',
    previousSectionLimit: 'Прошлый анализ превысил прежний лимит разделов.',
    retryScan: 'Запустите анализ снова.',
    failures: {
      section_limit: 'При анализе найдено больше разделов, чем допускает лимит миграции.',
      inventory: 'Не удалось составить список исходных файлов Markdown.',
      policy: 'Не удалось использовать политику миграции проекта.',
      classification: 'Не удалось классифицировать разделы Markdown.',
      matching: 'Не удалось сопоставить разделы с существующими заметками.',
      source_changed: 'Исходные файлы Markdown изменились во время миграции.',
      validation: 'План миграции не прошёл проверку.',
      quota: 'Достигнут лимит записи заметок. Проверьте лимиты и примените сохранённый план повторно.',
      commit: 'Не удалось сохранить изменения миграции.',
      coverage: 'Не удалось охватить все исходные разделы при миграции.',
      interrupted: 'Миграция была прервана.',
      storage: 'Не удалось получить доступ к хранилищу миграции.',
    },
    states: { idle: 'Готово к анализу', running: 'Идёт анализ', ready: 'Предпросмотр готов', applied: 'План применён', failed: 'Ошибка миграции' },
    counts: { files: 'Файлы', sections: 'Разделы', adds: 'Подходящие', duplicates: 'Дубликаты', review: 'На проверку', protected: 'Защищённые' },
    actions: { add: 'Добавить', duplicate: 'Дубликат', review: 'Проверить' },
  },
};

/** Recognizes JSON objects for field-by-field response validation. */
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Counts and offsets must be nonnegative safe integers. */
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Accepts resident evidence with all fields needed by the preview. */
function migrationRow(value: unknown): value is MigrationRow {
  return record(value) && ['repo', 'path', 'heading', 'category', 'title', 'reason'].every(key => typeof value[key] === 'string') &&
    count(value.line) && value.line > 0 && (value.status == null || typeof value.status === 'string') && actions.some(action => action === value.action) && typeof value.protected === 'boolean' &&
    (value.note === null || typeof value.note === 'string');
}

/** Rejects malformed or wrong-workspace snapshots and cursors that cannot advance. */
function migrationPage(value: unknown, workspace: string, offset: number): value is Omit<MigrationPage, keyof MigrationMetadata | 'failure' | 'section_limit'> & Record<string, unknown> {
  return record(value) && value.workspace === workspace && states.some(state => state === value.state) &&
    (value.plan === null || (typeof value.plan === 'string' && planToken.test(value.plan))) &&
    typeof value.can_scan === 'boolean' && typeof value.can_apply === 'boolean' &&
    counts.every(key => count(value[key])) && Array.isArray(value.rows) && value.rows.every(migrationRow) &&
    (value.next === null || (count(value.next) && value.next > offset)) &&
    value.error === null;
}

/** Sends one same-origin request and keeps only display-safe failure metadata from a valid snapshot. */
export async function requestMigration(workspace: string, request: MigrationRequest, signal: AbortSignal): Promise<MigrationPage> {
  const offset = 'offset' in request ? request.offset : 0;
  let url = endpoint;
  const options: RequestInit = { mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal };
  if ('action' in request) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json', 'X-Agent-Hub-Duplicates': '1' };
    options.body = JSON.stringify({ workspace, ...request });
  } else {
    url += '?' + new URLSearchParams({ workspace, offset: String(offset) });
  }
  const response = await fetch(url, options);
  if (!response.ok) throw new Error('Migration request failed');
  const data: unknown = await response.json();
  if (!migrationPage(data, workspace, offset)) throw new Error('Invalid migration status');
  const { failure, section_limit, classification_sections_done, classification_eta_seconds, classification_total, classification_finished,
    rows_total, planned_writes, write_rate_scope, ordinary_live_capacity, ...base } = data;
  const page = { ...base, ...migrationMetadata({
    classification_sections_done, classification_eta_seconds, classification_total, classification_finished,
    rows_total, planned_writes, write_rate_scope, ordinary_live_capacity,
  }, base.state, base.sections, base.adds, offset, base.rows.length, base.next) };
  if (page.state === 'ready' && failure === 'quota') return { ...page, failure };
  if (page.state !== 'failed') return page;
  return {
    ...page,
    ...(typeof failure === 'string' && Object.hasOwn(copy.en.failures, failure)
      ? { failure: failure as keyof typeof copy.en.failures } : {}),
    ...(count(section_limit) ? { section_limit } : {}),
  };
}

/** Returns the exact plan that can be shown for confirmation. */
export function applicableMigrationPlan(page: MigrationPage | null): string | null {
  return page?.state === 'ready' && page.can_apply && page.adds + page.duplicates > 0 ? page.plan : null;
}

/** Formats a supplied estimate at a useful granularity without calculating a client-side ETA. */
function estimate(seconds: number, locale: string) {
  const [unit, scale] = seconds < 60 ? ['second', 1] : seconds < 3600 ? ['minute', 60] : seconds < 86400 ? ['hour', 3600] : ['day', 86400];
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short' }).format(Math.ceil(seconds / scale));
}

/** Resets the migration status, evidence, and request ownership when the workspace changes. */
export function MemoryMigration({ workspace, ru }: { workspace: string; ru: boolean }) {
  return <MigrationPreview key={workspace} workspace={workspace} ru={ru} />;
}

/** Loads workspace status on mount and owns requests, polling, and plan confirmation. */
function MigrationPreview({ workspace, ru }: { workspace: string; ru: boolean }) {
  const t = ru ? copy.ru : copy.en;
  const locale = ru ? 'ru' : 'en';
  const number = new Intl.NumberFormat(locale);
  const headingId = useId();
  const warningId = useId();
  const [page, setPage] = useState<MigrationPage | null>(null);
  const [offsets, setOffsets] = useState([0]);
  const [pending, setPending] = useState<'read' | 'write' | null>(null);
  const [error, setError] = useState<'readError' | 'writeError' | 'changed' | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const scanButton = useRef<HTMLButtonElement>(null);
  const evidenceDialog = useRef<HTMLDivElement>(null);
  const restoreStatusFocus = useRef(false);

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  /** Serializes requests and commits a result only while its controller still owns the preview. */
  const load = useCallback(async (request: MigrationRequest, history: number[], expectedPlan?: string | null) => {
    if (active.current) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), requestTimeoutMs);
    active.current = controller;
    const mutation = 'action' in request;
    setPending(mutation ? 'write' : 'read');
    setError(null);
    if (mutation) setPage(null);
    try {
      const result = await requestMigration(workspace, request, controller.signal);
      if (active.current !== controller) return;
      if (controller.signal.aborted) throw new Error('Migration request timed out');
      if (expectedPlan !== undefined && result.plan !== expectedPlan) {
        setPage(null);
        setError('changed');
        return;
      }
      setPage(result);
      setOffsets(history);
    } catch {
      if (active.current === controller) {
        setPage(null);
        setError(mutation ? 'writeError' : 'readError');
      }
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        setPending(null);
      }
    }
  }, [workspace]);

  /** Reads the current workspace status from the first evidence offset. */
  const refresh = useCallback(() => {
    void load({ offset: 0 }, [0]);
  }, [load]);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (pending || error || page?.state !== 'running') return;
    let timer: number | undefined;
    const pause = () => window.clearTimeout(timer);
    const schedule = () => {
      pause();
      if (!document.hidden) timer = window.setTimeout(() => { void load({ offset: 0 }, [0]); }, pollIntervalMs);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', schedule);
    return () => {
      pause();
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', schedule);
    };
  }, [pending, error, page, load]);

  const canScan = !pending && page?.can_scan === true && page.state !== 'running';
  const unavailable = page && !page.can_scan && page.state !== 'running';
  const status = page ? (unavailable && page.state === 'idle' ? '' : t.states[page.state]) : error ? '' : t.loading;
  const plan = applicableMigrationPlan(page);
  const evidence = page && (page.state === 'ready' || page.state === 'applied') ? page : null;
  const failed = page?.state === 'failed' ? page : null;
  const totals = failed ?? evidence;
  const capacity = evidence?.ordinary_live_capacity;
  const next = page?.next ?? null;
  const offset = offsets.at(-1) ?? 0;
  const done = page?.classification_sections_done;
  const eta = page?.classification_eta_seconds;
  const jobs = page?.classification_total;
  const finishedJobs = page?.classification_finished;
  const evidenceRange = evidence?.rows_total !== undefined && evidence.rows.length > 0
    ? t.rowRange(number.format(offset + 1), number.format(offset + evidence.rows.length), number.format(evidence.rows_total))
    : t.page + ' ' + number.format(offsets.length);
  useEffect(() => {
    if (evidenceDialog.current) evidenceDialog.current.scrollTop = 0;
  }, [offset]);

  return <section className="panel memory-migration" aria-labelledby={headingId}>
    <header className="panel-heading"><h2 id={headingId}>{t.title}</h2></header>
    <div className="web-panel-body memory-migration-body">
      <div className="memory-migration-actions">
        <Button ref={scanButton} type="button" size="sm" aria-disabled={!canScan} aria-describedby={warningId} onClick={() => {
          if (!canScan || active.current) return;
          void load({ action: 'scan' }, [0]);
        }}>{t.scan}</Button>
        {(error || unavailable || page?.state === 'failed') && <Button type="button" size="sm" variant="outline" disabled={Boolean(pending)} onClick={refresh}>{t.refresh}</Button>}
        <Dialog open={confirm !== null} onOpenChange={shown => setConfirm(shown ? plan : null)}>
          {plan && <DialogTrigger asChild>
            <Button type="button" size="sm" variant="outline" disabled={Boolean(pending)}>{t.apply}</Button>
          </DialogTrigger>}
          <DialogContent className="memory-migration-confirm" showCloseButton={false} onCloseAutoFocus={event => {
            if (!restoreStatusFocus.current) return;
            restoreStatusFocus.current = false;
            event.preventDefault();
            scanButton.current?.focus();
          }}>
            <DialogTitle>{t.confirmTitle}</DialogTitle>
            <DialogDescription>{t.confirmDescription}{evidence?.write_rate_scope === 'approved_migration' && ' ' + t.writeAllowance}</DialogDescription>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">{t.cancel}</Button></DialogClose>
              <Button type="button" disabled={Boolean(pending) || !plan || plan !== confirm} onClick={() => {
                if (!plan || plan !== confirm || active.current) return;
                restoreStatusFocus.current = true;
                setConfirm(null);
                void load({ action: 'apply', plan }, [0]);
              }}>{t.confirm}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      <div className="memory-migration-status">
        <p role="status">
          {pending === 'write' ? t.sending : status}
          {page?.failure && ' · ' + (page.failure === 'section_limit' && page.section_limit === undefined
            ? t.previousSectionLimit + (canScan ? ' ' + t.retryScan : '')
            : t.failures[page.failure])}
        </p>
        <p id={warningId} className="web-muted">{t.warning}</p>
      </div>
      {page?.state === 'running' && done !== undefined && <div className="memory-migration-progress">
        <progress value={done} max={page.sections} aria-label={t.progress} aria-valuetext={number.format(done) + ' / ' + number.format(page.sections)} />
        <p><strong>{number.format(done)} / {number.format(page.sections)}</strong> {t.progress}</p>
        {eta !== undefined && <p className="web-muted">{t.approximate(estimate(eta, locale))}</p>}
      </div>}
      {page?.state === 'running' && jobs !== undefined && finishedJobs !== undefined && <p className="memory-migration-jobs web-muted">
        {number.format(finishedJobs)} / {number.format(jobs)} {t.jobs}
      </p>}
      {error && <p role="alert" className="web-warning">{t[error]}</p>}
      {unavailable && <p className="web-muted">{t.unavailable}</p>}
      {totals && <dl className="memory-migration-counts">
        {(failed ? failedCounts : counts).map(key => <div key={key}><dt className="web-muted">{key === 'adds' && totals.planned_writes !== undefined ? t.writes : t.counts[key]}</dt><dd>{number.format(totals[key])}</dd></div>)}
        {failed?.section_limit !== undefined && <div>
          <dt className="web-muted">{t.sectionLimit}</dt><dd>{number.format(failed.section_limit)}</dd>
        </div>}
      </dl>}
      {capacity?.reached && <p className="memory-migration-capacity web-warning">
        {t.capacity(number.format(capacity.projected), number.format(capacity.limit), page?.state === 'applied')}
      </p>}
      {evidence && <Dialog key={evidence.plan}>
        <DialogTrigger asChild><Button type="button" size="sm" variant="outline">{t.evidence}</Button></DialogTrigger>
        <DialogContent ref={evidenceDialog} className="memory-migration-evidence" aria-describedby={undefined} showCloseButton={false}>
          <header className="memory-migration-evidence-header">
            <DialogTitle>{t.evidence}</DialogTitle>
            <div className="memory-migration-actions">
              {(offsets.length > 1 || next !== null) && <>
                <Button type="button" size="sm" variant="outline" aria-disabled={Boolean(pending) || offsets.length === 1} onClick={() => {
                  if (offsets.length === 1 || active.current) return;
                  const previous = offsets.slice(0, -1);
                  void load({ offset: previous.at(-1) ?? 0 }, previous, evidence.plan);
                }}>{t.previous}</Button>
                <span role="status">{evidenceRange}</span>
                <Button type="button" size="sm" variant="outline" aria-disabled={Boolean(pending) || next === null} onClick={() => {
                  if (next !== null && !active.current) void load({ offset: next }, [...offsets, next], evidence.plan);
                }}>{t.next}</Button>
              </>}
              <DialogClose asChild><Button type="button" size="sm" variant="outline">{t.close}</Button></DialogClose>
            </div>
          </header>
          <section className="memory-migration-evidence-body" aria-label={t.page} aria-busy={Boolean(pending)}>
            {evidence.rows.length === 0 ? <p className="web-muted">{t.empty}</p> : <ul className="memory-migration-rows">
              {evidence.rows.map((row, index) => <li key={offset + index}>
                <strong>{row.title || row.heading}</strong>
                <div className="web-muted"><code>{row.repo}/{row.path}:{row.line}</code></div>
                <div>{[t.actions[row.action], row.category, row.category === 'document' && row.action === 'add' ? (ru ? 'черновик' : 'draft') : '', row.status, row.protected ? t.protectedRow : ''].filter(Boolean).join(' · ')}</div>
                {row.heading && row.heading !== row.title && <div>{row.heading}</div>}
                {row.reason && <div className="web-muted">{row.reason}</div>}
                {row.note && <div className="web-muted">{t.note} <code>{row.note}</code></div>}
              </li>)}
            </ul>}
          </section>
        </DialogContent>
      </Dialog>}
      {page?.state === 'applied' && page.plan && <details className="memory-migration-details">
        <summary>{t.cleanup}</summary>
        <code>{page.plan}</code>
      </details>}
    </div>
  </section>;
}
