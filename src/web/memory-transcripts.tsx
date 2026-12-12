/** Read-only, workspace-scoped browser for indexed Memory conversations. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DocumentBody } from './memory-documents';

/** A session listed by the transcript endpoint. */
type Session = { title?: string; id: string; origin: string; at: number };

/** A single indexed message, with scope and attribution supplied by the server. */
type Message = {
  id: string;
  session: string;
  actor: string;
  origin: string;
  at: number;
  text: string;
  kind: string;
};

/** A transcript page whose numeric continuation indicates that older rows exist. */
type Page = { rows: Message[]; next: number | null; sessions: Session[] };

/** How a submitted transcript query matches messages. */
type SearchMode = 'lexical' | 'semantic';

/** A filter snapshot and exclusive event ID boundary. An omitted mode uses lexical matching. */
type Request = { session: string; query: string; mode?: SearchMode; before: string | null };

/**
 * Accumulated rows and the request they belong to, including its retry state.
 * `auto` pins the session highlighted when no explicit session is requested, so live
 * refreshes that prepend newer rows never move the viewer's selection.
 */
export type Feed = {
  request: Request;
  rows: Message[];
  sessions: Session[];
  nextBefore: string | null;
  auto: string;
  status: 'loading' | 'ready' | 'error';
};

/** Cadence of the live refresh while the page is visible. */
export const REFRESH_INTERVAL_MS = 20_000;

/** Focus and visibility events closer together than this share one refresh. */
const REFRESH_MIN_GAP_MS = 1_000;

/** Verifies the scope and timestamp fields shared by both response collections. */
function hasScope(value: unknown): value is Session & Record<string, unknown> {
  return typeof value === 'object' && value !== null
    && 'id' in value && typeof value.id === 'string'
    && (!('title' in value) || typeof value.title === 'string')
    && 'origin' in value && typeof value.origin === 'string'
    && 'at' in value && typeof value.at === 'number' && Number.isFinite(value.at);
}

/** Checks the wire shape before rendering any response fields. */
function isPage(value: unknown): value is Page {
  if (typeof value !== 'object' || value === null) return false;
  return 'sessions' in value && Array.isArray(value.sessions) && value.sessions.every(hasScope)
    && 'rows' in value && Array.isArray(value.rows) && value.rows.every((row: unknown) =>
      hasScope(row) && typeof row.session === 'string' && typeof row.actor === 'string'
      && typeof row.text === 'string' && typeof row.kind === 'string')
    && 'next' in value && (value.next === null
      || (typeof value.next === 'number' && Number.isSafeInteger(value.next) && value.next >= 0));
}

/**
 * Fetches the newest-first page for a filter snapshot. Validates the wire shape and
 * rejects on transport or projection errors; callers decide how to treat aborts.
 */
