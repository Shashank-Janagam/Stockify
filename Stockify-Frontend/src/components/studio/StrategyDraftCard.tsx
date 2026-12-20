// @ts-nocheck
import React, { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { RecursiveBuilder } from '../NestedBuilder';
import StockLogo from '../common/StockLogo';

import { persistStrategy, validateStrategy } from './strategyPersistence';

const HOST = import.meta.env.VITE_HOST_ADDRESS || '';

interface StrategyDraftCardProps {
  payload: any;
  onAction?: (msg: string) => void;
}

export const StrategyDraftCard: React.FC<StrategyDraftCardProps> = ({ payload, onAction }) => {
  const navigate = useNavigate();
  const cfg = payload.config || {};

  const asText = (rules: unknown) => typeof rules === 'string' ? rules : JSON.stringify(rules ?? {}, null, 2);
  const initialBuy = asText(cfg.buyDsl ?? cfg.buy_strategy);
  const initialSell = asText(cfg.sellDsl ?? cfg.sell_strategy);
  const [strategyId, setStrategyId] = useState(payload.strategyId || null);
  const saving = useRef(false);
  const [savedSnapshot, setSavedSnapshot] = useState('');

  const rawTickers = cfg.tickers || (payload.symbol ? String(payload.symbol).split(',').map((s: string) => s.trim()) : []);
  const [name, setName] = useState<string>(payload.name || cfg.name || 'Custom Strategy');
  const [tickers, setTickers] = useState<string[]>(Array.isArray(rawTickers) ? rawTickers.filter(Boolean) : [String(rawTickers)]);
  const [tickerInput, setTickerInput] = useState<string>('');
  const [capital, setCapital] = useState<number>(Number(cfg.capital ?? cfg.initial_capital ?? 100000));
  const [timeframe, setTimeframe] = useState<string>(cfg.timeframe || '1D');
  const [startDate, setStartDate] = useState<string>(cfg.startDate || cfg.start_date || '');
  const [endDate, setEndDate] = useState<string>(cfg.endDate || cfg.end_date || '');
  const [stopLossType, setStopLossType] = useState<string>(
    String(cfg.stopLossType || cfg.stop_loss_type || 'none').toLowerCase()
  );
  const [stopLossPct, setStopLossPct] = useState<number>(() => {
    const v = Number(cfg.stopLossPct ?? cfg.stop_loss_pct ?? 0);
    return cfg.stopLossPct == null && v > 0 && v < 1 ? Number((v * 100).toFixed(2)) : v;
  });
  const [buyDsl, setBuyDsl] = useState<string>(initialBuy);
  const [sellDsl, setSellDsl] = useState<string>(initialSell);
  const [dslTab, setDslTab] = useState<'visual' | 'json'>('visual');

  const [saveState, setSaveState] = useState<'idle' | 'confirming' | 'saving' | 'saved' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string>('');

  const addTicker = () => {
    const clean = tickerInput.trim().toUpperCase();
    if (!clean) return;
    const formatted = clean.endsWith('.NS') || clean.endsWith('.BO') || clean.startsWith('^') ? clean : `${clean}.NS`;
    if (!tickers.includes(formatted)) {
      setTickers([...tickers, formatted]);
    }
    setTickerInput('');
  };

  const spec = {
    name: name.trim(), tickers, capital, timeframe, startDate, endDate,
    startTime: cfg.startTime || '09:15', endTime: cfg.endTime || '15:30',
    stopLossPct: stopLossType === 'none' ? 0 : stopLossPct,
    stopLossType, buyDsl, sellDsl,
  };
  const snapshot = JSON.stringify(spec);
  const visibleState = saveState === 'saved' && savedSnapshot !== snapshot ? 'idle' : saveState;

  const handleSave = async () => {
    if (saving.current) return;
    saving.current = true;
    setSaveState('saving');
    try {
      const saved = await persistStrategy(HOST, spec, strategyId);
      setStrategyId(saved._id);
      setSavedSnapshot(snapshot);
      setSaveState('saved');
    } catch (e: any) {
      setErrorMsg(e.message);
      setSaveState('error');
    } finally {
      saving.current = false;
    }
  };

  const handleRunBacktest = () => {
    try {
      validateStrategy(spec);
      onAction?.('Backtest this strategy specification: ' + snapshot);
    } catch (e: any) {
      setErrorMsg(e.message);
      setSaveState('error');
    }
  };

  return (
    <div className="studio-form-card" style={{ margin: '8px 0 12px', width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
        <div>
          <div style={{ fontSize: '10px', fontWeight: 700, letterSpacing: '1.2px', color: 'var(--s-primary)', textTransform: 'uppercase' }}>
            PaperBull Strategy Draft
          </div>
          <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--s-text)', marginTop: '2px' }}>
            Review &amp; Edit Strategy Logic
          </div>
        </div>
        <div className="studio-view-toggle" style={{ marginBottom: 0 }}>
          <button
            className={`studio-toggle-btn ${dslTab === 'visual' ? 'active' : ''}`}
            onClick={() => setDslTab('visual')}
          >
            Visual builder
          </button>
          <button
            className={`studio-toggle-btn ${dslTab === 'json' ? 'active' : ''}`}
            onClick={() => setDslTab('json')}
          >
            DSL (JSON)
          </button>
        </div>
      </div>

      {/* Meta Row */}
      <div className="studio-strategy-meta" style={{ flexWrap: 'wrap' }}>
        <div className="studio-form-group" style={{ flex: 1, minWidth: '180px' }}>
          <div className="studio-form-label">Strategy name</div>
          <input
            className="studio-strategy-name-input"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (saveState === 'saved' || saveState === 'error') setSaveState('idle');
            }}
            placeholder="My Custom Strategy"
          />
        </div>
        <div className="studio-form-group">
          <div className="studio-form-label">Timeframe</div>
          <div className="studio-pill-row">
            {[
              { label: '1D', val: '1D' },
              { label: '1h', val: '1h' },
              { label: '15m', val: '15m' },
              { label: '5m', val: '5m' },
              { label: '1m', val: '1m' },
              { label: '1W', val: '1W' },
            ].map((tf) => (
              <button
                key={tf.val}
                className={`studio-pill ${timeframe === tf.val ? 'active' : ''}`}
                onClick={() => setTimeframe(tf.val)}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>
        <div className="studio-form-group">
          <div className="studio-form-label">Capital (INR)</div>
          <input
            type="number"
            className="studio-strategy-name-input"
            style={{ width: '120px' }}
            value={capital}
            onChange={(e) => setCapital(Number(e.target.value) || 0)}
          />
        </div>
        <div className="studio-form-group">
          <div className="studio-form-label">Stop-Loss (%)</div>
          <div style={{ display: 'flex', gap: '6px' }}>
            <select
              className="studio-strategy-name-input"
              style={{ width: '90px' }}
              value={stopLossType}
              onChange={(e) => setStopLossType(e.target.value)}
            >
              <option value="none">None</option>
              <option value="fixed">Fixed</option>
              <option value="trailing">Trailing</option>
            </select>
            {stopLossType !== 'none' && (
              <input
                type="number"
                className="studio-strategy-name-input"
                style={{ width: '65px', textAlign: 'center' }}
                value={stopLossPct}
                onChange={(e) => setStopLossPct(parseFloat(e.target.value) || 0)}
                min={0}
                max={100}
                step={0.1}
              />
            )}
          </div>
        </div>
      </div>

      {/* Tickers & Dates */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between' }}>
        <div className="studio-chips-wrap" style={{ flex: 1 }}>
          {tickers.map((t) => (
            <span key={t} className="studio-chip">
              <StockLogo symbol={t} fallbackToAvatar style={{ width: '14px', height: '14px', borderRadius: '50%' }} />
              {t.replace('.NS', '').replace('.BO', '')}
              <button
                className="studio-chip-close"
                onClick={() => setTickers(tickers.filter((x) => x !== t))}
                title="Remove"
              >
                ×
              </button>
            </span>
          ))}
          <div style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
            <input
              className="studio-strategy-name-input"
              style={{ width: '100px', padding: '4px 8px', fontSize: '11px' }}
              placeholder="+ Ticker"
              value={tickerInput}
              onChange={(e) => setTickerInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addTicker()}
            />
            <button className="pb-btn" style={{ padding: '4px 8px', fontSize: '11px' }} onClick={addTicker}>
              Add
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '11px' }}>
          <input
            type="date"
            className="studio-strategy-name-input"
            style={{ padding: '4px 8px', fontSize: '11px' }}
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
          />
          <span style={{ color: 'var(--s-text-muted)' }}>to</span>
          <input
            type="date"
            className="studio-strategy-name-input"
            style={{ padding: '4px 8px', fontSize: '11px' }}
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
          />
        </div>
      </div>

      {/* BUY & SELL Conditions */}
      {dslTab === 'visual' ? (
        <>
          <div className="studio-condition-group">
            <div className="studio-condition-header">
              <span className="studio-condition-label-buy">BUY</span>
              <span style={{ color: 'var(--s-text-muted)', fontSize: '11px' }}>Conditions</span>
            </div>
            <RecursiveBuilder dslString={buyDsl} onChange={setBuyDsl} color="#10b981" />
          </div>
          <div className="studio-condition-group">
            <div className="studio-condition-header">
              <span className="studio-condition-label-sell">SELL</span>
              <span style={{ color: 'var(--s-text-muted)', fontSize: '11px' }}>Conditions</span>
            </div>
            <RecursiveBuilder dslString={sellDsl} onChange={setSellDsl} color="#ef4444" />
          </div>
        </>
      ) : (
        <div className="studio-dsl-grid">
          <div>
            <div className="studio-dsl-label green">BUY Logic</div>
            <textarea
              className="studio-dsl-textarea"
              value={buyDsl}
              onChange={(e) => setBuyDsl(e.target.value)}
            />
          </div>
          <div>
            <div className="studio-dsl-label red">SELL Logic</div>
            <textarea
              className="studio-dsl-textarea"
              value={sellDsl}
              onChange={(e) => setSellDsl(e.target.value)}
            />
          </div>
        </div>
      )}

      {/* Status Banner */}
      {visibleState === 'saved' && (
        <div style={{ padding: '8px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: 600, background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', color: '#10b981' }}>
          Strategy "{name}" confirmed and saved to PaperBull Studio!
        </div>
      )}
      {saveState === 'error' && (
        <div style={{ padding: '8px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: 600, background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', color: 'var(--pb-negative, #ef4444)' }}>
          {errorMsg}
        </div>
      )}

      {/* Waiting for Confirm & Save / Actions */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', paddingTop: '4px', borderTop: '1px solid var(--s-border)' }}>
        <div style={{ display: 'flex', gap: '8px' }}>
          {onAction && (
            <button
              className="pb-btn"
              onClick={handleRunBacktest}
              style={{ fontSize: '12px', padding: '7px 14px', fontWeight: 600 }}
            >
              Run Backtest
            </button>
          )}
          <button
            className="pb-btn"
            onClick={() => navigate('/algo-backtest/studio', { state: { strategy: { _id: strategyId, config: spec } } })}
            style={{ fontSize: '12px', padding: '7px 14px', fontWeight: 600 }}
          >
            Open in Studio
          </button>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {visibleState === 'idle' && (
            <button
              className="studio-cta-btn"
              style={{ padding: '8px 18px', fontSize: '12px' }}
              onClick={() => setSaveState('confirming')}
            >
              {strategyId ? 'Confirm Changes' : 'Confirm Strategy'}
            </button>
          )}
          {saveState === 'confirming' && (
            <>
              <button
                className="pb-btn"
                style={{ padding: '8px 14px', fontSize: '12px' }}
                onClick={() => setSaveState('idle')}
              >
                Cancel
              </button>
              <button
                className="studio-cta-btn"
                style={{ padding: '8px 18px', fontSize: '12px', background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)' }}
                onClick={handleSave}
              >
                {strategyId ? 'Update Saved Strategy' : 'Confirm & Save to Studio'}
              </button>
            </>
          )}
          {saveState === 'saving' && (
            <button className="studio-cta-btn" disabled style={{ padding: '8px 18px', fontSize: '12px' }}>
              Saving...
            </button>
          )}
          {visibleState === 'error' && (
            <button
              className="studio-cta-btn"
              style={{ padding: '8px 18px', fontSize: '12px' }}
              onClick={() => setSaveState('confirming')}
            >
              Save Again
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
