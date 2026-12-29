import React, { useEffect, useRef } from 'react';
import { FULFILLMENT_CVS_PICKUP } from '../../domain/shipping.js';
import { STATUS_MAP } from './StatusIndicators.jsx';

export default function OrderBulkStatusDialog({ orders, status, onCancel, onConfirm }) {
  const dialog = useRef(null);
  const isShipping = status === 'shipped';
  const isClosing = ['returned', 'cancelled'].includes(status);
  const deliveryOrders = isShipping ? orders.filter(order => order.fulfillmentMethod !== FULFILLMENT_CVS_PICKUP) : [];
  const hasCvsOrders = isShipping && deliveryOrders.length < orders.length;

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  function submit(event) {
    event.preventDefault();
    onConfirm(new FormData(event.currentTarget));
  }

  return (
    <dialog ref={dialog} className="order-return-dialog order-status-dialog" aria-labelledby="order-status-title"
      onCancel={event => { event.preventDefault(); onCancel(); }}>
      <form onSubmit={submit}>
        <h2 id="order-status-title">確認批次更新訂單狀態</h2>
        <p>將 {orders.length} 筆訂單改為「{STATUS_MAP[status].label}」。</p>
        {status === 'paid' && <p>請確認每筆訂單均已收到全額應付款項。系統會依個別訂單規則記錄收款並發送付款通知。</p>}
        {isClosing && <p>系統會依訂單規則處理庫存回補與購物金退回。</p>}
        {status === 'returned' && orders.some(order => order.orderSource === 'admin_assisted') && (
          <p>代客單標記退貨後，無法直接改回已出貨。</p>
        )}
        {hasCvsOrders && <p>超商取貨訂單沿用各箱已儲存的物流單號。有待補運費或缺少單號的訂單會列入失敗結果。</p>}
        {deliveryOrders.length > 0 && (
          <>
            <p>請填寫宅配訂單的順豐托運單號。留空時沿用原有單號，缺少單號的訂單會列入失敗結果。</p>
            <div className="order-status-tracking">
              {deliveryOrders.map(order => (
                <label key={order.id}>{order.id}
                  <input type="text" name={order.id} placeholder="順豐托運單號" />
                </label>
              ))}
            </div>
          </>
        )}
        <div className="order-return-actions">
          <button type="button" className="admin-secondary-btn" autoFocus onClick={onCancel}>返回</button>
          <button type="submit" className="admin-primary-btn">確認更新</button>
        </div>
      </form>
    </dialog>
  );
}
