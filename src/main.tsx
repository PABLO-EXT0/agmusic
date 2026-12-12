import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
    },
  },
});

async function mount() {
  const root = createRoot(document.getElementById('root')!);
  // Dev-only fixture preview of the phone remote (`?remoteMock=1`). Dead-code-eliminated in production.
  if (import.meta.env.DEV) {
    const { remoteMockRequested, installRemoteMock } = await import('./dev/remoteMock');
    if (remoteMockRequested()) {
      installRemoteMock();
      const { RemoteControlPanel } = await import('./components/mobile/RemoteControlPanel');
      root.render(
        <StrictMode>
          <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-[#0A0A09] text-[#F4F1EA]">
            <RemoteControlPanel />
          </div>
        </StrictMode>,
      );
      return;
    }
  }
  // Dev-only fixture host for the local app (`?localMock=1`): fakes the Tauri bridge. Stripped from production.
  if (import.meta.env.DEV) {
    const { localMockRequested, installLocalMock } = await import('./dev/localMock');
    if (localMockRequested()) {
      installLocalMock();
    }
  }
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void mount();
