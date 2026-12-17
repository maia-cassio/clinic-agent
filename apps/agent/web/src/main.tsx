import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Simulator } from './Simulator';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {location.pathname === '/simulador' ? <Simulator /> : <App />}
  </StrictMode>,
);
