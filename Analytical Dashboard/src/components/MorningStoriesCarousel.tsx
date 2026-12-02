import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  Banknote,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Fuel,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { MorningStoryCard, MorningStoryCategory } from '../types';

export interface MorningStoriesCarouselProps {
  stories: MorningStoryCard[];
  date?: string;
  isCompact?: boolean;
  onSelectStationCode?: (erpCode: string) => void;
  onSelectStory?: (story: MorningStoryCard) => void;
}

const CATEGORY_PILL_LABELS: Record<MorningStoryCategory, string> = {
  record_breaker: 'Record Breaker',
  biggest_crash: 'Biggest Crash',
  rank_climber: 'Rank Climber',
  cash_red_flag: 'Cash Red Flag',
  dry_out_countdown: 'Dry-Out Countdown',
};

function renderCategoryIcon(category: MorningStoryCategory) {
  switch (category) {
    case 'record_breaker':
      return <TrendingUp className="w-4 h-4" />;
    case 'biggest_crash':
      return <TrendingDown className="w-4 h-4" />;
    case 'rank_climber':
      return <Award className="w-4 h-4" />;
    case 'cash_red_flag':
      return <Banknote className="w-4 h-4" />;
    case 'dry_out_countdown':
      return <Clock className="w-4 h-4" />;
    default:
      return <Fuel className="w-4 h-4" />;
  }
}

function getSeverityStyles(card: MorningStoryCard) {
  if (!card.hasSufficientData) {
    return {
      cardBg:
        'bg-slate-50/90 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800',
      iconWrap:
        'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700',
      metricText: 'text-slate-600 dark:text-slate-300',
      badge:
        'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700',
    };
  }

  switch (card.severity) {
    case 'positive':
      return {
        cardBg:
          'bg-emerald-50/50 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/60',
        iconWrap:
          'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-700/60',
        metricText: 'text-emerald-700 dark:text-emerald-300',
        badge:
          'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
      };
    case 'critical':
      return {
        cardBg:
          'bg-rose-50/60 dark:bg-rose-950/25 border-rose-200 dark:border-rose-800/60',
        iconWrap:
          'bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-700/60',
        metricText: 'text-rose-700 dark:text-rose-300',
        badge:
          'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
      };
    case 'warning':
      return {
        cardBg:
          'bg-amber-50/60 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/60',
        iconWrap:
          'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-700/60',
        metricText: 'text-amber-700 dark:text-amber-300',
        badge:
          'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
      };
    case 'info':
    default:
      return {
        cardBg:
          'bg-indigo-50/40 dark:bg-indigo-950/25 border-indigo-200 dark:border-indigo-800/60',
        iconWrap:
          'bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-700/60',
        metricText: 'text-indigo-700 dark:text-indigo-300',
        badge:
          'bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
      };
  }
}

