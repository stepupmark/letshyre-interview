/**
 * Just enough of IndexedDB for audioChunkStore: one auto-increment store with
 * an index, transactions run in the order they were opened.
 */
export function fakeIndexedDb() {
  const rows = new Map();
  let nextKey = 1;
  let queue = Promise.resolve();

  const matching = (take) => [...rows].filter(([, row]) => row.take === take);

  function transaction() {
    const ops = [];
    const tx = {};
    const request = (run) => {
      const req = {};
      ops.push(() => {
        req.result = run();
        req.onsuccess?.();
      });
      return req;
    };
    const store = {
      add: (row) =>
        request(() => {
          rows.set(nextKey, row);
          return nextKey++;
        }),
      delete: (key) => request(() => void rows.delete(key)),
      clear: () => request(() => rows.clear()),
      index: () => ({
        getAll: (take) => request(() => matching(take).map(([, row]) => row)),
        getAllKeys: (take) => request(() => matching(take).map(([key]) => key)),
      }),
    };
    tx.objectStore = () => store;
    queue = queue.then(() => {
      // Requests made from a request's handler join the same transaction.
      for (let i = 0; i < ops.length; i++) ops[i]();
      tx.oncomplete?.();
    });
    return tx;
  }

  const db = {
    transaction,
    createObjectStore: () => ({ createIndex: () => {} }),
  };

  return {
    rows,
    open() {
      const request = { result: db };
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}
