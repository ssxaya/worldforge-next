import { useEffect, useState } from 'react';

const storageKey = 'worldforge.favorite-worlds';

function readFavorites(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

export function useWorldFavorites() {
  const [favorites, setFavorites] = useState(readFavorites);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setFavorites(readFavorites());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function toggleFavorite(id: string) {
    const next = favorites.includes(id) ? favorites.filter(favorite => favorite !== id) : [...favorites, id];
    setFavorites(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep the current window usable. */ }
  }

  return { favorites, toggleFavorite };
}
