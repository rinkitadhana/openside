/**
 * IndexedDB write-through buffer for recording chunks.
 *
 * WHY:
 * MediaRecorder hands us a chunk every few seconds. If we only hold chunks in
 * memory and the tab crashes / is refreshed / loses network, the recording is
 * lost. Riverside-style reliability comes from persisting every chunk to disk
 * (IndexedDB) BEFORE attempting upload, and only deleting it once the segment
 * is safely registered. On reload we can drain whatever is left.
 *
 * Each buffered chunk is keyed by a stable id so the same chunk is never
 * uploaded twice, and carries all metadata the segment API needs.
 */

const DB_NAME = "openside-recordings";
const STORE = "chunks";

const indexes = {
  bySession: "spaceRecordingSessionId",
  byRecording: "participantRecordingId",
  byRecordingSession: "recordingSessionId",
  byCreatedAt: "createdAt",
  byTrackSequence: ["participantRecordingId", "sequenceNumber"],
};

export type BufferedTrackType =
  | "combined"
  | "audio"
  | "screen"
  | "camera"
  | "pcm";
export type BufferedUploadScope = "space" | "screen";

export interface BufferedChunk {
  /** Stable id: `${participantRecordingId}:${sequenceNumber}`. */
  id: string;
  uploadScope?: BufferedUploadScope;
  spaceId: string;
  spaceRecordingSessionId: string;
  recordingSessionId: string;
  participantRecordingId: string;
  participantSessionId: string;
  trackType: BufferedTrackType;
  sequenceNumber: number;
  previewPartStart?: number;
  startMs: number;
  durationMs: number;
  mimeType: string;
  blob: Blob;
  createdAt: number;
  // Raw PCM chunks carry the audio format needed to write a WAV header.
  sampleRate?: number;
  bitDepth?: number;
  channelCount?: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * Open the DB without pinning a version so we adopt whatever version already
 * exists on disk. Hardcoding a version is a trap: an earlier build (or another
 * branch) may have bumped this DB to a higher version, and reopening at a lower
 * one throws VersionError forever. Upgrade only for a missing store or index.
 */
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  // A connection the browser closed (another tab upgrading the DB, storage
  // pressure) must not be reused - every later transaction would throw.
  const watch = (db: IDBDatabase) => {
    db.onversionchange = () => {
      db.close();
      dbPromise = null;
    };
    db.onclose = () => {
      dbPromise = null;
    };
    return db;
  };

  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const open = (version?: number) => {
      const request = indexedDB.open(DB_NAME, version);
      request.onupgradeneeded = () => {
        const db = request.result;
        const store = db.objectStoreNames.contains(STORE)
          ? request.transaction!.objectStore(STORE)
          : db.createObjectStore(STORE, { keyPath: "id" });
        for (const [name, path] of Object.entries(indexes)) {
          if (!store.indexNames.contains(name)) store.createIndex(name, path);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        const names = db.objectStoreNames.contains(STORE)
          ? tx(db, "readonly").indexNames
          : null;
        if (
          names &&
          Object.keys(indexes).every((name) => names.contains(name))
        ) {
          resolve(watch(db));
          return;
        }
        db.close();
        open(db.version + 1);
      };
      request.onerror = () => {
        // A different tab may have upgraded past our requested version.
        if (version && request.error?.name === "VersionError") open();
        else reject(request.error);
      };
    };
    open();
  });

  dbPromise = opening;
  // A failed open (private mode, blocked storage) is retried next time.
  opening.catch(() => {
    if (dbPromise === opening) dbPromise = null;
  });
  return opening;
}

function tx(db: IDBDatabase, mode: IDBTransactionMode): IDBObjectStore {
  return db.transaction(STORE, mode).objectStore(STORE);
}

function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function waitForCommit(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => {
      reject(
        transaction.error ??
          new DOMException("Recording buffer write was aborted", "AbortError"),
      );
    };
  });
}

export function buildChunkId(
  participantRecordingId: string,
  sequenceNumber: number,
): string {
  return `${participantRecordingId}:${sequenceNumber}`;
}

export async function putChunk(chunk: BufferedChunk): Promise<void> {
  const db = await openDb();
  const store = tx(db, "readwrite");
  store.put(chunk);
  await waitForCommit(store.transaction);
}

export async function deleteChunk(id: string): Promise<void> {
  const db = await openDb();
  const store = tx(db, "readwrite");
  store.delete(id);
  await waitForCommit(store.transaction);
}

/** Whether a chunk is still buffered (another tab may have uploaded it). */
export async function hasChunk(id: string): Promise<boolean> {
  const db = await openDb();
  const key = await promisifyRequest(tx(db, "readonly").getKey(id));
  return key !== undefined;
}

/**
 * Highest sequence number still buffered for a recording, or -1. A refreshed
 * tab continuing a track must number its chunks past these - they belong to
 * the previous tab and haven't uploaded yet.
 */
export async function getMaxBufferedSequence(
  participantRecordingId: string,
): Promise<number> {
  const db = await openDb();
  const range = IDBKeyRange.bound(
    [participantRecordingId],
    [participantRecordingId, []],
  );
  const cursor = await promisifyRequest(
    tx(db, "readonly").index("byTrackSequence").openKeyCursor(range, "prev"),
  );
  return cursor ? (cursor.key as [string, number])[1] : -1;
}

/** The last chunk can disappear between pages, so resume by key, not offset. */
export async function getChunkPage(
  after:
    | Pick<BufferedChunk, "participantRecordingId" | "sequenceNumber">
    | undefined,
  limit: number,
): Promise<BufferedChunk[]> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid chunk page size");
  const db = await openDb();
  const range = after
    ? IDBKeyRange.lowerBound(
        [after.participantRecordingId, after.sequenceNumber],
        true,
      )
    : undefined;
  return promisifyRequest(
    tx(db, "readonly").index("byTrackSequence").getAll(range, limit),
  );
}

async function deleteMatchingChunks(
  index: keyof typeof indexes,
  range: IDBKeyRange,
): Promise<number> {
  const batchSize = 128;
  let count = 0;
  for (;;) {
    const db = await openDb();
    const store = tx(db, "readwrite");
    // Select and remove keys in one transaction so a newer write cannot be
    // deleted using stale metadata. Never materialize the blobs for cleanup.
    const keys = await promisifyRequest(
      store.index(index).getAllKeys(range, batchSize),
    );
    for (const key of keys) store.delete(key);
    await waitForCommit(store.transaction);
    count += keys.length;
    if (keys.length < batchSize) return count;
  }
}

export async function deleteSessionChunks(
  recordingSessionId: string,
): Promise<void> {
  await deleteMatchingChunks(
    "byRecordingSession",
    IDBKeyRange.only(recordingSessionId),
  );
}

/**
 * Delete buffered chunks older than `maxAgeMs`. A chunk left behind by an ended
 * or crashed session can never upload - its participant is no longer active, so
 * the presign call is rejected permanently - yet nothing else ever removes it.
 * Left alone these accumulate and, sitting at the head of a fresh recording's
 * upload queue, block that recording's real chunks. Genuinely-recoverable
 * chunks (a quick refresh inside a still-live meeting) are always recent, so a
 * generous age cutoff purges only the dead ones. Returns how many were removed.
 */
export async function purgeStaleChunks(maxAgeMs: number): Promise<number> {
  return deleteMatchingChunks(
    "byCreatedAt",
    IDBKeyRange.upperBound(Date.now() - maxAgeMs, true),
  );
}
