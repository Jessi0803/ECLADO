import CvsShipmentPanel from '../components/CvsShipmentPanel.jsx';
import { CVS_PICKUP_ENABLED } from '../../config/runtime.js';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import OrderPriceAdjustments from '../../components/OrderPriceAdjustments.jsx';
import { getPaymentStateLabel, PAYMENT_METHODS } from '../../domain/payments.js';
import { SF_EXPRESS_TRACKING_URL } from '../../domain/shipping.js';
import { supabase } from '../../services/supabase.js';
import { getOrderStatusOptions, PaymentStateBadge, STATUS_MAP, StatusSelect, TypeBadge } from '../components/StatusIndicators.jsx';
import OrderBulkStatusDialog from '../components/OrderBulkStatusDialog.jsx';
import OrderMemberAssignmentDialog from '../components/OrderMemberAssignmentDialog.jsx';
import OrderPrintPreview from '../components/OrderPrintPreview.jsx';
import OrderStatusHistory from '../components/OrderStatusHistory.jsx';
import PaymentDiagnostics from '../components/PaymentDiagnostics.jsx';
import StorefrontPaymentFollowups from '../components/StorefrontPaymentFollowups.jsx';
import usePanelHistory from '../hooks/usePanelHistory.js';
import { shipShippingGroup } from '../../services/shippingGroups.js';
import { getAssistedLink,assistedLink } from '../../services/assistedOrders.js';
import {rewardPaymentRequirement,confirmRewardPayment} from '../../services/rewardPayment.js';
import { ADMIN_ORDER_PAGE_SIZE, fetchAdminOrdersPage, fetchAdminOrderDetail, fetchOrderAssignmentMembers } from '../../services/adminOrders.js';

import { INVENTORY_ACTIVE_STATUSES, getOrderInventoryState } from '../domain/orderInventory.js';

const ORDER_ACTION_STYLE = { padding: '8px 14px', border: '1px solid var(--border)', background: 'var(--white)', color: 'var(--dark)', fontSize: 12, cursor: 'pointer' };
function getPaymentMethodLabel(method) {
  return PAYMENT_METHODS[method]?.label || '—';
}

function getOrderDisplayType(order) {
  return order?.user_id ? order.type : 'guest';
}

function getOrderItemSpecification(item) {
  return [
    item?.size,
    item?.variant_name,
    item?.variantName,
    item?.variant_size,
    item?.specification,
  ].map(value => String(value ?? '').trim()).find(Boolean) || '';
}

function getStatusFilter(status) {
  if (status === 'ready_for_pickup') return 'shipped';
  if (status === 'picked_up') return 'delivered';
  return status;
}

function matchesStatusFilter(order, filter) {
  if (filter === 'all') return order.status !== 'cancelled';
  if (filter === 'shipped') return ['shipped', 'ready_for_pickup'].includes(order.status);
  if (filter === 'delivered') return ['delivered', 'picked_up'].includes(order.status);
  return order.status === filter;
}

function canSelectOrder(order) {
  return order.orderSource !== 'historical_manual' && order.status !== 'cancelled';
}

function canSetOrderStatus(order, status) {
  return status === 'cancelled' || getOrderStatusOptions(order).includes(status);
}

function CvsDispatchIndicators({ order }) {
  const dispatch = order.cvsDispatch;
  if (!dispatch || ['returned', 'cancelled'].includes(order.status)) return null;
  const { boxCount, shippedCount, returnedCount, returnPending, hasException } = dispatch;
  return <>
    {shippedCount > 0 && shippedCount < boxCount && <span className="order-cvs-attention order-cvs-attention--partial">
      部分出貨 {shippedCount}／{boxCount}
    </span>}
    {returnPending ? <span className="order-cvs-attention">退件待點收</span>
      : returnedCount > 0 && <span className="order-cvs-attention">有箱退回</span>}
    {hasException && <span className="order-cvs-attention">配送異常</span>}
  </>;
}

function formatNotificationTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatPaymentTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function hasPaidOrderRecord(order) {
  return Boolean(
    order?.paidAt
    || order?.paymentState === 'paid'
    || order?.paymentAttempts?.some(attempt => attempt.payment_state === 'paid'),
  );
}

const NOTE_KINDS = {
  member: { title: '會員內部備註（僅後台可見）', label: '此會員有內部備註', color: 'var(--note-member)' },
  customer: { title: '顧客訂單備註', label: '此訂單有顧客備註', color: 'var(--note-customer)' },
};

const NOTE_ICON_PATHS = {
  // 人像：會員內部備註
  member: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></>,
  // 對話框：顧客訂單備註
  customer: <path d="M4 5h16v11H9l-5 4z" />,
};

function NoteTag({ kind, text }) {
  const config = NOTE_KINDS[kind];
  return (
    <span role="img" title={`${config.title}：${text}`} aria-label={config.label} style={{ display: 'inline-flex', marginLeft: 6, color: config.color, verticalAlign: 'middle' }}>
      <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {NOTE_ICON_PATHS[kind]}
      </svg>
    </span>
  );
}

