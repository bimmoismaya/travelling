'use client';
import { useId, useRef, useState } from 'react';

type Airport = { iata: string; city: string; name: string };

/** Input bandara dengan saran dari /api/v1/airports. Pengganti <datalist> native yang tampilannya bergantung pada browser. */
export function AirportInput({ value, onChange, testId }: { value: string; onChange: (v: string) => void; testId: string }) {
  const listId = useId();
  const [items, setItems] = useState<Airport[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const seq = useRef(0); // hanya respons terbaru yang dipakai

  const suggest = (v: string) => {
    const my = ++seq.current;
    if (v.trim().length < 2) { setItems([]); return; }
    fetch(`/api/v1/airports?q=${encodeURIComponent(v.trim())}`)
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => { if (my === seq.current) { setItems(d.items ?? []); setActive(-1); } })
      .catch(() => { if (my === seq.current) setItems([]); });
  };
  const pick = (a: Airport) => {
    seq.current++;
    onChange(`${a.iata} ${a.city}`);
    setItems([]);
    setOpen(false);
  };
  const show = open && items.length > 0;

  return (
    <span className="relative block">
      <input
        data-testid={testId}
        className="w-full"
        role="combobox"
        aria-expanded={show}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        value={value}
        required
        onChange={(e) => { onChange(e.target.value); setOpen(true); suggest(e.target.value); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (!show) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % items.length); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i <= 0 ? items.length - 1 : i - 1)); }
          else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(items[active]); }
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {show && (
        <ul id={listId} role="listbox" data-testid={`${testId}-options`} className="card absolute z-20 mt-1 max-h-64 w-full overflow-auto p-1">
          {items.map((a, i) => (
            <li
              key={a.iata}
              role="option"
              aria-selected={i === active}
              data-testid={`${testId}-option-${a.iata}`}
              className={`cursor-pointer rounded px-2 py-1 text-sm ${i === active ? 'bg-accent/20' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(a); }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="font-medium">{a.iata}</span> {a.city} <span className="text-muted">· {a.name}</span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
