/** Statistics section: a shared underline navigation above the statistics pages; the URL holds the tab. */
import type { ComponentType } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { ModelSpeed } from './model-speed';
import { Tasks } from './tasks';
import { statisticsHref, statisticsTabs, type StatisticsTab } from './stats-route';
import { Link, useWebText } from './ui';

/** Page component of each tab key. */
const PAGES: Record<StatisticsTab, ComponentType> = { speed: ModelSpeed, tasks: Tasks };

/** Tab bar and the active page. `select` moves to the tab address without adding a history entry. */
export function Statistics({ tab, select }: { tab: StatisticsTab; select: (tab: string) => void }) {
  const { label } = useWebText();
  const Page = PAGES[tab] ?? PAGES.speed;
  return <Tabs value={tab} onValueChange={select} className="web-stats" activationMode="manual">
    <div className="web-stats-bar">
      <TabsList variant="line" className="web-stats-tabs" aria-label={label('Statistics sections')}>
        {statisticsTabs.map(([key, name]) => {
          const target = statisticsHref(key);
          return <TabsTrigger key={key} value={key} asChild><Link href={target} onClick={event => {
            if (!(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) { event.preventDefault(); select(key); }
          }}>{label(name)}</Link></TabsTrigger>;
        })}
      </TabsList>
    </div>
    <TabsContent tabIndex={undefined} className="web-stats-tab" value={tab}><Page /></TabsContent>
  </Tabs>;
}
