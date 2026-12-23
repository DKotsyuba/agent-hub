/** Web-only Agent Hub shell, routing, preferences, and scoped stream ownership. */
import type { ReactNode } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useViewportInsets } from './viewport';
import { Activity, ArrowLeft, Brain, ChartNoAxesCombined, Bot, Cpu, Gauge, KeyRound, Layers3, LayoutDashboard, RefreshCw, Settings, Download, PanelLeft, List, Copy, Check } from 'lucide-react';
import { version as webVersion } from '../../package.json';
import type { Topic } from '@agent-hub/domain';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider } from '../components/ui/tooltip';
import { QuietTooltipTrigger, quietFocus, quietReturnFocus } from './quiet-focus';
import { Choice } from '../components/hub-primitives';
import { client, LiveContext, useLive, useRead } from './data';
import { Incidents, Overview, Period, Quota } from './catalog';
import { PoolDetails, SessionDetails, type DetailHeading } from './details';
import { InventoryList, inventoryHref } from './lists';
import type { Inventory } from './lists';
import { Expand, href, Link, Navigation, PageInfoSlot, relativeTime, useWebText } from './ui';
import { useAppUpdate } from './pwa';
import { Statistics } from './statistics';
import { STATISTICS_PATH, statisticsHref, statisticsRoute, statisticsTitle, type StatisticsTab } from './stats-route';
import { applyPalette, palettes, savedPalette } from './palette';
import { SystemMonitor } from './system';
import { Memory, memoryHref, memoryView } from './memory';
import { Secrets } from './Secrets';
import { HeldAlert, HeldContext } from './held';
import { useServerHealth } from './connection';
import { ConnectionLost } from './connection-lost';
import { heldState } from '../../packages/view-model/src/index';

/** Primary screens and their stable addresses. */
const navigation = [
  ['overview', '/', 'Overview', LayoutDashboard], ['sessions', '/sessions', 'Sessions', Bot],
  ['pools', '/pools', 'Pools', Layers3], ['quota', '/quota', 'Quota', Gauge],
  ['stats', STATISTICS_PATH, 'Statistics', ChartNoAxesCombined],
  ['system', '/system', 'System monitor', Cpu],
  ['memory', '/memory', 'Memory', Brain],
  ['secrets', '/secrets', 'Secrets', KeyRound],
] as const;

/** URL is the sole source of screen, selection, tab and filter identity. */
function locationView() {
  const [, base, selected, suffix] = location.pathname.split('/');
  const stats = statisticsRoute(base, selected);
  const kind: typeof navigation[number][0] | 'incidents' = stats ? 'stats' : navigation.find(item => item[0] === base)?.[0] ?? (base === 'incidents' ? 'incidents' : 'overview');
  const inventory = kind === 'sessions' || kind === 'pools' ? kind : null;
  const id = inventory && selected && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(selected) ? selected : null;
  const options = kind === 'sessions' ? ['history', 'result', 'details', 'processes', 'subagents'] : ['discussion', 'members', 'details', 'proposals', 'decisions', 'criteria', 'votes', 'deliveries', 'record'];
  return { kind, inventory, id, tab: options.includes(suffix) ? suffix : options[0], query: new URLSearchParams(location.search),
    /** Statistics tab of the current address and the address it must show instead (bare, unknown or former page). */
    stats: stats && { tab: stats.tab, redirect: stats.redirect ? stats.redirect + location.search : null } };
}

/** Per-entry scroll and focus snapshot, written only at route boundaries. */
type Snapshot = { key: string; from: string | null; focus?: string; scroll?: number; list?: number; detail?: number };

/** A stored override takes precedence over the desktop or tablet width default. */
function savedSidebar() {
  try {
    const stored = localStorage.getItem('agent-hub-sidebar');
    return stored === 'expanded' ? true : stored === 'collapsed' ? false : null;
  } catch { return null; }
}

/** Adds a label to icon controls without placing it inside the rail. */
function RailHint({ label, children }: { label: string; children: React.ReactElement }) {
  return <Tooltip><QuietTooltipTrigger asChild>{children}</QuietTooltipTrigger>
    <TooltipContent side="right" className="web-rail-hint">{label}</TooltipContent>
  </Tooltip>;
}

