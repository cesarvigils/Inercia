// Minimal in-memory stand-in for the slice of the Firestore Admin SDK this
// codebase actually uses (doc().get()/set()/create()/delete(),
// collection().where('==' | '>=' | '<=' | '>' | '<' | 'in').get(), getAll(...refs), runTransaction()). Not a
// general-purpose Firestore emulator — just enough to drive
// api/_lib/reservations.js and the handlers built on it without a real
// Firebase project. Transactions run their callback once, with no
// isolation or retries; FieldValue sentinels are stored as-is.
export function createFakeFirestore(seed = {}) {
  const store = {};
  for (const [collection, docs] of Object.entries(seed)) {
    store[collection] = docs.map((d) => ({ ...d }));
  }
  let autoId = 0;

  function write(collection, id, data, { merge = false, mustNotExist = false } = {}) {
    const docs = (store[collection] = store[collection] || []);
    const index = docs.findIndex((d) => d.id === id);
    if (mustNotExist && index !== -1) throw new Error(`fake-firestore: ${collection}/${id} already exists`);
    const next = index !== -1 && merge ? { ...docs[index], ...data, id } : { ...data, id };
    if (index === -1) docs.push(next);
    else docs[index] = next;
  }

  // Like the real update(): dotted paths change one nested field, a plain
  // key replaces the whole field, and the document must exist.
  function update(collection, id, data) {
    const docs = store[collection] || [];
    const index = docs.findIndex((d) => d.id === id);
    if (index === -1) throw new Error(`fake-firestore: ${collection}/${id} does not exist`);
    const next = { ...docs[index] };
    for (const [path, value] of Object.entries(data)) {
      const keys = path.split('.');
      let target = next;
      while (keys.length > 1) {
        const key = keys.shift();
        target[key] = target[key] && typeof target[key] === 'object' ? { ...target[key] } : {};
        target = target[key];
      }
      target[keys[0]] = value;
    }
    docs[index] = next;
  }

  function remove(collection, id) {
    store[collection] = (store[collection] || []).filter((d) => d.id !== id);
  }

  function snapshotFor(collection, id) {
    const found = (store[collection] || []).find((d) => d.id === id);
    return {
      exists: Boolean(found),
      id,
      data: () => (found ? { ...found } : undefined)
    };
  }

  function docRef(path) {
    const [collection, id] = path.split('/');
    return {
      id,
      path,
      async get() {
        return snapshotFor(collection, id);
      },
      async set(data, options = {}) {
        write(collection, id, data, { merge: options.merge === true });
      },
      async create(data) {
        write(collection, id, data, { mustNotExist: true });
      },
      async update(data) {
        update(collection, id, data);
      },
      async delete() {
        remove(collection, id);
      }
    };
  }

  function collectionRef(name) {
    const filters = [];
    let idRange = null; // { start, end } — set via orderBy(documentId()).startAt()/.endAt()
    const ref = {
      where(field, op, value) {
        if (!['==', '>=', '<=', '>', '<', 'in'].includes(op)) throw new Error(`fake-firestore: unsupported operator "${op}"`);
        filters.push({ field, op, value });
        return ref;
      },
      // Only supports ordering by document ID (the one pattern this codebase
      // actually uses, in getLockedSlotIds) — the argument itself (normally
      // FieldPath.documentId()) is ignored, since there's only one thing it
      // could mean here.
      // select() only trims the fields Firestore sends back; the fake keeps
      // returning whole documents, which is a superset of what callers read.
      select() {
        return ref;
      },
      orderBy() {
        idRange = idRange || {};
        return ref;
      },
      startAt(value) {
        idRange = { ...idRange, start: value };
        return ref;
      },
      endAt(value) {
        idRange = { ...idRange, end: value };
        return ref;
      },
      async get() {
        let docs = store[name] || [];
        // Dotted paths reach into maps, like Firestore ('pricing.appliedDeal.promoId').
        const read = (d, field) => field.split('.').reduce((v, k) => (v == null ? undefined : v[k]), d);
        const test = {
          '==': (a, b) => a === b,
          '>=': (a, b) => a !== undefined && a >= b,
          '<=': (a, b) => a !== undefined && a <= b,
          '>': (a, b) => a !== undefined && a > b,
          '<': (a, b) => a !== undefined && a < b,
          in: (a, b) => b.includes(a)
        };
        for (const f of filters) docs = docs.filter((d) => test[f.op](read(d, f.field), f.value));
        if (idRange) {
          docs = docs.filter((d) =>
            (idRange.start === undefined || d.id >= idRange.start) &&
            (idRange.end === undefined || d.id <= idRange.end)
          );
        }
        return {
          empty: docs.length === 0,
          docs: docs.map((d) => ({
            id: d.id,
            exists: true,
            data: () => { const { id: _id, ...rest } = d; return rest; }
          }))
        };
      },
      async add(data) {
        const added = ref.doc();
        await added.set(data);
        return added;
      },
      doc(id) {
        autoId += 1;
        return docRef(`${name}/${id || `auto-${autoId}`}`);
      }
    };
    return ref;
  }

  return {
    doc: docRef,
    collection: collectionRef,
    // Like the Admin SDK, a trailing options object ({ fieldMask }) is
    // allowed after the refs; it's ignored here.
    async getAll(...refs) {
      const docRefs = refs.filter((ref) => typeof ref?.get === 'function');
      return Promise.all(docRefs.map((ref) => ref.get()));
    },
    async runTransaction(callback) {
      const transaction = {
        get: (ref) => ref.get(),
        getAll: (...refs) => Promise.all(refs.map((ref) => ref.get())),
        set: (ref, data, options = {}) => {
          const [collection, id] = ref.path.split('/');
          write(collection, id, data, { merge: options.merge === true });
          return transaction;
        },
        create: (ref, data) => {
          const [collection, id] = ref.path.split('/');
          write(collection, id, data, { mustNotExist: true });
          return transaction;
        },
        delete: (ref) => {
          const [collection, id] = ref.path.split('/');
          remove(collection, id);
          return transaction;
        },
        update: (ref, data) => {
          const [collection, id] = ref.path.split('/');
          update(collection, id, data);
          return transaction;
        }
      };
      return callback(transaction);
    },
    // Test inspection: the stored document (without its id), or undefined.
    read(collection, id) {
      const found = (store[collection] || []).find((d) => d.id === id);
      if (!found) return undefined;
      const { id: _id, ...rest } = found;
      return rest;
    },
    list(collection) {
      return (store[collection] || []).map((d) => ({ ...d }));
    },
    // Lets a test change what a collection returns between assertions,
    // without re-importing the module under test (see the comment in
    // tests/lockdown-enforcement.test.mjs about why re-importing per
    // assertion doesn't reliably re-mock a shared transitive dependency).
    setDocs(collection, docs) {
      store[collection] = docs.map((d) => ({ ...d }));
    }
  };
}

// Config object for node:test's mock.module('../api/_lib/firebase-admin.js', ...).
// Real modules importing from firebase-admin.js (api/_lib/http.js in
// particular, for adminAuth) need every export it normally provides to exist
// on the mock, even when a given test never touches most of them — mock.module
// replaces the whole module, it doesn't merge with the original.
export function mockFirebaseAdmin(adminDb, overrides = {}) {
  return {
    namedExports: {
      adminDb,
      adminAuth: { verifyIdToken: async () => { throw new Error('adminAuth not mocked for this test'); } },
      adminStorage: { bucket: () => ({ file: () => ({}) }) },
      adminRtdb: null,
      adminApp: {},
      ...overrides
    }
  };
}

// Matches the (req, res) shape api/_lib/http.js's json()/method()/rateLimit()
// expect, without needing an actual HTTP server.
export function createFakeReqRes({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key, value) { this.headers[key] = value; },
    end(payload) { this.body = payload; },
    get headersSent() { return this.body !== null; }
  };
  const req = {
    method,
    query,
    body,
    headers,
    socket: { remoteAddress: '127.0.0.1' }
  };
  return { req, res };
}
