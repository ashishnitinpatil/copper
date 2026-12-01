import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

/**
 * Opens the item a link names (`?edit=<id>`, say) once the list has loaded,
 * then drops it from the address so Back or a reload doesn't open it again.
 */
export function useOpenFromLink<T extends { id: string }>(param: string, items: T[] | null, open: (item: T) => void) {
  const [params, setParams] = useSearchParams();
  const id = params.get(param);
  useEffect(() => {
    if (!id || !items) return;
    const item = items.find((i) => i.id === id);
    if (item) open(item);
    setParams(
      (p) => {
        p.delete(param);
        return p;
      },
      { replace: true },
    );
    // `open` is a fresh closure each render; only a new id or list matters.
  }, [id, items, param, setParams]);
}