/** Copies the route identifier with immediate, localized clipboard feedback. */
function CopyId({ id }: { id: string }) {
  const { label } = useWebText();
  const [notice, setNotice] = useState('');
  return <div className="web-identity">
    <code title={id}>{id}</code>
    <Button variant="ghost" size="icon" title={label('Copy ID')} aria-label={label('Copy ID')} onClick={async () => {
      try { await navigator.clipboard.writeText(id); setNotice('Copied'); }
      catch { setNotice('Copy failed'); }
    }}>{notice === 'Copied' ? <Check size={13} /> : <Copy size={13} />}</Button>
    <span className={notice === 'Copy failed' ? 'web-caution' : 'sr-only'} role="status">{notice && label(notice)}</span>
  </div>;
}

/** Picks only the inventory and visible detail topics, plus its metadata dependencies. */
function topicsFor(kind: ReturnType<typeof locationView>['kind'], id: string | null, tab: string): Topic[] {
  if (kind === 'stats' || kind === 'system' || kind === 'memory' || kind === 'secrets') return [];
  if (!id) return [kind];
  if (kind === 'sessions') return [kind, `session:${id}:detail`,
    ...(tab !== 'result' ? [`session:${id}:initial-task` as Topic] : []),
    ...(tab === 'history' || tab === 'result' ? [`session:${id}:${tab}` as Topic] : []),
    // A child's history is reread with the root's live topic and with its own row count from the tree read.
    ...(tab === 'subagents' ? [`session:${id}:history` as Topic] : [])];
  if (kind === 'pools') return [...new Set<Topic>([kind, `pool:${id}:detail`, `pool:${id}:members`,
    `pool:${id}:${({ discussion: 'history', details: 'content', record: 'records' } as Record<string, string>)[tab] ?? tab}` as Topic,
    ...(tab === 'proposals' ? [`pool:${id}:content` as Topic] : [])])];
  return [];
}

