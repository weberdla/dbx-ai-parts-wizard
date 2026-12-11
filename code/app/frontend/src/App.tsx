import { useEffect, useState, useCallback, useRef } from 'react';
import type { Filters, FilterOptions, QueueRow, GroupDetailResponse } from './types';
import { getFilters, getQueue, getMe, locateOnMap, getSummary, getBlocks, getGroup, resetDemo } from './api';
import type { Summary } from './api';
import FiltersPanel from './components/Filters';
import MatchQueue from './components/MatchQueue';
import GroupDetail from './components/GroupDetail';
import ChatPanel from './components/ChatPanel';
import type { MapRequest } from './components/ChatPanel';
import type { BlockInfo, MapFocus } from './components/viz/types';
import type { ThemeName } from './components/viz/theme';
import EmbeddingView from './components/EmbeddingView';
import DecisionStrip from './components/DecisionStrip';
import Overview from './components/Overview';

// Default view: status=new AND spans > 1 model, sorted by savings desc.
const DEFAULT_FILTERS: Filters = {
  part_category: '',
  material: '',
  machine_type: '',
  spans_models: true,
  spans_machine_types: false,
  spans_plants: false,
  model: '',
  plant: '',
  supplier: '',
  min_savings: '',
  min_similarity: '',
  status: 'new',
  normalized: '',
  min_group_size: '',
};

// chat: Genie is the whole page. split: chat docks left while a match (or the catalog) is open on the right.
type Mode = 'chat' | 'split';
type Pane = 'group' | 'browse';
type GroupTab = 'match' | 'parts';

const fmt = (v: number) =>
  v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : `$${Math.round(v)}`;

