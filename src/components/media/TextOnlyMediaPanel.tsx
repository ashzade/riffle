import React from 'react';
import { ContentNoteTag } from '../cards/ContentNoteTag';

export interface TextOnlyMediaPanelProps {
  text: string;
  layoutMode: 'wide' | 'tablet-portrait' | 'mobile';
  isDesktop?: boolean;
  topLeftBadge?: React.ReactNode;
  contentNote?: string;
}

function getTextOnlyDisplayClass(
  length: number,
  layoutMode: 'wide' | 'tablet-portrait' | 'mobile',
  isDesktop = false
): string {
  if (layoutMode === 'mobile') {
    if (length <= 95) return 'text-[36px] leading-[1.12] tracking-[-0.025em]';
    if (length <= 180) return 'text-[28px] leading-[1.18] tracking-[-0.02em]';
    if (length <= 300) return 'text-[24px] leading-[1.2] tracking-[-0.02em]';
    return 'text-[20px] leading-[1.28] tracking-[-0.015em]';
  }

  if (layoutMode === 'tablet-portrait') {
    if (length <= 100) return 'text-[48px] leading-[1.12] tracking-[-0.025em]';
    if (length <= 200) return 'text-[36px] leading-[1.18] tracking-[-0.02em]';
    if (length <= 340) return 'text-[30px] leading-[1.22] tracking-[-0.02em]';
    return 'text-[24px] leading-[1.3] tracking-[-0.015em]';
  }

  if (isDesktop) {
    if (length <= 100) return 'text-[clamp(2.5rem,3.6vw,3.5rem)] leading-[1.12] tracking-[-0.025em]';
    if (length <= 200) return 'text-[clamp(2rem,2.6vw,2.5rem)] leading-[1.18] tracking-[-0.02em]';
    if (length <= 340) return 'text-[clamp(1.75rem,2.1vw,2.125rem)] leading-[1.22] tracking-[-0.018em]';
    return 'text-[26px] leading-[1.3] tracking-[-0.015em]';
  }

  if (length <= 100) return 'text-[clamp(2rem,3.5vw,2.75rem)] leading-[1.14] tracking-[-0.025em]';
  if (length <= 200) return 'text-[clamp(1.625rem,2.6vw,2.125rem)] leading-[1.2] tracking-[-0.02em]';
  if (length <= 340) return 'text-[24px] leading-[1.24] tracking-[-0.018em]';
  return 'text-[21px] leading-[1.32] tracking-[-0.015em]';
}

export const TextOnlyMediaPanel: React.FC<TextOnlyMediaPanelProps> = ({
  text,
  layoutMode,
  isDesktop = false,
  topLeftBadge,
  contentNote,
}) => {
  const displayClass = getTextOnlyDisplayClass(text.length, layoutMode, isDesktop);
  const paddingClass =
    layoutMode === 'wide'
      ? 'px-8 pt-20 pb-10 xl:px-14 xl:pt-24 xl:pb-12'
      : layoutMode === 'tablet-portrait'
        ? 'px-8 pt-20 pb-10'
        : 'px-6 sm:px-8 pt-20 pb-14';

  return (
    <div className="relative w-full h-full bg-[#0F231A] overflow-hidden flex flex-col">
      {topLeftBadge && (
        <div
          className={`absolute ${
            layoutMode === 'wide' || layoutMode === 'tablet-portrait'
              ? 'top-5 left-5 max-w-[calc(100%-2.5rem)] min-h-9'
              : 'top-3 left-3 md:top-4 md:left-4 max-w-[calc(100%-4.75rem)] min-h-11 md:min-h-9'
          } z-20 flex items-center pointer-events-none select-none`}
        >
          {topLeftBadge}
        </div>
      )}

      <div
        className={`flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col ${paddingClass}`}
      >
        <div className="my-auto flex flex-col gap-4 shrink-0 min-w-0">
          {contentNote && <ContentNoteTag contentNote={contentNote} tone="dark" />}
          <p
            className={`w-full text-left font-display font-semibold text-white select-text break-words ${displayClass}`}
          >
            {text}
          </p>
        </div>
      </div>
    </div>
  );
};
