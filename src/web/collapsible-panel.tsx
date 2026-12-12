/** A panel that collapses to its header: the one chevron control shared by the Memory sections that can fold away. */
import { useId, useState, type ReactNode, type MouseEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { useWebText } from './ui';

/** Properties of a collapsible panel. */
export interface CollapsiblePanelProps {
  title: string;
  /** Meaningful counts shown in the header, so a collapsed panel still says what it holds. */
  extra?: ReactNode;
  /** Whether the body starts open; collapsed panels do not mount (or read) their body until first opened. */
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * Panel whose body folds away behind a right-edge chevron button (`aria-expanded`, `aria-controls`, native keyboard activation).
 * The body mounts on first opening and then stays mounted but hidden, so filters, loaded pages and scroll-independent state
 * survive a collapse. Clicking the heading text is a pointer shortcut for the button; the button alone carries the keyboard path.
 */
export function CollapsiblePanel({ title, extra, defaultOpen = true, className = '', children }: CollapsiblePanelProps) {
  const { label } = useWebText();
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const [opened, setOpened] = useState(defaultOpen);
  const toggle = () => { setOpen(!open); setOpened(true); };
  const heading = (event: MouseEvent<HTMLElement>) => { if (!(event.target as Element).closest('button,a,input,select,textarea')) toggle(); };
  return <section className={'panel web-collapsible ' + className} data-open={open}>
    <header className="panel-heading" onClick={heading}>
      <h2>{title}</h2>
      {extra && <span className="web-collapsible-extra">{extra}</span>}
      <button type="button" className="web-collapsible-toggle" aria-expanded={open} aria-controls={id}
        aria-label={label(open ? 'Memory section collapse' : 'Memory section expand') + ' · ' + title} onClick={toggle}>
        <ChevronDown size={18} aria-hidden="true" />
      </button>
    </header>
    <div id={id} className="web-collapsible-body" hidden={!open}>{opened && children}</div>
  </section>;
}
