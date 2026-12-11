const TAB_DRAFT_KEY = 'eclado_professional_application_draft';
const STORE = 'applicationDrafts';
const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;
let inMemoryDraft;

function draftTransaction(mode, run) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('eclado-professional-application', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('expiresAt', 'expiresAt');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Application draft storage is blocked'));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction(STORE, mode);
        tx.onabort = () => { db.close(); reject(tx.error); };
        const result = run(tx.objectStore(STORE));
        tx.oncomplete = () => { db.close(); resolve(result.result); };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

function removeExpiredDrafts(store) {
  const expired = store.index('expiresAt').openKeyCursor(IDBKeyRange.upperBound(Date.now()));
  expired.onsuccess = () => {
    const cursor = expired.result;
    if (!cursor) return;
    store.delete(cursor.primaryKey);
    cursor.continue();
  };
}

export async function saveProfessionalApplicationDraft(draft) {
  const record = { ...draft, expiresAt: Date.now() + DRAFT_LIFETIME_MS };
  inMemoryDraft = record;
  try {
    const id = sessionStorage.getItem(TAB_DRAFT_KEY) || crypto.randomUUID();
    sessionStorage.setItem(TAB_DRAFT_KEY, id);
    await draftTransaction('readwrite', store => {
      removeExpiredDrafts(store);
      return store.put({ ...record, id });
    });
    return true;
  } catch {
    return false;
  }
}

export async function readProfessionalApplicationDraft(ownerId) {
  function forMember(draft) {
    return draft?.ownerId === ownerId && draft.expiresAt > Date.now() ? draft : null;
  }

  if (forMember(inMemoryDraft)) return inMemoryDraft;
  try {
    const id = sessionStorage.getItem(TAB_DRAFT_KEY);
    const draft = await draftTransaction('readwrite', store => {
      removeExpiredDrafts(store);
      return store.get(id || '');
    });
    return forMember(draft);
  } catch {
    return null;
  }
}

export async function clearProfessionalApplicationDraft(ownerId) {
  if (inMemoryDraft?.ownerId === ownerId) inMemoryDraft = undefined;
  try {
    const id = sessionStorage.getItem(TAB_DRAFT_KEY);
    if (!id) return;
    await draftTransaction('readwrite', store => {
      const request = store.get(id);
      request.onsuccess = () => {
        if (request.result?.ownerId === ownerId) store.delete(id);
      };
      return request;
    });
  } catch {
    // A browser storage failure must not change the submission result.
  }
}
