import { useId, useState } from 'react';

export interface CounterProps {
  initial: number;
  label: string;
  step?: number;
  note?: string;
}

export function Counter({ initial, label, step = 1, note }: CounterProps) {
  const [count, setCount] = useState(initial);
  const headingId = useId();

  return (
    <section className="counter" aria-labelledby={headingId}>
      <h2 id={headingId} data-counter-label>{label}</h2>
      <output data-counter-output>{count}</output>
      <button type="button" onClick={() => setCount((value) => value + step)}>
        Increment
      </button>
      {note !== undefined ? <p className="note">{note}</p> : null}
    </section>
  );
}
