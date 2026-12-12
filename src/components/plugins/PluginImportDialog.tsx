import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getPluginSetting,
  listenTauriEvent,
  pluginImportRun,
  pluginImportSources,
  pluginOauthSignOut,
  pluginOauthStart,
  pluginOauthStatus,
  pluginOauthSubmit,
  setPluginSetting,
} from '../../services/tauri';
import { toErrorMessage } from '../../stores/utils';
import type {
  ImportProgress,
  ImportSource,
  ImportSummary,
  OAuthBegin,
  PluginInfo,
} from '../../types';

const btn =
  'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.1)] bg-[#1C1B18] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:cursor-not-allowed disabled:opacity-40';
const btnGold =
  'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.12)] px-3 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[rgba(212,175,106,0.2)] disabled:cursor-not-allowed disabled:opacity-40';
const input =
  'w-full rounded-[8px] border border-[rgba(244,241,234,0.1)] bg-[#131210] px-3 py-2 text-xs text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]';

/** Import dialog for plugins with the `playlist_import` capability: sign in, pick sources, import. */
export function PluginImportDialog({ plugin, onClose }: { plugin: PluginInfo; onClose: () => void }) {
  const { manifest } = plugin;
  const id = manifest.id;
  const clientKey = manifest.oauth?.clientIdSetting ?? 'clientId';
  const [clientId, setClientId] = useState('');
  const [signedIn, setSignedIn] = useState(false);
  const [waiting, setWaiting] = useState<OAuthBegin | null>(null);
  const [pasted, setPasted] = useState('');
  const [sources, setSources] = useState<ImportSource[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const poll = useRef<number | null>(null);

  const stopPolling = () => {
    if (poll.current !== null) {
      window.clearInterval(poll.current);
      poll.current = null;
    }
  };

  const loadSources = useCallback(async () => {
    try {
      setSources(await pluginImportSources(id));
      setError(null);
    } catch (err) {
      setError(toErrorMessage(err));
    }
  }, [id]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        setClientId((await getPluginSetting(id, clientKey)) ?? '');
        const st = await pluginOauthStatus(id);
        if (!alive) return;
        setSignedIn(st.signedIn);
        if (st.signedIn) await loadSources();
      } catch (err) {
        if (alive) setError(toErrorMessage(err));
      }
    })();
    return () => {
      alive = false;
      stopPolling();
    };
  }, [id, clientKey, loadSources]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listenTauriEvent<ImportProgress>('plugin-import-progress', (p) => {
      if (p.pluginId === id) setProgress(p);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [id]);

  const finishSignIn = async () => {
    stopPolling();
    setWaiting(null);
    setPasted('');
    setSignedIn(true);
    setError(null);
    await loadSources();
  };

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      await setPluginSetting(id, clientKey, clientId.trim());
      const begin = await pluginOauthStart(id);
      setWaiting(begin);
      stopPolling();
      poll.current = window.setInterval(() => {
        void pluginOauthStatus(id).then((st) => {
          if (st.signedIn && !st.pending) {
            void finishSignIn();
          } else if (!st.pending && st.error) {
            stopPolling();
            setWaiting(null);
            setError(st.error);
          }
        });
      }, 1500);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitPasted = async () => {
    setBusy(true);
    try {
      await pluginOauthSubmit(id, pasted);
      await finishSignIn();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await pluginOauthSignOut(id);
    setSignedIn(false);
    setSources([]);
    setSelected(new Set());
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    setSummary(null);
    setProgress(null);
    try {
      setSummary(await pluginImportRun(id, [...selected]));
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const toggle = (sid: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sid)) next.delete(sid);
      else next.add(sid);
      return next;
    });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Import with ${manifest.name}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div className="max-h-[85vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-[var(--r-card)] border border-[rgba(244,241,234,0.12)] bg-[#0E0D0B] p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F4F1EA]">Import with {manifest.name}</h3>
            <p className="mt-1 text-xs text-[#A09A8E]">
              Only track metadata is imported. Each track is matched to a playable catalog track by
              search; no audio comes from the source service.
            </p>
          </div>
          <button type="button" aria-label="Close" className={btn} onClick={onClose} disabled={busy && !!progress}>
            <X className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-[var(--r-row)] border border-[rgba(220,90,90,0.4)] bg-[rgba(220,90,90,0.08)] p-2 text-xs text-[#E8A0A0]">
            {error}
          </p>
        )}

        {!signedIn && (
          <div className="space-y-2">
            <label className="block text-xs text-[#A09A8E]" htmlFor="import-client-id">
              Client ID (from your own developer app; see the plugin README)
            </label>
            <input
              id="import-client-id"
              className={input}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Client ID"
              autoComplete="off"
              spellCheck={false}
            />
            <button type="button" className={btnGold} disabled={busy || !clientId.trim()} onClick={() => void signIn()}>
              Sign in
            </button>
            {waiting && (
              <div className="space-y-2 text-xs text-[#A09A8E]">
                <p>
                  Finish signing in in your browser. Waiting for the redirect to{' '}
                  <code className="text-[#F4F1EA]">{waiting.redirectUri}</code> (times out after 5 minutes).
                </p>
                <p>
                  Browser did not open?{' '}
                  <a className="text-[#D4AF6A] underline" href={waiting.authUrl} target="_blank" rel="noreferrer noopener">
                    Open the sign-in page
                  </a>
                  .
                </p>
                <p>
                  If the page cannot load after approving (for example on Android), copy the full address from the
                  browser and paste it here:
                </p>
                <input
                  className={input}
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  placeholder={`${waiting.redirectUri}?code=...&state=...`}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button type="button" className={btn} disabled={busy || !pasted.trim()} onClick={() => void submitPasted()}>
                  Submit address
                </button>
              </div>
            )}
          </div>
        )}

        {signedIn && !summary && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-[#F4F1EA]">Choose what to import</p>
              <button type="button" className={btn} disabled={busy} onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {sources.map((s) => (
                <li key={s.id}>
                  <label className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-xs text-[#F4F1EA] hover:bg-[#1C1B18]">
                    <input
                      type="checkbox"
                      checked={selected.has(s.id)}
                      disabled={busy}
                      onChange={() => toggle(s.id)}
                    />
                    <span className="min-w-0 flex-1 truncate">{s.name}</span>
                    {s.trackCount != null && <span className="text-[#6D685E]">{s.trackCount} tracks</span>}
                  </label>
                </li>
              ))}
              {sources.length === 0 && <li className="text-xs text-[#6D685E]">No playlists found.</li>}
            </ul>
            <button type="button" className={btnGold} disabled={busy || selected.size === 0} onClick={() => void run()}>
              {busy ? 'Importing...' : `Import ${selected.size || ''} selected`}
            </button>
            {busy && progress && (
              <div className="space-y-1" aria-live="polite">
                <p className="text-xs text-[#A09A8E]">
                  {progress.phase === 'fetching' ? 'Reading' : 'Matching'} "{progress.sourceName}"
                  {progress.total > 0 ? `: ${progress.done} / ${progress.total}` : `: ${progress.done} tracks`}
                </p>
                {progress.total > 0 && (
                  <progress className="h-1.5 w-full" value={progress.done} max={progress.total} />
                )}
              </div>
            )}
          </div>
        )}

        {summary && (
          <div className="space-y-3" aria-live="polite">
            <p className="text-xs font-medium text-[#F4F1EA]">Import finished</p>
            {summary.sources.map((s) => (
              <div key={s.sourceId} className="space-y-1 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] p-3 text-xs">
                <p className="font-medium text-[#F4F1EA]">{s.name}</p>
                {s.error ? (
                  <p className="text-[#E8A0A0]">Failed: {s.error}</p>
                ) : (
                  <p className="text-[#A09A8E]">
                    {s.added} added of {s.total} tracks
                    {s.duplicates > 0 ? `, ${s.duplicates} already in the playlist` : ''}
                    {s.unmatchedCount > 0 ? `, ${s.unmatchedCount} not matched` : ''}
                    {s.truncated ? ' (list was truncated)' : ''}.
                  </p>
                )}
                {s.unmatched.length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-[#D4AF6A]">Unmatched tracks</summary>
                    <ul className="mt-1 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-4 text-[#A09A8E]">
                      {s.unmatched.map((t, i) => (
                        <li key={`${t.title}-${i}`}>
                          {t.title} - {t.artists.join(', ')}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
            <button type="button" className={btn} onClick={() => setSummary(null)}>
              Back
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
