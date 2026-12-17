import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Simulator } from './Simulator';
import './index.css';

/** `?embed=1`: shown inside another site (e.g. a portfolio iframe), with tabs between the two demos. */
const embed = new URLSearchParams(location.search).has('embed');
const onSimulator = location.pathname === '/simulador';

function EmbedTabs() {
  const tab = (href: string, label: string, active: boolean) => (
    <a
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`rounded-full px-4 py-1.5 text-sm font-bold ${active ? 'bg-ink text-white' : 'text-ink hover:bg-mist'}`}
    >
      {label}
    </a>
  );
  return (
    <nav aria-label="Demonstrações" className="flex gap-1 border-b border-mist bg-white px-3 py-2">
      {tab('/?embed=1', 'Chat web', !onSimulator)}
      {tab('/simulador?embed=1', 'WhatsApp (simulador)', onSimulator)}
    </nav>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {embed ? (
      <div className="flex h-full flex-col">
        <EmbedTabs />
        <div className="min-h-0 flex-1">{onSimulator ? <Simulator embed /> : <App embed />}</div>
      </div>
    ) : onSimulator ? (
      <Simulator />
    ) : (
      <App />
    )}
  </StrictMode>,
);
