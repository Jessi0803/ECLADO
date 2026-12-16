import React, { useEffect, useId, useRef, useState } from 'react';
import { COURSE_NOTICE_SOURCE_IMAGE_MB, getAdminCourseIncome, getAdminCourseNotifications, prepareCourseNoticeImage, queueCourseNotification } from '../../services/courses.js';
import { courseParticipantLabel, courseRegistrationPaymentLabel, formatCoursePrice } from '../../domain/courses.js';
import useCourseClock from '../../hooks/useCourseClock.js';
import { COURSE_NOTICE_BODY_LIMIT, COURSE_NOTICE_IMAGE_LIMIT, courseNoticeBody, courseNoticeClassDetails, courseNoticeMessage, courseNoticeSubject } from '../../../api/_course-notice-content.mjs';

const statuses = {
  pending: '待發送', sending: '發送中', retry: '等待重試', sent: '服務商已接受',
  failed: '失敗', unknown: '結果待確認', skipped: '已略過',
};
const reasons = {
  no_channel: '無可用通知管道', no_longer_eligible: '報名資格或課程時間已變更',
  delivery_unconfirmed: '服務商未確認結果', configuration: '通知服務設定不完整',
  permanent: '服務商拒絕', line_rejected: 'LINE 拒絕，等待 Email',
  line_unavailable: 'LINE 不可用，等待 Email', ambiguous: '連線中斷或結果未確認',
  line_server_error: 'LINE 暫時無法處理', line_rate_limited: 'LINE 請求次數受限', transient: 'Email 暫時無法處理',
};
const date = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' });
const noticeGroups = [
  { id: 'confirmed', label: '有效報名' }, { id: 'unpaid', label: '未付款報名' },
];

function courseNoticeGroup(item) {
  if (item.status === 'pending' && ['pending', 'expired', 'failed', 'hold'].includes(item.payment_status)) return 'unpaid';
  if (item.status !== 'active') return null;
  if (item.kind === 'instructor_self' || item.benefit_free || item.full_discount || ['free', 'paid'].includes(item.payment_status)) return 'confirmed';
  return null;
}

export function CourseIncome({ courseId }) {
  const [income, setIncome] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    getAdminCourseIncome(courseId).then(data => { if (active) setIncome(data); })
      .catch(() => { if (active) setError('目前無法載入課程收入。'); });
    return () => { active = false; };
  }, [courseId]);
  if (error) return <p className="procurement-error" role="alert">{error}</p>;
  if (!income) return <p className="admin-message" role="status">載入課程收入中…</p>;
  return (
    <dl className="procurement-stats admin-course-income" aria-label="課程收入摘要">
      <div><dt>正常收款 · {income.paid_orders} 筆</dt><dd>{formatCoursePrice(income.paid_twd)}</dd></div>
      <div><dt>待人工確認的收款</dt><dd>{formatCoursePrice(income.review_twd)}</dd></div>
      <div><dt>已登錄退款</dt><dd>{formatCoursePrice(income.refund_twd)}</dd></div>
      <div><dt>淨收款（含待確認收款）</dt><dd>{formatCoursePrice(income.net_twd)}</dd></div>
    </dl>
  );
}

function CourseNoticeImage({ file, position }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url && <img className="admin-course-image" src={url} alt={`通知圖片 ${position}`} />;
}

