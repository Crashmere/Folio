import React, { useEffect, useState } from 'react';
import { Book } from '../types';

interface BookCoverProps {
  book: Book;
  compact?: boolean;
  showBadge?: boolean;
  showProgress?: boolean;
}

export const BookCover: React.FC<BookCoverProps> = ({
  book,
  compact = false,
  showBadge = true,
  showProgress = true,
}) => {
  const [bg, accent, fg] = book.coverPalette;
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [book.coverUrl]);

  const showRealCover = Boolean(book.coverUrl) && !imgError;
  const displayPercent =
    book.shelfStatus === 'finished' ? 100 : Math.max(0, Math.min(100, book.progressPercent));

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        background: `linear-gradient(155deg, ${bg} 0%, color-mix(in srgb, ${bg} 78%, #000000) 100%)`,
        color: fg,
        padding: showRealCover || compact ? 0 : '14px 12px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        position: 'relative',
        overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      {showRealCover ? (
        <img
          src={book.coverUrl}
          alt={book.title}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setImgError(true)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      ) : (
        <>
          {!compact && (
            <div
              style={{
                position: 'absolute',
                right: '-24%',
                bottom: '-14%',
                width: '78%',
                height: '46%',
                borderRadius: '999px',
                background: accent,
                opacity: 0.18,
                pointerEvents: 'none',
              }}
            />
          )}

          {!compact && (
            <>
              <div style={{ marginTop: 18, zIndex: 1 }}>
                {book.series && (
                  <div style={{ fontSize: 10, opacity: 0.78, marginBottom: 4, letterSpacing: '0.04em' }}>
                    {book.series}
                    {book.seriesIndex != null ? ` · #${book.seriesIndex}` : ''}
                  </div>
                )}
                <div
                  style={{
                    fontFamily: 'var(--font-serif)',
                    fontWeight: 700,
                    fontSize: book.title.length > 14 ? 13 : 15,
                    lineHeight: 1.35,
                    display: '-webkit-box',
                    WebkitLineClamp: 3,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}
                >
                  {book.title}
                </div>
              </div>

              <div
                style={{
                  zIndex: 1,
                  fontSize: 11,
                  opacity: 0.85,
                  borderTop: `1px solid color-mix(in srgb, ${fg} 25%, transparent)`,
                  paddingTop: 6,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {book.author}
              </div>
            </>
          )}
        </>
      )}

      {showBadge && !compact && <span className="format-badge">{book.format}</span>}

      {showProgress && !compact && displayPercent > 0 && (
        <div className="book-cover-progress">
          <div style={{ width: `${displayPercent}%` }} />
        </div>
      )}
    </div>
  );
};
