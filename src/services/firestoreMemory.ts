import { db } from '../firebase';
import {
  collection,
  doc,
  setDoc,
  getDocs,
  deleteDoc,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import { VectorMemoryItem } from '../types';

interface StoredFirestoreMemory {
  id: string;
  userId: string;
  content: string;
  category: VectorMemoryItem['category'];
  embedding?: number[];
  createdAt: number;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function keywordOverlapScore(queryText: string, content: string): number {
  const words = queryText
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 2);
  if (!words.length) return 0;
  const lower = content.toLowerCase();
  let hits = 0;
  for (const w of words) {
    if (lower.includes(w)) hits++;
  }
  return Math.min(0.9, hits / Math.max(words.length, 3));
}

async function fetchEmbedding(text: string): Promise<number[] | null> {
  try {
    const res = await fetch('/api/embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.slice(0, 1500) }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (Array.isArray(data.vector) && data.vector.length > 0) {
      // Compact precision to keep Firestore document sizes small (< 40 KB)
      return data.vector.slice(0, 768).map((n: number) => Math.round(n * 10000) / 10000);
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCloudMemory(
  userId: string,
  content: string,
  category: VectorMemoryItem['category'] = 'user_memory'
): Promise<VectorMemoryItem | null> {
  const trimmed = content.trim().slice(0, 1000);
  if (!userId || !trimmed) return null;

  const id = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const embedding = await fetchEmbedding(trimmed);
  const createdAt = Date.now();

  const record: StoredFirestoreMemory = {
    id,
    userId,
    content: trimmed,
    category,
    createdAt,
    ...(embedding ? { embedding } : {}),
  };

  await setDoc(doc(db, 'users', userId, 'memories', id), record);

  return {
    id,
    content: trimmed,
    category,
    timestamp: createdAt,
  };
}

export async function queryCloudMemories(
  userId: string,
  queryText: string,
  topK = 4
): Promise<VectorMemoryItem[]> {
  if (!userId || !queryText.trim()) return [];

  try {
    const snap = await getDocs(
      query(
        collection(db, 'users', userId, 'memories'),
        orderBy('createdAt', 'desc'),
        limit(40)
      )
    );
    if (snap.empty) return [];

    const docs: StoredFirestoreMemory[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() as StoredFirestoreMemory;
      if (data && typeof data.content === 'string') {
        docs.push({ ...data, id: data.id || docSnap.id });
      }
    });

    const hasEmbeddings = docs.some((d) => Array.isArray(d.embedding) && d.embedding.length > 0);
    const queryVector = hasEmbeddings ? await fetchEmbedding(queryText) : null;

    const scored = docs
      .map((item) => {
        const vecSim =
          queryVector && Array.isArray(item.embedding) && item.embedding.length === queryVector.length
            ? cosineSimilarity(queryVector, item.embedding)
            : 0;
        const kwSim = keywordOverlapScore(queryText, item.content);
        const similarity = Math.max(vecSim, kwSim);
        return {
          id: item.id,
          content: item.content,
          category: item.category || 'user_memory',
          timestamp: item.createdAt,
          similarity,
        } as VectorMemoryItem;
      })
      .filter((item) => (item.similarity || 0) >= 0.35)
      .sort((a, b) => (b.similarity || 0) - (a.similarity || 0))
      .slice(0, topK);

    return scored;
  } catch (err) {
    console.warn('[Firestore Memory] Query note:', err);
    return [];
  }
}

export async function deleteCloudMemory(userId: string, memoryId: string): Promise<void> {
  if (!userId || !memoryId) return;
  await deleteDoc(doc(db, 'users', userId, 'memories', memoryId));
}
