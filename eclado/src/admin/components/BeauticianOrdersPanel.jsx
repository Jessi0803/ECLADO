import React, { useEffect, useRef, useState } from 'react';
import { fetchAdminBeauticianOrders } from '../../services/adminDashboard.js';
import usePanelHistory from '../hooks/usePanelHistory.js';
import './BeauticianOrdersPanel.css';

const periods = { all: '累計', '30days': '近 30 天' };
const bucketLabels = { 0: '0 筆', 1: '1 筆', 2: '2～5 筆', 6: '6 筆以上' };
const zeroOrderGroups = [
  { bucket: -1, key: 'neverOrdered', label: '取得資格後從未下單' },
  { bucket: -2, key: 'previouslyOrdered', label: '以前買過、近 30 天沒下單' },
];
const percentFormat = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });
const formatRate = (count, total) => total ? percentFormat.format(count / total) : '—';

function useBeauticianOrders({ refreshToken, period = 'all', bucket = null, page = 1 }) {
  const query = `${period}/${bucket}/${page}`;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({});

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetchAdminBeauticianOrders({ period, bucket, page, signal }).then(
      data => { if (!signal.aborted) setResult({ query, dataQuery: query, attempt, data }); },
      () => { if (!signal.aborted) setResult(previous => ({ ...previous, query, attempt, failed: true })); },
    );
    return () => controller.abort();
  }, [refreshToken, period, bucket, page, query, attempt]);

  const settled = result.query === query && result.attempt === attempt;
  return {
    data: result.dataQuery === query ? result.data : null,
    lastData: result.data,
    failed: settled && Boolean(result.failed),
    loading: !settled,
    retry: () => setAttempt(previous => previous + 1),
  };
}

function LoadMessage({ failed, loading, message, retry }) {
  if (failed) return (
    <div className="admin-message admin-message--error" role="alert">
      {message} <button type="button" className="admin-secondary-btn" onClick={retry}>重新載入</button>
    </div>
  );
  return loading ? <p className="admin-message" role="status">載入中…</p> : null;
}

