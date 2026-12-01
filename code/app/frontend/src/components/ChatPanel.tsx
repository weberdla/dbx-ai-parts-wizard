import { useState, useRef, useEffect } from 'react';
import { askGenie } from '../api';
import type { ChatResponse } from '../api';

const EXAMPLES = [
  'Show me the highest-value part standardization opportunities across the company',
  'Total annual savings by part category',
  'Top 10 match groups by savings that span both harvesters and tractors',
];

// What a Genie answer can point the map at. Detected from the result's column names.
export interface MapRequest {
  label: string;
  groupIds?: string[];
  partIds?: string[];
  partNumbers?: string[];
  categories?: string[];
  blocks?: string[];
}

function mapRequestFrom(question: string, columns: string[] = [], rows: (string | number | null)[][] = []): MapRequest | null {
  if (!columns.length || !rows.length) return null;
  const find = (re: RegExp) => columns.findIndex((c) => re.test(c.toLowerCase()));
  const vals = (i: number) => [...new Set(rows.map((r) => r[i]).filter((v) => v != null).map(String))];
  const label = question.length > 60 ? question.slice(0, 57) + '…' : question;
  const g = find(/(^|_)group_id$/), p = find(/(^|_)part_id$/), n = find(/part_number$/);
  if (g >= 0) return { label, groupIds: vals(g) };
  if (p >= 0) return { label, partIds: vals(p) };
  if (n >= 0) return { label, partNumbers: vals(n) };
  const cat = find(/(^|_)(part_)?category$/), mat = find(/(^|_)material$/);
  if (cat >= 0 && mat >= 0) return { label, blocks: [...new Set(rows.map((r) => `${r[cat]}|${r[mat]}`))] };
  if (cat >= 0) return { label, categories: vals(cat) };
  return null;
}

interface Turn {
  role: 'user' | 'genie';
  text: string;
  sql?: string | null;
  columns?: string[];
  rows?: (string | number | null)[][];
  error?: string | null;
  mapReq?: MapRequest | null;
}

