import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { ArticleDispatch, CategoryId } from './types/news';

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

function createFirestoreDb() {
  const databaseId = firebaseConfig.firestoreDatabaseId;
  if (typeof window === 'undefined') {
    return getFirestore(app, databaseId);
  }
  try {
    return initializeFirestore(
      app,
      { experimentalForceLongPolling: true },
      databaseId
    );
  } catch {
    return getFirestore(app, databaseId);
  }
}

export const db = createFirestoreDb();
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  const raw = errInfo.error.toLowerCase();
  const friendly = raw.includes('permission')
    ? 'Cloud sync permission denied. Your articles remain saved in this browser.'
    : raw.includes('offline')
      ? 'Cloud sync is currently offline. Changes are saved locally in your browser.'
      : `Cloud sync could not complete (${errInfo.operationType}). Please try again.`;
  throw new Error(friendly);
}

async function testConnection() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await getDocFromServer(doc(db, 'test', 'connection'));
      } catch (retryError) {
        if (
          retryError instanceof Error &&
          retryError.message.includes('the client is offline')
        ) {
          console.error('Please check your Firebase configuration.');
        }
      }
    }
  }
}
testConnection();

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export type WatchlistTopic = Exclude<CategoryId, 'all'>;
export type DeliveryWindow = '07:00 Morning Brief' | '18:00 Evening Wrap';

export interface CloudUserProfile {
  uid: string;
  email: string;
  displayName: string;
  digestEmail: string;
  digestEmailVerified: boolean;
  watchlistTopics: WatchlistTopic[];
  deliveryWindow: DeliveryWindow;
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
function sanitizeFirestoreId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 128);
  return VALID_ID_REGEX.test(cleaned) && cleaned.length > 0 ? cleaned : `doc-${Date.now()}`;
}

