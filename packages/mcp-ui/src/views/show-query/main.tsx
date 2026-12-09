import '../../shared/base.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

// Placeholder until the results view lands.
createRoot(root).render(
  <StrictMode>
    <p>Query view</p>
  </StrictMode>
);