export async function loadPage(
  workspace: string,
  request: Request,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Page> {
  const params = new URLSearchParams({ workspace, order: 'desc', limit: '50' });
  if (request.session) params.set('session', request.session);
  if (request.query) params.set('query', request.query);
  if (request.mode === 'semantic' && /\P{White_Space}/u.test(request.query)) params.set('mode', 'semantic');
  if (request.before !== null) params.set('before', request.before);
  const response = await fetcher('/api/memory/transcripts?' + params, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Transcript request failed');
  const page: unknown = await response.json();
  if (!isPage(page)) throw new Error('Invalid transcript response');
  return page;
}

/** Look up the current authorized body by its exact ID, regardless of the feed's search mode. */
export async function fullMessage(workspace: string, selected: Message, signal: AbortSignal, fetcher = fetch) {
  const page = await loadPage(workspace, { session: selected.session, query: selected.id, before: null }, signal, fetcher);
  const match = page.rows.find(row => row.id === selected.id && row.session === selected.session);
  if (!match) throw new Error('Message unavailable');
  return match;
}

/** Preserve object identity only when both the body and all displayed metadata match. */
function reuseMessage(previous: Message | undefined, row: Message): Message {
  return previous && previous.id === row.id && previous.session === row.session && previous.text === row.text
    && previous.actor === row.actor && previous.kind === row.kind && previous.at === row.at
    && previous.origin === row.origin ? previous : row;
}

/** Appends an older page in server order, skipping rows that are already held. */
export function appendPage(feed: Feed, page: Page): Feed {
  const boundary = page.rows.at(-1)?.id;
  const seen = new Map(feed.rows.map((row, i) => [row.id, i]));
  const rows = [...feed.rows];
  for (const row of page.rows) {
    const index = seen.get(row.id);
    if (index !== undefined) {
      rows[index] = reuseMessage(rows[index], row);
      continue;
    }
    seen.set(row.id, rows.length);
    rows.push(row);
  }
  return {
    ...feed,
    rows,
    sessions: page.sessions,
    nextBefore: page.next === null ? null : boundary ?? null,
    auto: feed.rows.length ? feed.auto : page.rows[0]?.session ?? '',
    status: 'ready',
  };
}

/** Compares session lists by every displayed field, so unchanged refreshes cause no re-render. */
function sameSessions(a: Session[], b: Session[]): boolean {
  return a.length === b.length && a.every((session, index) => {
    const other = b[index];
    return session.id === other.id && session.origin === other.origin
      && session.title === other.title && session.at === other.at;
  });
}

/**
 * Merges a fresh newest-first page (fetched without a cursor, using the feed's own session
 * and query filters) into the held feed:
 * - held older rows, their order and the older-page cursor are preserved, and rows are never duplicated;
 * - rows newer than the first overlapping row are prepended;
 * - a first page that is the entire result replaces the rows (messages deleted upstream disappear);
 * - no overlap with held rows (more than one page of news, or history rewritten) or a deleted
 *   selected session resets to the fresh page rather than leaving a gap or a dead filter;
 * - session titles and the source list always come from the fresh page.
 * Returns the same object when nothing visible changed. Only a settled ('ready') feed is merged.
 */
export function applyRefresh(feed: Feed, page: Page): Feed {
  if (feed.status !== 'ready') return feed;
  const { session } = feed.request;
  const sessionGone = session !== '' && page.rows.length === 0
    && !page.sessions.some(item => item.id === session);
  if (sessionGone) {
    // The pinned or chosen session no longer exists: fall back to the unfiltered feed.
    return {
      request: { ...feed.request, session: '', before: null },
      rows: [],
      sessions: page.sessions,
      nextBefore: null,
      auto: '',
      status: 'loading',
    };
  }

  const held = new Map(feed.rows.map(row => [row.id, row]));
  const overlap = page.rows.findIndex(row => held.has(row.id));
  const boundary = page.rows.at(-1)?.id ?? null;
  let rows: Message[];
  let nextBefore: string | null;
  let auto = feed.auto;
  if (page.next === null || overlap < 0) {
    // Complete result, or nothing in common: adopt the page, reusing held row objects.
    rows = page.rows.map(row => reuseMessage(held.get(row.id), row));
    nextBefore = page.next === null ? null : boundary;
    if (overlap < 0) auto = page.rows[0]?.session ?? '';
  } else {
    const fresh = new Map(page.rows.map(row => [row.id, row]));
    rows = [...page.rows.slice(0, overlap), ...feed.rows.map(row => reuseMessage(row, fresh.get(row.id) ?? row))];
    nextBefore = feed.nextBefore;
  }
  if (auto && !page.sessions.some(item => item.id === auto)) auto = rows[0]?.session ?? '';

  const unchanged = rows.length === feed.rows.length && rows.every((row, index) => row === feed.rows[index])
    && nextBefore === feed.nextBefore && auto === feed.auto && sameSessions(page.sessions, feed.sessions);
  if (unchanged) return feed;
  return { ...feed, rows, sessions: page.sessions, nextBefore, auto };
}

/** Browser facilities the live refresh scheduler needs, injectable so it can run unmounted. */
export type RefreshEnvironment = {
  hidden: () => boolean;
  now: () => number;
  listen: (type: 'visibilitychange' | 'focus', handler: () => void) => () => void;
  setInterval: (handler: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
};

/** Binds the scheduler to the current document and window. */
export function browserRefreshEnvironment(): RefreshEnvironment {
  return {
    hidden: () => document.visibilityState === 'hidden',
    now: () => Date.now(),
    listen(type, handler) {
      const target: EventTarget = type === 'focus' ? window : document;
      target.addEventListener(type, handler);
      return () => target.removeEventListener(type, handler);
    },
    setInterval: (handler, ms) => window.setInterval(handler, ms),
    clearInterval: handle => window.clearInterval(handle as number),
  };
}

/**
 * Calls `refresh` every `interval` ms while the page is visible, and when it becomes visible
 * or regains focus. No timer exists while hidden: it is cleared on hide and a stray tick
 * stops itself. Events within a second of the previous call are coalesced. Returns cleanup.
 */
export function startAutoRefresh(
  env: RefreshEnvironment,
  refresh: () => void,
  interval = REFRESH_INTERVAL_MS,
): () => void {
  let timer: unknown;
  let last = Number.NEGATIVE_INFINITY;
  const run = () => { last = env.now(); refresh(); };
  const stop = () => {
    if (timer === undefined) return;
    env.clearInterval(timer);
    timer = undefined;
  };
  const start = () => {
    if (timer !== undefined) return;
    timer = env.setInterval(() => {
      if (env.hidden()) stop(); else run();
    }, interval);
  };
  const wake = () => {
    if (env.hidden()) return stop();
    start();
    if (env.now() - last >= REFRESH_MIN_GAP_MS) run();
  };
  const unlisten = [env.listen('visibilitychange', wake), env.listen('focus', wake)];
  if (!env.hidden()) start();
  return () => {
    stop();
    for (const off of unlisten) off();
  };
}

/** Smallest height, in rem, the viewer keeps before the surrounding page has to scroll instead. */
const MIN_VIEWER_REM = 18;

/**
 * Height that makes the viewer end exactly at the bottom of its bounding container.
 * `top` is the viewer's offset from the container's content start, `paddingBottom` the space
 * the container reserves below its content, and `min` the floor below which the page may scroll.
 */
export function fitHeight(bounds: { clientHeight: number; paddingBottom: number; top: number }, min: number): number {
  return Math.max(min, Math.floor(bounds.clientHeight - bounds.paddingBottom - bounds.top));
}

/**
 * Nearest ancestor that scrolls vertically (the Hub page pane); it is what the viewer must fit
 * inside. Clipping-only ancestors are skipped because their height may follow their content.
 */
function boundsParent(from: HTMLElement): HTMLElement {
  for (let node = from.parentElement; node && node !== document.body; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return node;
  }
  return document.documentElement;
}

/**
 * Sizes the viewer to the space left below its real top offset, so it ends at the bottom edge of
 * the Hub pane however tall the shell, tabs or notices above it are. The estimate ignores anything
 * after the viewer, so any remaining overflow of the container is subtracted afterwards.
 * Returns the bounding container.
 */
function fitToViewport(section: HTMLElement): HTMLElement {
  const bounds = boundsParent(section);
  const root = bounds === document.documentElement;
  const style = getComputedStyle(bounds);
  const min = MIN_VIEWER_REM * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
  const top = root ? section.getBoundingClientRect().top + bounds.scrollTop
    : section.getBoundingClientRect().top - bounds.getBoundingClientRect().top - bounds.clientTop + bounds.scrollTop;
  let height = fitHeight({
    clientHeight: bounds.clientHeight,
    paddingBottom: parseFloat(style.paddingBottom) || 0,
    top,
  }, min);
  section.style.height = height + 'px';
  const over = Math.ceil(bounds.scrollHeight - bounds.clientHeight);
  if (over > 0) {
    height = Math.max(min, height - over);
    section.style.height = height + 'px';
  }
  return bounds;
}

/**
 * Elements whose size or position changes can move the viewer's top edge: its ancestors up to the
 * bounding container and their siblings. Used to decide what to observe.
 */
function layoutNeighbours(section: HTMLElement, bounds: HTMLElement): Element[] {
  const found: Element[] = [bounds];
  for (let node: HTMLElement | null = section; node && node !== bounds; node = node.parentElement) {
    if (node !== section) found.push(node);
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) found.push(sibling);
    for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) found.push(sibling);
  }
  return found;
}

/** The first message in view, kept so prepended rows do not move what the viewer is reading. */
export type ViewAnchor = { id: string; top: number; scrollTop: number };

/** Records the first visible message, or null when the viewer is at the top and should see news. */
function measureAnchor(scroller: HTMLElement): ViewAnchor | null {
  if (scroller.scrollTop <= 0) return null;
  const edge = scroller.getBoundingClientRect().top;
  for (const element of scroller.querySelectorAll<HTMLElement>('[data-message]')) {
    const box = element.getBoundingClientRect();
    if (box.bottom > edge) {
      return { id: element.dataset.message ?? '', top: box.top, scrollTop: scroller.scrollTop };
    }
  }
  return null;
}

/**
 * Cancels the shift caused by rows inserted above the anchor (browsers without native scroll
 * anchoring). Skipped when the scroll offset changed since measuring, because the viewer or the
 * browser already moved it.
 */
function restoreAnchor(scroller: HTMLElement, anchor: ViewAnchor): void {
  if (scroller.scrollTop !== anchor.scrollTop) return;
  for (const element of scroller.querySelectorAll<HTMLElement>('[data-message]')) {
    if (element.dataset.message !== anchor.id) continue;
    const delta = element.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
    return;
  }
}

/** Displays Memory's Unix timestamps in the viewer's locale, accepting Hub millisecond values too. */
function TranscriptTime({ at, ru }: { at: number; ru: boolean }) {
  const date = new Date(Math.abs(at) < 1e11 ? at * 1000 : at);
  if (!Number.isFinite(date.getTime())) return null;
  const formatter = new Intl.DateTimeFormat(ru ? 'ru' : 'en', {
    dateStyle: 'medium', timeStyle: 'medium',
  });
  return <time dateTime={date.toISOString()}>{formatter.format(date)}</time>;
}

/** Shows the reader action if the rendered body is clipped or an older feed returned an excerpt. */
export function needsMessageReader(text: string, preview?: Pick<HTMLElement, 'scrollHeight' | 'clientHeight'>): boolean {
  return text.trimEnd().endsWith('… [truncated]') || !!preview && preview.scrollHeight > preview.clientHeight;
}

/** Keeps the rendered Markdown intact while limiting the card to part of the message pane. */
function MessagePreview({ workspace, row, ru, open }: {
  workspace: string; row: Message; ru: boolean; open: () => void;
}) {
  const preview = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [showReader, setShowReader] = useState(() => needsMessageReader(row.text));

  useLayoutEffect(() => {
    const viewport = preview.current;
    const content = body.current;
    if (!viewport || !content) return;
    const measure = () => setShowReader(needsMessageReader(row.text, viewport));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, [row.text]);

  return <>
    <div className="memory-message-preview" ref={preview}>
      <div className="memory-message-preview-body" ref={body}>
        <DocumentBody workspace={workspace} markdown={row.text} />
      </div>
    </div>
    {showReader && <button className="memory-open-message" type="button" aria-haspopup="dialog" onClick={open}>
      {ru ? 'Открыть целиком' : 'View full message'}
    </button>}
  </>;
}

/** A modal reading surface with independent scrolling and native Escape and focus handling. */
function MessageReader({ workspace, selected, ru, close }: {
  workspace: string; selected: Message; ru: boolean; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fullMessage(workspace, selected, controller.signal).then(row => {
      if (!controller.signal.aborted) setMessage(row);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [workspace, selected, attempt]);
  return (
    <dialog ref={dialog} className="memory-message-reader" aria-labelledby="memory-reader-heading"
      onCancel={event => { event.preventDefault(); close(); }}>
      <header>
        <h2 id="memory-reader-heading">{ru ? 'Сообщение целиком' : 'Full message'}</h2>
        <TranscriptTime at={selected.at} ru={ru} />
        <button type="button" onClick={close}>{ru ? 'Закрыть' : 'Close'} ×</button>
      </header>
      <div className="memory-reader-body">
        {message ? <DocumentBody workspace={workspace} markdown={message.text} /> : failed ? (
          <div role="alert">
            <p>{ru ? 'Не удалось получить полное сообщение.' : 'Could not load the full message.'}</p>
            <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>
              {ru ? 'Повторить' : 'Retry'}
            </button>
          </div>
        ) : <p role="status">{ru ? 'Загрузка…' : 'Loading…'}</p>}
      </div>
    </dialog>
  );
}

/** Mounts a fresh browser when the workspace changes, discarding the old filters and data. */
export function MemoryTranscripts({ workspace, ru }: { workspace: string; ru: boolean }) {
  return <WorkspaceTranscripts key={workspace} workspace={workspace} ru={ru} />;
}

/**
 * Owns filter state, request cancellation, the older-message sentinel and the live refresh
 * within one workspace. Lexical feeds refresh on focus and every 20 s while visible. All feeds
 * support manual refresh, which re-reads the newest page without disturbing held rows.
 */
function WorkspaceTranscripts({ workspace, ru }: { workspace: string; ru: boolean }) {
  const [feed, setFeed] = useState<Feed>({
    request: { session: '', query: '', before: null },
    rows: [],
    sessions: [],
    nextBefore: null,
    auto: '',
    status: 'loading',
  });
  const [reader, setReader] = useState<Message | null>(null);
  const [origin, setOrigin] = useState('');
  const [draft, setDraft] = useState('');
  const [draftMode, setDraftMode] = useState<SearchMode>('lexical');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const live = useRef(feed);
  const inflight = useRef<AbortController | null>(null);
  const refreshNow = useRef<(manual: boolean) => void>(() => {});
  const view = useRef<ViewAnchor | null>(null);
  const { request, rows, sessions, nextBefore, status } = feed;
  live.current = feed;

  useEffect(() => {
    const controller = new AbortController();

    /** Appends one page in server order and discards results from superseded requests. */
    async function load() {
      try {
        const page = await loadPage(workspace, request, controller.signal);
        if (controller.signal.aborted) return;
        const boundary = page.rows.at(-1)?.id;
        if (page.next !== null && (!boundary || boundary === request.before)) {
          throw new Error('Transcript cursor did not advance');
        }
        setFeed(current => current.request === request ? appendPage(current, page) : current);
      } catch {
        if (!controller.signal.aborted) {
          setFeed(current => current.request === request ? { ...current, status: 'error' } : current);
        }
      }
    }

    void load();
    return () => {
      controller.abort();
      // A refresh of the superseded request must not land on the new one.
      inflight.current?.abort();
      inflight.current = null;
      setRefreshing(false);
    };
  }, [workspace, request]);

  /**
   * Re-reads the newest page for the current filters and merges it. Automatic runs skip
   * unsettled feeds; a manual run on a failed feed retries it. Results of superseded
   * requests, and of a refresh already in flight, are discarded.
   */
  function refreshFeed(manual: boolean) {
    const start = live.current;
    if (start.status === 'loading') return;
    if (start.status === 'error') {
      if (manual) {
        setFeed(current => current.request === start.request
          ? { ...current, request: { ...current.request }, status: 'loading' } : current);
      }
      return;
    }
    if (inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setRefreshing(true);
    void (async () => {
      try {
        const page = await loadPage(workspace, { ...start.request, before: null }, controller.signal);
        if (controller.signal.aborted) return;
        setRefreshFailed(false);
        setFeed(current => current.request === start.request ? applyRefresh(current, page) : current);
      } catch {
        if (!controller.signal.aborted) setRefreshFailed(true);
      } finally {
        if (inflight.current === controller) {
          inflight.current = null;
          setRefreshing(false);
        }
      }
    })();
  }
  refreshNow.current = refreshFeed;

  useEffect(() => {
    if (request.mode === 'semantic') return;
    const stop = startAutoRefresh(browserRefreshEnvironment(), () => refreshNow.current(false));
    return () => {
      stop();
      inflight.current?.abort();
      inflight.current = null;
    };
  }, [workspace, request.mode]);

  // Keep the viewer's place when a refresh inserts rows above it.
  useLayoutEffect(() => {
    const element = messages.current;
    if (!element) return;
    if (view.current) restoreAnchor(element, view.current);
    view.current = measureAnchor(element);
  });
  useEffect(() => {
    const element = messages.current;
    if (!element) return;
    /** Tracks the viewer's own scrolling of the messages. */
    const record = () => { view.current = measureAnchor(element); };
    element.addEventListener('scroll', record, { passive: true });
    return () => element.removeEventListener('scroll', record);
  }, []);

  // Fill the pane below the viewer's real top offset, following any change of the shell around it.
  useLayoutEffect(() => {
    const element = section.current;
    if (!element) return;
    const bounds = fitToViewport(element);
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitToViewport(element));
    };
    const observer = new ResizeObserver(schedule);
    for (const neighbour of layoutNeighbours(element, bounds)) observer.observe(neighbour);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, []);

  const selected = request.session || feed.auto;

  useEffect(() => {
    const target = sentinel.current;
    const root = messages.current;
    if (!target || !root || status !== 'ready' || nextBefore === null) return;
    // Keep an automatically selected matching chat fixed across cursor requests.
    const session = request.query ? selected : request.session;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setFeed(current => current === feed ? {
        ...current,
        request: { ...current.request, session, before: nextBefore },
        status: 'loading',
      } : current);
    }, { root, rootMargin: '0px 0px 400px 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [feed, status, nextBefore, request, selected]);

  /** Keep unnamed chats distinguishable without displaying transport addresses. */
  function label(session: Session) {
    return session.title?.trim() || (ru ? 'Чат · ' : 'Chat · ') +
      new Date(session.at).toLocaleString(ru ? 'ru' : 'en');
  }
  const current = sessions.find(session => session.id === selected);
  const origins = [...new Set(sessions.map(session => session.origin).filter(Boolean))].sort();
  // A source that disappeared from the list no longer filters it.
  const activeOrigin = origins.includes(origin) ? origin : '';
  const visibleSessions = activeOrigin ? sessions.filter(session => session.origin === activeOrigin) : sessions;

  /** Clears accumulated results and starts a fresh request for the selected filters. */
  function show(session: string, query = request.query, mode = request.mode ?? 'lexical') {
    // A different chat or search starts at its newest message, with no refresh anchor to restore.
    view.current = null;
    if (messages.current) messages.current.scrollTop = 0;
    setFeed(current => ({
      ...current,
      request: { session, query, mode, before: null },
      sessions: query === current.request.query && mode === (current.request.mode ?? 'lexical')
        ? current.sessions : [],
      rows: [],
      nextBefore: null,
      auto: '',
      status: 'loading',
    }));
  }

  /** Submits the requested matching mode across the workspace, or clears an empty search. */
  function search(query: string, mode: SearchMode) {
    setOrigin('');
    show('', query, query ? mode : 'lexical');
  }

  const lexicalLabel = ru ? 'По словам' : 'Keyword';
  const semanticLabel = ru ? 'По смыслу' : 'Semantic';

  return (
    <section className="memory-transcripts" ref={section} aria-label={ru ? 'Переписки' : 'Transcripts'}>
      <style>{styles}</style>
      <aside className="memory-transcripts-sidebar" aria-label={ru ? 'Сеансы' : 'Sessions'}>
        <label>
          {ru ? 'Агент или источник' : 'Agent or source'}
          <select value={activeOrigin} onChange={event => {
            const value = event.currentTarget.value;
            setOrigin(value);
            if (!value) {
              show('');
            } else {
              const session = sessions.find(session => session.id === selected && session.origin === value)
                ?? sessions.find(session => session.origin === value);
              show(session?.id ?? '');
            }
          }}>
            <option value="">{ru ? 'Все источники' : 'All sources'}</option>
            {origins.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <h3>{ru ? 'Сеансы' : 'Sessions'}</h3>
        <ul className="memory-transcripts-sessions">
          {visibleSessions.map(session => (
            <li key={session.id}>
              <button type="button" aria-current={session.id === selected ? 'true' : undefined}
                onClick={() => show(session.id)}>
                <span title={session.id}>{label(session)}</span>
                <small>{session.origin} · <TranscriptTime at={session.at} ru={ru} /></small>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className="memory-transcripts-thread">
        <div className="memory-transcripts-head">
          <div className="memory-transcripts-heading">
            <h3>{request.query
              ? (ru ? 'Результаты поиска' : 'Search results')
              : (ru ? 'Переписка' : 'Conversation')}</h3>
            <button type="button" disabled={status === 'loading' || refreshing}
              onClick={() => refreshFeed(true)}>
              {ru ? 'Обновить' : 'Refresh'}
            </button>
          </div>
          {refreshFailed && (
            <p role="status">{ru
              ? 'Не удалось обновить; показаны ранее загруженные сообщения.'
              : 'Could not refresh; showing previously loaded messages.'}</p>
          )}
          <p className="memory-transcripts-scope">
            {ru ? 'Рабочая область' : 'Workspace'} <b>{workspace}</b>
            {request.query && <> · {ru ? 'Запрос' : 'Query'} <b>{request.query}</b></>}
            {request.mode === 'semantic' && <> · {semanticLabel}</>}
            {current && <> · {ru ? 'Сеанс' : 'Session'} <b title={selected}>{label(current)}</b></>}
          </p>
          <form onSubmit={event => {
            event.preventDefault();
            search(draft.trim(), draftMode);
          }}>
            <label>
              {ru ? 'Поиск по перепискам' : 'Search transcripts'}
              <input type="search" value={draft} onChange={event => setDraft(event.currentTarget.value)} />
            </label>
            <label className="memory-transcripts-search-mode">
              {ru ? 'Режим поиска' : 'Search mode'}
              <select value={draftMode}
                onChange={event => setDraftMode(event.currentTarget.value === 'semantic' ? 'semantic' : 'lexical')}>
                <option value="lexical">{lexicalLabel}</option>
                <option value="semantic">{semanticLabel}</option>
              </select>
            </label>
            <button type="submit">{ru ? 'Найти' : 'Search'}</button>
            {(draft || request.query) && <button type="button" onClick={() => {
              setDraft('');
              setDraftMode('lexical');
              search('', 'lexical');
            }}>{ru ? 'Очистить' : 'Clear'}</button>}
          </form>
        </div>

        <div className="memory-transcripts-scroll" ref={messages}>
          {status === 'ready' && rows.length === 0 && (
            <p role="status">{request.query
              ? (ru ? 'Совпадений не найдено.' : 'No matching messages found.')
              : (ru ? 'Сообщений не найдено.' : 'No messages found.')}</p>
          )}
          <ol className="memory-transcripts-messages" aria-busy={status === 'loading'}>
            {rows.map(row => (
              <li key={row.id} data-message={row.id}>
                <header>
                  <b>{row.actor || row.origin}</b>
                  {row.origin && row.origin !== row.actor && row.actor && <span>{row.origin}</span>}
                  {row.kind && <span>{row.kind}</span>}
                  <TranscriptTime at={row.at} ru={ru} />
                </header>
                <MessagePreview workspace={workspace} row={row} ru={ru} open={() => setReader(row)} />
              </li>
            ))}
          </ol>
          {status === 'error' && (
            <div>
              <p role="alert">{request.query
                ? (ru ? 'Не удалось загрузить результаты поиска.' : 'Could not load search results.')
                : (ru ? 'Не удалось загрузить переписку.' : 'Could not load the conversation.')}</p>
              <button type="button" onClick={() => setFeed(current => ({
                ...current, request: { ...current.request }, status: 'loading',
              }))}>
                {ru ? 'Повторить' : 'Retry'}
              </button>
            </div>
          )}
          {status === 'loading' && (
            <p role="status">{ru
              ? (rows.length ? 'Загрузка более ранних сообщений…' : 'Загрузка переписки…')
              : (rows.length ? 'Loading older messages…' : 'Loading conversation…')}</p>
          )}
          {status === 'ready' && nextBefore !== null && (
            <div className="memory-transcripts-sentinel" ref={sentinel} aria-hidden="true" />
          )}
        </div>
      </div>
      {reader && <MessageReader workspace={workspace} selected={reader} ru={ru} close={() => setReader(null)} />}
    </section>
  );
}

const styles = `
/* The component sets an exact height from its measured top offset; this is the fallback until then. */
.memory-transcripts {
  display: grid;
  grid-template-columns: minmax(0, 15rem) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 1rem;
  height: calc(100dvh - 14rem);
  min-height: 18rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.memory-transcripts h3 { margin: 0; font-size: 1rem; font-weight: 600; }
.memory-transcripts-sidebar, .memory-transcripts-thread {
  min-width: 0;
  min-height: 0;
  display: grid;
  gap: .75rem;
}
/* Filter and headings stay fixed; only the list below them scrolls. */
.memory-transcripts-sidebar { grid-template-rows: auto auto minmax(0, 1fr); }
/* Heading, scope and search stay fixed; only the messages scroll. */
.memory-transcripts-thread { grid-template-rows: auto minmax(0, 1fr); }
.memory-transcripts-head { display: grid; gap: .75rem; min-width: 0; }
.memory-transcripts-scroll {
  container-type: size;
  min-height: 0;
  overflow: hidden auto;
  overscroll-behavior: contain;
  display: grid;
  align-content: start;
  gap: .75rem;
  padding: 3px;
}
.memory-transcripts label { display: grid; gap: .25rem; min-width: 0; font-size: .875rem; }
.memory-transcripts button,
.memory-transcripts select,
.memory-transcripts input {
  max-width: 100%;
  min-width: 0;
  border: 1px solid var(--border, GrayText);
  border-radius: .375rem;
  padding: .35rem .55rem;
  background: var(--background, Canvas);
  color: inherit;
  font: inherit;
}
.memory-transcripts button:enabled { cursor: pointer; }
.memory-transcripts button:disabled { opacity: .5; }
.memory-transcripts :is(button, input, select):focus-visible {
  outline: 2px solid var(--ring, Highlight);
  outline-offset: 2px;
}
.memory-transcripts-sessions, .memory-transcripts-messages {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: .5rem;
}
.memory-transcripts-sessions {
  min-height: 0;
  overflow: hidden auto;
  overscroll-behavior: contain;
  align-content: start;
  padding: 3px;
}
.memory-transcripts-sessions button {
  width: 100%;
  text-align: start;
  display: grid;
  gap: .25rem;
  font-size: .875rem;
}
.memory-transcripts-sessions button[aria-current] {
  border-color: var(--ring, Highlight);
  background: var(--accent, Canvas);
  color: var(--accent-foreground, CanvasText);
}
.memory-transcripts-scope,
.memory-transcripts-sessions small,
.memory-transcripts-messages header { font-size: .8rem; }
.memory-transcripts-scope { margin: 0; }
.memory-transcripts-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; }
.memory-transcripts-sentinel { min-height: 1px; }
.memory-transcripts form {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: .5rem;
}
.memory-transcripts form label { flex: 1 1 12rem; }
.memory-transcripts form .memory-transcripts-search-mode { flex: 0 1 auto; }
.memory-transcripts-messages > li { min-width: 0;
  border: 1px solid var(--border, GrayText);
  border-radius: .5rem;
  padding: .65rem .8rem;
}
.memory-transcripts-messages header {
  display: flex;
  flex-wrap: wrap;
  gap: .25rem .65rem;
}
.memory-transcripts-messages time { margin-inline-start: auto; }
.memory-message-preview {
  margin-top: .5rem;
  max-height: clamp(6rem, 55cqh, 20rem);
  overflow: hidden;
}
.memory-message-preview-body { display: flow-root; }
.memory-transcripts-messages .memory-document-body { overflow-wrap: anywhere; }
.memory-open-message { margin-top: .75rem; }
.memory-message-reader {
  position: fixed; inset: 0; margin: 0; width: 100%; height: 100dvh;
  max-width: none; max-height: none; padding: 0; border: 0; overflow: auto; overscroll-behavior: contain;
  color: var(--foreground); background: var(--background);
}
.memory-message-reader[open] { display: block; }
.memory-message-reader > header {
  position: sticky; top: 0; z-index: 1; background: var(--background);
  display: flex; align-items: center; gap: .8rem; padding: .8rem clamp(1rem, 3vw, 3rem);
  border-bottom: 1px solid var(--border);
}
.memory-message-reader h2 { font-size: 1rem; font-weight: 600; }
.memory-message-reader time { font-size: .8rem; color: var(--muted-foreground); }
.memory-message-reader > header button { margin-left: auto; white-space: nowrap; }
.memory-reader-body {
  min-width: 0;
  padding: clamp(1rem, 3vw, 3rem) max(1rem, (100% - 65rem) / 2) 4rem;
}
.memory-reader-body .memory-document-body { overflow-wrap: anywhere; }
@media (max-width: 36rem) { .memory-message-reader time { display: none; } }
/* Compact: one column, a short sessions strip above the messages, and a one-line scope. */
@media (max-width: 48rem) {
  .memory-transcripts {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 11rem) minmax(0, 1fr);
    gap: .5rem;
  }
  .memory-transcripts-sidebar { grid-template-rows: auto minmax(0, 1fr); gap: .35rem; }
  .memory-transcripts-sidebar h3 {
    position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
  }
  .memory-transcripts-thread, .memory-transcripts-head { gap: .5rem; }
  .memory-transcripts-scope { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}
`;
