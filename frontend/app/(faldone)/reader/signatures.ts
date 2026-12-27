/**
 * The engine of the PDFs keeps drawn signatures in the browser, where the next
 * person at this computer could use them. They last as long as the window.
 */
export async function forgetSignatures() {
  const name = "embedpdf-stamps";
  const store = "libraries";
  // Opening a database that is not there would make an empty one.
  const known = await indexedDB.databases();
  if (!known.some((database) => database.name === name)) return;
  await new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open(name);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const done = () => {
        database.close();
        resolve();
      };
      if (!database.objectStoreNames.contains(store)) return done();
      const change = database.transaction(store, "readwrite");
      change.objectStore(store).clear();
      change.oncomplete = done;
      change.onabort = () => {
        database.close();
        reject(change.error);
      };
    };
  });
}
