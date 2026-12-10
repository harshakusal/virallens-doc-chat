/** Renders a stored chunk: plain paragraphs plus "| a | b |" rows as a real table. */
export function Excerpt({ text }: { text: string }) {
  const lines = text.split('\n');
  const parts: React.ReactNode[] = [];
  let table: string[][] = [];
  const flush = (key: number) => {
    if (!table.length) return;
    const [head, ...rows] = table;
    parts.push(
      <div key={`t${key}`} className="my-2 overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr>{head!.map((c, i) => <th key={i} className="border border-slate-200 bg-slate-50 px-2 py-1 text-left font-medium">{c}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>{r.map((c, j) => <td key={j} className="border border-slate-200 px-2 py-1">{c}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
    table = [];
  };
  lines.forEach((line, i) => {
    const t = line.trim();
    if (/^\|.*\|$/.test(t)) {
      table.push(t.slice(1, -1).split('|').map((c) => c.trim()));
    } else {
      flush(i);
      if (t) parts.push(<p key={i} className="my-1.5 leading-relaxed">{t}</p>);
    }
  });
  flush(lines.length);
  return <div className="text-sm text-slate-700">{parts}</div>;
}
