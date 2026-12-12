import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Disc,
  Music2,
  Play,
  RefreshCw,
  User,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { getListeningStats, isTauriRuntime } from '../../services/tauri';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { toErrorMessage } from '../../stores/utils';
import type { ListeningStats, ListeningStatsPeriod } from '../../types';
import { Art } from './Art';

const PERIOD_OPTIONS: { id: ListeningStatsPeriod; label: string }[] = [
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: '1y', label: 'This year' },
  { id: 'all', label: 'All time' },
];

function formatListeningDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0m';
  }
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 1) {
    return '< 1m';
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function formatHourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/** Personal listening statistics and Wrapped-style insights view in Obsidian Warm Charcoal & Gold. */
export function ListeningStatsView() {
  const inTauri = isTauriRuntime();
  const play = usePlayerStore((s) => s.play);
  const openAlbum = useNavigationStore((s) => s.openAlbum);

  const [period, setPeriod] = useState<ListeningStatsPeriod>('30d');

  const statsQuery = useQuery<ListeningStats>({
    queryKey: ['listeningStats', period],
    queryFn: () => getListeningStats(period),
    enabled: inTauri,
  });

  const stats = statsQuery.data;
  const hourly = useMemo(() => {
    const raw = stats?.hourlyPlays ?? [];
    return Array.from({ length: 24 }, (_, hour) => Math.max(0, raw[hour] ?? 0));
  }, [stats?.hourlyPlays]);

  const maxHourlyPlays = useMemo(
    () => hourly.reduce((max, count) => Math.max(max, count), 0),
    [hourly],
  );

  const peakHour = useMemo(() => {
    if (maxHourlyPlays === 0) {
      return null;
    }
    return hourly.findIndex((count) => count === maxHourlyPlays);
  }, [hourly, maxHourlyPlays]);

  const maxTrackPlays = useMemo(
    () =>
      (stats?.topTracks ?? []).reduce(
        (max, item) => Math.max(max, item.playCount),
        0,
      ),
    [stats?.topTracks],
  );

  const maxArtistPlays = useMemo(
    () =>
      (stats?.topArtists ?? []).reduce(
        (max, item) => Math.max(max, item.playCount),
        0,
      ),
    [stats?.topArtists],
  );

  const maxAlbumPlays = useMemo(
    () =>
      (stats?.topAlbums ?? []).reduce(
        (max, item) => Math.max(max, item.playCount),
        0,
      ),
    [stats?.topAlbums],
  );

  return (
    <section className="space-y-6">
      {/* Header & Period Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#F4F1EA]">
            Listening stats
          </h2>
          <p className="text-xs text-[#A09A8E]">
            Your local playback summary, top artists, and daily cadence
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Stats period"
            className="inline-flex flex-wrap rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-1"
          >
            {PERIOD_OPTIONS.map((option) => {
              const active = period === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPeriod(option.id)}
                  className={`min-h-[32px] rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                      : 'border border-transparent text-[#A09A8E] hover:text-[#F4F1EA]'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          {inTauri && (
            <button
              type="button"
              aria-label="Refresh listening stats"
              disabled={statsQuery.isFetching}
              onClick={() => void statsQuery.refetch()}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] disabled:opacity-45"
            >
              <RefreshCw
                className={`h-4 w-4 ${statsQuery.isFetching ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
            </button>
          )}
        </div>
      </div>

      {!inTauri ? (
        <div className="rounded-[var(--r-card)] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-12 text-center">
          <BarChart3 className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
          <p className="text-sm font-medium text-[#F4F1EA]">
            Listening stats require native SQLite storage
          </p>
          <p className="mt-1 text-xs text-[#A09A8E]">
            Launch the Tauri desktop or Android app to view your playback history and Wrapped summary
          </p>
        </div>
      ) : statsQuery.isLoading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                className="h-24 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210]"
              />
            ))}
          </div>
          <div className="h-44 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210]" />
        </div>
      ) : statsQuery.isError ? (
        <div className="rounded-[var(--r-row)] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] p-4 text-xs text-[#D96B6B]">
          {toErrorMessage(statsQuery.error)}
        </div>
      ) : !stats || stats.totalPlays === 0 ? (
        <div className="rounded-[var(--r-card)] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-12 text-center">
          <BarChart3 className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
          <p className="text-sm font-medium text-[#F4F1EA]">
            No plays recorded in this period
          </p>
          <p className="mt-1 text-xs text-[#A09A8E]">
            Listen to tracks to build your top artists, albums, and 24-hour cadence chart
          </p>
        </div>
      ) : (
        <>
          {/* Summary Header Cards */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatSummaryCard
              label="Total plays"
              value={stats.totalPlays.toLocaleString()}
              subtext={PERIOD_OPTIONS.find((p) => p.id === period)?.label ?? ''}
              accent
            />
            <StatSummaryCard
              label="Listening time"
              value={formatListeningDuration(stats.totalListeningMs)}
              subtext="Active playback"
            />
            <StatSummaryCard
              label="Unique tracks"
              value={stats.uniqueTracks.toLocaleString()}
              subtext="Distinct songs"
            />
            <StatSummaryCard
              label="Active streak"
              value={`${stats.activeStreakDays} ${stats.activeStreakDays === 1 ? 'day' : 'days'}`}
              subtext="Consecutive listening"
            />
          </div>

          {/* 24-Hour Listening Cadence Bar Chart */}
          <div className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 sm:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#F4F1EA]">
                  24-hour listening cadence
                </h3>
                <p className="text-xs text-[#A09A8E]">
                  Plays distributed across local hours of the day
                </p>
              </div>
              {peakHour !== null && (
                <span className="text-xs tabular-nums text-[#D4AF6A]">
                  Peak at {formatHourLabel(peakHour)} ({maxHourlyPlays}{' '}
                  {maxHourlyPlays === 1 ? 'play' : 'plays'})
                </span>
              )}
            </div>

            <div className="mt-5">
              <div className="relative flex h-32 items-end gap-1 border-b border-[rgba(244,241,234,0.08)] pb-1">
                {/* Subtle muted horizontal grid lines */}
                <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-[rgba(244,241,234,0.05)]" />
                <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-[rgba(244,241,234,0.05)]" />

                {hourly.map((count, hour) => {
                  const pct =
                    maxHourlyPlays > 0
                      ? Math.round((count / maxHourlyPlays) * 100)
                      : 0;
                  const isPeak = maxHourlyPlays > 0 && count === maxHourlyPlays;
                  const heightPx =
                    count === 0 ? 2 : Math.max(8, Math.round((pct / 100) * 116));

                  return (
                    <div
                      key={hour}
                      title={`${formatHourLabel(hour)} · ${count} ${count === 1 ? 'play' : 'plays'}`}
                      className="flex min-w-0 flex-1 flex-col items-center justify-end"
                    >
                      <div
                        style={{ height: `${heightPx}px` }}
                        className={`w-full rounded-t-[3px] transition-colors ${
                          isPeak
                            ? 'bg-[#D4AF6A]'
                            : count > 0
                              ? 'bg-[#3D372B] hover:bg-[#574D3A]'
                              : 'bg-[#1C1B18]'
                        }`}
                      />
                    </div>
                  );
                })}
              </div>

              <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums text-[#6D685E]">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:00</span>
              </div>
            </div>
          </div>

          {/* Ranked Lists */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Top Tracks */}
            <div className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#F4F1EA]">
                  Top tracks
                </h3>
                <span className="text-[11px] tabular-nums text-[#6D685E]">
                  {stats.topTracks.length} ranked
                </span>
              </div>
              {stats.topTracks.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#6D685E]">
                  No track data yet
                </p>
              ) : (
                <ul className="space-y-2">
                  {stats.topTracks.map((item, idx) => {
                    const barPct =
                      maxTrackPlays > 0
                        ? Math.max(8, Math.round((item.playCount / maxTrackPlays) * 100))
                        : 0;
                    const trackQueue = stats.topTracks.map((t) => t.track);
                    return (
                      <li key={`${item.track.pluginId}:${item.track.id}:${idx}`}>
                        <button
                          type="button"
                          onClick={() => void play(item.track, trackQueue)}
                          className="group w-full rounded-[var(--r-row)] border border-transparent p-2 text-left transition-colors hover:border-[rgba(244,241,234,0.08)] hover:bg-[#1C1B18]"
                        >
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`w-5 shrink-0 text-xs font-medium tabular-nums ${
                                idx === 0 ? 'text-[#D4AF6A]' : 'text-[#6D685E]'
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <div className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                              {item.track.artworkUrl ? (
                                <Art
                                  src={item.track.artworkUrl}
                                  alt={item.track.title}
                                  loading="lazy"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Music2 className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
                              )}
                              <span className="absolute inset-0 hidden items-center justify-center bg-[#0A0A09]/65 group-hover:flex">
                                <Play className="h-3.5 w-3.5 fill-[#F4F1EA] text-[#F4F1EA]" strokeWidth={1.5} />
                              </span>
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-medium text-[#F4F1EA]">
                                {item.track.title}
                              </p>
                              <p className="truncate text-[11px] text-[#A09A8E]">
                                {item.track.artists.join(', ')}
                              </p>
                            </div>
                            <span className="shrink-0 text-xs font-medium tabular-nums text-[#D4AF6A]">
                              {item.playCount}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#1C1B18]">
                            <div
                              style={{ width: `${barPct}%` }}
                              className={`h-full rounded-full ${
                                idx === 0 ? 'bg-[#D4AF6A]' : 'bg-[#4A4439]'
                              }`}
                            />
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Top Artists */}
            <div className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#F4F1EA]">
                  Top artists
                </h3>
                <span className="text-[11px] tabular-nums text-[#6D685E]">
                  {stats.topArtists.length} ranked
                </span>
              </div>
              {stats.topArtists.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#6D685E]">
                  No artist data yet
                </p>
              ) : (
                <ul className="space-y-2">
                  {stats.topArtists.map((artist, idx) => {
                    const barPct =
                      maxArtistPlays > 0
                        ? Math.max(8, Math.round((artist.playCount / maxArtistPlays) * 100))
                        : 0;
                    return (
                      <li
                        key={`${artist.name}-${idx}`}
                        className="rounded-[var(--r-row)] p-2"
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`w-5 shrink-0 text-xs font-medium tabular-nums ${
                              idx === 0 ? 'text-[#D4AF6A]' : 'text-[#6D685E]'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                            {artist.artworkUrl ? (
                              <Art
                                src={artist.artworkUrl}
                                alt={artist.name}
                                loading="lazy"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <User className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium text-[#F4F1EA]">
                              {artist.name}
                            </p>
                            <p className="text-[11px] tabular-nums text-[#A09A8E]">
                              {formatListeningDuration(artist.totalMs)}
                            </p>
                          </div>
                          <span className="shrink-0 text-xs font-medium tabular-nums text-[#D4AF6A]">
                            {artist.playCount}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#1C1B18]">
                          <div
                            style={{ width: `${barPct}%` }}
                            className={`h-full rounded-full ${
                              idx === 0 ? 'bg-[#D4AF6A]' : 'bg-[#4A4439]'
                            }`}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Top Albums */}
            <div className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#F4F1EA]">
                  Top albums
                </h3>
                <span className="text-[11px] tabular-nums text-[#6D685E]">
                  {stats.topAlbums.length} ranked
                </span>
              </div>
              {stats.topAlbums.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#6D685E]">
                  No album data yet
                </p>
              ) : (
                <ul className="space-y-2">
                  {stats.topAlbums.map((album, idx) => {
                    const barPct =
                      maxAlbumPlays > 0
                        ? Math.max(8, Math.round((album.playCount / maxAlbumPlays) * 100))
                        : 0;
                    const canOpen = Boolean(album.pluginId && album.albumId);
                    return (
                      <li key={`${album.title}-${idx}`}>
                        <button
                          type="button"
                          disabled={!canOpen}
                          onClick={() => {
                            if (album.pluginId && album.albumId) {
                              openAlbum(album.pluginId, album.albumId, {
                                id: album.albumId,
                                pluginId: album.pluginId,
                                title: album.title,
                                artists: album.artists,
                                artworkUrl: album.artworkUrl,
                              });
                            }
                          }}
                          className="w-full rounded-[var(--r-row)] border border-transparent p-2 text-left transition-colors enabled:hover:border-[rgba(244,241,234,0.08)] enabled:hover:bg-[#1C1B18]"
                        >
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`w-5 shrink-0 text-xs font-medium tabular-nums ${
                                idx === 0 ? 'text-[#D4AF6A]' : 'text-[#6D685E]'
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                              {album.artworkUrl ? (
                                <Art
                                  src={album.artworkUrl}
                                  alt={album.title}
                                  loading="lazy"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Disc className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-medium text-[#F4F1EA]">
                                {album.title}
                              </p>
                              <p className="truncate text-[11px] text-[#A09A8E]">
                                {album.artists.join(', ') || 'Unknown artist'}
                              </p>
                            </div>
                            <span className="shrink-0 text-xs font-medium tabular-nums text-[#D4AF6A]">
                              {album.playCount}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#1C1B18]">
                            <div
                              style={{ width: `${barPct}%` }}
                              className={`h-full rounded-full ${
                                idx === 0 ? 'bg-[#D4AF6A]' : 'bg-[#4A4439]'
                              }`}
                            />
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function StatSummaryCard({
  label,
  value,
  subtext,
  accent = false,
}: {
  label: string;
  value: string;
  subtext: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
      <p className="text-xs text-[#A09A8E]">{label}</p>
      <p
        className={`mt-1.5 text-2xl font-semibold tracking-tight tabular-nums ${
          accent ? 'text-[#D4AF6A]' : 'text-[#F4F1EA]'
        }`}
      >
        {value}
      </p>
      <p className="mt-1 text-[11px] text-[#6D685E]">{subtext}</p>
    </div>
  );
}
