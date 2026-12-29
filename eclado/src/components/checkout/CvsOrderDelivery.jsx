import React, { useEffect, useState } from 'react';
import { CVS_PICKUP_ENABLED } from '../../config/runtime.js';
import { supabase } from '../../services/supabase.js';

const packageStatusLabels = {
  pending: '待寄出', shipped: '已寄出', in_transit: '配送中', at_store: '已到店',
  picked_up: '已取貨', returning: '退回中', returned: '已退回', exception: '配送異常',
};
const packageTime = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'short', timeStyle: 'short', hour12: false, timeZone: 'Asia/Taipei',
});

export default function CvsOrderDelivery({ orderId, shipment, status }) {
  const [memberShipment, setMemberShipment] = useState(null);
  useEffect(() => {
    if (!CVS_PICKUP_ENABLED || !orderId) return;
    let active = true;
    supabase.rpc('cvs_public_shipment', { p_order_id: orderId }).then(({ data }) => {
      if (active) setMemberShipment(data);
    });
    return () => { active = false; };
  }, [orderId, status]);

  const delivery = shipment || memberShipment;
  return <div style={{ fontSize: 12, color: 'var(--dark)', lineHeight: 1.7 }}>
    <strong>{delivery?.store?.carrier === 'family' ? '全家' : '7-ELEVEN'} 超商取貨</strong>
    {delivery?.store && <p>{delivery.store.name}（{delivery.store.code}）<br />{delivery.store.address}</p>}
    {delivery?.balance > 0 && ['paid', 'preparing'].includes(status)
      && <p>待補運費 NT$ {delivery.balance}，請使用客服提供的補款連結。</p>}
    {delivery?.packages?.length > 0 ? <>
      {delivery.shippedCount > 0 && delivery.shippedCount < delivery.boxCount
        && <p><strong>部分出貨</strong>（已寄出 {delivery.shippedCount}／{delivery.boxCount} 箱）</p>}
      <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0 }}>
        {delivery.packages.map(item => <li key={item.box}
          style={{ borderTop: '1px solid var(--light)', padding: '8px 0', overflowWrap: 'anywhere' }}>
          <strong>第 {item.box} 箱</strong>　{packageStatusLabels[item.status] || packageStatusLabels.pending}
          {item.tracking && <div>物流單號　{item.tracking}</div>}
          {item.updatedAt && <time dateTime={item.updatedAt}>
            更新於 {packageTime.format(new Date(item.updatedAt))}
          </time>}
        </li>)}
      </ul>
    </> : delivery?.boxes?.length > 0 && <ul>
      {delivery.boxes.map((tracking, index) => <li key={index}>第 {index + 1} 箱物流單號　{tracking}</li>)}
    </ul>}
  </div>;
}
