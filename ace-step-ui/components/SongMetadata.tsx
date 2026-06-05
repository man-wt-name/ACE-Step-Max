import React, { useState } from 'react';
import { Hash, Award, Music, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';

interface SongMetadataProps {
  seed?: string;
  scores?: string[];
  lrc?: string[];
}

// ScoreBadge - отображает оценку качества
const ScoreBadge: React.FC<{ score: string; index: number }> = ({ score, index }) => {
  const { t } = useI18n();
  const [showTooltip, setShowTooltip] = useState(false);

  // Парсим оценку (формат может быть "8.5" или "Score: 8.5")
  const numericScore = parseFloat(score.replace(/[^0-9.]/g, ''));
  if (isNaN(numericScore)) return null;

  // Определяем цвет на основе оценки
  const getColor = (score: number) => {
    if (score >= 8) return 'from-emerald-500 to-green-600';
    if (score >= 6) return 'from-blue-500 to-cyan-600';
    if (score >= 4) return 'from-yellow-500 to-orange-600';
    return 'from-red-500 to-rose-600';
  };

  return (
    <div className="relative">
      <button
        onMouseEnter={() => setShowTooltip(true)}
        onMouseLeave={() => setShowTooltip(false)}
        className={`inline-flex items-center gap-1 text-[9px] font-bold text-white bg-gradient-to-r ${getColor(numericScore)} px-1.5 py-0.5 rounded-sm shadow-sm hover:opacity-80 transition-opacity`}
      >
        <Award size={10} />
        {numericScore.toFixed(1)}
      </button>
      {showTooltip && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-zinc-900 dark:bg-zinc-800 text-white text-xs rounded shadow-lg whitespace-nowrap z-50">
          {t('qualityScore')}: {score}
          <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-1 border-4 border-transparent border-t-zinc-900 dark:border-t-zinc-800" />
        </div>
      )}
    </div>
  );
};

// SeedBadge - отображает seed
const SeedBadge: React.FC<{ seed: string }> = ({ seed }) => {
  const { t } = useI18n();
  const [showTooltip, setShowTooltip] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(seed);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy seed:', err);
    }
  };

  return (
    <div className="relative">
      <button
        onClick={handleCopy}
        onMouseEnter={() => setShowTooltip(true)}
        onMouseLeave={() => {
          setShowTooltip(false);
          setCopied(false);
        }}
        className="inline-flex items-center gap-1 text-[9px] font-bold text-white bg-gradient-to-r from-indigo-500 to-purple-600 px-1.5 py-0.5 rounded-sm shadow-sm hover:opacity-80 transition-opacity cursor-pointer"
        title={t('copySeed')}
      >
        <Hash size={10} />
        {seed.length > 8 ? seed.slice(0, 8) + '...' : seed}
      </button>
      {showTooltip && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-zinc-900 dark:bg-zinc-800 text-white text-xs rounded shadow-lg whitespace-nowrap z-50">
          {copied ? t('copied') : `${t('generationSeed')}: ${seed}`}
          <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-1 border-4 border-transparent border-t-zinc-900 dark:border-t-zinc-800" />
        </div>
      )}
    </div>
  );
};

// LrcModal - модальное окно для отображения LRC
const LrcModal: React.FC<{ lrc: string; onClose: () => void }> = ({ lrc, onClose }) => {
  const { t } = useI18n();

  // Парсим LRC формат: [mm:ss.xx]текст
  const parseLrc = (lrcText: string) => {
    const lines = lrcText.split('\n');
    return lines
      .map(line => {
        const match = line.match(/\[(\d+):(\d+)\.(\d+)\](.*)/);
        if (!match) return null;
        const minutes = parseInt(match[1]);
        const seconds = parseInt(match[2]);
        const ms = parseInt(match[3]);
        const text = match[4].trim();
        return {
          time: `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
          text: text || '♪',
        };
      })
      .filter(Boolean) as { time: string; text: string }[];
  };

  const parsedLines = parseLrc(lrc);

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        className="relative w-[90%] max-w-2xl max-h-[80vh] bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl border border-zinc-200 dark:border-white/10 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 bg-gradient-to-r from-pink-500 to-purple-600 text-white p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Music size={20} />
            <h3 className="text-lg font-bold">{t('synchronizedLyrics')}</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/20 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 overflow-y-auto max-h-[calc(80vh-80px)]">
          {parsedLines.length > 0 ? (
            <div className="space-y-2">
              {parsedLines.map((line, idx) => (
                <div key={idx} className="flex gap-3 items-start">
                  <span className="text-xs font-mono text-zinc-400 dark:text-zinc-500 w-12 flex-shrink-0 pt-0.5">
                    {line.time}
                  </span>
                  <p className="text-sm text-zinc-700 dark:text-zinc-300 flex-1">
                    {line.text}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12">
              <Music size={48} className="mx-auto text-zinc-300 dark:text-zinc-600 mb-4" />
              <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('noLyricsAvailable')}</p>
              <pre className="mt-4 text-xs text-zinc-400 dark:text-zinc-600 bg-zinc-100 dark:bg-zinc-800 p-4 rounded-lg overflow-x-auto max-h-40">
                {lrc}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// Основной компонент SongMetadata
export const SongMetadata: React.FC<SongMetadataProps> = ({ seed, scores, lrc }) => {
  const { t } = useI18n();
  const [showLrcModal, setShowLrcModal] = useState(false);

  // Проверяем, есть ли хоть какие-то данные
  const hasSeed = seed && seed.trim() !== '';
  const hasScores = scores && scores.length > 0 && scores.some(s => s && s.trim() !== '');
  const hasLrc = lrc && lrc.length > 0 && lrc.some(l => l && l.trim() !== '');

  if (!hasSeed && !hasScores && !hasLrc) return null;

  // Находим первую непустую оценку
  const firstScore = scores?.find(s => s && s.trim() !== '');

  // Находим первый непустой LRC
  const firstLrc = lrc?.find(l => l && l.trim() !== '');

  return (
    <>
      <div className="flex items-center gap-1.5 flex-wrap">
        {hasScores && firstScore && <ScoreBadge score={firstScore} index={0} />}
        {hasSeed && <SeedBadge seed={seed} />}
        {hasLrc && firstLrc && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              setShowLrcModal(true);
            }}
            className="inline-flex items-center gap-1 text-[9px] font-bold text-white bg-gradient-to-r from-cyan-500 to-blue-600 px-1.5 py-0.5 rounded-sm shadow-sm hover:opacity-80 transition-opacity"
            title={t('viewLyrics')}
          >
            <Music size={10} />
            {t('lyrics')}
          </button>
        )}
      </div>

      {showLrcModal && firstLrc && (
        <LrcModal lrc={firstLrc} onClose={() => setShowLrcModal(false)} />
      )}
    </>
  );
};
