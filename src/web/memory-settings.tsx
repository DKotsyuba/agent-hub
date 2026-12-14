/** Workspace quota editor backed by the resident's revision-checked settings endpoint. */
import { decodeSettingsSnapshot, MEMORY_SETTINGS_HEADER, MEMORY_SETTINGS_PATH, SETTINGS_LIMIT_MAX,
  type SettingsLimits as Limits, type SettingsMutation as Mutation, type SettingsOperation as Request, type SettingsSnapshot as Snapshot } from '@agent-hub/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Panel } from '../components/hub-primitives';

const quotas = [
  ['adds_per_hour', 'Adds per author per hour', 'Добавления автора за час'],
  ['mutations_per_hour', 'Changes per author per hour', 'Изменения автора за час'],
  ['adds_per_day', 'Workspace adds per day', 'Добавления в проект за сутки'],
  ['max_live', 'Live notes', 'Активные заметки'],
  ['max_unverified', 'Unverified notes', 'Непроверенные заметки'],
] as const;
type Quota = typeof quotas[number][0];
type Fields = Record<Quota, string>;

/** A local edit retains the revision of the base from which it was created. */
interface Draft {
  revision: string;
  fields: Fields;
}

type WriteFailure = 'not_sent' | 'refused' | 'conflict' | 'unknown';
type WriteResult = WriteFailure | 'reconciled' | 'saved';
const knownFailures = {
  settings_not_sent: [503, 'not_sent'], settings_conflict: [409, 'conflict'],
  invalid_settings: [400, 'refused'], invalid_request: [400, 'refused'],
  forbidden: [403, 'refused'], not_found: [404, 'refused'], unsupported_capability: [422, 'refused'],
} as const;

/** Carries a recognized write outcome and omits remote diagnostic text. */
class SettingsError extends Error {
  constructor(readonly outcome: WriteFailure) {
    super('Workspace settings request failed');
  }
}