function NoteBox({ kind, text }) {
  const config = NOTE_KINDS[kind];
  return (
    <div aria-label={config.title} style={{ marginBottom: 12, padding: '10px 12px', border: '1px solid var(--border)', borderLeft: `3px solid ${config.color}`, background: 'var(--off)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: config.color, marginBottom: 4 }}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{NOTE_ICON_PATHS[kind]}</svg>
        {config.title}
      </div>
      <div style={{ fontSize: 12, color: 'var(--dark)', lineHeight: 1.7, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</div>
    </div>
  );
}

function ReturnConfirmation({ order, trigger, onCancel, onConfirm }) {
  const cancelButton = useRef(null);
  const confirmButton = useRef(null);

  useEffect(() => {
    cancelButton.current?.focus();
    return () => trigger.focus({ preventScroll: true });
  }, [trigger]);

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      const next = event.target === cancelButton.current ? confirmButton : cancelButton;
      next.current?.focus();
    }
  }

  return createPortal(
    <div className="order-return-overlay">
      <section className="order-return-dialog" role="dialog" aria-modal="true"
        aria-labelledby="order-return-title" aria-describedby="order-return-description" onKeyDown={handleKeyDown}>
        <h2 id="order-return-title">確認將訂單標記為退貨？</h2>
        <div id="order-return-description">
          <p>訂單 {order.id}</p>
          {order.cvsDispatch?.returnPending && <p>請先確認所有退件均已點收並驗貨。</p>}
          <ul>
            <li>系統會回補此訂單已扣除的庫存。</li>
            <li>如有使用購物金，仍在原效期內的金額會退回會員帳戶。</li>
            {order.orderSource === 'admin_assisted' && <li>代客單標記退貨後，無法直接改回已出貨。</li>}
          </ul>
        </div>
        <div className="order-return-actions">
          <button ref={cancelButton} type="button" className="admin-secondary-btn" onClick={onCancel}>取消</button>
          <button ref={confirmButton} type="button" className="admin-primary-btn" onClick={onConfirm}>確認退貨</button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

const refundAttentionLabels = {
  pending: '重複收款・待退款',
  processing: '退款處理中',
  review: '退款待核對',
};

export default function Orders({ refreshVersion = 0, persistOrderPatch: persistOrderPatchRemote, onSaveInvoiceNumber, onDeleteCancelledOrder, onCancelHistoricalOrder, onAssignGuestOrder, defaultFilter = 'all', focusOrderId = '', backToMember = null, onOpenMember, onClearCrossLink, onCreateAssistedOrder, canWriteOrders = false, canConfirmPayments = false }) {
  const [assistedUrl,setAssistedUrl] = useState('');
  const [assistedRecord,setAssistedRecord] = useState(null);
  const [assistedError,setAssistedError] = useState('');
  useEffect(()=>{setAssistedUrl('');setAssistedError('');},[focusOrderId]);
  const [selected, setSelected] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [revision, setRevision] = useState(0);
  const [listRevision, setListRevision] = useState(0);
  const [pageIndex, setPageIndex] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [listState, setListState] = useState({});
  const [members, setMembers] = useState([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [actionOrderId, setActionOrderId] = useState('');
  const [pendingReturn, setPendingReturn] = useState(null);
  const [editingBulk, setEditingBulk] = useState(false);
  const [checkedOrderIds, setCheckedOrderIds] = useState([]);
  const [bulkTarget, setBulkTarget] = useState('');
  const [bulkConfirmation, setBulkConfirmation] = useState(null);
  const [bulkProgress, setBulkProgress] = useState(null);
  const [bulkResult, setBulkResult] = useState(null);
  const selectPageCheckbox = useRef(null);
  const detailRequest = useRef(0);
  const actionLock = useRef(false);
  const invalidateOrders = () => setRevision(value => value + 1);
  const openDetail = id => {
    if (id === selectedId) return;
    setSelected(null); setDetailError(''); setSelectedId(id);
  };
  async function persistOrderPatch(id, patch) {
    const result = await persistOrderPatchRemote(id, patch);
    invalidateOrders();
    return result;
  }

  useEffect(()=>{setAssistedUrl('');setAssistedError('');setAssistedRecord(null);},[selected?.id]);
  const [filter, setFilter] = useState(defaultFilter);
  const [stockFilter, setStockFilter] = useState('all');
  const [trackingInput, setTrackingInput] = useState('');
  const [batchTrackingInput, setBatchTrackingInput] = useState('');
  const [batchNotice, setBatchNotice] = useState('');
  const [batchShipping, setBatchShipping] = useState(false);
  const [invoiceNumberInput, setInvoiceNumberInput] = useState('');
  const [savingInvoiceNumber, setSavingInvoiceNumber] = useState(false);
  const [invoiceNotice, setInvoiceNotice] = useState('');
  const [pushing, setPushing] = useState(false);
  const [deletingOrder, setDeletingOrder] = useState(false);
  const [lineNotice, setLineNotice] = useState('');
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [assignmentNotice, setAssignmentNotice] = useState('');
  const [printOrder, setPrintOrder] = useState(null);
  const statusBusy = !!actionOrderId || !!bulkProgress;
  const bulkDisabled = statusBusy || !!pendingReturn || !!selectedId || searchInput.trim() !== search;
  const focusedOrderRef = useRef('');
  const closeDetails = usePanelHistory(!!selectedId, () => {
    setPendingReturn(null);
    detailRequest.current += 1; setSelected(null); setSelectedId(''); setDetailError(''); onClearCrossLink?.();
  });

  useEffect(() => {
    if (searchInput.trim() === search) return undefined;
    const timer = setTimeout(() => { setSearch(searchInput.trim()); setPageIndex(1); }, 250);
    return () => clearTimeout(timer);
  }, [searchInput, search]);

  const queryKey = JSON.stringify([pageIndex, filter, stockFilter, search, refreshVersion, revision, listRevision]);
  useEffect(() => {
    const controller = new AbortController();
    fetchAdminOrdersPage({ page: pageIndex, status: filter, inventory: stockFilter, search }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setListState({ key: queryKey, data }); })
      .catch(error => {
        if (!controller.signal.aborted) {
          console.error('orders page failed', error);
          setListState({ key: queryKey, error: '無法載入訂單列表，請重新載入。' });
        }
      });
    return () => controller.abort();
  }, [queryKey]);
  const pageData = listState.key === queryKey ? listState.data : null;
  const listError = listState.key === queryKey ? listState.error : '';
  const listLoading = !pageData && !listError;
  const orders = pageData?.orders || [];
  const selectableOrders = canWriteOrders ? orders.filter(canSelectOrder) : [];
  const showBulkControls = canWriteOrders && editingBulk;
  const checkedOrders = selectableOrders.filter(order => checkedOrderIds.includes(order.id));
  const allOrdersChecked = !!selectableOrders.length && checkedOrders.length === selectableOrders.length;
  const bulkStatuses = checkedOrders.length ? Object.keys(STATUS_MAP).filter(status =>
    checkedOrders.every(order => canSetOrderStatus(order, status))
    && checkedOrders.some(order => order.status !== status)) : [];

  useEffect(() => {
    setCheckedOrderIds([]);
    setBulkTarget('');
  }, [pageIndex, filter, stockFilter, searchInput]);

  useEffect(() => {
    if (!pageData) return;
    setCheckedOrderIds(ids => {
      const visible = ids.filter(id => pageData.orders.some(order => order.id === id && canSelectOrder(order)));
      return visible.length === ids.length ? ids : visible;
    });
  }, [pageData]);

  useEffect(() => {
    if (selectPageCheckbox.current) {
      selectPageCheckbox.current.indeterminate = checkedOrders.length > 0 && !allOrdersChecked;
    }
  }, [checkedOrders.length, allOrdersChecked]);

  useEffect(() => {
    if (!selectedId) return undefined;
    const controller = new AbortController();
    const request = ++detailRequest.current;
    setDetailLoading(true); setDetailError('');
    fetchAdminOrderDetail(selectedId, controller.signal, { includeStatusHistory: true }).then(order => {
      if (!controller.signal.aborted && request === detailRequest.current) setSelected(order);
    }).catch(error => {
      if (!controller.signal.aborted && request === detailRequest.current) {
        console.error('order detail failed', error);
        setDetailError(error.code === 'P0002' ? '訂單不存在或已刪除。' : '無法載入訂單詳情，請重新載入。');
      }
    }).finally(() => {
      if (!controller.signal.aborted && request === detailRequest.current) setDetailLoading(false);
    });
    return () => controller.abort();
  }, [selectedId, revision, refreshVersion]);

  async function loadAssistedRecord() {
    setAssistedUrl(''); setAssistedError(''); setAssistedRecord(null);
    try {
      const record = await getAssistedLink(selected.id);
      let actorEmail = '';
      if (onOpenMember && record.actor_user_id) {
        const { data } = await supabase.from('profiles').select('email').eq('id', record.actor_user_id).maybeSingle();
        actorEmail = data?.email || '';
      }
      setAssistedUrl(assistedLink(record)); setAssistedRecord({ ...record, actorEmail });
    } catch (error) { setAssistedError(error.message); }
  }

  async function openAssignment() {
    if (loadingMembers) return;
    setLoadingMembers(true); setLineNotice('');
    try { setMembers(await fetchOrderAssignmentMembers()); setAssignmentOpen(true); }
    catch { setLineNotice('無法載入會員選單，請稍後重試。'); }
    finally { setLoadingMembers(false); }
  }


  useEffect(() => {
    setTrackingInput(selected?.tracking || '');
    setBatchTrackingInput('');
    setBatchNotice('');
    setInvoiceNumberInput(selected?.invoiceNumber || '');
    setInvoiceNotice('');
    setAssignmentOpen(false);
    setAssignmentNotice('');
  }, [selected?.id]);

  async function saveInvoiceNumber() {
    if (!selected || !onSaveInvoiceNumber || savingInvoiceNumber) return;
    setSavingInvoiceNumber(true);
    setInvoiceNotice('');
    try {
      const normalizedInvoiceNumber = await onSaveInvoiceNumber(selected.id, invoiceNumberInput);
      invalidateOrders();
      setInvoiceNumberInput(normalizedInvoiceNumber || '');
      setSelected(current => current ? { ...current, invoiceNumber: normalizedInvoiceNumber || '' } : current);
      setInvoiceNotice(normalizedInvoiceNumber ? '發票號碼已儲存。' : '發票號碼已清除。');
    } catch (error) {
      const message = error?.message || '請稍後再試';
      setInvoiceNotice(/permission|required|42501/i.test(message)
        ? '目前帳號沒有修改發票號碼的權限。'
        : `發票號碼儲存失敗：${message}`);
    } finally {
      setSavingInvoiceNumber(false);
    }
  }

  useEffect(() => {
    setFilter(getStatusFilter(defaultFilter));
    setStockFilter('all');
    setSelected(null); setSelectedId(''); setPageIndex(1);
  }, [defaultFilter]);

  // Cross-links may refer to an order outside the current page or status filter.
  useEffect(() => {
    if (!focusOrderId || focusedOrderRef.current === focusOrderId) return;
    focusedOrderRef.current = focusOrderId;
    setSelected(null); setSelectedId(focusOrderId);
  }, [focusOrderId]);

  const showInventoryFilters = (pageData?.inventoryCounts.eligible || 0) > 0;
  const filtered = orders;
  const awaitingCount = pageData?.statusCounts.awaiting_confirm || 0;
  const unpaidCount = pageData?.statusCounts.unpaid || 0;
  const preorderCount = pageData?.inventoryCounts.backordered || 0;
  const inStockCount = pageData?.inventoryCounts.in_stock || 0;
  const selectedHasPaidRecord = hasPaidOrderRecord(selected);

  async function pushLineOrderNotice(order, type, extra = {}, report = setLineNotice) {
    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) {
      report('管理員登入狀態已失效，請重新登入後再試。');
      return { ok: false, channel: '', error: '管理員登入狀態已失效' };
    }
    const authorizedHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    };

    async function pushEmailOrderNotice(fallbackReason = '') {
      if (!order?.email) {
        report(fallbackReason || '此訂單沒有 Email，無法發送通知。');
        return { ok: false, channel: '', error: fallbackReason || '此訂單沒有 Email，無法發送通知。' };
      }
      const response = await fetch('/api/order-email', {
        method: 'POST',
        headers: authorizedHeaders,
        body: JSON.stringify({
          type,
          email: order.email,
          orderId: order.id,
          memberName: order.member,
          total: order.total,
          ...extra,
        }),
      }).catch(e => {
        report('Email 通知送出失敗：' + (e.message || '網路錯誤'));
        return null;
      });
      if (!response) return { ok: false, channel: 'email', error: 'Email 網路錯誤' };
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        report('Email 通知送出失敗：' + (body.error || `HTTP ${response.status}`));
        return { ok: false, channel: 'email', error: body.error || `HTTP ${response.status}` };
      }
      report(type === 'payment_paid' ? 'Email 付款完成通知已送出。' : 'Email 出貨通知已送出。');
      return { ok: true, channel: 'email', error: '' };
    }

    if (!order?.user_id) {
      return pushEmailOrderNotice('此訂單沒有綁定會員與 Email，無法發送通知。');
    }
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('line_user_id')
      .eq('id', order.user_id)
      .single();
    if (error) {
      return pushEmailOrderNotice('讀取會員 LINE 資料失敗，Email 通知也無法送出。');
    }
    if (!profile?.line_user_id) {
      return pushEmailOrderNotice('此會員沒有 LINE 綁定資料，且訂單沒有 Email，無法發送通知。');
    }
    const response = await fetch('/api/line-push', {
      method: 'POST',
      headers: authorizedHeaders,
      body: JSON.stringify({
        type,
        lineUserId: profile.line_user_id,
        orderId: order.id,
        memberName: order.member,
        total: order.total,
        ...extra,
      }),
    }).catch(e => {
      report('LINE 通知送出失敗，正在改寄 Email。');
      return null;
    });
    if (!response) {
      return pushEmailOrderNotice('LINE 通知因網路錯誤送出失敗，且訂單沒有 Email，無法發送備援通知。');
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      return pushEmailOrderNotice(`LINE 通知送出失敗（${body.error || `HTTP ${response.status}`}），且訂單沒有 Email，無法發送備援通知。`);
    }
    report(type === 'payment_paid' ? 'LINE 付款完成通知已送出。' : 'LINE 出貨通知已送出。');
    return { ok: true, channel: 'line', error: '' };
  }

  async function sendShipmentNotice(order, { force = false, report = setLineNotice, savePatch = persistOrderPatch } = {}) {
    if (!force && order.shipmentNotificationSentAt) {
      report(`出貨通知已於 ${formatNotificationTime(order.shipmentNotificationSentAt)} 發送；如需再次通知，請使用「重新發送」。`);
      return { ok: true };
    }

    const result = await pushLineOrderNotice(order, 'shipment', { tracking: order.tracking }, report);
    const patch = result.ok
      ? {
          shipment_notification_sent_at: new Date().toISOString(),
          shipment_notification_channel: result.channel,
          shipment_notification_error: null,
        }
      : {
          shipment_notification_error: result.error || 'LINE 與 Email 通知皆發送失敗',
        };

    try {
      await savePatch(order.id, patch);
      if (selected?.id === order.id) {
        setSelected(current => current?.id === order.id ? ({
          ...current,
          ...(result.ok ? {
            shipmentNotificationSentAt: patch.shipment_notification_sent_at,
            shipmentNotificationChannel: patch.shipment_notification_channel,
            shipmentNotificationError: '',
          } : {
            shipmentNotificationError: patch.shipment_notification_error,
          }),
        }) : current);
      }
    } catch (error) {
      const message = result.ok
        ? `通知已送出，但通知紀錄儲存失敗：${error?.message || '請稍後再試'}`
        : `通知失敗，且錯誤紀錄無法儲存：${error?.message || '請稍後再試'}`;
      report(message);
      return { ok: false, error: message };
    }
    return result;
  }

  async function resendShipmentNotice() {
    setPushing(true);
    try {
      await sendShipmentNotice(selected, { force: true });
    } finally {
      setPushing(false);
    }
  }

  function requestStatusChange(order, status, trigger) {
    if (status === 'returned') {
      setPendingReturn({ order, trigger });
      return;
    }
    updateStatus(order.id, status);
  }

  async function saveStatusChange(order, status, { tracking = '', bulk = false } = {}) {
    const isNewShipment = status === 'shipped' && order.status !== 'shipped';
    const isCvsPickup = order.fulfillmentMethod === 'cvs_pickup';
    if (isNewShipment && !isCvsPickup && !(tracking || order.tracking?.trim())) {
      throw new Error('請先輸入順豐托運單號，再確認出貨。');
    }
    const patch = {
      status,
      ...(status === 'shipped' && tracking && !isCvsPickup ? { tracking } : {}),
      ...(isNewShipment && (bulk || isCvsPickup) ? { shipped_at: new Date().toISOString() } : {}),
      ...(isNewShipment && bulk && !isCvsPickup ? { shipping_carrier: 'sf_express' } : {}),
    };

    if (canConfirmPayments && status === 'paid' && order.orderSource !== 'historical_manual') {
      const requirement = await rewardPaymentRequirement(order.id);
      if (requirement?.applicable && !requirement.confirmed) {
        if (!bulk && !window.confirm('請確認已實際收到此訂單的全額應付款項。確認後將保留收款金額、操作者及時間，是否確認收款？')) return null;
        await confirmRewardPayment(order.id);
      }
    }
    if (order.orderSource === 'historical_manual' && status === 'cancelled') {
      if (!onCancelHistoricalOrder) throw new Error('歷史訂單取消功能尚未啟用');
      await onCancelHistoricalOrder(order.id);
      invalidateOrders();
    } else if (bulk) {
      await persistOrderPatchRemote(order.id, patch, { expectedStatus: order.storedStatus });
    } else {
      await persistOrderPatch(order.id, patch);
    }
    return patch;
  }

  async function notifyStatusChange(order, patch, bulk = false) {
    const updated = { ...order, ...patch };
    const report = bulk ? () => {} : setLineNotice;
    if (patch.status === 'paid' && order.status !== 'paid') {
      return pushLineOrderNotice(updated, 'payment_paid', {}, report);
    }
    if (patch.status === 'shipped' && order.status !== 'shipped' && order.fulfillmentMethod !== 'cvs_pickup') {
      return sendShipmentNotice(updated, { report, savePatch: bulk ? persistOrderPatchRemote : persistOrderPatch });
    }
    return { ok: true };
  }

  async function updateStatus(id, status) {
    setLineNotice('');
    if (actionLock.current) return;
    actionLock.current = true;
    setActionOrderId(id);
    try {
      const order = selected?.id === id ? selected : await fetchAdminOrderDetail(id);
      const tracking = selected?.id === id ? trackingInput.trim() : '';
      let patch;
      try {
        patch = await saveStatusChange(order, status, { tracking });
      } catch (error) {
        setLineNotice('訂單狀態更新失敗：' + (error?.message || '請稍後再試'));
        return;
      }
      if (!patch) return;
      if (selected?.id === id) setSelected(s => s?.id === id ? { ...s, ...patch } : s);
      setStockFilter('all');
      setFilter(getStatusFilter(status));
      setPageIndex(1);
      await notifyStatusChange(order, patch);
      invalidateOrders();
    } catch (error) {
      setLineNotice('無法讀取訂單資料：' + (error?.message || '請稍後再試'));
    } finally {
      actionLock.current = false;
      setActionOrderId('');
    }
  }

  async function updateCheckedOrders(trackingNumbers) {
    if (!showBulkControls || !bulkConfirmation || actionLock.current) return;
    const { orders: targets, status } = bulkConfirmation;
    actionLock.current = true;
    setBulkConfirmation(null);
    setBulkResult(null);
    setCheckedOrderIds(targets.map(order => order.id));
    const completedIds = new Set();
    const result = { status, updated: 0, skipped: 0, failures: [], notificationIssues: [] };
    try {
      for (const [index, target] of targets.entries()) {
        setBulkProgress({ current: index + 1, total: targets.length });
        let order;
        let patch;
        try {
          order = await fetchAdminOrderDetail(target.id, undefined, { includeDiagnostics: false });
          if (order.status === status && order.orderSource !== 'historical_manual') {
            result.skipped += 1;
            completedIds.add(order.id);
            continue;
          }
          if (order.status !== target.status || !canSelectOrder(order) || !canSetOrderStatus(order, status)) {
            throw new Error('訂單目前狀態或可用操作已變更，請核對最新資料。');
          }
          patch = await saveStatusChange(order, status, { bulk: true, tracking: String(trackingNumbers.get(order.id) || '').trim() });
        } catch (error) {
          result.failures.push({ id: target.id, message: error?.message || '請核對最新狀態後再試。' });
          continue;
        }
        result.updated += 1;
        completedIds.add(order.id);
        try {
          const notice = await notifyStatusChange(order, patch, true);
          if (!notice.ok) result.notificationIssues.push({ id: order.id, message: notice.error });
        } catch (error) {
          result.notificationIssues.push({ id: order.id, message: error?.message || '請檢查通知紀錄。' });
        }
      }
    } finally {
      setCheckedOrderIds(ids => ids.filter(id => !completedIds.has(id)));
      setBulkProgress(null);
      setBulkResult(result);
      invalidateOrders();
      actionLock.current = false;
    }
  }

  async function permanentlyDeleteCancelledOrder() {
    if (!selected || selected.orderSource === 'historical_manual' || selected.status !== 'cancelled' || selectedHasPaidRecord || deletingOrder) return;
    const confirmed = confirm(
      `確定要永久刪除訂單「${selected.id}」嗎？\n\n訂單、付款嘗試與庫存配置等關聯紀錄會一併刪除，且無法復原。`,
    );
    if (!confirmed) return;

    setDeletingOrder(true);
    setLineNotice('');
    try {
      await onDeleteCancelledOrder(selected.id);
      invalidateOrders();
      closeDetails();
      setStockFilter('all');
      setFilter('cancelled');
      setPageIndex(1);
    } catch (error) {
      const message = error?.message || '請稍後再試';
      if (/paid order records/i.test(message)) {
        setLineNotice('此訂單曾付款，為保留帳務紀錄不可永久刪除。');
      } else if (/only cancelled orders/i.test(message)) {
        setLineNotice('只有已取消的訂單可以永久刪除，請重新整理後確認狀態。');
      } else if (/permission|required|42501/i.test(message)) {
        setLineNotice('目前帳號沒有刪除訂單的權限。');
      } else {
        setLineNotice(`刪除訂單失敗：${message}`);
      }
    } finally {
      setDeletingOrder(false);
    }
  }

  const batchShippableOrders = (selected?.shippingGroup?.orders || []).filter(
    groupOrder => ['paid', 'preparing'].includes(groupOrder.status),
  );
  const batchAlreadyShipped = (selected?.shippingGroup?.orders || []).filter(
    groupOrder => ['shipped', 'delivered', 'picked_up', 'ready_for_pickup'].includes(groupOrder.status),
  );
  const batchUnpaidCount = (selected?.shippingGroup?.orders || []).filter(
    groupOrder => ['awaiting_confirm', 'unpaid'].includes(groupOrder.status),
  ).length;

  async function shipBatch() {
    const groupId = selected?.shippingGroup?.id;
    const tracking = batchTrackingInput.trim();
    if (!groupId) return;
    if (!tracking) {
      setBatchNotice('請輸入順豐托運單號，再執行批次出貨。');
      return;
    }
    setBatchShipping(true);
    setBatchNotice('');
    try {
      const result = await shipShippingGroup(groupId, tracking);
      const noticeId = result.shippedOrderIds.includes(selected.id) ? selected.id : result.shippedOrderIds[0];
      // A combined-shipping member may have orders on another page.
      const noticeTarget = noticeId ? await fetchAdminOrderDetail(noticeId) : null;
      let noticeResult = { ok: false, channel: '', error: '找不到可通知的訂單' };
      if (noticeTarget) {
        // 一則通知涵蓋這次出貨的所有訂單
        noticeResult = await pushLineOrderNotice(
          { ...noticeTarget, tracking: result.tracking },
          'shipment',
          { tracking: result.tracking, orderIds: result.shippedOrderIds },
        );
      }
      const notifiedAt = new Date().toISOString();
      await Promise.all(result.shippedOrderIds.map(id => persistOrderPatch(
        id,
        noticeResult.ok
          ? {
              shipment_notification_sent_at: notifiedAt,
              shipment_notification_channel: noticeResult.channel,
              shipment_notification_error: null,
            }
          : { shipment_notification_error: noticeResult.error || '批次出貨通知發送失敗' },
      ).catch(() => null)));
      setBatchTrackingInput('');
      setStockFilter('all');
      invalidateOrders();
      setBatchNotice([
        `已批次出貨 ${result.shippedOrderIds.length} 張訂單`,
        result.skippedOrderIds.length ? `，跳過已出貨 ${result.skippedOrderIds.length} 張` : '',
        noticeResult.ok ? '，出貨通知已送出一則。' : `，但出貨通知發送失敗：${noticeResult.error || '請用重新發送補寄'}`,
      ].join(''));
    } catch (error) {
      setBatchNotice(error?.message || '批次出貨失敗，請稍後再試。');
    } finally {
      setBatchShipping(false);
    }
  }

  async function confirmShipment() {
    const id = selected.id;
    const tracking = trackingInput.trim();
    if (!tracking) {
      setLineNotice('請輸入順豐托運單號，再確認出貨。');
      return;
    }
    setPushing(true);
    setLineNotice('');
    const newStatus = ['paid', 'preparing'].includes(selected.status) ? 'shipped' : selected.status;
    const isNewShipment = newStatus === 'shipped' && selected.status !== 'shipped';
    try {
      const shipmentPatch = {
        status: newStatus,
        tracking,
        shipping_carrier: 'sf_express',
        ...(isNewShipment ? { shipped_at: new Date().toISOString() } : {}),
      };
      await persistOrderPatch(id, shipmentPatch);
      const shipmentOrder = {
        ...selected,
        status: newStatus,
        tracking,
        shippingCarrier: 'sf_express',
        ...(isNewShipment ? { shippedAt: shipmentPatch.shipped_at } : {}),
      };
      setSelected(shipmentOrder);
      setStockFilter('all');
      setFilter(getStatusFilter(newStatus));
      setPageIndex(1);
      if (isNewShipment) {
        await sendShipmentNotice(shipmentOrder);
      }
    } catch (error) {
      setLineNotice('出貨資料儲存失敗：' + (error?.message || '請稍後再試'));
    } finally {
      setPushing(false);
    }
  }

  return (
    <div className={'detail-grid' + (selectedId ? '' : ' no-panel')}>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
          <h1 style={{ fontFamily: 'var(--font-d)', fontSize: 28, fontWeight: 400 }}>訂單管理</h1>
          {onCreateAssistedOrder&&<button type="button" onClick={onCreateAssistedOrder} style={{padding:'10px 24px',background:'var(--dark)',color:'var(--white)',border:'none',fontSize:12,letterSpacing:'0.1em',cursor:'pointer'}}>+ 新增代客訂單</button>}
        </div>
          <div aria-label="訂單狀態篩選" style={{ display: 'flex', gap: 0, border: '1px solid var(--border)', background: 'var(--white)', flexWrap: 'wrap', width:'fit-content', marginBottom:16 }}>
            {[['all','全部'], ['awaiting_confirm','等待匯款'], ['unpaid','未付款'], ['paid','已付款'], ['preparing','備貨中'], ['shipped','已出貨'], ['delivered','已到貨'], ['returned','退貨'], ['cancelled','已取消']].map(([val, label]) => (
              <button key={val} aria-pressed={filter === val} disabled={!!bulkProgress} onClick={() => { setFilter(val); setStockFilter('all'); setPageIndex(1); }} style={{
                padding: '8px 16px', border: 'none', fontSize: 12, letterSpacing: '0.04em',
                background: filter === val ? 'var(--dark)' : 'transparent',
                color: filter === val ? '#fff' : 'var(--mid)',
                cursor: 'pointer', transition: 'all 0.15s', position: 'relative',
                display: 'flex', alignItems: 'center', gap: 6,
              }}>
                {label}
                {val === 'awaiting_confirm' && awaitingCount > 0 && (
                  <span className="admin-filter-count-badge">{awaitingCount}</span>
                )}
                {val === 'unpaid' && unpaidCount > 0 && (
                  <span style={{
                    background: 'oklch(0.65 0.18 50)', color: '#fff', fontSize: 10, fontWeight: 600,
                    minWidth: 18, height: 18, borderRadius: 9, padding: '0 6px',
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
                  }}>{unpaidCount}</span>
                )}
              </button>
            ))}
          </div>
        <div className="order-search-toolbar">
          <input aria-label="搜尋訂單" type="search" maxLength={200} value={searchInput} disabled={!!bulkProgress}
            onChange={event => setSearchInput(event.target.value)} placeholder="搜尋訂單編號、訂購人、Email、電話或托運單號"
            style={{ width: '100%', maxWidth: 520, padding: '10px 12px', border: '1px solid var(--border)', fontSize: 13, background: 'var(--white)' }} />
          {(showBulkControls || selectableOrders.length > 0) && (
            <button type="button" className="admin-secondary-btn" aria-expanded={showBulkControls} disabled={bulkDisabled}
              onClick={() => {
                if (editingBulk) {
                  setCheckedOrderIds([]);
                  setBulkTarget('');
                }
                setEditingBulk(!editingBulk);
              }}>
              {showBulkControls ? '結束編輯' : '批次編輯'}
            </button>
          )}
        </div>
        {listLoading && <div className="admin-message" role="status" style={{ marginBottom: 12 }}>載入訂單列表中…</div>}
        {listError && <div className="admin-message admin-message--error" role="alert" style={{ marginBottom: 12 }}>{listError} <button type="button" style={ORDER_ACTION_STYLE} onClick={invalidateOrders}>重新載入列表</button></div>}
        {lineNotice && !selectedId && <div className="admin-message" role="status" style={{ marginBottom: 12 }}>{lineNotice}</div>}
        {/* 只有已進入庫存配置流程的訂單才顯示庫存篩選。 */}
        {showInventoryFilters && <div style={{ display: 'flex', gap: 0, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: 'var(--mid)', letterSpacing: '0.08em', marginRight: 10, whiteSpace: 'nowrap' }}>庫存狀態</span>
          {[['all', '全部'], ['in_stock', '現貨'], ['backordered', '含待補']].map(([val, label]) => {
            const count = val === 'in_stock' ? inStockCount
              : val === 'backordered' ? preorderCount : null;
            return (
              <button key={val} disabled={!!bulkProgress} onClick={() => { setStockFilter(val); setPageIndex(1); }} style={{
                padding: '6px 14px', border: '1px solid var(--border)', borderRight: 'none', fontSize: 11,
                background: stockFilter === val ? 'var(--dark)' : 'var(--white)',
                color: stockFilter === val ? '#fff' : 'var(--mid)',
                cursor: 'pointer', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: 5,
                ...(val === 'backordered' ? { borderRight: '1px solid var(--border)' } : {}),
              }}>
                {label}
                {count != null && count > 0 && (
                  <span style={{
                    background: val === 'backordered' ? 'var(--gold)' : val === 'in_stock' ? 'var(--green)' : 'var(--mid)', color: '#fff',
                    fontSize: 10, fontWeight: 600, minWidth: 16, height: 16, borderRadius: 8,
                    padding: '0 4px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  }}>{count}</span>
                )}
              </button>
            );
          })}
        </div>}

        {bulkResult && <div className="admin-message order-bulk-result" role="status">
          <p>更新為「{STATUS_MAP[bulkResult.status].label}」：成功 {bulkResult.updated} 筆，失敗 {bulkResult.failures.length} 筆
            {bulkResult.skipped > 0 && `，${bulkResult.skipped} 筆已是目標狀態`}。</p>
          {bulkResult.failures.length > 0 && <ul>
            {bulkResult.failures.map(({ id, message }) => <li key={id}>{id}：{message}</li>)}
          </ul>}
          {bulkResult.notificationIssues.length > 0 && <>
            <p>以下訂單已更新，通知需查核：</p>
            <ul>{bulkResult.notificationIssues.map(({ id, message }) => <li key={id}>{id}：{message}</li>)}</ul>
          </>}
        </div>}
        {!!bulkProgress && <div className="admin-message order-bulk-result" role="status">
          正在處理第 {bulkProgress.current} / {bulkProgress.total} 筆訂單…
        </div>}
        {showBulkControls && selectableOrders.length > 0 && <div className="order-bulk-toolbar" role="group" aria-label="訂單批次操作">
          <label className="order-bulk-select-page">
            <input type="checkbox" ref={selectPageCheckbox} checked={allOrdersChecked} disabled={bulkDisabled}
              onChange={event => setCheckedOrderIds(event.target.checked ? selectableOrders.map(order => order.id) : [])} />
            全選本頁
          </label>
          <span>已選 {checkedOrders.length} 筆</span>
          <div className="order-bulk-actions">
            <select aria-label="批次目標狀態" value={bulkStatuses.includes(bulkTarget) ? bulkTarget : ''}
              disabled={bulkDisabled || !bulkStatuses.length} onChange={event => setBulkTarget(event.target.value)}>
              <option value="">選擇訂單狀態</option>
              {bulkStatuses.map(status => <option key={status} value={status}>{STATUS_MAP[status].label}</option>)}
            </select>
            <button type="button" className="admin-primary-btn" disabled={bulkDisabled || !bulkStatuses.includes(bulkTarget)}
              onClick={() => setBulkConfirmation({ status: bulkTarget, orders: checkedOrders.filter(order => order.status !== bulkTarget) })}>
              批次更新
            </button>
          </div>
        </div>}

        <div className="table-scroll" style={{ background: 'var(--white)', border: '1px solid var(--border)' }}>
          <table className="responsive-admin-table admin-orders-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', background: 'var(--off)' }}>
                {['訂單編號', '訂購人', '類型', '金額', '付款方式', '付款狀態', '庫存', '訂單狀態', '日期'].map(h => (
                  <th key={h} style={{ padding: '12px 14px', textAlign: 'left', fontSize: 11, color: 'var(--mid)', fontWeight: 400, letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!listLoading && !listError && filtered.length === 0 && (
                <tr>
                  <td colSpan={9} style={{ padding: '40px', textAlign: 'center', color: 'var(--mid)', fontSize: 13 }}>目前沒有訂單</td>
                </tr>
              )}
              {filtered.map(o => (
                <tr key={o.id} onClick={() => { if (!bulkProgress) openDetail(o.id); }} style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer', background: selectedId === o.id ? 'var(--off)' : 'transparent', transition: 'background 0.1s' }}
                onMouseEnter={e => { if (selectedId !== o.id) e.currentTarget.style.background = 'var(--off)'; }}
                onMouseLeave={e => { if (selectedId !== o.id) e.currentTarget.style.background = 'transparent'; }}>
                  <td data-label="訂單編號" style={{ padding: '13px 14px', fontSize: 12, fontWeight: 500, color: 'var(--dark)', whiteSpace: 'nowrap' }}>
                    {showBulkControls && canSelectOrder(o) && <label className="order-bulk-checkbox" onClick={event => event.stopPropagation()}>
                      <input type="checkbox" aria-label={`選取訂單 ${o.id}`} checked={checkedOrderIds.includes(o.id)} disabled={bulkDisabled}
                        onChange={event => {
                          const checked = event.target.checked;
                          setCheckedOrderIds(ids => checked ? [...ids, o.id] : ids.filter(id => id !== o.id));
                        }} />
                    </label>}
                    {o.id}
                  </td>
                  <td data-label="訂購人" style={{ padding: '13px 14px', fontSize: 13 }}>
                    {o.member}
                    {o.user_id && o.memberNote && (
                      <NoteTag kind="member" text={o.memberNote} />
                    )}
                    {o.note && <NoteTag kind="customer" text={o.note} />}
                  </td>
                  <td data-label="類型" style={{ padding: '13px 14px' }}>
                    <div style={{ display:'inline-flex', flexDirection:'column', alignItems:'flex-start' }}>
                      <TypeBadge type={getOrderDisplayType(o)} />
                      {o.orderSource === 'historical_manual' && <span style={{ marginTop:5, marginLeft:10, fontSize:10, color:'var(--green)', whiteSpace:'nowrap' }}>歷史補登</span>}
                      {o.fulfillmentMethod === 'onsite_pickup' && <span className="order-pickup-label" style={{ marginTop:5, marginLeft:10, fontSize:10, color:'var(--gold)', whiteSpace:'nowrap' }}>客訂自取</span>}
                    </div>
                  </td>
                  <td data-label="金額" style={{ padding: '13px 14px', fontSize: 13, fontWeight: 500 }}>NT$ {o.total.toLocaleString()}</td>
                  <td data-label="付款方式" style={{ padding: '13px 14px', fontSize: 12, color: o.paymentMethod ? 'var(--dark)' : 'var(--light)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                    {o.orderSource === 'historical_manual' ? '不適用' : getPaymentMethodLabel(o.paymentMethod)}
                  </td>
                  <td data-label="付款狀態" style={{ padding: '13px 14px' }}>
                    {o.orderSource === 'historical_manual' ? <span style={{ fontSize:11, color:'var(--mid)' }}>不適用</span> : <>
                      <PaymentStateBadge state={o.paymentState} />
                      {o.refundAttention && <span className="order-refund-attention" data-state={o.refundAttention}>
                        {refundAttentionLabels[o.refundAttention]}
                      </span>}
                    </>}
                  </td>
                  <td data-label="庫存" style={{ padding: '13px 14px' }}>
                    {getOrderInventoryState(o) === 'backordered' && <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--gold)', background: 'oklch(0.82 0.12 80 / 0.12)', padding: '3px 8px', whiteSpace: 'nowrap' }}>含待補</span>}
                    {getOrderInventoryState(o) === 'in_stock' && <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--green)', background: 'oklch(0.65 0.18 145 / 0.10)', padding: '3px 8px', whiteSpace: 'nowrap' }}>現貨</span>}
                  </td>
                  <td data-label="訂單狀態" style={{ padding: '13px 14px' }}>
                    {o.orderSource === 'historical_manual'
                      ? <span style={{ fontSize:11, color:o.status === 'cancelled' ? 'var(--mid)' : 'var(--green)', fontWeight:500 }}>{o.status === 'cancelled' ? '已取消' : '已完成'}</span>
                      : <StatusSelect disabled={statusBusy || listLoading} status={o.status} paymentMethod={o.paymentMethod} fulfillmentMethod={o.fulfillmentMethod} cvsDispatch={o.cvsDispatch} onChange={(status, trigger) => requestStatusChange(o, status, trigger)} />}
                    <CvsDispatchIndicators order={o} />
                  </td>
                  <td data-label="日期" style={{ padding: '13px 14px', fontSize: 12, color: 'var(--mid)', whiteSpace: 'nowrap' }}>{o.date}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pageData && <nav aria-label="訂單分頁" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 16, fontSize: 12 }}>
          <span>共 {pageData.total} 筆 · 第 {pageData.page} / {Math.max(1, Math.ceil(pageData.total / ADMIN_ORDER_PAGE_SIZE))} 頁</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" disabled={!!bulkProgress || pageData.page <= 1} style={{ ...ORDER_ACTION_STYLE, opacity: pageData.page <= 1 ? 0.45 : 1 }} onClick={() => setPageIndex(pageData.page - 1)}>上一頁</button>
            <button type="button" disabled={!!bulkProgress || pageData.page * ADMIN_ORDER_PAGE_SIZE >= pageData.total} style={{ ...ORDER_ACTION_STYLE, opacity: pageData.page * ADMIN_ORDER_PAGE_SIZE >= pageData.total ? 0.45 : 1 }} onClick={() => setPageIndex(pageData.page + 1)}>下一頁</button>
          </div>
        </nav>}
      </div>

      {/* Keep the drawer mounted while its detail request resolves. */}
      {selectedId && (
        <>
        <button type="button" className="detail-panel-backdrop" aria-label="關閉訂單詳情" onClick={closeDetails} />
        <div className="detail-panel" role="dialog" aria-modal="true" aria-label="訂單詳情" style={{ background: 'var(--white)', border: '1px solid var(--border)', padding: '24px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
            <div><button type="button" className={selected ? 'detail-panel-mobile-back' : undefined} style={selected ? undefined : ORDER_ACTION_STYLE} onClick={closeDetails}>← 返回</button><h3 style={{ fontSize: 15, fontWeight: 500 }}>訂單詳情</h3></div>
            <button type="button" className="hide-mobile" aria-label="關閉訂單詳情" onClick={closeDetails} style={{ background: 'none', border: 'none', fontSize: 18, color: 'var(--mid)', cursor: 'pointer', lineHeight: 1 }}>×</button>
          </div>
          {(!selected || detailLoading) && !detailError && <div className="admin-message" role="status">{selected ? '更新訂單詳情中…' : '載入訂單詳情中…'}</div>}
          {detailError && <div className="admin-message admin-message--error" role="alert">{detailError} <button type="button" style={ORDER_ACTION_STYLE} onClick={invalidateOrders}>重新載入詳情</button></div>}
          {selected && <fieldset disabled={detailLoading || !!detailError || statusBusy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          {backToMember && selected.user_id === backToMember.id && (
            <button type="button" onClick={() => onOpenMember?.(backToMember.id, '')} style={{ background: 'none', border: 'none', padding: 0, marginBottom: 14, fontSize: 12, color: 'var(--blue)', cursor: 'pointer' }}>← 回到會員 {backToMember.name || ''}</button>
          )}
          <div style={{ display:'flex', alignItems:'flex-end', justifyContent:'space-between', gap:12, marginBottom:16 }}>
            <div style={{ minWidth:0 }}>
              <div style={{ fontSize: 12, color: 'var(--mid)', marginBottom: 4 }}>訂單編號</div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--dark)', overflowWrap:'anywhere' }}>{selected.id}</div>
            </div>
            <button type="button" onClick={() => setPrintOrder(selected)} style={{ flex:'0 0 auto', padding:'8px 12px', border:'1px solid var(--dark)', background:'var(--white)', color:'var(--dark)', fontSize:11, whiteSpace:'nowrap' }}>列印訂單</button>
          </div>
          {selected.orderSource !== 'historical_manual' && <StorefrontPaymentFollowups key={'refunds:'+selected.id}
            orderId={selected.id} revision={revision} refreshVersion={refreshVersion}
            canRecord={canConfirmPayments} openOrder={openDetail} onRefundSaved={() => setListRevision(value => value + 1)} />}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 20 }}>
            <div><div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 4 }}>訂購人</div>{selected.user_id && onOpenMember && selected.linkedMemberExists
              ? <button type="button" onClick={() => onOpenMember(selected.user_id, selected.id)} style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: 'var(--blue)', textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer', textAlign: 'left' }}>{selected.member}</button>
              : <div style={{ fontSize: 13 }}>{selected.member}</div>}</div>
            <div><div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 4 }}>{selected.orderSource === 'historical_manual' ? '歷史交易日期' : '日期'}</div><div style={{ fontSize: 13 }}>{selected.transactionDate || selected.date}</div></div>
            <div><div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 4 }}>類型</div><TypeBadge type={getOrderDisplayType(selected)} /></div>
            <div><div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 4 }}>來源</div><div style={{ fontSize: 13 }}>{selected.orderSource === 'historical_manual' ? '歷史補登' : selected.orderSource === 'admin_assisted' ? '管理員代客開單' : '網站訂單'}</div></div>
          </div>

          {selected.user_id && selected.memberNote && (
            <NoteBox kind="member" text={selected.memberNote} />
          )}
          {selected.note && <NoteBox kind="customer" text={selected.note} />}
          {selected.orderSource==='admin_assisted'&&onCreateAssistedOrder&&<div style={{marginBottom:16}}>
            <button type="button" style={{padding:'9px 12px',border:'1px solid var(--dark)',background:'var(--white)',color:'var(--dark)',fontSize:12,lineHeight:1.6,maxWidth:'100%',textAlign:'left',cursor:'pointer'}} onClick={loadAssistedRecord}>取得客戶付款連結／開單紀錄</button>
            {assistedUrl&&<input aria-label="客戶付款連結" readOnly value={assistedUrl} style={{width:'100%',padding:'10px 12px',marginTop:8,border:'1px solid var(--border)',background:'var(--white)',color:'var(--dark)',fontSize:12,borderRadius:0}}/>}
            {assistedError&&<p role="alert" style={{fontSize:12,color:'var(--red)',lineHeight:1.7,marginTop:8}}>{assistedError}</p>}
            {assistedRecord&&<details style={{fontSize:12,marginTop:10,lineHeight:1.7,overflowWrap:'anywhere'}}><summary style={{fontSize:11,color:'var(--dark)',cursor:'pointer'}}>內部開單紀錄（不提供客戶）</summary>
              <p>建立時間：{new Date(assistedRecord.created_at).toLocaleString('zh-TW')}</p>
              <p>建立者：{assistedRecord.actorEmail||assistedRecord.actor_user_id}</p>
              {assistedRecord.minimum_reason&&<p>最低訂購額例外：{assistedRecord.minimum_reason}</p>}
              {assistedRecord.shipping_reason&&<p>運費異動原因：{assistedRecord.shipping_reason}</p>}
              {assistedRecord.pricing_context?.map(line=><p key={line.variant_id}>規格 #{line.variant_id}：適用價格 NT${Number(line.suggested_unit_price).toLocaleString()} → 成交單價 NT${Number(line.final_unit_price).toLocaleString()}</p>)}
            </details>}
            <p style={{fontSize:11,color:'var(--mid)',lineHeight:1.7,marginTop:8}}>成立後資料鎖定；需改價或改收件資訊請先確認付款結果，再取消重建。</p>
          </div>}
          {selected.orderSource === 'historical_manual' && selected.adminNote && (
            <div style={{ marginBottom:12, padding:'10px 12px', border:'1px solid var(--border)', borderLeft:'3px solid var(--green)', background:'var(--off)' }}>
              <div style={{ fontSize:11, color:'var(--green)', marginBottom:4 }}>歷史補登內部備註（僅後台可見）</div>
              <div style={{ fontSize:12, lineHeight:1.7, whiteSpace:'pre-wrap', overflowWrap:'anywhere' }}>{selected.adminNote}</div>
            </div>
          )}
          {!selected.user_id && selected.orderSource!=='admin_assisted' && onAssignGuestOrder && (
            <div style={{ marginBottom: 20, padding: '12px', border: '1px solid var(--border)', background: 'var(--off)' }}>
              <div style={{ fontSize: 11, color: 'var(--mid)', lineHeight: 1.6, marginBottom: 9 }}>此訂單尚未綁定會員。確認訂購人身分後，可將訂單歸戶至既有會員。</div>
              <button type="button" disabled={loadingMembers} onClick={openAssignment} style={{ width: '100%', padding: '9px 12px', border: '1px solid var(--dark)', background: 'var(--white)', color: 'var(--dark)', cursor: 'pointer', fontSize: 12 }}>歸戶至會員</button>
            </div>
          )}
          {assignmentNotice && <div style={{ marginBottom: 16, padding: '10px 12px', border: '1px solid var(--border)', background: 'var(--off)', color: 'var(--green)', fontSize: 12 }}>{assignmentNotice}</div>}

          {/* 狀態下拉 */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 6 }}>訂單狀態</div>
            {selected.orderSource === 'historical_manual'
              ? <span style={{ display:'inline-block', padding:'7px 12px', color:selected.status === 'cancelled' ? 'var(--mid)' : 'var(--green)', border:'1px solid var(--border)', fontSize:12 }}>{selected.status === 'cancelled' ? '已取消' : '已完成'}</span>
              : <StatusSelect status={selected.status} paymentMethod={selected.paymentMethod} fulfillmentMethod={selected.fulfillmentMethod} cvsDispatch={selected.cvsDispatch} onChange={(status, trigger) => requestStatusChange(selected, status, trigger)} size="lg" />}
          </div>

          {selected.orderSource !== 'historical_manual' && <details key={selected.id} className="order-payment-details">
            <summary className="order-payment-summary">
              <span>付款狀態</span>
              <PaymentStateBadge state={selected.paymentState} />
            </summary>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px 12px', marginTop:10, fontSize:11, color:'var(--dark)' }}>
              <div>付款方式：{getPaymentMethodLabel(selected.paymentMethod)}</div>
              <div>付款嘗試：{selected.paymentAttemptCount || 0} 次</div>
              <div style={{ gridColumn:'1 / -1' }}>最後更新：{formatPaymentTime(selected.paymentUpdatedAt)}</div>
              {selected.providerStatus && <div style={{ gridColumn:'1 / -1' }}>金流狀態：{selected.providerStatus}</div>}
              {selected.providerDescription && <div style={{ gridColumn:'1 / -1', lineHeight:1.6, overflowWrap:'anywhere' }}>金流說明：{selected.providerDescription}</div>}
            </div>
            <PaymentDiagnostics order={selected} />
            {selected.paymentAttempts.length > 0 && (
              <details style={{ marginTop:12 }}>
                <summary style={{ fontSize:11, color:'var(--dark)', cursor:'pointer' }}>查看付款嘗試紀錄</summary>
                <div style={{ display:'grid', gap:8, marginTop:10 }}>
                  {[...selected.paymentAttempts].reverse().map(attempt => (
                    <div key={`${selected.id}-${attempt.attempt_no}`} style={{ borderTop:'1px solid var(--border)', paddingTop:8, fontSize:11, color:'var(--dark)', lineHeight:1.65 }}>
                      <div style={{ display:'flex', justifyContent:'space-between', gap:10 }}>
                        <strong>第 {attempt.attempt_no} 次</strong>
                        <span>{getPaymentStateLabel(attempt.payment_state)}</span>
                      </div>
                      <div>{getPaymentMethodLabel(attempt.payment_method)} · {formatPaymentTime(attempt.updated_at || attempt.created_at)}</div>
                      {attempt.provider_status && <div>金流狀態：{attempt.provider_status}</div>}
                      {attempt.provider_description && <div style={{ overflowWrap:'anywhere' }}>金流說明：{attempt.provider_description}</div>}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </details>}

          {selected.phone && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 4 }}>聯絡電話</div>
              <div style={{ fontSize: 13, color: 'var(--dark)' }}>{selected.phone}</div>
            </div>
          )}
          {selected.orderSource !== 'historical_manual' && <div style={{ border:'1px solid var(--border)', background:'var(--off)', padding:'14px', marginBottom:16 }}>
            <div style={{ fontSize:11, color:'var(--mid)', letterSpacing:'0.08em', marginBottom:10 }}>發票資訊</div>
            <div style={{ display:'grid', gridTemplateColumns:'82px minmax(0, 1fr)', gap:'7px 10px', fontSize:12, marginBottom:12 }}>
              <span style={{ color:'var(--mid)' }}>發票類型</span>
              <span>{selected.invoiceType === 'company' ? '公司' : selected.invoiceType === 'personal' ? '個人' : '未記錄'}</span>
              {selected.invoiceType === 'company' && <>
                <span style={{ color:'var(--mid)' }}>公司抬頭</span>
                <span style={{ overflowWrap:'anywhere' }}>{selected.invoiceCompanyName || '—'}</span>
                <span style={{ color:'var(--mid)' }}>統一編號</span>
                <span>{selected.invoiceTaxId || '—'}</span>
              </>}
            </div>
            {onSaveInvoiceNumber && (
              <div>
                <label htmlFor="admin-order-invoice-number" style={{ display:'block', fontSize:11, color:'var(--mid)', marginBottom:6 }}>發票號碼</label>
                <div style={{ display:'flex', gap:8 }}>
                  <input id="admin-order-invoice-number" value={invoiceNumberInput} maxLength={40} onChange={event => { setInvoiceNumberInput(event.target.value.toUpperCase()); setInvoiceNotice(''); }} placeholder="例如 AB12345678"
                    style={{ flex:1, minWidth:0, padding:'8px 10px', border:'1px solid var(--border)', fontSize:12, outline:'none', background:'var(--white)', textTransform:'uppercase' }} />
                  <button type="button" onClick={saveInvoiceNumber} disabled={savingInvoiceNumber}
                    style={{ padding:'8px 12px', background:'var(--dark)', color:'#fff', border:'none', fontSize:11, whiteSpace:'nowrap', cursor:savingInvoiceNumber ? 'wait' : 'pointer', opacity:savingInvoiceNumber ? 0.55 : 1 }}>
                    {savingInvoiceNumber ? '儲存中…' : '儲存'}
                  </button>
                </div>
                {invoiceNotice && <div role="status" style={{ marginTop:7, fontSize:11, lineHeight:1.6, color:invoiceNotice.includes('失敗') || invoiceNotice.includes('沒有') ? 'var(--red)' : 'var(--green)' }}>{invoiceNotice}</div>}
              </div>
            )}
          </div>}
          {selected.shippingGroup && (
            <div data-testid="admin-combined-shipping" style={{ border:'1px solid var(--border)', background:'var(--off)', padding:'14px', marginBottom:16 }}>
              <div style={{ display:'flex', justifyContent:'space-between', gap:12, alignItems:'flex-start', marginBottom:10 }}>
                <div>
                  <div style={{ fontSize:11, color:'var(--mid)', letterSpacing:'0.08em' }}>合併出貨</div>
                  <div style={{ marginTop:4, fontSize:12, fontWeight:600 }}>批次 #{String(selected.shippingGroup.id).slice(0, 8).toUpperCase()}</div>
                </div>
                <span style={{ fontSize:10, color:selected.shippingGroup.status === 'open' ? 'var(--green)' : 'var(--mid)' }}>
                  {selected.shippingGroup.status === 'open' ? '可追加' : '已鎖定'}
                </span>
              </div>
              {selected.shippingGroup.pendingOrderCount > 0 && (
                <div role="alert" style={{ border:'1px solid var(--gold)', color:'var(--gold)', padding:'8px 10px', marginBottom:10, fontSize:11, lineHeight:1.6 }}>
                  此批次仍有 {selected.shippingGroup.pendingOrderCount} 張未付款訂單；可繼續備貨，但請留意後續付款結果。
                </div>
              )}
              {(selected.shippingGroup.requires_manual_review || selected.shippingGroup.below_minimum_warning) && (
                <div role="alert" style={{ border:'1px solid var(--red)', color:'var(--red)', padding:'8px 10px', marginBottom:10, fontSize:11, lineHeight:1.6 }}>
                  {selected.shippingGroup.requires_manual_review
                    ? `此批次曾達免運並退回購物金，目前取消後有效商品金額為 NT$ ${selected.shippingGroup.effectiveTotal.toLocaleString()}，已低於免運門檻，請人工確認。`
                    : `此批次取消後有效商品金額為 NT$ ${selected.shippingGroup.effectiveTotal.toLocaleString()}，低於最低出貨門檻，請人工確認。`}
                </div>
              )}
              <div style={{ display:'grid', gridTemplateColumns:'auto 1fr', gap:'6px 12px', fontSize:11, marginBottom:10 }}>
                <span style={{ color:'var(--mid)' }}>本單類型</span><strong>{selected.id === selected.shippingGroup.original_order_id ? '首張訂單' : '追加訂單'}</strong>
                <span style={{ color:'var(--mid)' }}>累積商品金額</span><strong>NT$ {selected.shippingGroup.effectiveTotal.toLocaleString()}</strong>
                <span style={{ color:'var(--mid)' }}>免運</span><span>{selected.shippingGroup.free_shipping ? '已達成' : '尚未達成'}</span>
                <span style={{ color:'var(--mid)' }}>原運費</span><span>NT$ {selected.shippingGroup.originalShippingAmount.toLocaleString()}</span>
                <span style={{ color:'var(--mid)' }}>運費退回</span><span>{selected.shippingGroup.shipping_refunded ? `已退購物金 NT$ ${selected.shippingGroup.originalShippingAmount.toLocaleString()}` : '尚未退回'}</span>
              </div>
              {batchAlreadyShipped.length > 0 && (
                <div style={{ fontSize:10, color:'var(--mid)', marginBottom:8, lineHeight:1.6 }}>
                  此批次已有 {batchAlreadyShipped.length} 張單獨出貨，批次出貨只會處理剩下的訂單。
                </div>
              )}
              <div style={{ borderTop:'1px solid var(--border)', paddingTop:10, marginBottom:10 }}>
                <div style={{ fontSize:11, color:'var(--mid)', marginBottom:6 }}>批次出貨（{batchShippableOrders.length} 張可出貨）</div>
                <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                  <input
                    aria-label="批次順豐托運單號"
                    value={batchTrackingInput}
                    onChange={event => { setBatchTrackingInput(event.target.value); if (batchNotice) setBatchNotice(''); }}
                    placeholder="順豐托運單號"
                    disabled={batchShipping}
                    style={{ flex:'1 1 160px', minWidth:0, border:'1px solid var(--border)', padding:'7px 9px', fontSize:12, background:'#fff' }}
                  />
                  <button
                    type="button"
                    onClick={shipBatch}
                    disabled={batchShipping || batchShippableOrders.length === 0 || batchUnpaidCount > 0}
                    title={batchUnpaidCount > 0 ? '此批次還有未付款訂單' : ''}
                    style={{ background:'var(--dark)', color:'#fff', border:'none', padding:'7px 16px', fontSize:12, cursor: batchShipping || batchShippableOrders.length === 0 || batchUnpaidCount > 0 ? 'not-allowed' : 'pointer', opacity: batchShippableOrders.length === 0 || batchUnpaidCount > 0 ? 0.5 : 1 }}
                  >{batchShipping ? '出貨中…' : '批次出貨'}</button>
                </div>
                {batchUnpaidCount > 0 && (
                  <div style={{ fontSize:10, color:'var(--gold)', marginTop:6, lineHeight:1.6 }}>
                    此批次還有 {batchUnpaidCount} 張未付款訂單，請先確認付款或取消後再批次出貨。
                  </div>
                )}
                {batchNotice && (
                  <div role="status" style={{ fontSize:11, marginTop:7, lineHeight:1.6, color: batchNotice.includes('失敗') || batchNotice.includes('請') ? 'var(--red)' : 'var(--green)' }}>{batchNotice}</div>
                )}
              </div>
              <div style={{ borderTop:'1px solid var(--border)', paddingTop:8, display:'grid', gap:5 }}>
                {selected.shippingGroup.orders.map(groupOrder => (
                  <div key={groupOrder.id} style={{ display:'flex', justifyContent:'space-between', gap:10, fontSize:10 }}>
                    <span style={{ overflowWrap:'anywhere' }}>{groupOrder.id}{groupOrder.id === selected.shippingGroup.original_order_id ? '（首單）' : groupOrder.id === selected.id ? '（本單）' : ''}</span>
                    <span style={{ color:'var(--mid)', whiteSpace:'nowrap' }}>NT$ {Number(groupOrder.effective_amount || 0).toLocaleString()} · {STATUS_MAP[groupOrder.status]?.label || groupOrder.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {lineNotice && (
            <div style={{
              border: '1px solid var(--border)',
              background: 'var(--off)',
              padding: '10px 12px',
              marginBottom: 14,
              fontSize: 12,
              color: lineNotice.includes('失敗') || lineNotice.includes('無法') ? 'var(--red)' : 'var(--green)',
              lineHeight: 1.6,
            }}>
              {lineNotice}
            </div>
          )}
          {selected.orderSource !== 'historical_manual' && !(CVS_PICKUP_ENABLED && selected.fulfillmentMethod === 'cvs_pickup') && (selected.fulfillmentMethod === 'onsite_pickup' ? (
            <div style={{ border:'1px solid var(--gold)', background:'oklch(0.82 0.12 80 / 0.08)', color:'var(--gold)', padding:'10px 12px', marginBottom:20, fontSize:12, fontWeight:500 }}>客訂自取 · 不需收件地址與托運單號</div>
          ) : <>
            <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 8 }}>收件地址</div>
            <div style={{ fontSize: 12, lineHeight: 1.7, marginBottom: 20, color: 'var(--dark)' }}>{selected.address}</div>
          </>)}
          {CVS_PICKUP_ENABLED && selected.fulfillmentMethod === 'cvs_pickup' && (
            <CvsShipmentPanel key={selected.id} order={selected} canWrite={canWriteOrders}
              onRefreshProgress={invalidateOrders} refreshingProgress={detailLoading}
              onShip={async () => {
                const patch = await saveStatusChange(selected, 'shipped');
                if (patch) {
                  setSelected(previous => previous?.id === selected.id
                    ? { ...previous, status: 'shipped', storedStatus: 'shipped' } : previous);
                  invalidateOrders();
                }
              }} />
          )}
          {/* 托運/出貨區塊 */}
          {selected.orderSource !== 'historical_manual' && !['onsite_pickup', 'cvs_pickup'].includes(selected.fulfillmentMethod) && !['cancelled', 'returned'].includes(selected.status) && (
            <div style={{ marginBottom: 20 }}>
              {['paid', 'preparing', 'shipped'].includes(selected.status) ? (
                <>
                  <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 6 }}>托運單號</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      value={trackingInput}
                      onChange={e => setTrackingInput(e.target.value)}
                      placeholder="輸入順豐托運單號（必填）"
                      style={{ flex: 1, padding: '8px 10px', border: '1px solid var(--border)', fontSize: 12, outline: 'none', background: 'var(--off)' }}
                    />
                    <button
                      onClick={confirmShipment}
                      disabled={pushing}
                      style={{
                        padding: '8px 12px', background: 'var(--dark)', color: '#fff', border: 'none',
                        fontSize: 11, letterSpacing: '0.08em', whiteSpace: 'nowrap',
                        cursor: !pushing ? 'pointer' : 'not-allowed',
                        opacity: !pushing ? 1 : 0.45,
                      }}
                    >{pushing ? '...' : selected.status === 'shipped' ? '更新' : '確認出貨'}</button>
                  </div>
                  {selected.tracking && (
                    <div style={{ fontSize: 11, color: 'var(--mid)', marginTop: 6 }}>
                      目前：<a href={SF_EXPRESS_TRACKING_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--blue)' }}>{selected.tracking}</a>
                    </div>
                  )}
                  {selected.status === 'shipped' && selected.tracking && (
                    <div style={{ marginTop: 12, padding: '10px 12px', border: '1px solid var(--border)', background: 'var(--off)' }}>
                      <div style={{ fontSize: 11, color: 'var(--mid)', lineHeight: 1.7 }}>
                        {selected.shipmentNotificationSentAt ? (
                          <div style={{ color: 'var(--green)' }}>
                            通知已發送：{formatNotificationTime(selected.shipmentNotificationSentAt)}
                            {selected.shipmentNotificationChannel ? `（${selected.shipmentNotificationChannel === 'line' ? 'LINE' : 'Email'}）` : ''}
                          </div>
                        ) : (
                          <div className="admin-message">尚無成功通知紀錄</div>
                        )}
                        {selected.shipmentNotificationError && (
                          <div style={{ color: 'var(--red)' }}>最近錯誤：{selected.shipmentNotificationError}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={resendShipmentNotice}
                        disabled={pushing}
                        style={{ marginTop: 8, padding: '7px 10px', border: '1px solid var(--dark)', background: 'var(--white)', color: 'var(--dark)', fontSize: 11, cursor: pushing ? 'not-allowed' : 'pointer' }}
                      >
                        重新發送出貨通知
                      </button>
                    </div>
                  )}
                </>
              ) : selected.tracking ? (
                <>
                  <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 4 }}>物流追蹤</div>
                  <a href={SF_EXPRESS_TRACKING_URL} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: 'var(--blue)', fontWeight: 500, textDecoration: 'none' }}>{selected.tracking}</a>
                </>
              ) : null}
            </div>
          )}
          <OrderStatusHistory order={selected} />
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginBottom: 16 }}>
            <div style={{ display:'flex', justifyContent:'space-between', gap:12, alignItems:'center', marginBottom:12 }}>
              <div style={{ fontSize: 11, color: 'var(--mid)' }}>商品明細</div>
              {selected.orderSource !== 'historical_manual' && INVENTORY_ACTIVE_STATUSES.has(selected.status) && (
                <div style={{ fontSize:10, color:'var(--mid)' }}>庫存配置</div>
              )}
            </div>
            {selected.items.map((item, i) => {
              const specification = getOrderItemSpecification(item);
              return (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems:'flex-start', gap:12, marginBottom: 10, fontSize: 12 }}>
                  <div style={{ minWidth:0 }}>
                    <div>{(item.is_gift || item.line_type === 'gift') && <strong style={{ color:'var(--gold)', marginRight:6, fontSize:10 }}>贈品</strong>}{item.name} × {item.qty}</div>
                    {specification && <div style={{ marginTop:3, fontSize:10, color:'var(--mid)' }}>{specification}</div>}
                    {selected.orderSource !== 'historical_manual' && INVENTORY_ACTIVE_STATUSES.has(selected.status) && (
                      item.inventoryAllocation?.allocatedQty == null
                        ? <div data-testid="order-item-inventory-unavailable" style={{ marginTop:4, fontSize:10, color:'var(--mid)' }}>尚無庫存配置紀錄</div>
                        : (
                          <div data-testid="order-item-inventory-allocation" style={{ display:'flex', gap:10, flexWrap:'wrap', marginTop:4, fontSize:10 }}>
                            <span style={{ color:'var(--green)' }}>現貨 {item.inventoryAllocation.allocatedQty}</span>
                            <span style={{ color:item.inventoryAllocation.backorderQty > 0 ? 'var(--red)' : 'var(--mid)' }}>缺少 {item.inventoryAllocation.backorderQty}</span>
                          </div>
                        )
                    )}
                  </div>
                  <span style={{ fontWeight: 500, color:(item.is_gift || item.line_type === 'gift') ? 'var(--gold)' : undefined }}>{(item.is_gift || item.line_type === 'gift') ? '免費' : `NT$ ${(item.price * item.qty).toLocaleString()}`}</span>
                </div>
              );
            })}
            {selected.subtotal != null && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 8, color: 'var(--mid)' }}>
                <span>商品小計</span><span>NT$ {Number(selected.subtotal).toLocaleString()}</span>
              </div>
            )}
            <OrderPriceAdjustments order={selected} style={{ color: 'var(--red)' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 6, color: 'var(--mid)' }}>
              <span>運費</span>
              <span>{selected.shipping === 0 ? '免運' : `NT$ ${Number(selected.shipping).toLocaleString()}`}</span>
            </div>
            {selected.shoppingCreditDiscount > 0 || selected.rewardCreditAmount > 0 ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 10, color: 'var(--mid)' }}>
                  <span>訂單總額</span><span>NT$ {Number(selected.total).toLocaleString()}</span>
                </div>
                {selected.shoppingCreditDiscount > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 6, color: 'var(--red)' }}>
                  <span>購物金支付</span><span>−NT$ {Number(selected.shoppingCreditDiscount).toLocaleString()}</span>
                </div>}
                {selected.rewardCreditAmount > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 6, color: 'var(--red)' }}>
                  <span>師資返饋金支付</span><span>−NT$ {Number(selected.rewardCreditAmount).toLocaleString()}</span>
                </div>}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 600, marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                  <span>尚需付款</span><span>NT$ {Number(selected.paymentAmount).toLocaleString()}</span>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 600, marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <span>合計</span><span>NT$ {Number(selected.total).toLocaleString()}</span>
              </div>
            )}
          </div>
          {selected.status !== 'cancelled' && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                onClick={() => { if (confirm(selected.orderSource === 'historical_manual' ? '確認要作廢此筆歷史補登嗎？作廢後無法恢復。' : '確認要取消此訂單嗎？')) updateStatus(selected.id, 'cancelled'); }}
                style={{ flex: 1, padding: '10px', background: 'none', color: 'var(--mid)', border: '1px solid var(--border)', fontSize: 12, letterSpacing: '0.1em', cursor: 'pointer' }}
              >取消訂單</button>
            </div>
          )}
          {selected.status === 'cancelled' && (
            <div>
              {selected.orderSource === 'historical_manual' ? (
                <div style={{ padding: '10px 12px', border: '1px solid var(--border)', color: 'var(--mid)', fontSize: 11, lineHeight: 1.7 }}>
                  此歷史補登已作廢；原始商品、金額與交易日期仍保留，且不可永久刪除。
                </div>
              ) : selected.orderSource==='admin_assisted' ? (
                <p style={{fontSize:11,color:'var(--mid)'}}>代客訂單保留開單與庫存釋放紀錄，不可永久刪除。</p>
              ) : selectedHasPaidRecord ? (
                <div style={{ padding: '10px 12px', border: '1px solid var(--border)', color: 'var(--mid)', fontSize: 11, lineHeight: 1.7 }}>
                  此訂單曾付款，為保留帳務與稽核紀錄不可永久刪除。
                </div>
              ) : (
                <button
                  type="button"
                  onClick={permanentlyDeleteCancelledOrder}
                  disabled={deletingOrder}
                  style={{ width: '100%', padding: '10px', background: 'none', color: 'var(--red)', border: '1px solid var(--red)', fontSize: 12, letterSpacing: '0.1em', cursor: deletingOrder ? 'not-allowed' : 'pointer', opacity: deletingOrder ? 0.6 : 1 }}
                >{deletingOrder ? '刪除中…' : '永久刪除訂單'}</button>
              )}
            </div>
          )}
          {assignmentOpen && (
            <OrderMemberAssignmentDialog
              members={members}
              presetOrder={selected}
              onAssign={onAssignGuestOrder}
              onClose={result => {
                setAssignmentOpen(false);
                if (!result?.ok) return;
                setSelected(current => current ? { ...current, user_id: result.member_id, linkedMemberExists: true } : current);
                invalidateOrders();
                setAssignmentNotice(`已將訂單歸戶至 ${result.member_name || result.member_email || '指定會員'}。`);
              }}
            />
          )}
          </fieldset>}
        </div>
        </>
      )}
      {printOrder && <OrderPrintPreview order={printOrder} onClose={() => setPrintOrder(null)} />}
      {bulkConfirmation && <OrderBulkStatusDialog {...bulkConfirmation}
        onCancel={() => setBulkConfirmation(null)} onConfirm={updateCheckedOrders} />}
      {pendingReturn && <ReturnConfirmation {...pendingReturn}
        onCancel={() => setPendingReturn(null)}
        onConfirm={() => {
          setPendingReturn(null);
          updateStatus(pendingReturn.order.id, 'returned');
        }}
      />}
    </div>
  );
}