// Genie answers use light markdown; render **bold** instead of showing the asterisks.
function Answer({ text }: { text: string }) {
  // Drop internal ids (long hex hashes, with any wrapping quotes/parens) that Genie sometimes echoes.
  const clean = text
    .replace(/\s*\(?\s*(group[_ ]id\s*)?[`'"“]?[0-9a-f]{8,}(…|\.\.\.)?[`'"”]?\s*\)?/gi, '')
    .replace(/\s+([,;.])/g, '$1');
  const parts = clean.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return (
    <div className="genie-answer">
      {parts.map((p, i) =>
        p.startsWith('**') && p.endsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong>
        : p.length > 2 && p.startsWith('*') && p.endsWith('*') ? <em key={i}>{p.slice(1, -1)}</em>
        : p)}
    </div>
  );
}

function SqlBlock({ sql }: { sql: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="sqlblock">
      <button className="sqltoggle" onClick={() => setOpen((o) => !o)}>
        {open ? '▾' : '▸'} Generated SQL
      </button>
      {open && <pre className="sqlcode">{sql}</pre>}
    </div>
  );
}

// Id columns (long hashes) drive the map but are noise in the table, so hide them.
const HIDDEN = /(^|_)(group_id|part_id)$/i;
const HEADERS: Record<string, string> = {
  part_category: 'Part', category: 'Part', material: 'Material', member_count: 'Parts',
  plants_spanned: 'Plants', models_spanned: 'Models', machine_types_spanned: 'Machine types',
  savings_potential: 'Savings / yr', total_savings: 'Savings / yr', total_current_spend: 'Spend / yr',
  avg_similarity: 'Similarity', group_best_price: 'Best price', part_number: 'Part number', plant_id: 'Plant',
};
const MONEY = /(savings|spend|price|cost)/i;
const header = (c: string) => HEADERS[c.toLowerCase()] ?? c.replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
const money = (v: number) =>
  v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `$${Math.round(v / 1e3)}K` : `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
function cell(c: string, v: string | number | null) {
  if (v == null) return '';
  const n = Number(v);
  if (MONEY.test(c) && v !== '' && !isNaN(n)) return money(n);
  if (/similarity/i.test(c) && !isNaN(n) && n <= 1) return `${(n * 100).toFixed(1)}%`;
  return String(v);
}

type Row = (string | number | null)[];

// "#1 opportunity" card: the first row of a group result, one click to its close-up.
function TopCard({ columns, row, onOpen }: { columns: string[]; row: Row; onOpen: () => void }) {
  const get = (re: RegExp) => { const i = columns.findIndex((c) => re.test(c.toLowerCase())); return i >= 0 ? row[i] : null; };
  const cat = get(/(^|_)(part_)?category$/), mat = get(/(^|_)material$/);
  const parts = get(/member_count$/), plants = get(/plants_spanned$/), sav = get(/savings/);
  return (
    <button className="genie-top" onClick={onOpen}>
      <div className="genie-top-k">Top opportunity</div>
      <div className="genie-top-t">{[cat, mat].filter(Boolean).join(' · ') || 'Match group'}</div>
      <div className="genie-top-m">
        {parts != null && <span>{parts} part numbers</span>}
        {plants != null && <span>{plants} plants</span>}
        {sav != null && <strong>{money(Number(sav))}/yr</strong>}
      </div>
      <div className="genie-top-cta">View the match →</div>
    </button>
  );
}

function ResultTable({ columns: allCols, rows: allRows, onRow }: {
  columns: string[]; rows: Row[]; onRow?: (i: number) => void;
}) {
  const [all, setAll] = useState(false);
  if (!allCols.length || !allRows.length) return null;
  const catI = allCols.findIndex((c) => /(^|_)(part_)?category$/i.test(c));
  const matI = allCols.findIndex((c) => /(^|_)material$/i.test(c));
  const merge = catI >= 0 && matI >= 0;
  const keep = allCols.map((c, i) => (HIDDEN.test(c) || (merge && i === matI) ? -1 : i)).filter((i) => i >= 0);
  if (!keep.length) return null;
  const shown = all ? allRows : allRows.slice(0, 5);
  const show = (i: number, r: Row) => (merge && i === catI ? `${r[catI] ?? ''} · ${r[matI] ?? ''}` : cell(allCols[i], r[i]));
  return (
    <div className="chat-result">
      <table>
        <thead>
          <tr>{keep.map((i) => <th key={i}>{header(allCols[i])}</th>)}{onRow && <th />}</tr>
        </thead>
        <tbody>
          {shown.map((r, ri) => (
            <tr key={ri} className={onRow ? 'link' : ''} onClick={onRow ? () => onRow(ri) : undefined}
                title={onRow ? 'Open this match' : undefined}>
              {keep.map((i) => <td key={i}>{show(i, r)}</td>)}
              {onRow && <td className="go">→</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {allRows.length > 5 && (
        <button className="chat-more" onClick={() => setAll((v) => !v)}>
          {all ? 'Show top 5' : `Show all ${allRows.length}`}
        </button>
      )}
    </div>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  onShowOnMap: (req: MapRequest) => void;
  onAsk?: (question: string) => void;
  onOpened?: () => void; // slide-in finished
}

export default function ChatPanel({ open, onClose, onShowOnMap, onAsk, onOpened }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, busy]);

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    setInput('');
    setTurns((t) => [...t, { role: 'user', text: q }]);
    onAsk?.(q);
    setBusy(true);
    try {
      const res: ChatResponse = await askGenie(q, conversationId);
      if (res.conversation_id) setConversationId(res.conversation_id);
      setTurns((t) => [
        ...t,
        {
          role: 'genie',
          text: res.answer || res.error || 'No answer returned.',
          sql: res.sql,
          columns: res.columns,
          rows: res.rows,
          error: res.error,
          mapReq: mapRequestFrom(q, res.columns, res.rows),
        },
      ]);
    } catch (e) {
      setTurns((t) => [...t, { role: 'genie', text: '', error: String(e) }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      className={`genie-drawer ${open ? 'open' : ''}`}
      aria-hidden={!open}
      onTransitionEnd={(e) => {
        if (e.target !== e.currentTarget || e.propertyName !== 'transform' || !open) return;
        onOpened?.();
        inputRef.current?.focus();
      }}
    >
      <div className="genie-bar">
        <span className="genie-title">
          <span className="genie-spark">✦</span> Ask Genie
        </span>
        <span className="spacer" style={{ flex: 1 }} />
        {conversationId && (
          <button
            className="genie-newchat"
            onClick={() => {
              setTurns([]);
              setConversationId(null);
            }}
          >
            New chat
          </button>
        )}
        <button className="genie-close" onClick={onClose} title="Close">×</button>
      </div>
      <div className="genie-sub-row">Ask in plain language. Click any opportunity to open the match.</div>

        <div className="genie-body">
          <div className="genie-messages" ref={scrollRef}>
            {turns.length === 0 && (
              <div className="genie-empty">
                <div className="genie-empty-note">
                  Ask a business question about the parts catalog. Try:
                </div>
                <div className="genie-chips">
                  {EXAMPLES.map((ex) => (
                    <button key={ex} className="genie-chip" onClick={() => send(ex)}>
                      {ex}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {turns.map((t, i) => (
              <div key={i} className={`genie-msg ${t.role}`}>
                {t.role === 'user' ? (
                  <div className="bubble user">{t.text}</div>
                ) : (
                  <div className="bubble genie">
                    {t.error && !t.text ? (
                      <div className="genie-err">{t.error}</div>
                    ) : (
                      <Answer text={t.text} />
                    )}
                    {(() => {
                      if (!t.columns || !t.rows) return null;
                      const gi = t.columns.findIndex((c) => /(^|_)group_id$/i.test(c));
                      const openRow = (ri: number) => {
                        const r = t.rows![ri];
                        const cat = t.columns!.findIndex((c) => /(^|_)(part_)?category$/i.test(c));
                        const mat = t.columns!.findIndex((c) => /(^|_)material$/i.test(c));
                        const label = cat >= 0 ? `${r[cat]}${mat >= 0 ? ` · ${r[mat]}` : ''} match` : 'Match group';
                        onShowOnMap({ label, groupIds: [String(r[gi])] });
                      };
                      return (
                        <>
                          {gi >= 0 && t.rows.length > 0 && <TopCard columns={t.columns} row={t.rows[0]} onOpen={() => openRow(0)} />}
                          <ResultTable columns={t.columns} rows={t.rows} onRow={gi >= 0 ? openRow : undefined} />
                          {gi < 0 && t.mapReq && (
                            <button className="genie-map" onClick={() => onShowOnMap(t.mapReq!)}>
                              See it in How matching works →
                            </button>
                          )}
                        </>
                      );
                    })()}
                    {t.sql && <SqlBlock sql={t.sql} />}
                  </div>
                )}
              </div>
            ))}
            {busy && (
              <div className="genie-msg genie">
                <div className="bubble genie thinking">
                  <span className="dot" /> <span className="dot" /> <span className="dot" />
                  &nbsp;Genie is thinking…
                </div>
              </div>
            )}
          </div>

          <form
            className="genie-input"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <input
              ref={inputRef}
              type="text"
              placeholder="Ask a question about the match catalog…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={busy}
            />
            <button type="submit" className="btn primary" disabled={busy || !input.trim()}>
              {busy ? '…' : 'Ask'}
            </button>
          </form>
        </div>
    </aside>
  );
}