/** Renders the same selected URL in a desktop split or phone full-screen detail. */
export default function App() {
  const { label, locale, setLocale, tag, clock } = useWebText();
  const [address, setAddress] = useState(() => location.pathname + location.search);
  const [palette, setPalette] = useState(() => savedPalette());
  const [sidebar, setSidebar] = useState(savedSidebar);
  const [wide, setWide] = useState(() => matchMedia('(min-width: 1280px)').matches);
  const [listVisible, setListVisible] = useState(true);
  const expanded = sidebar ?? wide;
  useEffect(() => {
    const media = matchMedia('(min-width: 1280px)');
    const resize = () => setWide(media.matches);
    media.addEventListener('change', resize);
    resize();
    return () => media.removeEventListener('change', resize);
  }, []);
  const [interval, setInterval] = useState<1 | 3 | 5 | 10>(3);
  const [refresh, setRefresh] = useState(0);
  const [infoSlot, setInfoSlot] = useState<HTMLDivElement | null>(null);
  const [settings, setSettings] = useState(false);
  const viewport = useViewportInsets();
  const [now, setNow] = useState(Date.now);
  const [lastRead, reportRead] = useState<number>();
  const appUpdate = useAppUpdate();
  const route = locationView();
  const { id, kind, query, tab, inventory } = route;
  const statsTab = route.stats?.tab ?? null;
  const immersive = !!id && (kind === 'sessions' || kind === 'pools');
  const showHistory = immersive && (tab === 'history' || tab === 'discussion');
  const live = useLive(topicsFor(kind, id, tab), interval);
  // Service-wide reachability: one probe at a time, bounded recovery polling, and 502/503/504 count like a refused connection.
  const health = useServerHealth(signal => client.get('health', { signal }), refresh, live.connection);
  // Polled independently of the screen topic so the alarm shows on every page; a failed read keeps the last value.
  const heldRead = useRead('held:' + refresh, signal => client.get('held', { signal }), undefined, 20_000);
  const heldSummary = useMemo(() => {
    const read = heldRead.value;
    if (!read) return { alarm: null, stale: 0 };
    const { pending, oldestScannedAtMs, items, complete } = read.data;
    return heldState(items, Math.max(now, read.observations[0]?.observedAtMs ?? 0), complete, undefined, { pending, oldestScannedAtMs });
  }, [heldRead.value, now]);
  const alarm = heldSummary.alarm;
  const [serverRelease, setServerRelease] = useState<string>();
  useEffect(() => {
    if (health.value) setServerRelease(health.value.release);
  }, [health.value]);
  const updateAvailable = appUpdate.waiting || (!!serverRelease && serverRelease !== webVersion);
  const transport = kind === 'stats' || kind === 'system' || kind === 'memory' || kind === 'secrets'
    ? (health.error ? 'disconnected' : health.value ? 'connected' : 'connecting') : live.connection;
  const unreachable = health.unreachable;
  const connection = unreachable ? 'Server unreachable' : transport;
  const page = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const detail = useRef<HTMLElement>(null);
  const restore = useRef<Snapshot | null>(null);
  const fallbackFocus = useRef(false);
  const current = useRef<Snapshot>(history.state?.hub ?? { key: crypto.randomUUID(), from: null });
  const saved = useRef(new Map<string, Snapshot>());
  const parent = inventory ? inventoryHref(inventory, query) : href('/', { from: query.get('from'), to: query.get('to') });

  /** Only one element owns the currently visible detail scroll position. */
  function detailViewport() {
    return detail.current?.querySelector<HTMLElement>('.web-transcript, .web-detail-scroll') ?? detail.current;
  }

  /** Saves the outgoing viewport using the current rendered document. */
  function capture() {
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('[data-focus-key]')?.dataset.focusKey : undefined;
    saved.current.set(current.current.key, { ...current.current, focus, scroll: page.current?.scrollTop, list: list.current?.scrollTop, detail: detailViewport()?.scrollTop });
  }

  /** Navigates once, preserving modifier-click behavior in Link. */
  function go(target: string, replace = false, focus = true) {
    if (target === location.pathname + location.search) return;
    if (!replace) capture();
    const entry = replace ? current.current : { key: crypto.randomUUID(), from: address };
    history[replace ? 'replaceState' : 'pushState']({ hub: entry }, '', target);
    current.current = entry;
    fallbackFocus.current = focus;
    setAddress(target);
  }

  /** Bare `/stats`, an unknown tab and the former pages take the address of their tab, keeping filters. */
  useEffect(() => {
    if (route.stats?.redirect && !unreachable) go(route.stats.redirect, true, false);
  }, [address, route.stats?.redirect, unreachable]);

  /** Returns through the actual origin entry or through the standalone parent URL. */
  function back() {
    if (current.current.from) history.back();
    else go(parent, true);
  }

  /** Filter changes are shareable and invalidate the old pagination boundary. */
  function update(values: Record<string, string | null>, keepCursor = false) {
    const next = new URLSearchParams(query);
    if (!keepCursor) next.delete('cursor');
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    go(location.pathname + (next.size ? '?' + next : ''), true, false);
  }

  /** Shows every detail section while preserving its direct URL. */
  function tabs(items: string[], content: ReactNode, badges?: Record<string, number>) {
    /** The selected subagent belongs to its own tab and is not carried to the others. */
    const search = (value: string) => {
      const next = new URLSearchParams(location.search);
      if (value !== 'subagents') next.delete('subagent');
      return next.size ? '?' + next : '';
    };
    const target = (value: string) => '/' + kind + '/' + id + '/' + value + search(value);
    const selectTab = (value: string) => go(target(value), true, false);
    const tabLink = (value: string, current = false) => <Link href={target(value)} aria-current={current ? 'page' : undefined} onClick={event => {
      if (!(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) { event.preventDefault(); selectTab(value); }
    }}>{label(value)}{!!badges?.[value] && <span className="web-tab-badge" data-tone="active">
      <span aria-hidden="true">{badges[value]}</span><span className="sr-only"> · {label('Subagents running').replace('{count}', String(badges[value]))}</span></span>}</Link>;
    return <Tabs value={tab} onValueChange={selectTab} className="web-detail-tabs" activationMode="manual">
      <div className="web-detail-nav">
        <TabsList className={kind === 'sessions' ? 'web-tabs web-session-tabs' : 'web-tabs'} aria-label={label('Detail sections')}>
          {items.map(item => <TabsTrigger key={item} value={item} asChild>{tabLink(item)}</TabsTrigger>)}
        </TabsList>

      </div>
      <TabsContent key={id} tabIndex={undefined} className={showHistory ? 'web-history-tab' : 'web-detail-scroll'} value={tab}>{content}</TabsContent>
    </Tabs>;
  }

  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  useEffect(() => {
    history.scrollRestoration = 'manual';
    history.replaceState({ hub: current.current }, '');
    const pop = () => {
      capture();
      current.current = history.state?.hub ?? { key: crypto.randomUUID(), from: null };
      restore.current = saved.current.get(current.current.key) ?? null;
      fallbackFocus.current = !restore.current;
      setAddress(location.pathname + location.search);
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);

  /** The viewport is saved while the shell still exists, between the first failed probe and the confirmed loss. */
  useEffect(() => {
    if (health.suspected && !unreachable) capture();
  }, [health.suspected, unreachable]);

  /** Coming back from the interruption shows the same address; the saved scroll and focus return with it. */
  const interrupted = useRef(false);
  useLayoutEffect(() => {
    if (unreachable) { interrupted.current = true; setSettings(false); return; }
    if (!interrupted.current) return;
    interrupted.current = false;
    restore.current ??= saved.current.get(current.current.key) ?? null;
    fallbackFocus.current = true;
  }, [unreachable]);

  useLayoutEffect(() => {
    // While the interruption covers the application there is nothing to restore into; the request waits for the shell.
    if (unreachable) return;
    const snapshot = restore.current;
    const focus = fallbackFocus.current;
    if (!snapshot && !focus) return;
    restore.current = null;
    fallbackFocus.current = false;
    /** Uses a visible navigation control when this entry has no saved focus target. */
    const focusRoute = () => {
      const back = [...document.querySelectorAll<HTMLElement>('.web-main [data-focus-key="back"]')]
        .find(item => item.getClientRects().length);
      const current = [...document.querySelectorAll<HTMLElement>('.web-section-nav [aria-current="page"]')]
        .find(item => item.getClientRects().length);
      quietFocus(back ?? current, { preventScroll: true });
    };
    const apply = () => {
      const target = snapshot?.focus && Array.from(document.querySelectorAll<HTMLElement>('[data-focus-key]')).find(item => item.dataset.focusKey === snapshot.focus && item.getClientRects().length);
      if (snapshot?.focus && !target) return false;
      if (target) quietFocus(target, { preventScroll: true });
      else focusRoute();
      if (page.current) page.current.scrollTop = snapshot?.scroll ?? 0;
      if (list.current) list.current.scrollTop = snapshot?.list ?? 0;
      const area = detailViewport();
      if (area) area.scrollTop = snapshot?.detail ?? 0;
      return true;
    };
    if (apply()) return;
    const observer = new MutationObserver(() => {
      if (apply()) { observer.disconnect(); window.clearTimeout(timeout); }
    });
    observer.observe(document.querySelector('main')!, { childList: true, subtree: true });
    const timeout = window.setTimeout(() => { observer.disconnect(); focusRoute(); }, 2000);
    return () => { observer.disconnect(); window.clearTimeout(timeout); };
  }, [address, unreachable]);

  useLayoutEffect(() => applyPalette(palette), [palette]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (unreachable || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || settings
          || (event.target instanceof HTMLElement && event.target.closest('input,select,textarea,[contenteditable=true],[role=combobox],[role=dialog]'))) return;
      const destination = /^[0-7]$/.test(event.key) ? navigation[+event.key] : undefined;
      if (destination) go(destination[1]);
      if (event.key === 'r') setRefresh(value => value + 1);
      if (event.key === '?') setSettings(true);
      if (event.key === '/' && inventory) {
        const search = list.current?.querySelector<HTMLInputElement>('input[type=search]');
        if (search?.getClientRects().length) { event.preventDefault(); search.focus(); }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [address, inventory, settings, unreachable]);

  const title = kind === 'stats' ? statisticsTitle(statsTab) : kind === 'incidents' ? 'Bridge incidents' : navigation.find(item => item[0] === kind)![2];
  const fallbackTitle = label(kind === 'sessions' ? 'Session detail' : 'Pool detail');
  const backLink = (id || kind === 'incidents') && <Link href={parent} data-focus-key="back" className="web-back web-link" onClick={event => {
    if (!(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) { event.preventDefault(); back(); }
  }} aria-label={label('Back')} title={label('Back')}><ArrowLeft size={18} aria-hidden="true" /><span>{label('Back')}</span></Link>;
  const sidebarToggle = <Button variant="ghost" className="web-sidebar-toggle web-rail-toggle"
    aria-expanded={expanded} aria-controls="web-sidebar" aria-label={label('Sidebar')} title={label(expanded ? 'Collapse sidebar' : 'Expand sidebar')}
    onClick={() => {
      setSidebar(!expanded);
      try { localStorage.setItem('agent-hub-sidebar', expanded ? 'collapsed' : 'expanded'); } catch { /* Keep the in-memory choice. */ }
    }}><PanelLeft size={18} /><span>{label(expanded ? 'Collapse sidebar' : 'Expand sidebar')}</span></Button>;
  const updated = label('Updated') + ' ' + (lastRead ? relativeTime(lastRead, Math.max(now, lastRead), tag) : '—');
  const updateButton = updateAvailable && <Button className="web-update" size="sm" disabled={appUpdate.updating} onClick={() => void appUpdate.activate()}
    aria-label={label(appUpdate.updating ? 'Updating app' : 'Update app')} title={label(appUpdate.updating ? 'Updating app' : 'Update app')}>
    <Download size={16} aria-hidden="true" /><span>{label(appUpdate.updating ? 'Updating app' : 'Update app')}</span>
  </Button>;
  const connectionLabel = label(connection) + ' · ' + updated.toLocaleLowerCase(tag);
  const connectionTone = connection === 'connected' ? 'good' : connection === 'connecting' ? 'warning' : 'error';
  /** Builds the refresh action with an optional title for the phone header. */
  const refreshButton = (title = label('Refresh data')) => <Button variant="ghost" size="icon" onClick={() => setRefresh(value => value + 1)}
    aria-label={label('Refresh data')} title={title}><RefreshCw size={16} /></Button>;
  const headerControls = <div className="web-controls web-header-controls">
    {updateButton}
    {refreshButton()}
  </div>;
  const fixtureBadge = health.value?.mode === 'fixture' && <span className="web-fixture">{label('Fixture data')}</span>;

  /** Aligns the current record name, status and actions above both detail views; sessions lead with their phase. */
  const compactHeader: DetailHeading = (name, status, model, options) => <header className="web-detail-header">
    <div className="web-detail-heading" data-status-first={options?.statusFirst || undefined}>
      <div className="web-detail-actions">
        <Button variant="ghost" size="icon" className="web-list-toggle"
          aria-expanded={listVisible} aria-controls="web-inventory" aria-label={label('Inventory')}
          title={label(listVisible ? 'Hide list' : 'Show list')} onClick={() => setListVisible(value => !value)}><List size={18} /></Button>
        {backLink}
      </div>
      {options?.statusFirst && status}
      <h1 title={name}>{name || fallbackTitle}</h1>
      {!options?.statusFirst && status}
      {model && <span className="web-heading-model" title={model}>{model}</span>}
      {headerControls}
      {options?.info}
    </div>
    <div className="web-detail-identity">
      {id && <CopyId key={id} id={id} />}
      {options?.context}
      {model && <span className="web-mobile-model" title={model}>{model}</span>}
      {fixtureBadge}
    </div>
  </header>;
  const header = <div className={id ? 'web-heading web-heading-detail' : 'web-heading'}>
    <div className="web-heading-title">
      {backLink}
      <div className="web-title-line"><h1>{id ? fallbackTitle : label(title)}</h1></div>
      {fixtureBadge}
    </div>
    <div className="web-heading-actions">{headerControls}<div ref={setInfoSlot} className="web-page-info-slot" /></div>
  </div>;

  /** Renders the same navigation links in the rail and phone tab bar. */
  const sectionNav = (className: string) => <nav className={className} aria-label={label('Navigation')}>
    {navigation.map(([key, path, name, Icon]) => <RailHint key={key} label={label(name)}><Link href={path} data-focus-key={key} aria-label={label(name)}
      aria-current={key === kind || (key === 'overview' && kind === 'incidents') ? 'page' : undefined}>
      <Icon size={18} aria-hidden="true" /><span className="web-tab-full">{label(name)}</span><span className="web-tab-short" aria-hidden="true">{label('Tab ' + key.replace('-', ' '))}</span>
    </Link></RailHint>)}
  </nav>;

  // The interruption replaces the shell instead of covering it: nothing behind it can be reached, by pointer or keyboard.
  if (unreachable) return <ConnectionLost retry={health.retry} />;

  return <Navigation.Provider value={go}><HeldContext.Provider value={alarm}><LiveContext.Provider value={{ ...live, refresh, unreachable: health.suspected, reportRead, requestRefresh: () => setRefresh(value => value + 1) }}>
    <TooltipProvider delayDuration={250}><div className="web-shell" data-sidebar={expanded ? 'expanded' : 'collapsed'} data-immersive={immersive || undefined}>
      <a className="skip-link" href="#web-main" onClick={event => {
        const first = [...document.querySelectorAll<HTMLElement>('#web-main :is(a[href],button:not(:disabled),input:not(:disabled))')]
          .find(item => item.getClientRects().length);
        if (first) { event.preventDefault(); first.focus(); }
      }}>{label('Skip to content')}</a>
      <aside className="web-rail" id="web-sidebar">
        <Tooltip><QuietTooltipTrigger asChild>
          <Link className="web-brand" href="/" aria-label="Agent Hub" data-focus-key="brand">
            <span className="web-brand-icon"><Activity size={20} aria-hidden="true" />
              <i className="web-brand-status" data-tone={connectionTone} role="img" aria-label={connectionLabel} />
            </span>
            <strong>Agent Hub<small className="web-brand-version">{webVersion}
              {serverRelease && serverRelease !== webVersion && ' · ' + label('Server version').toLocaleLowerCase(tag) + ' ' + serverRelease}
            </small></strong>
          </Link>
        </QuietTooltipTrigger><TooltipContent side="right">{connectionLabel}</TooltipContent></Tooltip>
        {sectionNav('web-section-nav')}
        <div className="web-preferences">
          <div className="web-phone-actions">{refreshButton(label('Refresh data') + ' · ' + updated)}</div>
          <Dialog open={settings} onOpenChange={setSettings}>
            <RailHint label={label('Settings')}><DialogTrigger asChild><Button className="web-settings-trigger" variant="ghost" aria-label={label('Settings')}>
              <Settings size={18} aria-hidden="true" /><span>{label('Settings')}</span>
            </Button></DialogTrigger></RailHint>
            <DialogContent className="settings-dialog" onCloseAutoFocus={quietReturnFocus}>
              <DialogTitle>{label('Settings')}</DialogTitle>
              <DialogDescription>{label('Keyboard shortcuts')} · {label('0–7 Switch screen · R Refresh · / Search · ? Help')}</DialogDescription>
              <div className="web-settings-fields">
                <span>{label('Palette')}</span>
                <Choice label={label('Palette')} value={palette} options={palettes.map(value => [value, label(value)])} onChange={value => { const selected = palettes.find(item => item === value); if (selected) setPalette(selected); }} />
                <span>{label('Language')}</span>
                <Choice label={label('Language')} value={locale} options={[[ 'en', 'English'], ['ru', 'Русский']]} onChange={value => setLocale(value === 'ru' ? 'ru' : 'en')} />
                <span>{label('Refresh cadence')}</span>
                <Choice label={label('Refresh cadence')} value={String(interval)} options={[1, 3, 5, 10].map(value => [String(value), value + ' ' + label('sec')])} onChange={value => setInterval(Number(value) as 1 | 3 | 5 | 10)} />
              </div>
              {viewport && <p className="web-viewport-facts">{label('Screen')} {viewport.screenWidth}×{viewport.screenHeight} · {label('Window')} {viewport.innerWidth}×{viewport.innerHeight} · ↑{viewport.insetTop} ↓{viewport.insetBottom} · {label('Gap')} {viewport.bottomGap}{viewport.standalone ? ' · PWA' : ''}</p>}
              <div><DialogClose asChild><Button>{label('Done')}</Button></DialogClose></div>
            </DialogContent>
          </Dialog>
          {!expanded && updateAvailable && <RailHint label={label('Update app')}>
            <Button className="web-rail-update" variant="ghost" size="icon" disabled={appUpdate.updating}
              onClick={() => void appUpdate.activate()} aria-label={label(appUpdate.updating ? 'Updating app' : 'Update app')}>
              <Download size={18} aria-hidden="true" /><span aria-hidden="true" />
            </Button>
          </RailHint>}
          <RailHint label={label(expanded ? 'Collapse sidebar' : 'Expand sidebar')}>{sidebarToggle}</RailHint>
        </div>
      </aside>
      <main id="web-main" className="web-main">
        {!immersive && header}
        {!id && updateAvailable && <div className="web-phone-update">{updateButton}</div>}
        <HeldAlert alarm={alarm} stale={heldSummary.stale} />
        {appUpdate.error && <p className="web-warning" role="status">{label('Update failed')}</p>}
        <PageInfoSlot.Provider value={infoSlot}><div ref={page} className="web-page">
        {inventory ? <div className={'web-split' + (id ? ' web-has-detail' : '') + (immersive && !listVisible ? ' web-list-collapsed' : '')}>
          <section id="web-inventory" ref={list} className="web-list-pane" aria-label={label(title)}>
            <InventoryList key={inventory} kind={inventory as Inventory} query={query} id={id} now={Math.max(now, lastRead ?? 0)} update={update} />
          </section>
          {id && <section ref={detail} className="web-detail-pane" aria-label={label('Details')} key={kind}>
            {inventory === 'sessions' ? <SessionDetails id={id} execution={query.get('execution')} subagent={query.get('subagent')} tab={tab} tabs={tabs} heading={compactHeader} now={Math.max(now, lastRead ?? 0)} />
              : inventory === 'pools' ? <PoolDetails id={id} tab={tab} tabs={tabs} heading={compactHeader} proposal={query.get('proposal')} select={proposal => update({ proposal }, true)} now={Math.max(now, lastRead ?? 0)} /> : null}
          </section>}
        </div> : <>
          {kind === 'incidents' && <Period query={query} update={update} />}
          {kind === 'overview' ? <Overview query={query} now={Math.max(now, lastRead ?? 0)}
            filter={<div className="web-overview-period"><Expand title={label('Period filter') + (query.has('from') || query.has('to') ? ' · ' + label('Filtered') : '')}>
              <Period query={query} update={update} />
            </Expand></div>} /> : kind === 'incidents'
            ? <Incidents query={query} next={cursor => update({ cursor }, true)} /> : kind === 'stats' && statsTab ? <Statistics tab={statsTab} select={value => go(statisticsHref(value as StatisticsTab) + location.search, true, false)} /> : kind === 'system' ? <SystemMonitor fixture={health.value?.mode === 'fixture'} /> : kind === 'secrets' ? <Secrets mode={health.value?.mode} query={query} back={() => {
              if (current.current.from === '/secrets') history.back();
              else go('/secrets', true);
            }} /> : kind === 'memory' ? <Memory query={query} workspace={query.get('workspace')} view={memoryView(query.get('view'))} now={Math.max(now, lastRead ?? 0)}
              select={name => go(memoryHref(name, memoryView(query.get('view'))), true, false)}
              selectView={(name, next) => go(memoryHref(name, next), true, false)} /> : <Quota now={Math.max(now, lastRead ?? 0)} account={query.get('account')} />}
        </>}
        </div>
        </PageInfoSlot.Provider>

      </main>
      {!id && sectionNav('web-section-nav web-phone-nav')}
    </div></TooltipProvider>
  </LiveContext.Provider></HeldContext.Provider></Navigation.Provider>;
}