export const MorningStoriesCarousel: React.FC<MorningStoriesCarouselProps> = ({
  stories,
  date,
  isCompact = false,
  onSelectStationCode,
  onSelectStory,
}) => {
  const [activeIndex, setActiveIndex] = useState(0);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Array<HTMLElement | null>>([]);
  const dragStateRef = useRef<{
    isDown: boolean;
    startX: number;
    scrollLeft: number;
    didDrag: boolean;
  }>({
    isDown: false,
    startX: 0,
    scrollLeft: 0,
    didDrag: false,
  });

  useEffect(() => {
    if (stories.length > 0 && activeIndex >= stories.length) {
      setActiveIndex(0);
    }
  }, [stories.length, activeIndex]);

  const scrollToIndex = useCallback(
    (index: number) => {
      if (stories.length === 0) return;
      const clamped = Math.max(0, Math.min(index, stories.length - 1));
      setActiveIndex(clamped);
      const target = cardRefs.current[clamped];
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
      } else if (trackRef.current && target) {
        trackRef.current.scrollTo({ left: target.offsetLeft, behavior: 'smooth' });
      }
    },
    [stories.length],
  );

  const handleTrackScroll = useCallback(() => {
    const track = trackRef.current;
    if (!track || stories.length === 0) return;
    const scrollLeft = track.scrollLeft;
    let closestIdx = 0;
    let closestDist = Number.POSITIVE_INFINITY;
    cardRefs.current.forEach((el, idx) => {
      if (!el) return;
      const dist = Math.abs(el.offsetLeft - track.offsetLeft - scrollLeft);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = idx;
      }
    });
    setActiveIndex(closestIdx);
  }, [stories.length]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (!track || e.pointerType === 'touch') return;
    dragStateRef.current = {
      isDown: true,
      startX: e.clientX,
      scrollLeft: track.scrollLeft,
      didDrag: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    const state = dragStateRef.current;
    if (!track || !state.isDown) return;
    const delta = e.clientX - state.startX;
    if (Math.abs(delta) > 6) {
      state.didDrag = true;
      track.scrollLeft = state.scrollLeft - delta;
    }
  };

  const handlePointerEnd = () => {
    dragStateRef.current.isDown = false;
    window.setTimeout(() => {
      dragStateRef.current.didDrag = false;
    }, 0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      scrollToIndex(activeIndex - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      scrollToIndex(activeIndex + 1);
    }
  };

  if (!stories || stories.length === 0) {
    return null;
  }

  return (
    <section
      role="region"
      aria-roledescription="carousel"
      aria-label="What Moved Today — 60-Second Morning Stories"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
        isCompact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'
      }`}
    >
      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="p-1.5 rounded-lg bg-orange-50 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400 border border-orange-200 dark:border-orange-800/60">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                60-Second Morning Stories
              </h2>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-300 border border-orange-200 dark:border-orange-800">
                What Moved Today
              </span>
              {date && (
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {date}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Category Pills + Prev/Next Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Story categories">
            {stories.map((story, idx) => {
              const isSelected = activeIndex === idx;
              const pillLabel = CATEGORY_PILL_LABELS[story.category] || story.title;
              return (
                <button
                  key={story.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => scrollToIndex(idx)}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-slate-900 dark:bg-indigo-600 text-white shadow-xs'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {pillLabel}
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center gap-1 ml-1">
            <button
              type="button"
              aria-label="Previous story"
              disabled={activeIndex <= 0}
              onClick={() => scrollToIndex(activeIndex - 1)}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Next story"
              disabled={activeIndex >= stories.length - 1}
              onClick={() => scrollToIndex(activeIndex + 1)}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Swipeable / Scroll-Snap Card Track */}
      <div
        ref={trackRef}
        onScroll={handleTrackScroll}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className="flex gap-3 overflow-x-auto snap-x snap-mandatory scroll-smooth pb-1 select-none"
        style={{ scrollbarWidth: 'thin' }}
      >
        {stories.map((story, idx) => {
          const styles = getSeverityStyles(story);
          const isCurrent = activeIndex === idx;

          return (
            <article
              key={story.id}
              ref={(el) => {
                cardRefs.current[idx] = el;
              }}
              aria-roledescription="slide"
              aria-label={`${idx + 1} of ${stories.length}: ${story.title}`}
              onClick={() => {
                if (dragStateRef.current.didDrag) return;
                setActiveIndex(idx);
                onSelectStory?.(story);
              }}
              className={`snap-start shrink-0 min-w-[85%] sm:min-w-[48%] lg:min-w-[calc(33.333%-0.5rem)] xl:min-w-[calc(20%-0.6rem)] max-w-full rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 transition-all cursor-pointer ${
                styles.cardBg
              } ${isCurrent ? 'ring-1 ring-slate-400/50 dark:ring-indigo-500/40' : ''}`}
            >
              <div className="space-y-2">
                {/* Card Header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`p-1.5 rounded-lg border shrink-0 ${styles.iconWrap}`}>
                      {renderCategoryIcon(story.category)}
                    </span>
                    <span className="text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200 truncate">
                      {story.title}
                    </span>
                  </div>

                  {!story.hasSufficientData ? (
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border shrink-0 ${styles.badge}`}>
                      <AlertCircle className="w-3 h-3" />
                      <span>Insufficient History</span>
                    </span>
                  ) : story.state ? (
                    <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">
                      {story.state}
                    </span>
                  ) : null}
                </div>

                {/* Metric Value */}
                <div>
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {story.metricLabel}
                  </div>
                  <div className={`text-xl font-extrabold font-mono tabular-nums tracking-tight ${styles.metricText}`}>
                    {story.metricValue}
                  </div>
                </div>

                {/* Headline & Reason/Subtext */}
                <p className="text-xs font-semibold text-slate-900 dark:text-white leading-snug">
                  {story.headline}
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  {!story.hasSufficientData && story.insufficientDataReason
                    ? story.insufficientDataReason
                    : story.subtext}
                </p>
              </div>

              {/* Footer Entity & Station 360 Drilldown */}
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/70 flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-slate-700 dark:text-slate-300 truncate">
                  {story.entityName}
                </span>

                {story.erp_code && onSelectStationCode && (
                  <button
                    type="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectStationCode(story.erp_code!);
                    }}
                    className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400 hover:underline shrink-0 cursor-pointer"
                  >
                    <span>Inspect Station 360</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};
