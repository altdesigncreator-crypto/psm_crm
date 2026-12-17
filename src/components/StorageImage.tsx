import { useEffect, useState } from 'react';
import { toProxyImageUrl, shouldUseImageProxy } from '@/db/supabase';

type StorageImageProps = React.ImgHTMLAttributes<HTMLImageElement> & { src: string };

/** Drop-in replacement for <img> when `src` may be a Supabase Storage URL
 * (avatars, lead/check-in photos). In production, loads immediately through
 * our same-origin `/supabase-proxy` path so networks blocking `*.supabase.co`
 * never stall waiting on a doomed direct connection. Falls back once to the
 * original URL if the proxy path fails (e.g. local preview or edge hiccup). */
export default function StorageImage({ src, onError, ...props }: StorageImageProps) {
  const preferred = shouldUseImageProxy() ? toProxyImageUrl(src) : src;
  const [resolvedSrc, setResolvedSrc] = useState(preferred);
  const [triedFallback, setTriedFallback] = useState(false);

  useEffect(() => {
    setResolvedSrc(shouldUseImageProxy() ? toProxyImageUrl(src) : src);
    setTriedFallback(false);
  }, [src]);

  const handleError: React.ReactEventHandler<HTMLImageElement> = (e) => {
    if (!triedFallback) {
      const alternate = resolvedSrc === src ? toProxyImageUrl(src) : src;
      if (alternate !== resolvedSrc) {
        setTriedFallback(true);
        setResolvedSrc(alternate);
        return;
      }
    }
    onError?.(e);
  };

  return <img src={resolvedSrc} onError={handleError} {...props} />;
}