export async function loadOrCreateUserProfile(
  user: User,
  defaults: { topics: WatchlistTopic[]; deliveryWindow: DeliveryWindow }
): Promise<CloudUserProfile> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        uid: user.uid,
        email: String(data.email || user.email || ''),
        displayName: String(data.displayName || user.displayName || '').slice(0, 100),
        digestEmail: String(data.digestEmail || user.email || '').slice(0, 200),
        digestEmailVerified: Boolean(data.digestEmailVerified),
        watchlistTopics: Array.isArray(data.watchlistTopics)
          ? (data.watchlistTopics.slice(0, 4) as WatchlistTopic[])
          : defaults.topics,
        deliveryWindow:
          data.deliveryWindow === '18:00 Evening Wrap'
            ? '18:00 Evening Wrap'
            : '07:00 Morning Brief',
      };
    }

    const email = (user.email || '').slice(0, 200);
    const displayName = (user.displayName || '').slice(0, 100);
    await setDoc(ref, {
      uid: user.uid,
      email,
      displayName,
      digestEmail: email,
      digestEmailVerified: Boolean(user.emailVerified),
      watchlistTopics: defaults.topics.slice(0, 4),
      deliveryWindow: defaults.deliveryWindow,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return {
      uid: user.uid,
      email,
      displayName,
      digestEmail: email,
      digestEmailVerified: Boolean(user.emailVerified),
      watchlistTopics: defaults.topics,
      deliveryWindow: defaults.deliveryWindow,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserPreferences(
  uid: string,
  updates: {
    watchlistTopics: WatchlistTopic[];
    deliveryWindow: DeliveryWindow;
    digestEmail: string;
    digestEmailVerified: boolean;
    displayName?: string;
  }
): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const payload: Record<string, unknown> = {
      watchlistTopics: updates.watchlistTopics.slice(0, 4),
      deliveryWindow: updates.deliveryWindow,
      digestEmail: updates.digestEmail.trim().slice(0, 200),
      digestEmailVerified: updates.digestEmailVerified,
      updatedAt: serverTimestamp(),
    };
    if (typeof updates.displayName === 'string') {
      payload.displayName = updates.displayName.slice(0, 100);
    }
    await updateDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function isRealNewsDispatchId(id: string): boolean {
  return id.startsWith('in-') || id.startsWith('rec-') || id.startsWith('custom-');
}

export async function fetchSavedDispatches(uid: string): Promise<ArticleDispatch[]> {
  const path = `users/${uid}/savedDispatches`;
  try {
    const q = query(
      collection(db, 'users', uid, 'savedDispatches'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const valid: ArticleDispatch[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      const id = String(data.dispatchId || d.id);
      if (!isRealNewsDispatchId(id)) {
        deleteDoc(doc(db, 'users', uid, 'savedDispatches', d.id)).catch(() => {});
        continue;
      }
      const category = (
        ['national', 'economy', 'climate', 'tech'].includes(String(data.category))
          ? data.category
          : 'national'
      ) as WatchlistTopic;
      const sourceUrl = typeof data.sourceUrl === 'string' ? data.sourceUrl : '';
      const count = Math.max(1, Number(data.sourceCount) || 1);
      const consensus = Math.max(0, Math.min(100, Number(data.consensusPercent) || 0));
      valid.push({
        id,
        category,
        categoryLabel: String(data.categoryLabel || category),
        consensusType: 'consensus',
        consensusPercent: consensus,
        sourceCount: count,
        spectrum: { left: 0, center: count, right: 0 },
        updatedAgo: 'Saved in cloud',
        title: String(data.title || ''),
        deck: String(data.deck || ''),
        inMainFeed: true,
        keywords: `${String(data.title || '')} ${String(data.categoryLabel || '')}`.toLowerCase(),
        publishers: [],
        quickTakeaways: data.deck ? [String(data.deck)] : [],
        summaries: {
          quick: String(data.deck || ''),
          standard: String(data.deck || ''),
          standardSecondary: 'Restored from your cloud reading archive.',
          deep: String(data.deck || ''),
        },
        verifiedFigures: [
          ...(consensus > 0 ? [{ label: 'Consensus', value: `${consensus}%` }] : []),
          { label: 'Sources', value: `${count}` },
        ],
        factMatrix: [],
        conflicts: [],
        attributions: sourceUrl
          ? [
              {
                desk: 'Saved Link',
                publisher: 'Primary Source',
                quote: String(data.title || ''),
                timeAgo: 'Archived',
                url: sourceUrl,
              },
            ]
          : [],
      });
    }
    return valid;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveDispatchToCloud(uid: string, dispatch: ArticleDispatch): Promise<string> {
  const safeId = sanitizeFirestoreId(dispatch.id);
  const path = `users/${uid}/savedDispatches/${safeId}`;
  const ref = doc(db, 'users', uid, 'savedDispatches', safeId);
  const sourceUrl = dispatch.attributions?.[0]?.url;
  const payload: Record<string, unknown> = {
    ownerId: uid,
    dispatchId: safeId,
    title: dispatch.title.slice(0, 300),
    deck: dispatch.deck.slice(0, 800),
    category: dispatch.category,
    categoryLabel: dispatch.categoryLabel.slice(0, 60),
    consensusPercent: Math.min(100, Math.max(0, Math.round(dispatch.consensusPercent))),
    sourceCount: Math.max(1, Math.min(200, Math.round(dispatch.sourceCount))),
    savedAt: serverTimestamp(),
  };
  if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
    payload.sourceUrl = sourceUrl.slice(0, 500);
  }
  try {
    await setDoc(ref, payload);
    return safeId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeSavedDispatchFromCloud(uid: string, dispatchId: string): Promise<void> {
  const safeId = sanitizeFirestoreId(dispatchId);
  const path = `users/${uid}/savedDispatches/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedDispatches', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveCustomSynthesisToCloud(
  uid: string,
  topic: string,
  dispatch: ArticleDispatch
): Promise<void> {
  const safeId = sanitizeFirestoreId(dispatch.id);
  const path = `users/${uid}/customSyntheses/${safeId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'customSyntheses', safeId), {
      ownerId: uid,
      topic: topic.slice(0, 200),
      title: dispatch.title.slice(0, 300),
      deck: dispatch.deck.slice(0, 800),
      category: dispatch.category,
      categoryLabel: dispatch.categoryLabel.slice(0, 60),
      consensusPercent: Math.min(100, Math.max(0, Math.round(dispatch.consensusPercent))),
      sourceCount: Math.max(1, Math.min(200, Math.round(dispatch.sourceCount))),
      summaryQuick: dispatch.summaries.quick.slice(0, 1000),
      summaryStandard: dispatch.summaries.standard.slice(0, 2000),
      summaryDeep: dispatch.summaries.deep.slice(0, 4000),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