export function CourseNotifications({ course, registrations, canSend }) {
  const [selected, setSelected] = useState([]);
  const [titleDraft, setTitleDraft] = useState(null);
  const [messageDraft, setMessageDraft] = useState(null);
  const [images, setImages] = useState([]);
  const [processingImages, setProcessingImages] = useState(false);
  const [imageError, setImageError] = useState('');
  const [reviewedMode, setReviewedMode] = useState(null);
  const [onlyExceptions, setOnlyExceptions] = useState(false);
  const [history, setHistory] = useState([]);
  const [more, setMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const previewHeading = useRef(null);
  const imagePicker = useRef(null);
  const messageHint = useId();
  const imageHint = useId();
  const imageLabel = useId();
  const request = useRef(null);
  const submitting = useRef(false);
  const loadSequence = useRef(0);
  const now = useCourseClock();
  const afterClass = Date.parse(course.ends_at) <= now;
  const defaultTitle = courseNoticeSubject({ name: course.name, after_class: afterClass });
  const title = titleDraft ?? defaultTitle;
  const recipients = registrations.map(item => ({ ...item, group: courseNoticeGroup(item) })).filter(item => item.group);
  const selectedRegistrations = recipients.filter(item => selected.includes(item.id));
  const validSelection = selectedRegistrations.map(item => item.id);
  const includeUnpaid = selectedRegistrations.some(item => item.group === 'unpaid');
  const message = messageDraft ?? courseNoticeClassDetails(includeUnpaid ? { ...course, zoom_url: null } : course).join('\n\n');
  const notification = { name: course.name, title: title.trim(), message: message.trim(), after_class: afterClass,
    full_message: true, without_zoom: includeUnpaid };
  const body = courseNoticeBody(notification);
  const canQueue = !processingImages && validSelection.length > 0 && message.length <= COURSE_NOTICE_BODY_LIMIT && (!afterClass || body.length > 0);
  const reviewing = reviewedMode === afterClass && canQueue;
  const includesDelegated = selectedRegistrations.some(item => item.kind === 'delegated');

  async function loadHistory(offset = 0) {
    const seq = ++loadSequence.current;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const rows = await getAdminCourseNotifications(course.id, offset, onlyExceptions);
      if (seq !== loadSequence.current) return;
      setHistory(previous => offset ? [...previous, ...rows.filter(row => !previous.some(item => item.id === row.id))] : rows);
      setMore(rows.length === 30);
    } catch {
      if (seq === loadSequence.current) setHistoryError('目前無法載入發送紀錄。');
    } finally {
      if (seq === loadSequence.current) setHistoryLoading(false);
    }
  }

  useEffect(() => {
    setHistory([]);
    setMore(false);
    void loadHistory();
    return () => { loadSequence.current++; };
  }, [course.id, onlyExceptions]);

  useEffect(() => {
    if (reviewing) previewHeading.current?.focus();
  }, [reviewing]);

  async function addImages(event) {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length) return;
    setImageError('');
    if (files.length + images.length > COURSE_NOTICE_IMAGE_LIMIT) {
      setImageError(`每則通知最多 ${COURSE_NOTICE_IMAGE_LIMIT} 張圖片`);
      return;
    }
    setProcessingImages(true);
    try {
      const prepared = [];
      for (const file of files) prepared.push(await prepareCourseNoticeImage(file));
      setImages(previous => [...previous, ...prepared]);
    } catch (failure) {
      setImageError(failure.message || '無法處理圖片，請重試');
    } finally {
      setProcessingImages(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!canQueue || submitting.current) return;
    setError('');
    setNotice('');
    if (!reviewing) {
      setReviewedMode(afterClass);
      return;
    }
    const noticeImages = afterClass ? images : [];
    const fingerprint = JSON.stringify([validSelection, notification.title, body, afterClass, includeUnpaid, noticeImages.map(image => image.id)]);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    submitting.current = true;
    setSending(true);
    try {
      const count = await queueCourseNotification(course.id, request.current.id, validSelection, {
        title: notification.title, message: body, afterClass, includeUnpaid, images: noticeImages,
      });
      setNotice(count ? `已排入 ${count} 位收件人的通知。` : '所選報名已無有效收件人。');
      request.current = null;
      setSelected([]);
      setTitleDraft(null);
      setMessageDraft(null);
      setImages([]);
      setImageError('');
      setReviewedMode(null);
      await loadHistory();
    } catch (failure) {
      setError(failure.message || '無法排入通知，請稍後再試。');
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  const imagePreviews = afterClass && images.length > 0 && (
    <ul className="admin-course-notice-images" aria-label="通知圖片預覽">
      {images.map(({ id, file }, index) => (
        <li key={id}>
          <CourseNoticeImage file={file} position={index + 1} />
          {!reviewing && <button className="admin-secondary-btn" type="button" disabled={processingImages}
            onClick={() => { setImages(previous => previous.filter(image => image.id !== id)); setImageError(''); }}>
            移除圖片 {index + 1}
          </button>}
        </li>
      ))}
    </ul>
  );

  return (
    <section className="admin-course-notices">
      {canSend && (
        <form className="procurement-form-card admin-course-editor" onSubmit={submit}>
          <h3>{afterClass ? '手動課後通知' : '手動通知'}</h3>
          {error && <p className="procurement-error" role="alert">{error}</p>}
          {notice && <p className="admin-course-feedback" role="status">{notice}</p>}
          <fieldset disabled={sending || reviewing}>
            {recipients.length ? (
              <>
                <div className="admin-course-actions">
                  {noticeGroups.map(({ id, label }) => {
                    const ids = recipients.filter(item => item.group === id).map(item => item.id);
                    if (!ids.length) return null;
                    const allSelected = ids.every(item => selected.includes(item));
                    return <button key={id} type="button" className="admin-secondary-btn" onClick={() =>
                      setSelected(previous => allSelected ? previous.filter(item => !ids.includes(item)) : [...new Set([...previous, ...ids])])}>
                      {allSelected ? '取消全選' : '全選'}{label}
                    </button>;
                  })}
                </div>
                <div className="admin-course-notice-selection">
                  {recipients.map(item => (
                    <label key={item.id}>
                      <input type="checkbox" checked={selected.includes(item.id)} onChange={event => {
                        const checked = event.currentTarget.checked;
                        setSelected(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id));
                      }} />
                      <span>{item.name} · {courseParticipantLabel(item)}{item.kind === 'delegated' && ` · 寄給 ${item.payer_name}`}</span>
                      <span className={`procurement-status ${item.group === 'unpaid' ? 'status-pending' : 'status-received'}`}>
                        {courseRegistrationPaymentLabel(item)}
                      </span>
                    </label>
                  ))}
                </div>
              </>
            ) : <p className="admin-message">目前沒有有效報名可發送。</p>}
            <label>通知標題（選填）
              <input type="text" maxLength={160} value={title} placeholder={defaultTitle} onChange={event => setTitleDraft(event.target.value)} />
            </label>
            <label>{afterClass ? '通知內容（必填）' : '通知內容（選填）'}
              <textarea rows={5} maxLength={COURSE_NOTICE_BODY_LIMIT} value={message} required={afterClass}
                aria-describedby={afterClass || includeUnpaid ? messageHint : undefined} onChange={event => setMessageDraft(event.target.value)} />
            </label>
            {(afterClass || includeUnpaid) && <p id={messageHint} className="admin-course-field-hint">
              {includeUnpaid ? '本次包含未付款報名，此批通知的預覽與寄出內容會移除 Zoom 連結。' : '請依實際出席名單勾選學員。報名連結和優惠碼可直接貼在通知內容。'}
            </p>}
            {afterClass && <>
              <div className="admin-course-field-label">
                <span id={imageLabel}>通知圖片（選填）</span>
                <div className="admin-course-actions">
                  <button className="admin-secondary-btn" type="button" aria-describedby={imageHint}
                    disabled={processingImages || images.length === COURSE_NOTICE_IMAGE_LIMIT}
                    onClick={() => imagePicker.current.click()}>選擇圖片</button>
                </div>
                <input ref={imagePicker} hidden type="file" accept="image/jpeg,image/png" multiple aria-labelledby={imageLabel}
                  disabled={processingImages || images.length === COURSE_NOTICE_IMAGE_LIMIT} onChange={addImages} />
              </div>
              <p id={imageHint} className="admin-course-field-hint">最多 {COURSE_NOTICE_IMAGE_LIMIT} 張 JPG 或 PNG，單張原圖上限 {COURSE_NOTICE_SOURCE_IMAGE_MB} MB，會壓縮至 1 MB 以內。</p>
              {processingImages && <p className="admin-course-field-hint" role="status">正在處理圖片…</p>}
              {imageError && <p className="procurement-error" role="alert">{imageError}</p>}
              {!reviewing && imagePreviews}
            </>}
          </fieldset>
          {reviewing ? <>
            <h3 ref={previewHeading} tabIndex={-1}>發送預覽</h3>
            <p className="admin-course-field-hint">已選 {validSelection.length} 位參加者。{includesDelegated && '同一位代報人只會收到一則通知。'}</p>
            {selectedRegistrations.some(item => item.kind !== 'delegated') && <p className="admin-course-notice-preview">{courseNoticeMessage(notification).text}</p>}
            {includesDelegated && <>
              <p className="admin-course-field-hint">代報人收到的內容</p>
              <p className="admin-course-notice-preview">{courseNoticeMessage({ ...notification, delegated: true }).text}</p>
            </>}
            {imagePreviews}
            <div className="admin-course-actions">
              <button className="admin-secondary-btn" type="button" disabled={sending} onClick={() => setReviewedMode(null)}>返回編輯</button>
              <button className="admin-primary-btn" type="submit" disabled={sending}>{sending ? '處理中…' : '確認排入通知'}</button>
            </div>
          </> : <button className="admin-primary-btn" disabled={!canQueue || sending} type="submit">預覽通知</button>}
        </form>
      )}

      <div className="admin-course-actions">
        <h3>發送紀錄</h3>
        <div className="admin-course-history-controls">
          <label>
            <input type="checkbox" checked={onlyExceptions} disabled={sending}
              onChange={event => setOnlyExceptions(event.target.checked)} />
            只顯示通知異常
          </label>
          <button className="admin-secondary-btn" type="button" disabled={historyLoading} onClick={() => loadHistory()}>重新整理發送紀錄</button>
        </div>
      </div>
      {historyError && <p className="procurement-error" role="alert">{historyError}</p>}
      {historyLoading && <p className="admin-message" role="status">載入發送紀錄中…</p>}
      {!history.length && !historyLoading && !historyError && <p className="admin-message">{onlyExceptions ? '目前沒有通知異常。' : '目前沒有通知紀錄。'}</p>}
      {history.length > 0 && <div className="table-scroll procurement-list-wrap admin-course-table">
        <table className="responsive-admin-table procurement-items-table">
          <thead><tr>{['收件人', '通知類型', '管道', '結果', '排入／送出時間'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{history.map(item => (
            <tr key={item.id}>
              <td data-label="收件人"><strong>{item.payer_name}</strong></td><td data-label="通知類型">{item.after_class ? '課後通知' : ({automatic:'課前提醒',manual:'手動通知',payment_first:'課程付款提醒',payment_final:'課程最後付款提醒'}[item.kind] || item.kind)}{item.title && <small className="admin-course-notice-title">{item.title}</small>}</td>
              <td data-label="管道">{item.channel === 'line' ? 'LINE' : item.channel === 'email' ? 'Email' : '—'}</td>
              <td data-label="結果"><span className={`procurement-status ${item.status === 'sent' ? 'status-received' : item.status === 'failed' ? 'status-cancelled' : ''}`}>{statuses[item.status]}</span>{reasons[item.result] && <small>{reasons[item.result]}</small>}</td>
              <td data-label="排入／送出時間">{date.format(new Date(item.sent_at || item.created_at))}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>}
      {more && <button className="admin-secondary-btn" disabled={historyLoading} type="button" onClick={() => loadHistory(history.length)}>更多發送紀錄</button>}
    </section>
  );
}
