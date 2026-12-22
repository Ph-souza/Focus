import crypto from "crypto";

/**
 * Firestore In-Memory Mock completo para testes unitários, E2E e MCP Inspector.
 * Garante que NENHUM teste toque em dados reais de produção no Firebase.
 */
export class InMemoryFirestore {
  private store = new Map<string, Record<string, any>>();

  public clear(): void {
    this.store.clear();
  }

  public dumpCollectionPaths(prefix: string): string[] {
    const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
    const results: string[] = [];
    for (const key of this.store.keys()) {
      if (key.startsWith(cleanPrefix + "/")) {
        results.push(key);
      }
    }
    return results;
  }

  public getRawDoc(fullPath: string): Record<string, any> | undefined {
    return this.store.get(fullPath.replace(/^\/+|\/+$/g, ""));
  }

  public collection(name: string) {
    return this.makeCollectionRef(name.replace(/^\/+|\/+$/g, ""));
  }

  public doc(path: string) {
    return this.makeDocRef(path.replace(/^\/+|\/+$/g, ""));
  }

  private makeCollectionRef(colPath: string): any {
    const self = this;
    return {
      id: colPath.split("/").pop() || colPath,
      path: colPath,
      doc(docId?: string) {
        const resolvedId = docId || `auto_${crypto.randomBytes(6).toString("hex")}`;
        return self.makeDocRef(`${colPath}/${resolvedId}`);
      },
      async get() {
        const docs: any[] = [];
        const prefix = `${colPath}/`;
        for (const [k, v] of self.store.entries()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          // Apenas filhos diretos desta coleção (sem barras extras)
          if (rest.includes("/")) continue;
          docs.push({
            id: rest,
            exists: true,
            ref: self.makeDocRef(k),
            data: () => ({ ...v }),
          });
        }
        return {
          empty: docs.length === 0,
          size: docs.length,
          docs,
          forEach(cb: (d: any) => void) {
            docs.forEach(cb);
          },
        };
      },
    };
  }

  private makeDocRef(docPath: string): any {
    const self = this;
    const id = docPath.split("/").pop() || docPath;

    return {
      id,
      path: docPath,
      collection(subName: string) {
        return self.makeCollectionRef(`${docPath}/${subName}`);
      },
      async get() {
        const existing = self.store.get(docPath);
        return {
          id,
          exists: existing !== undefined,
          ref: self.makeDocRef(docPath),
          data: () => (existing ? { ...existing } : undefined),
        };
      },
      async set(data: Record<string, any>, options?: { merge?: boolean }) {
        const resolved = self.resolveSentinels(data);
        if (options?.merge && self.store.has(docPath)) {
          const prev = self.store.get(docPath) || {};
          self.store.set(docPath, { ...prev, ...resolved });
        } else {
          self.store.set(docPath, { ...resolved });
        }
      },
      async update(data: Record<string, any>) {
        if (!self.store.has(docPath)) {
          throw new Error(`Document not found: ${docPath}`);
        }
        const prev = self.store.get(docPath) || {};
        self.store.set(docPath, { ...prev, ...self.resolveSentinels(data) });
      },
      async delete() {
        self.store.delete(docPath);
      },
    };
  }

  private resolveSentinels(obj: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      if (v && typeof v === "object" && v.constructor && v.constructor.name.includes("Timestamp")) {
        out[k] = new Date().toISOString();
      } else if (v && typeof v === "object" && "_methodName" in v) {
        out[k] = new Date().toISOString();
      } else {
        out[k] = v;
      }
    }
    return out;
  }
}

export function createMockFirebaseServices(mockDb = new InMemoryFirestore()) {
  const mockAuth = {
    async verifyIdToken(token: string) {
      if (token === "mock_firebase_id_token_alice") {
        return { uid: "user_alice", email: "alice@example.com" };
      }
      if (token === "mock_firebase_id_token_bob") {
        return { uid: "user_bob", email: "bob@example.com" };
      }
      throw new Error("Invalid Firebase ID Token");
    },
  };

  return {
    mockDb,
    services: {
      app: {} as any,
      db: mockDb as any,
      auth: mockAuth as any,
    },
  };
}
