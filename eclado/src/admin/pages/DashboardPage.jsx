import React from 'react';
import { Badge, PaymentStateBadge } from '../components/StatusIndicators.jsx';
import { MiniBarChart, StatCard } from '../components/DashboardWidgets.jsx';
import { revenueGrowth } from '../domain/analytics.js';
import { isHistoricalOrder } from '../../domain/sales.js';
import BeauticianOrdersPanel from '../components/BeauticianOrdersPanel.jsx';

export default function Dashboard({ summary, loading, error, onRetry, adminEmail, onGoToPendingMembers, onGoToOrders, onGoToAnalytics, onOpenMember }) {
  if (!summary) return (
    <div>
      <h1 style={{ fontSize: 28, fontWeight: 400, marginBottom: 24 }}>儀表板</h1>
      {error ? <div className="admin-message admin-message--error" role="alert">{error} <button type="button" onClick={onRetry}>重新載入</button></div>
        : <div className="admin-message" role="status">載入儀表板資料中…</div>}
    </div>
  );
  const today = new Date();
  const { monthlyRevenue, lowStock, recentOrders: orders, paidOrderCount, pendingApplicationCount } = summary;
  const thisMonth = monthlyRevenue[monthlyRevenue.length - 1];
  const lastMonth = monthlyRevenue[monthlyRevenue.length - 2];
  const growth = revenueGrowth(thisMonth.revenue, lastMonth.revenue);
  const growthLabel = growth == null
    ? '上月無營業額，暫不計成長率'
    : `較上月 ${growth > 0 ? '+' : ''}${growth.toFixed(1)}%`;
  const adminName = adminEmail ? adminEmail.split('@')[0] : '管理員';
  const todayLabel = new Intl.DateTimeFormat('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' }).format(today);

  return (
    <div data-testid="dashboard-data" aria-busy={loading}>
      {error && <div className="admin-message admin-message--error" role="alert">{error} <button type="button" onClick={onRetry}>重新載入</button></div>}
      {loading && <div className="admin-message" role="status">更新儀表板資料中…</div>}
      <div style={{ marginBottom: 32 }}>
        <h1 style={{ fontFamily: 'var(--font-d)', fontSize: 28, fontWeight: 400, color: 'var(--dark)', marginBottom: 4 }}>儀表板</h1>
        <p style={{ fontSize: 13, color: 'var(--mid)' }}>{todayLabel} — 歡迎回來，{adminName}</p>
      </div>

      {/* Stats grid */}
      <div className="stat-grid-4" style={{ marginBottom: 32 }}>
        <StatCard label="本月營業額" value={`NT$ ${thisMonth.revenue.toLocaleString()}`} sub={onGoToAnalytics ? `${growthLabel} · 點擊查看營業分析` : growthLabel} accent="var(--dark)" icon="◐" onClick={onGoToAnalytics} />
        <StatCard label="已付款訂單" value={paidOrderCount} sub={paidOrderCount > 0 ? '可安排後續出貨' : '目前無已付款訂單'} accent={paidOrderCount > 0 ? 'var(--blue)' : 'var(--green)'} icon="◫" />
        <StatCard label="待審核申請" value={pendingApplicationCount} sub={pendingApplicationCount > 0 ? '點擊前往會員管理審核' : '目前無待審核'} accent={pendingApplicationCount > 0 ? 'var(--gold)' : 'var(--green)'} icon="◉" onClick={pendingApplicationCount > 0 ? onGoToPendingMembers : undefined} />
        <StatCard label="庫存警示" value={lowStock.length} sub="件商品庫存不足" accent={lowStock.length > 0 ? 'var(--red)' : 'var(--green)'} icon="◉" />
      </div>

      <div className="dashboard-chart-stack" style={{ marginBottom: 20 }}>
        {/* Revenue chart */}
        <div data-testid="dashboard-revenue-panel" style={{ minWidth: 0, background: 'var(--white)', border: '1px solid var(--border)', padding: '28px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
            <div>
              <h3 style={{ fontSize: 14, fontWeight: 500, color: 'var(--dark)', marginBottom: 2 }}>近6個月營業額</h3>
              <p style={{ fontSize: 12, color: 'var(--mid)' }}>月份 / 萬元</p>
            </div>
            <div style={{ display: 'flex', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div style={{ width: 8, height: 8, background: 'var(--dark)' }} />
                <span style={{ fontSize: 11, color: 'var(--mid)' }}>本月</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div style={{ width: 8, height: 8, background: 'var(--dark)', opacity: 0.25 }} />
                <span style={{ fontSize: 11, color: 'var(--mid)' }}>歷史</span>
              </div>
            </div>
          </div>
          <MiniBarChart data={monthlyRevenue} color="var(--dark)" height={120} />
        </div>

        {onOpenMember && <BeauticianOrdersPanel refreshToken={summary} onOpenMember={onOpenMember} />}

        {/* Low stock alert */}
        <div data-testid="dashboard-low-stock-panel" style={{ minWidth: 0, maxWidth: '100%', overflow: 'hidden', background: 'var(--white)', border: '1px solid var(--border)', padding: '28px' }}>
          <h3 style={{ fontSize: 14, fontWeight: 500, color: 'var(--dark)', marginBottom: 4 }}>庫存警示</h3>
          <p style={{ fontSize: 12, color: 'var(--mid)', marginBottom: 20 }}>低於 3 件需補貨</p>
          <div data-testid="dashboard-low-stock-scroll" style={{ width: '100%', maxWidth: '100%', minWidth: 0, display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', gap: 12, overflowX: 'auto', overflowY: 'hidden', paddingBottom: 6, WebkitOverflowScrolling: 'touch', overscrollBehaviorInline: 'contain' }}>
            {lowStock.length === 0 ? (
              <p style={{ width: '100%', fontSize: 13, color: 'var(--mid)', textAlign: 'center', padding: '20px 0' }}>✓ 庫存充足</p>
            ) : lowStock.map(p => (
              <div key={p.id} style={{ flex: '0 0 180px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', background: p.stock === 0 ? 'oklch(0.60 0.18 25 / 0.06)' : 'oklch(0.78 0.14 80 / 0.06)', border: `1px solid ${p.stock === 0 ? 'oklch(0.60 0.18 25 / 0.2)' : 'oklch(0.78 0.14 80 / 0.2)'}` }}>
                <div>
                  <p style={{ fontSize: 12, fontWeight: 500, color: 'var(--dark)', marginBottom: 2 }}>{p.nameZh}</p>
                  <p style={{ fontSize: 11, color: 'var(--mid)' }}>{p.size}</p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <p style={{ fontSize: 16, fontWeight: 600, color: p.stock === 0 ? 'var(--red)' : 'var(--yellow)' }}>{p.stock}</p>
                  <p style={{ fontSize: 10, color: 'var(--mid)' }}>件</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Recent orders */}
      <div style={{ background: 'var(--white)', border: '1px solid var(--border)', padding: '28px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 500 }}>最新訂單</h3>
          <button
            type="button"
            onClick={onGoToOrders}
            style={{ padding: 0, border: 'none', background: 'none', fontSize: 12, color: 'var(--gold)', cursor: 'pointer', letterSpacing: '0.06em' }}
          >查看全部 →</button>
        </div>
        <div className="table-scroll">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['訂單編號', '會員', '金額', '付款狀態', '訂單狀態', '日期'].map(h => (
                <th key={h} style={{ padding: '8px 12px', textAlign: 'left', fontSize: 11, color: 'var(--mid)', fontWeight: 400, letterSpacing: '0.08em', textTransform: 'uppercase' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {orders.slice(0, 5).map(o => {
              const historical = isHistoricalOrder(o);
              return (
              <tr key={o.id} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '12px', fontSize: 12, color: 'var(--dark)', fontWeight: 500 }}>
                  {o.id}
                  {historical && <span style={{ display:'block', marginTop:3, fontSize:9, color:'var(--green)', fontWeight:400 }}>歷史補登</span>}
                </td>
                <td style={{ padding: '12px', fontSize: 13 }}>{o.member}</td>
                <td style={{ padding: '12px', fontSize: 13, fontWeight: 500 }}>NT$ {o.total.toLocaleString()}</td>
                <td style={{ padding: '12px' }}>{historical ? <span style={{ fontSize:11, color:'var(--mid)' }}>不適用</span> : <PaymentStateBadge state={o.paymentState} />}</td>
                <td style={{ padding: '12px' }}>{historical ? <span style={{ fontSize:11, color:o.status === 'cancelled' ? 'var(--mid)' : 'var(--green)' }}>{o.status === 'cancelled' ? '已取消' : '已完成'}</span> : <Badge status={o.status} />}</td>
                <td style={{ padding: '12px', fontSize: 12, color: 'var(--mid)' }}>{o.transactionDate || o.date}</td>
              </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}
