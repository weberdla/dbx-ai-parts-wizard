import { useState, useRef, useEffect } from 'react';
import type { ReactNode } from 'react';
import { askGenieLive } from '../api';
import type { ChatResponse, GenieProgress } from '../api';

export const EXAMPLES = [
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

export interface Turn {
  role: 'user' | 'genie';
  text: string;
  sql?: string | null;
  columns?: string[];
  rows?: (string | number | null)[][];
  error?: string | null;
  mapReq?: MapRequest | null;
  question?: string;
  plan?: string | null;
  seconds?: number;
}

// Genie answers use light markdown; render **bold** instead of showing the asterisks.
export function Answer({ text }: { text: string }) {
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

export function SqlBlock({ sql }: { sql: string }) {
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
export function TopCard({ columns, row, onOpen, big }: { columns: string[]; row: Row; onOpen: () => void; big?: boolean }) {
  const get = (re: RegExp) => { const i = columns.findIndex((c) => re.test(c.toLowerCase())); return i >= 0 ? row[i] : null; };
  const cat = get(/(^|_)(part_)?category$/), mat = get(/(^|_)material$/);
  const parts = get(/member_count$/), plants = get(/plants_spanned$/), sav = get(/savings/);
  return (
    <button className={`genie-top ${big ? 'big' : ''}`} onClick={onOpen}>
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

export function ResultTable({ columns: allCols, rows: allRows, onRow, limit = 5, compact }: {
  columns: string[]; rows: Row[]; onRow?: (i: number) => void; limit?: number; compact?: boolean;
}) {
  const [all, setAll] = useState(false);
  if (!allCols.length || !allRows.length) return null;
  const catI = allCols.findIndex((c) => /(^|_)(part_)?category$/i.test(c));
  const matI = allCols.findIndex((c) => /(^|_)material$/i.test(c));
  const merge = catI >= 0 && matI >= 0;
  let keep = allCols.map((c, i) => (HIDDEN.test(c) || (merge && i === matI) ? -1 : i)).filter((i) => i >= 0);
  // Narrow rail: just the label and the money column.
  if (compact && keep.length > 2) {
    const m = keep.find((i) => /savings/i.test(allCols[i])) ?? keep.find((i) => MONEY.test(allCols[i]));
    keep = [keep[0], ...(m != null && m !== keep[0] ? [m] : [])];
  }
  if (!keep.length) return null;
  const shown = all ? allRows : allRows.slice(0, limit);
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
      {allRows.length > limit && (
        <button className="chat-more" onClick={() => setAll((v) => !v)}>
          {all ? `Show top ${limit}` : `Show all ${allRows.length}`}
        </button>
      )}
    </div>
  );
}

/** Group id column in a Genie result, or -1. */
export const groupCol = (cols: string[] = []) => cols.findIndex((c) => /(^|_)group_id$/i.test(c));

/** Label for a group row: "Category · Material". */
export function rowLabel(cols: string[], r: Row) {
  const cat = cols.findIndex((c) => /(^|_)(part_)?category$/i.test(c));
  const mat = cols.findIndex((c) => /(^|_)material$/i.test(c));
  return cat >= 0 ? `${r[cat]}${mat >= 0 ? ` · ${r[mat]}` : ''}` : 'Match group';
}

// ---------- Plain-language progress ----------
// Genie reports a stage while it works; each maps to one step anyone can follow.
const STAGE: Record<string, number> = {
  SUBMITTED: 0, FETCHING_METADATA: 1, FILTERING_CONTEXT: 1, ASKING_AI: 2, PENDING_WAREHOUSE: 3, EXECUTING_QUERY: 3,
};
function stepsFor(parts: number | null) {
  const n = parts ? `${Math.round(parts / 1000)}K` : 'every';
  return [
    { t: 'Reading your question', d: 'Figuring out what you want to know.' },
    { t: 'Finding the right data', d: 'Picking the governed tables it needs: parts, plants, suppliers and prices.' },
    { t: 'Working out the approach', d: 'Deciding how to answer it, then writing the query.' },
    { t: 'Going through the parts catalog', d: `Checking ${n} parts across every plant for the same part bought under different numbers.` },
    { t: 'Writing up what it found', d: 'Turning the results into a short, plain-language answer.' },
  ];
}
// Extra lines for steps that can take a while, so the card keeps telling you what's happening.
const MORE: Record<number, string[]> = {
  2: ['Matching your words to columns like savings, plants and part family.', 'Writing the SQL it will run on the governed tables.'],
  4: ['Reading through the rows that came back.', 'Picking out the biggest opportunities and what they have in common.', 'Putting it in plain language, with the numbers that matter.'],
};
function detail(i: number, base: string, onStep: number) {
  const extra = MORE[i];
  if (!extra) return base;
  const k = Math.floor(onStep / 3.5); // a new line every few seconds
  return k === 0 ? base : extra[Math.min(k - 1, extra.length - 1)];
}

function Steps({ at, plan, parts, live, seconds }: { at: number; plan?: string | null; parts: number | null; live: boolean; seconds?: number }) {
  const steps = stepsFor(parts);
  return (
    <ol className={`gsteps ${live ? 'live' : ''}`}>
      {steps.map((st, i) => {
        const state = !live || i < at ? 'done' : i === at ? 'now' : 'next';
        return (
          <li key={st.t} className={`gstep ${state}`}>
            <span className="gstep-i">{state === 'done' ? '✓' : state === 'now' ? <span className="gspin" /> : i + 1}</span>
            <div>
              <div className="gstep-t">{st.t}{state === 'now' && seconds != null ? <span className="gstep-s">{seconds}s</span> : null}</div>
              {(state !== 'next') && (
                <div className="gstep-d" key={state === 'now' ? detail(i, st.d, seconds ?? 0) : 'done'}>
                  {state === 'now' ? detail(i, st.d, seconds ?? 0) : st.d}
                </div>
              )}
              {i === 2 && plan && state !== 'next' && <div className="gstep-plan"><b>Understood as:</b> {plan}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// Steps advance one at a time (at least STEP_MS each) so people can read them even when Genie jumps ahead.
const STEP_MS = 900;
function Thinking({ progress, parts, started }: { progress: GenieProgress | null; parts: number | null; started: number }) {
  // After the query runs, Genie goes back to ASKING_AI to write the answer: that's the last step.
  const peak = useRef(0);
  let target = progress ? STAGE[progress.status] ?? 3 : 0;
  if (progress?.status === 'ASKING_AI' && peak.current >= 3) target = 4;
  peak.current = Math.max(peak.current, target);
  target = peak.current;
  const [at, setAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const since = useRef(started); // when the current step began
  useEffect(() => {
    if (at >= target) return;
    const t = setTimeout(() => { since.current = Date.now(); setAt((a) => Math.min(a + 1, target)); }, STEP_MS);
    return () => clearTimeout(t);
  }, [at, target]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return (
    <div className="bubble genie thinking-card">
      <div className="thinking-h"><span className="genie-spark">✦</span> Genie is working on it</div>
      <Steps at={at} plan={progress?.plan} parts={parts} live seconds={Math.max(0, Math.round((now - since.current) / 1000))} />
    </div>
  );
}

function HowAnswered({ t, parts }: { t: Turn; parts: number | null }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="sqlblock">
      <button className="sqltoggle" onClick={() => setOpen((o) => !o)}>
        {open ? '▾' : '▸'} How Genie answered this{t.seconds ? ` · ${t.seconds}s` : ''}
      </button>
      {open && <Steps at={5} plan={t.plan} parts={parts} live={false} />}
    </div>
  );
}

interface Props {
  layout: 'full' | 'rail'; // full: the main surface; rail: docked left while a match is open
  parts: number | null; // catalog size, for the progress copy
  onAsk?: (question: string) => void;
  onOpenGroup: (groupId: string, label: string) => void;
  onShowFamily?: (req: MapRequest) => void;
  onNewChat?: () => void;
  onExpand?: () => void; // rail → full-width chat
  heroFooter?: ReactNode;
}

export default function ChatPanel({ layout, parts, onAsk, onOpenGroup, onShowFamily, onNewChat, onExpand, heroFooter }: Props) {
  // Rail width is draggable (its right edge) and remembered.
  const [railW, setRailW] = useState(() => Number(localStorage.getItem('apw.railW')) || 400);
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = railW;
    const move = (ev: PointerEvent) => setRailW(Math.max(320, Math.min(window.innerWidth * 0.6, w0 + ev.clientX - x0)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('dragging');
      setRailW((w) => { localStorage.setItem('apw.railW', String(Math.round(w))); return w; });
    };
    document.body.classList.add('dragging');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<GenieProgress | null>(null);
  const [started, setStarted] = useState(0);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rail = layout === 'rail';

  useEffect(() => { inputRef.current?.focus(); }, [layout]);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, busy, progress?.status, progress?.plan]);

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    setInput('');
    setTurns((t) => [...t, { role: 'user', text: q }]);
    onAsk?.(q);
    setBusy(true);
    setProgress(null);
    const t0 = Date.now();
    setStarted(t0);
    let turn: Turn;
    try {
      const res: ChatResponse = await askGenieLive(q, conversationId, setProgress);
      if (res.conversation_id) setConversationId(res.conversation_id);
      turn = {
        role: 'genie',
        text: res.answer || res.error || 'No answer returned.',
        sql: res.sql,
        columns: res.columns,
        rows: res.rows,
        error: res.error,
        mapReq: mapRequestFrom(q, res.columns, res.rows),
        question: q,
        plan: res.plan,
        seconds: Math.round((Date.now() - t0) / 1000),
      };
    } catch (e) {
      turn = { role: 'genie', text: '', error: String(e), question: q };
    }
    setTurns((t) => [...t, turn]);
    setBusy(false);
    setProgress(null);
  };

  const newChat = () => {
    setTurns([]);
    setConversationId(null);
    onNewChat?.();
  };

  const form = (
    <form className="genie-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
      <span className="genie-spark in">✦</span>
      <input
        ref={inputRef}
        type="text"
        placeholder={turns.length ? 'Ask a follow-up…' : 'Ask about parts, plants, suppliers or savings…'}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        disabled={busy}
      />
      <button type="submit" className="btn primary" disabled={busy || !input.trim()}>
        {busy ? '…' : 'Ask'}
      </button>
    </form>
  );

  if (!rail && turns.length === 0) {
    return (
      <section className="home-hero">
        <div className="home-inner">
          <div className="home-k"><span className="genie-spark">✦</span> Genie</div>
          <h2 className="home-t">What would you like to find?</h2>
          <p className="home-s">Ask a business question in plain language. Genie answers from governed data, and you can open any opportunity to review it.</p>
          {form}
          <div className="genie-chips home-chips">
            {EXAMPLES.map((ex) => (
              <button key={ex} className="genie-chip" onClick={() => send(ex)}>{ex}</button>
            ))}
          </div>
          {heroFooter}
        </div>
      </section>
    );
  }

  const renderGenie = (t: Turn) => {
    const gi = groupCol(t.columns);
    const open = (ri: number) => { const r = t.rows![ri]; onOpenGroup(String(r[gi]), rowLabel(t.columns!, r)); };
    const hasRows = !!(t.columns && t.rows && t.rows.length);
    return (
      <div className="bubble genie">
        {t.error && !t.text ? <div className="genie-err">{t.error}</div> : <Answer text={t.text} />}
        {hasRows && gi >= 0 && (
          <TopCard big={!rail} columns={t.columns!} row={t.rows![0]} onOpen={() => open(0)} />
        )}
        {hasRows && gi >= 0 && t.rows!.length > 1 && <div className="res-h">All opportunities, ranked · click one to review it</div>}
        {hasRows && <ResultTable columns={t.columns!} rows={t.rows!} onRow={gi >= 0 ? open : undefined} limit={rail ? 5 : 8} compact={rail} />}
        {hasRows && gi < 0 && t.mapReq && onShowFamily && (
          <button className="genie-map" onClick={() => onShowFamily(t.mapReq!)}>See how the matching works for this →</button>
        )}
        {t.sql && <SqlBlock sql={t.sql} />}
        {!t.error && <HowAnswered t={t} parts={parts} />}
      </div>
    );
  };

  return (
    <section className={rail ? 'rail' : 'chat-main'} style={rail ? { width: railW, flexBasis: railW } : undefined}>
      <div className="genie-bar">
        <span className="genie-title"><span className="genie-spark">✦</span> Genie</span>
        <span className="genie-sub">Answers from governed data in Unity Catalog</span>
        <span className="spacer" style={{ flex: 1 }} />
        {rail && onExpand && (
          <button className="genie-newchat" onClick={onExpand} title="Expand the chat to full width">⤢ Expand</button>
        )}
        <button className="genie-newchat" onClick={newChat}>New chat</button>
      </div>
      {rail && <div className="rail-grip" onPointerDown={startDrag} title="Drag to resize" role="separator" aria-orientation="vertical" />}
      <div className="genie-body">
        <div className="genie-messages" ref={scrollRef}>
          <div className="chat-col">
            {turns.length === 0 && !busy && (
              <div className="genie-empty">
                <div className="genie-empty-note">Ask a business question about the parts catalog. Try:</div>
                <div className="genie-chips">
                  {EXAMPLES.map((ex) => <button key={ex} className="genie-chip" onClick={() => send(ex)}>{ex}</button>)}
                </div>
              </div>
            )}
            {turns.map((t, i) => (
              <div key={i} className={`genie-msg ${t.role}`}>
                {t.role === 'user' ? <div className="bubble user">{t.text}</div> : renderGenie(t)}
              </div>
            ))}
            {busy && (
              <div className="genie-msg genie">
                <Thinking progress={progress} parts={parts} started={started} />
              </div>
            )}
          </div>
        </div>
        <div className="chat-col input-col">{form}</div>
      </div>
    </section>
  );
}
