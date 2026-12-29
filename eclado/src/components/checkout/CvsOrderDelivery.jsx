import React, { useEffect, useState } from 'react';
import { CVS_PICKUP_ENABLED } from '../../config/runtime.js';
import { supabase } from '../../services/supabase.js';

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
    {delivery?.boxes.length > 0 && <ul>
      {delivery.boxes.map((tracking, index) => <li key={index}>第 {index + 1} 箱物流單號　{tracking}</li>)}
    </ul>}
  </div>;
}