function MonthlyOrderRate({ months, asOf }) {
  const points = months.map(({ orderingMembers, eligibleMembers }, index) => ({
    x: 50 + index * 100,
    y: eligibleMembers ? 100 - orderingMembers / eligibleMembers * 100 : null,
  }));
  return (
    <section className="beautician-orders-panel">
      <h3>近 6 個月美容師下單率</h3>
      <p className="beautician-orders-note">
        當月至少 1 筆有效訂單的人數 ÷ 當月曾具美容師資格的人數。本月截至 <time dateTime={asOf}>{asOf}</time>。
      </p>
      <div className="beautician-rate-chart">
        <div className="beautician-rate-axis" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
        <div className="beautician-rate-plot" aria-hidden="true">
          <svg viewBox="0 0 600 100" preserveAspectRatio="none">
            {points.map(({ x, y }, index) => {
              const previous = points[index - 1];
              return previous && y !== null && previous.y !== null
                ? <line key={x} x1={previous.x} y1={previous.y} x2={x} y2={y} vectorEffect="non-scaling-stroke" />
                : null;
            })}
          </svg>
          {points.map(({ x, y }) => y !== null && (
            <span key={x} className="beautician-rate-point" style={{ left: `${x / 6}%`, top: `${y}%` }} />
          ))}
        </div>
        <ul className="beautician-rate-values" aria-label="各月美容師下單率">
          {months.map(({ month, orderingMembers, eligibleMembers }) => (
            <li key={month} title={eligibleMembers ? `${month} · ${orderingMembers} 位有下單，共 ${eligibleMembers} 位具資格` : `${month} · 無可確認資格的美容師`}>
              <time dateTime={month}>{Number(month.slice(5))}月</time>
              <strong>{formatRate(orderingMembers, eligibleMembers)}</strong>
              <span>{orderingMembers}/{eligibleMembers} 位</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function BeauticianGroupDialog({ bucket, period, refreshToken, onDismiss, onOpenMember }) {
  const dialog = useRef(null);
  const dismissal = useRef(null);
  const [page, setPage] = useState(1);
  const request = useBeauticianOrders({ refreshToken, period, bucket, page });
  const { data, lastData } = request;
  const lastPage = lastData ? Math.max(1, Math.ceil(lastData.total / lastData.pageSize)) : 1;
  const zeroOrderGroup = zeroOrderGroups.find(group => group.bucket === bucket);
  const title = zeroOrderGroup ? `${zeroOrderGroup.label} · ` : `${periods[period]} ${bucketLabels[bucket]}`;
  const showLastOrder = bucket === 2 || bucket === 6 || (period === 'all' && bucket === 1)
    || zeroOrderGroup?.key === 'previouslyOrdered';

  const closePanel = usePanelHistory(true, () => {
    dialog.current.close();
    onDismiss();
    const memberId = dismissal.current?.memberId;
    if (memberId != null) onOpenMember(memberId);
  });

  function dismiss(memberId = null) {
    if (dismissal.current) return;
    dismissal.current = { memberId };
    closePanel();
  }

  useEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    if (data && page > lastPage) setPage(lastPage);
  }, [data, lastPage, page]);

  return (
    <dialog
      ref={dialog}
      className="order-return-dialog order-status-dialog beautician-group-dialog"
      aria-labelledby="beautician-group-title"
      onCancel={event => { event.preventDefault(); dismiss(); }}
    >
      <header>
        <h2 id="beautician-group-title">{title}<span>會員名單</span></h2>
        <button type="button" className="admin-secondary-btn" onClick={() => dismiss()}>關閉</button>
      </header>
      <div className="beautician-group-body">
        <LoadMessage {...request} message="無法載入美容師名單。" />
        {lastData && <p className="beautician-orders-note">共 {lastData.total} 位</p>}
        {data?.total === 0 && <p className="admin-message">這一組目前沒有會員。</p>}
        {data?.members.length > 0 && (
          <table className={`beautician-group-table${showLastOrder ? ' beautician-group-table--with-last-order' : ''}`}>
            <thead><tr>
              <th scope="col">會員</th><th scope="col">資格起算日</th><th scope="col">有效訂單數</th>
              {showLastOrder && <th scope="col">最後購買日</th>}
            </tr></thead>
            <tbody>{data.members.map(member => (
              <tr key={member.id}>
                <td><button type="button" className="beautician-member-link" onClick={() => dismiss(member.id)}>{member.name}</button></td>
                <td>{member.startedOn}</td>
                <td className="beautician-order-count">{member.orderCount}</td>
                {showLastOrder && <td>{member.lastOrderOn ? <time dateTime={member.lastOrderOn}>{member.lastOrderOn}</time> : '—'}</td>}
              </tr>
            ))}</tbody>
          </table>
        )}
        {lastPage > 1 && (
          <nav className="beautician-group-pages" aria-label="名單分頁">
            <button type="button" className="admin-secondary-btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一頁</button>
            <span>第 {page} / {lastPage} 頁</span>
            <button type="button" className="admin-secondary-btn" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>下一頁</button>
          </nav>
        )}
      </div>
    </dialog>
  );
}

export default function BeauticianOrdersPanel({ refreshToken, onOpenMember }) {
  const request = useBeauticianOrders({ refreshToken });
  const { data } = request;
  const [period, setPeriod] = useState('all');
  const [bucket, setBucket] = useState(null);

  return (
    <div className="beautician-orders-panels">
      <section className="beautician-orders-panel">
        <header>
          <h3>美容師有效訂單分布</h3>
          {data && (
            <div className="beautician-period-switch" role="group" aria-label="訂單統計期間">
              {Object.entries(periods).map(([value, label]) => (
                <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)}>{label}</button>
              ))}
            </div>
          )}
        </header>
        <LoadMessage {...request} message="無法載入美容師下單統計。" />
        {data && (
          <>
            <p className="beautician-orders-note">
              {period === 'all' ? `自本次取得美容師資格起算，截至 ${data.asOf}` : `${data.recentStartsOn} ～ ${data.asOf}`} · 共 {data.totalMembers} 位
            </p>
            {data.unknownStartMembers > 0 && <p className="beautician-orders-note">另有 {data.unknownStartMembers} 位缺少可確認的資格起算日，未納入統計。</p>}
            <ul className="beautician-order-groups">
              {data.groups.map(group => {
                const count = period === 'all' ? group.all : group.recent;
                return (
                  <li key={group.bucket}>
                    <button type="button" aria-haspopup="dialog" onClick={() => setBucket(group.bucket)}>
                      <span>{bucketLabels[group.bucket]}</span>
                      <span className="beautician-order-track" aria-hidden="true">
                        <span style={{ width: `${data.totalMembers ? count / data.totalMembers * 100 : 0}%` }} />
                      </span>
                      <span className="beautician-order-group-value">{count} 位 · {formatRate(count, data.totalMembers)}</span>
                      <span aria-hidden="true">›</span>
                    </button>
                    {period === '30days' && group.bucket === 0 && data.recentZeroGroups && (
                      <ul className="beautician-zero-order-groups" aria-label="近 30 天 0 筆細分">
                        {zeroOrderGroups.map(segment => (
                          <li key={segment.key}>
                            <button type="button" aria-haspopup="dialog" onClick={() => setBucket(segment.bucket)}>
                              <span>{segment.label}</span>
                              <span>{data.recentZeroGroups[segment.key]} 位</span>
                              <span aria-hidden="true">›</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
      {data && <MonthlyOrderRate months={data.months} asOf={data.asOf} />}
      {bucket !== null && (
        <BeauticianGroupDialog bucket={bucket} period={period} refreshToken={refreshToken} onDismiss={() => setBucket(null)} onOpenMember={onOpenMember} />
      )}
    </div>
  );
}
