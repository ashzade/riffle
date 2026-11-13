import React from 'react';

interface RiffleLogoProps {
  /** 'app' uses Forest Ink (#10231A) ground; 'in-app' uses Riffle Green (#1F7A4D) ground. */
  variant?: 'app' | 'in-app';
  size?: number;
  className?: string;
}

/**
 * Riffle brand icon: a fan of four cards in the palette colours, like riffling a deck.
 * Recognisable down to 16px.
 */
export const RiffleLogo: React.FC<RiffleLogoProps> = ({
  variant = 'in-app',
  size = 40,
  className = '',
}) => {
  const isApp = variant === 'app';
  const ground = isApp ? '#10231A' : '#1F7A4D';
  const backCard = isApp ? '#1F7A4D' : '#10231A';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <rect width="100" height="100" rx="22" fill={ground} />
      <g transform="translate(50 78)">
        <g transform="rotate(-24)">
          <rect x="-15" y="-54" width="30" height="44" rx="5.5" fill={backCard} />
        </g>
        <g transform="rotate(-10)">
          <rect x="-15" y="-54" width="30" height="44" rx="5.5" fill="#CFE8D5" />
        </g>
        <g transform="rotate(4)">
          <rect x="-15" y="-54" width="30" height="44" rx="5.5" fill="#C6F04A" />
        </g>
        <g transform="rotate(18)">
          <rect x="-15" y="-54" width="30" height="44" rx="5.5" fill="#F7F5EE" />
        </g>
      </g>
    </svg>
  );
};
