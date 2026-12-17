import type React from 'react';

/** Crisp Viber speech-bubble + handset icon for direct support CTAs. */
export function ViberIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M11.4 1.5C6.1 1.5 2 5.2 2 10.1c0 2.7 1.3 5.1 3.5 6.7v3.4c0 .4.5.6.8.3l2.9-2.4c.7.1 1.5.2 2.2.2 5.3 0 9.6-3.7 9.6-8.2S16.7 1.5 11.4 1.5zm4.8 11.7c-.2.6-1.1 1.1-1.6 1.2-.4.1-.9.1-1.5-.1-.4-.1-.9-.3-1.5-.6-2.5-1.1-4.1-3.6-4.2-3.8-.1-.2-1-1.3-1-2.5s.6-1.8.8-2c.2-.2.5-.3.7-.3h.5c.2 0 .4-.1.6.4l.8 1.9c.1.2.1.4 0 .6-.1.2-.2.3-.3.4l-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.7-.1l.6-.7c.2-.2.4-.2.6-.1l1.8.9c.2.1.4.2.5.3.1.2.1.6-.1 1.2z" />
    </svg>
  );
}
