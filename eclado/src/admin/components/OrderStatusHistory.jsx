import React from 'react';
import { PAYMENT_METHODS } from '../../domain/payments.js';
import { STATUS_MAP } from './StatusIndicators.jsx';

const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

function OrderTime({ value }) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? <time dateTime={value}>{taipeiTime.format(timestamp)}</time>
    : '尚無紀錄';
}

export default function OrderStatusHistory({ order }) {
  const { statusHistory, createdAt, orderSource } = order;
  const statuses = statusHistory?.map(event => event.to_status) ?? [];
  const latestPaid = statuses.lastIndexOf('paid');
  const latestShipment = statuses.lastIndexOf('shipped');
  const paidAttempt = order.paymentAttempts?.filter(attempt =>
    attempt.payment_state === 'paid' && PAYMENT_METHODS[attempt.payment_method],
  ).at(-1);
  const paidMethod = PAYMENT_METHODS[paidAttempt?.payment_method || order.paymentMethod]?.label;

  return (
    <section className="order-status-history" aria-labelledby="order-status-history-title">
      <h4 id="order-status-history-title">訂單狀態紀錄</h4>
      <ol>
        <li>
          <span>
            {orderSource === 'historical_manual' ? '補登建立' : '訂單建立'}
            <span className="order-status-history-detail"> · {order.id}</span>
          </span>
          <OrderTime value={createdAt} />
        </li>
        {statusHistory?.map((event, index) => {
          const detail = index === latestPaid ? paidMethod : index === latestShipment ? order.tracking?.trim() : '';
          return (
            <li key={`${event.changed_at}-${index}`}>
              <span>
                {STATUS_MAP[event.to_status]?.label || event.to_status}
                {detail && <span className="order-status-history-detail"> · {detail}</span>}
              </span>
              <OrderTime value={event.changed_at} />
            </li>
          );
        })}
      </ol>
      {!statusHistory?.length && (
        <p>{statusHistory ? '尚無狀態變更紀錄。' : '暫時無法載入狀態變更紀錄。'}</p>
      )}
    </section>
  );
}
