/** Read-only dependency warning badges and details shared by the Memory views. */
import type { DependencyWarning } from '@agent-hub/domain';
import { Badge } from '../components/ui/badge';
import { useWebText } from './ui';

/** A text badge distinguishes confirmed issues from possible dependencies. */
function WarningBadge({ possible }: { possible: boolean }) {
  const { label } = useWebText();
  return <Badge variant="outline" className="web-status memory-dependency-badge" data-tone={possible ? 'warning' : 'error'}>
    {label(possible ? 'Dependency possible' : 'Dependency confirmed')}
  </Badge>;
}

/** Shows each severity present once, even when several issues share it. */
export function DependencyBadges({ warnings }: { warnings?: readonly DependencyWarning[] }) {
  return <>
    {warnings?.some(warning => !warning.possible) && <WarningBadge possible={false} />}
    {warnings?.some(warning => warning.possible) && <WarningBadge possible />}
  </>;
}

/** Lists the resident's issue reasons and complete traces in traversal order. */
export function DependencyWarningList({ warnings }: { warnings: readonly DependencyWarning[] }) {
  const { label } = useWebText();
  return <ul className="memory-dependency-list" aria-label={label('Dependency warnings')}>
    {warnings.map(({ issue, possible, target, reason, trace }, index) => <li key={index}>
      <WarningBadge possible={possible} />
      <dl>
        <div><dt>{label('Dependency issue')}</dt><dd>#{issue}</dd></div>
        <div><dt>{label('Dependency target')}</dt><dd><code>{target}</code></dd></div>
        <div><dt>{label('Dependency reason')}</dt><dd>{reason}</dd></div>
      </dl>
      {trace.length > 0 && <ol aria-label={label('Dependency trace')}>
        {trace.map((step, stepIndex) => <li key={stepIndex}>
          <code>{step.source}</code> · {step.kind} → <code>{step.target}</code>
        </li>)}
      </ol>}
    </li>)}
  </ul>;
}

/** Opens document warnings without navigating away or nesting controls in a link. */
export function DependencyWarningDetails({ warnings }: { warnings?: readonly DependencyWarning[] }) {
  if (!warnings?.length) return null;
  return <details className="memory-dependency-details">
    <summary><DependencyBadges warnings={warnings} /></summary>
    <DependencyWarningList warnings={warnings} />
  </details>;
}