export default function App() {
  const [options, setOptions] = useState<FilterOptions | null>(null);
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [sort, setSort] = useState('savings_potential');
  const [direction, setDirection] = useState('desc');
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [reviewer, setReviewer] = useState('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [reached, setReached] = useState(-1); // decision strip progress
  const [lastQuestion, setLastQuestion] = useState<string | null>(null);
  const [focus, setFocus] = useState<MapFocus | null>(null);
  const [mapCtl, setMapCtl] = useState<HTMLElement | null>(null);
  const [blocks, setBlocks] = useState<BlockInfo[]>([]); // part families, biggest savings first
  const nonce = useRef(0);

  const [mode, setMode] = useState<Mode>('chat');
  const [pane, setPane] = useState<Pane>('group');
  const [groupFrom, setGroupFrom] = useState<'chat' | 'browse'>('chat'); // where "Back" goes
  const [group, setGroup] = useState<{ id: string; label: string } | null>(null);
  const [groupTab, setGroupTab] = useState<GroupTab>('match');
  const [groupData, setGroupData] = useState<GroupDetailResponse | null>(null);
  const [browseTab, setBrowseTab] = useState<'queue' | 'map'>('queue');
  const [mapMounted, setMapMounted] = useState(false); // keep the 3D view alive once opened
  const [chatKey, setChatKey] = useState(0); // bump to reset the chat
  const [mapKey, setMapKey] = useState(0); // bump to clear the map's local approval state
  const [menu, setMenu] = useState<'closed' | 'open' | 'confirm' | 'busy'>('closed');
  // Intro overview: 'checking' covers the app until we know whether the server has one.
  const [intro, setIntro] = useState<'checking' | 'open' | 'closed' | 'none'>('checking');
  const [introNonce, setIntroNonce] = useState(0);
  useEffect(() => {
    fetch('/api/overview').then((r) => r.json()).then((d) => setIntro(d.available ? 'open' : 'none')).catch(() => setIntro('none'));
  }, []);
  const enterApp = useCallback(() => setIntro((v) => (v === 'open' ? 'closed' : v)), []);
  const showOverview = () => { setMenu('closed'); setIntroNonce((n) => n + 1); setIntro('open'); };

  // App-wide light/dark theme (the map follows it). Applied to <html> so the page background matches.
  const [theme, setTheme] = useState<ThemeName>(
    () => ((localStorage.getItem('apw.theme') || localStorage.getItem('apw.mapTheme')) as ThemeName) || 'light'
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('apw.theme', theme);
  }, [theme]);

  useEffect(() => {
    getFilters().then(setOptions).catch((e) => setErr(String(e)));
    getMe().then((m) => setReviewer(m.reviewer)).catch(() => {});
    getBlocks().then(setBlocks).catch(() => {});
  }, []);

  const mapVisible = mode === 'split' && ((pane === 'group' && groupTab === 'match') || (pane === 'browse' && browseTab === 'map'));
  useEffect(() => { if (mapVisible) setMapMounted(true); }, [mapVisible]);

  const loadSummary = useCallback(() => { getSummary().then(setSummary).catch(() => {}); }, []);
  useEffect(() => { loadSummary(); }, [loadSummary]);
  const reach = (n: number) => setReached((r) => Math.max(r, n));

  const loadQueue = useCallback(() => {
    setLoading(true);
    setErr(null);
    getQueue(filters, sort, direction, 200, 0)
      .then((r) => {
        setRows(r.rows);
        setTotal(r.total);
      })
      .catch((e) => setErr(String(e)))
      .finally(() => setLoading(false));
  }, [filters, sort, direction]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const toast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 2500);
  };

  const loadGroupData = useCallback((id: string) => {
    getGroup(id).then(setGroupData).catch(() => setGroupData(null));
  }, []);

  const focusMap = (f: Omit<MapFocus, 'nonce'>) => {
    reach(1);
    nonce.current += 1;
    setFocus({ ...f, nonce: nonce.current });
  };

  // Filters drive the map too: category + material opens that part family.
  const prevCatMat = useRef(`${filters.part_category}|${filters.material}`);
  useEffect(() => {
    const key = `${filters.part_category}|${filters.material}`;
    if (key === prevCatMat.current) return;
    prevCatMat.current = key;
    const { part_category: cat, material: mat } = filters;
    nonce.current += 1;
    const top = blocks.find((b) => b.part_category === cat && (!mat || b.material === mat));
    if (cat && top) setFocus({ nonce: nonce.current, scope: top.block_key, label: `Filter: ${top.part_category} · ${top.material}` });
    else setFocus(null);
  }, [filters]); // eslint-disable-line react-hooks/exhaustive-deps

  // Open one match group in the workspace. The Match view lands on its true-distance close-up.
  const openGroup = async (groupId: string, label?: string, tab: GroupTab = 'match', from: 'chat' | 'browse' = 'chat') => {
    const lbl = label ?? 'Match group';
    setGroupFrom(from);
    setMode('split');
    setGroup({ id: groupId, label: lbl });
    setGroupTab(tab);
    setPane('group');
    setGroupData(null);
    loadGroupData(groupId);
    reach(1);
    try {
      const loc = await locateOnMap({ group_ids: [groupId], part_ids: [], part_numbers: [] });
      if (!loc.part_ids.length) return;
      focusMap({ scope: loc.blocks[0].block_key, label: lbl, partIds: loc.part_ids, groupIds: loc.group_ids, autoSelect: true });
    } catch (e) {
      toast(`Could not open the match view: ${e}`);
    }
  };

  // Non-group answers (categories, part families) open the part family in "How matching works".
  const showFamily = (req: MapRequest) => {
    const b = req.blocks?.length
      ? blocks.find((x) => req.blocks!.includes(x.block_key))
      : req.categories?.length ? blocks.find((x) => req.categories!.includes(x.part_category)) : undefined;
    if (!b) { toast('Nothing from that result is on the map'); return; }
    setMode('split');
    setPane('browse');
    setBrowseTab('map');
    focusMap({ scope: b.block_key, label: `${b.part_category} · ${b.material}` });
  };

  const onAsk = (q: string) => {
    setLastQuestion(q);
    reach(0);
  };

  const newChat = () => {
    setGroup(null);
    setMode('chat');
    setChatKey((k) => k + 1);
  };

  const closeSplit = () => setMode('chat');

  // Settings → Reset demo data: clears approvals + enterprise numbers, back to a fresh start.
  const doReset = async () => {
    setMenu('busy');
    try {
      await resetDemo();
      setReached(-1);
      setLastQuestion(null);
      setMapKey((k) => k + 1);
      setGroupData(null);
      newChat();
      loadSummary();
      loadQueue();
      toast('Demo data reset · 0 approved');
      setMenu('closed');
    } catch (e) {
      toast(`Reset failed: ${e}`);
      setMenu('open');
    }
  };

  const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
  const g = groupData?.group;

  const groupHeader = group && (
    <div className="ws-head">
      <button className="ws-back" onClick={() => (groupFrom === 'browse' ? setPane('browse') : closeSplit())}>
        ← {groupFrom === 'browse' ? 'Back to browse' : 'Back to chat'}
      </button>
      <div className="ws-title">
        <span className="ws-k">Match group</span>
        <strong>{g ? `${g.part_category} · ${g.material}` : group.label}</strong>
        {g && (
          <span className="ws-meta">
            <span>{g.member_count} part numbers</span>
            <span>{g.plants_spanned} plant{g.plants_spanned === 1 ? '' : 's'}</span>
            <b>{fmt(g.savings_potential ?? 0)}/yr</b>
            <span className={`chip ${g.status}`}>{g.status}</span>
          </span>
        )}
      </div>
      <div className="seg ws-tabs">
        <button className={groupTab === 'match' ? 'on' : ''} onClick={() => setGroupTab('match')}>Match view</button>
        <button className={groupTab === 'parts' ? 'on' : ''} onClick={() => setGroupTab('parts')}>Parts table</button>
      </div>
    </div>
  );

  const browseHeader = (
    <div className="toolbar">
      <button className="ws-back" onClick={closeSplit}>← Back to chat</button>
      <div className="seg">
        <button className={browseTab === 'queue' ? 'on' : ''} onClick={() => setBrowseTab('queue')}>Match Queue</button>
        <button className={browseTab === 'map' ? 'on' : ''} onClick={() => setBrowseTab('map')}>How matching works</button>
      </div>
      {browseTab === 'queue' && (
        <span className="count">
          <strong>{total.toLocaleString()}</strong> match groups
          {rows.length < total ? ` (showing ${rows.length})` : ''}
        </span>
      )}
      <span className="spacer" style={{ flex: 1 }} />
      {browseTab === 'queue' ? (
        <span className="sortsel">
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="savings_potential">Annual savings</option>
            <option value="avg_similarity">Avg similarity</option>
            <option value="member_count">Member count</option>
            <option value="models_spanned">Models spanned</option>
            <option value="total_current_spend">Annual spend</option>
          </select>
          <select value={direction} onChange={(e) => setDirection(e.target.value)}>
            <option value="desc">Desc</option>
            <option value="asc">Asc</option>
          </select>
        </span>
      ) : null}
      <div ref={setMapCtl} className="map-ctl" style={browseTab === 'map' ? undefined : { display: 'none' }} />
    </div>
  );

  const heroFooter = summary && (
    <div className="home-stats">
      <span><b>{summary.identified_groups.toLocaleString()}</b> opportunities identified</span>
      <span><b>{fmt(summary.identified_savings)}</b>/yr potential</span>
      <span><b>{Math.round(summary.parts / 1000)}K</b> parts compared</span>
      <span className="muted">Illustrative · synthetic data</span>
    </div>
  );

  return (
    <div className="app">
      <header className="header">
        <span className="logo-dot" />
        <h1>AI Parts Wizard</h1>
        <span className="sub">Part standardization opportunities</span>
        <span className="spacer" />
        {reviewer && <span className="user">Reviewer: {reviewer}</span>}
        <button
          className="theme-toggle"
          onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label="Toggle light / dark mode"
        >
          {theme === 'dark' ? '☀' : '☾'}
        </button>
        <div className="settings">
          <button
            className={`theme-toggle ${menu !== 'closed' ? 'on' : ''}`}
            onClick={() => setMenu((m) => (m === 'closed' ? 'open' : 'closed'))}
            title="Settings"
            aria-label="Settings"
            aria-expanded={menu !== 'closed'}
          >
            ⚙
          </button>
          {menu !== 'closed' && (
            <>
              <div className="settings-scrim" onClick={() => menu !== 'busy' && setMenu('closed')} />
              <div className="settings-menu" role="menu">
                <div className="settings-h">Settings</div>
                {menu === 'open' && intro !== 'none' && (
                  <button className="settings-item" role="menuitem" onClick={showOverview}>
                    <strong>Back to overview</strong>
                    <span>Show the intro page again. It slides away when you click See it in action.</span>
                  </button>
                )}
                {menu === 'open' ? (
                  <button className="settings-item" role="menuitem" onClick={() => setMenu('confirm')}>
                    <strong>Reset demo data</strong>
                    <span>Clear all approvals and enterprise part numbers so the demo starts at $0 validated.</span>
                  </button>
                ) : (
                  <div className="settings-confirm">
                    <strong>Reset demo data?</strong>
                    <span>
                      This clears {summary?.validated_groups ?? 0} approval{summary?.validated_groups === 1 ? '' : 's'} and
                      every enterprise part number, and starts a new chat. It can't be undone.
                    </span>
                    <div className="settings-btns">
                      <button className="btn" disabled={menu === 'busy'} onClick={() => setMenu('open')}>Cancel</button>
                      <button className="btn primary" disabled={menu === 'busy'} onClick={doReset}>
                        {menu === 'busy' ? 'Resetting…' : 'Reset'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
        <button
          className={`hdr-btn ${mode === 'split' && pane === 'browse' ? 'on' : ''}`}
          onClick={() => (mode === 'split' && pane === 'browse' ? closeSplit() : (setMode('split'), setPane('browse')))}
        >
          {mode === 'split' && pane === 'browse' ? 'Back to chat' : 'Browse all'}
        </button>
      </header>

      <DecisionStrip summary={summary} lastQuestion={lastQuestion} reached={reached} />

      <div className={`body ${mode}`}>
        <ChatPanel
          key={chatKey}
          layout={mode === 'chat' ? 'full' : 'rail'}
          parts={summary?.parts ?? null}
          onAsk={onAsk}
          onOpenGroup={(id, label) => openGroup(id, label)}
          onShowFamily={showFamily}
          onNewChat={newChat}
          onExpand={closeSplit}
          heroFooter={heroFooter}
        />

        {(mode === 'split' || mapMounted) && (
          <main className={`main pane-${pane}`} style={mode === 'split' ? undefined : { display: 'none' }}>
            {pane === 'group' && groupHeader}
            {pane === 'group' && groupTab === 'parts' && group && (
              <div className="pane-scroll">
                <GroupDetail
                  inline
                  groupId={group.id}
                  onClose={() => setGroupTab('match')}
                  onChanged={() => { loadQueue(); loadSummary(); loadGroupData(group.id); reach(3); }}
                  toast={toast}
                />
              </div>
            )}
            {pane === 'browse' && browseHeader}
            {pane === 'browse' && browseTab === 'queue' && (
              <div className="browse">
                <FiltersPanel
                  options={options}
                  filters={filters}
                  onChange={setFilters}
                  onReset={() => setFilters(DEFAULT_FILTERS)}
                />
                <div className="browse-main">
                  {err && <div className="err" style={{ padding: '8px 20px' }}>{err}</div>}
                  <MatchQueue
                    rows={rows}
                    loading={loading}
                    onOpen={(id) => {
                      const r = rows.find((x) => x.group_id === id);
                      openGroup(id, r ? `${r.part_category} · ${r.material}` : undefined, 'parts', 'browse');
                    }}
                    onShowOnMap={(r) => openGroup(r.group_id, `${r.part_category} · ${r.material} · ${r.member_count} parts · ${money(r.savings_potential)}/yr`, 'match', 'browse')}
                  />
                </div>
              </div>
            )}
            {mapMounted && (
              // Hidden, not display:none: the 3D canvas keeps its size, so the close-up survives tab switches.
              <div className={`map-wrap ${mapVisible ? '' : 'map-parked'}`} aria-hidden={!mapVisible}>
                <EmbeddingView
                  key={mapKey}
                  blocks={blocks}
                  onOpenGroup={(id) => openGroup(id, undefined, 'parts', pane === 'browse' ? 'browse' : groupFrom)}
                  focus={focus}
                  onClearFocus={() => setFocus(null)}
                  controlsEl={mapCtl}
                  onValidated={() => { loadQueue(); loadSummary(); if (group) loadGroupData(group.id); reach(3); toast('Approved · decision written to Lakebase'); }}
                  themeName={theme}
                  known={g && group ? { id: group.id, status: g.status } : null}
                />
              </div>
            )}
          </main>
        )}
      </div>

      {toastMsg && <div className="toast">{toastMsg}</div>}

      {intro === 'checking' && <div className="overview-cover" />}
      {(intro === 'open' || intro === 'closed') && (
        <Overview open={intro === 'open'} nonce={introNonce} theme={theme} onEnter={enterApp} />
      )}
    </div>
  );
}
