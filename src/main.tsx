// First: the sample swaps the browser's storage for its own before anything reads it.
import { tabStorage } from './demo/demo';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { router } from './app/router';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/hanken-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
// Listen for the browser's install offer from the first moment, before the book opens.
import './pwa/install';
import { followDevice } from './lib/theme';

// A theme set to match the device switches when the device goes light or dark.
followDevice();

// A page's code is fetched when it's first opened. If a new version went live
// since this tab loaded, the old file is gone: reload once to pick up the new one.
window.addEventListener('vite:preloadError', () => {
  try {
    const last = Number(tabStorage?.getItem('copper-chunk-reload') ?? 0);
    if (Date.now() - last < 10_000) return;
    tabStorage?.setItem('copper-chunk-reload', String(Date.now()));
  } catch {
    /* no storage: reload anyway */
  }
  window.location.reload();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