/** Reads or changes settings through Hub, with one revision required for every write. */
async function requestSettings(workspace: string, operation: Request, signal: AbortSignal): Promise<Snapshot> {
  const response = await fetch(MEMORY_SETTINGS_PATH, {
    method: 'POST',
    mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', [MEMORY_SETTINGS_HEADER]: '1' },
    body: JSON.stringify({ workspace, ...operation }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = body?.error?.code;
    const known = typeof code === 'string' && Object.hasOwn(knownFailures, code)
      ? knownFailures[code as keyof typeof knownFailures] : null;
    throw new SettingsError(known && known[0] === response.status ? known[1] : 'unknown');
  }
  return decodeSettingsSnapshot(workspace, await response.json());
}

/** Preserves empty or invalid input as text until all five values can be submitted together. */
function editLimits(fields: Fields): Limits | null {
  const limits = {} as Limits;
  for (const [key] of quotas) {
    const value = Number(fields[key]);
    if (!/^[0-9]+$/.test(fields[key]) || !Number.isInteger(value) || value < 1 || value > SETTINGS_LIMIT_MAX) return null;
    limits[key] = value;
  }
  return limits;
}

/** The three note write rates suspended in migration mode. */
const suspendedRates: readonly Quota[] = ['adds_per_hour', 'mutations_per_hour', 'adds_per_day'];

/** True only when the resident reports the suspended mode and the effective rate is 0; a 0 alone stays a plain zero. */
export function unlimitedRate(snapshot: Pick<Snapshot, 'migration_mode' | 'effective'>, key: Quota): boolean {
  return snapshot.migration_mode === true && suspendedRates.includes(key) && snapshot.effective[key] === 0;
}

/** Initializes untouched form fields from the saved base. */
function limitFields(limits: Limits): Fields {
  return Object.fromEntries(quotas.map(([key]) => [key, String(limits[key])])) as Fields;
}

/** Displays and edits one workspace. The parent keys the component by workspace. */
export function MemorySettings({ workspace, ru }: { workspace: string; ru: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [readError, setReadError] = useState(false);
  const [result, setResult] = useState<WriteResult | null>(null);
  const request = useRef<{ controller: AbortController; writing: boolean } | null>(null);
  const reconcile = useRef(false);

  /** Refreshes live counters and installs the current revision after a verified reread. */
  const read = useCallback(async (reload = false) => {
    if (request.current && (!reload || request.current.writing)) return;
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { controller, writing: false };
    const rechecking = reload || reconcile.current;
    if (rechecking) setRefreshing(true);
    try {
      const current = await requestSettings(workspace, { action: 'get' }, controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot(current);
      setReadError(false);
      if (rechecking) {
        setDraft(null);
        setResult(reload ? null : 'reconciled');
        reconcile.current = false;
      }
    } catch {
      if (!controller.signal.aborted) setReadError(true);
    } finally {
      if (request.current?.controller === controller) {
        request.current = null;
        if (rechecking) setRefreshing(false);
      }
    }
  }, [workspace]);

  useEffect(() => {
    void read();
    const timer = window.setInterval(() => {
      if (!document.hidden) void read();
    }, 5000);
    return () => {
      window.clearInterval(timer);
      request.current?.controller.abort();
      request.current = null;
    };
  }, [read]);

  const stale = result === 'conflict' || (draft !== null && draft.revision !== snapshot?.revision);
  const fields = snapshot ? draft?.fields ?? limitFields(snapshot.base) : null;
  const limits = fields && editLimits(fields);
  const changed = snapshot && limits && quotas.some(([key]) => limits[key] !== snapshot.base[key]);
  const blocked = !snapshot || busy || refreshing || stale || readError || result === 'unknown';
  const locale = ru ? 'ru' : 'en';
  const number = new Intl.NumberFormat(locale);
  const datetime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });

  /** Formats a release or expiration in the viewer's time zone. */
  function time(value: number | null): string {
    return value === null ? (ru ? 'Нет' : 'None') : datetime.format(value);
  }

  /** Sends one explicit mutation. Only a read follows an uncertain response. */
  async function mutate(operation: Mutation) {
    if (!snapshot || blocked || request.current?.writing || (operation.action !== 'save' && draft)) return;
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { controller, writing: true };
    setBusy(true);
    setResult(null);
    const revision = draft?.revision ?? snapshot.revision;
    try {
      const updated = await requestSettings(workspace, { ...operation, revision }, controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot(updated);
      setDraft(null);
      setResult('saved');
    } catch (error) {
      if (controller.signal.aborted) return;
      const outcome = error instanceof SettingsError ? error.outcome : 'unknown';
      setResult(outcome);
      reconcile.current = outcome === 'unknown';
    } finally {
      if (request.current?.controller === controller) {
        request.current = null;
        setBusy(false);
        if (reconcile.current) void read();
      }
    }
  }

  /** Confirms clearing the saved limits. */
  function reset() {
    if (window.confirm(ru
      ? 'Сбросить сохранённые лимиты к значениям по умолчанию?'
      : 'Reset the saved quotas to their defaults?')) {
      void mutate({ action: 'reset' });
    }
  }

  return <Panel title={ru ? 'Лимиты проекта' : 'Workspace quotas'}>
    <div className="web-panel-body grid gap-4">
      <p className="web-muted">
        {ru ? 'Максимальный размер одного документа — 64 КиБ. Разделите более крупный документ на несколько документов.'
          : 'Each document can be up to 64 KiB. Split larger documents into multiple documents.'}
      </p>
      {readError && <p className="web-warning" role="status">{ru
        ? 'Не удалось подтвердить актуальные настройки.'
        : 'Could not verify the current settings.'}</p>}
      {stale && <p className="web-warning" role="alert">{ru
        ? 'Настройки изменились. Проверьте свои правки и обновите данные перед сохранением.'
        : 'Settings changed. Review your edits and reload before making changes.'}</p>}
      {result === 'not_sent' && <p className="web-warning" role="alert">{ru
        ? 'Запрос на изменение не отправлен.'
        : 'The settings change was not sent.'}</p>}
      {result === 'refused' && <p className="web-warning" role="alert">{ru
        ? 'Изменение отклонено.'
        : 'The settings change was refused.'}</p>}
      {(result === 'unknown' || result === 'reconciled') && <p className="web-warning" role="alert">
        {ru ? 'Изменение могло сохраниться.' : 'The change may have been saved.'}{' '}
        {result === 'reconciled'
          ? (ru ? 'Проверьте значения, загруженные после запроса.' : 'Review the current settings shown here.')
          : readError
            ? (ru ? 'Обновите настройки перед повторной попыткой.' : 'Reload the settings before trying again.')
            : (ru ? 'Проверяем текущие настройки…' : 'Checking the current settings…')}
      </p>}
      {result === 'saved' && !stale && <p role="status">{ru ? 'Настройки обновлены.' : 'Settings updated.'}</p>}
      {!snapshot && !readError && <p role="status">{ru ? 'Загрузка настроек…' : 'Loading settings…'}</p>}
      {snapshot && fields && <>
        {snapshot.migration_mode === true && <p className="web-muted" role="status">{ru
          ? 'Лимиты записи заметок отключены. Чтобы вернуть их, выполните в папке проекта '
          : 'Note write rate limits are off. To restore them, run this command in the project directory '}<code>agent-memory mode default</code></p>}
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 15rem), 1fr))' }}>
          {quotas.map(([key, en, localized]) => <div key={key} className="grid min-w-0 content-start gap-2 rounded-md border p-3">
            <label className="grid gap-1 font-medium">
              {ru ? localized : en}
              <span className="web-muted text-sm font-normal">{ru ? 'Базовый лимит' : 'Base quota'}</span>
              <Input type="text" inputMode="numeric" value={fields[key]} disabled={busy || refreshing || stale || result === 'unknown'}
                onChange={event => {
                  const value = event.currentTarget.value;
                  setDraft(previous => ({
                    revision: previous?.revision ?? snapshot.revision,
                    fields: { ...(previous?.fields ?? limitFields(snapshot.base)), [key]: value },
                  }));
                  setResult(null);
                }} />
            </label>
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 text-sm">
              <dt>{ru ? 'Сейчас используется' : 'Current usage'}</dt><dd>{number.format(snapshot.usage[key])}</dd>
              <dt>{ru ? 'Действующий лимит' : 'Effective quota'}</dt><dd>{unlimitedRate(snapshot, key) ? (ru ? 'Без ограничений' : 'Unlimited') : number.format(snapshot.effective[key])}</dd>
              <dt>{ru ? 'По умолчанию' : 'Default'}</dt><dd>{number.format(snapshot.defaults[key])}</dd>
            </dl>
          </div>)}
        </div>
        <div className="grid gap-1 text-sm">
          <p>{ru ? 'Часовые значения — максимумы по отдельным авторам для каждого действия.' : 'Each hourly count is the highest for any single author for that action.'}</p>
          <p>{ru ? 'Следующее освобождение часового слота у автора с наибольшим числом добавлений' : 'Next hourly add slot for the author with the most adds'} · {time(snapshot.usage.hour_release_ms)}</p>
          <p>{ru ? 'Следующее освобождение суточного слота проекта' : 'Next daily add slot for the workspace'} · {time(snapshot.usage.day_release_ms)}</p>
        </div>
        {draft && !limits && <p className="web-warning" role="status">{ru
          ? 'Укажите целые значения от 1 до 100 000 для всех лимитов.'
          : 'Enter a whole number from 1 to 100,000 for each quota.'}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={blocked || !changed} onClick={() => {
            if (limits && changed) void mutate({ action: 'save', limits });
          }}>{ru ? 'Сохранить лимиты' : 'Save quotas'}</Button>
          {draft && !stale && <Button type="button" variant="outline" disabled={busy || refreshing || result === 'unknown'}
            onClick={() => setDraft(null)}>{ru ? 'Отменить правки' : 'Discard edits'}</Button>}
          {(!draft || stale || readError) && <Button type="button" variant="outline" disabled={busy || refreshing}
            onClick={() => void read(true)}>{draft
              ? (ru ? 'Обновить и отменить правки' : 'Reload and discard edits')
              : (ru ? 'Обновить данные' : 'Reload settings')}</Button>}
        </div>

        <section className="grid gap-2 border-t pt-3">
          {snapshot.expires_at_ms !== null && <p className="web-muted">{ru
            ? 'Временное повышение лимитов ещё действует.'
            : 'A temporary increase is still active.'}{' '}
            {ru ? 'Окончание повышения' : 'Increase expires'} · {time(snapshot.expires_at_ms)}</p>}
          <div className="flex flex-wrap items-end gap-2">
            <Button type="button" variant="outline" disabled={blocked || !!draft} onClick={reset}>
              {ru ? 'Сбросить к значениям по умолчанию' : 'Reset to defaults'}
            </Button>
          </div>
        </section>
      </>}
      {!snapshot && readError && <Button type="button" variant="outline" disabled={refreshing} onClick={() => void read(true)}>
        {ru ? 'Повторить' : 'Retry'}
      </Button>}
    </div>
  </Panel>;
}
