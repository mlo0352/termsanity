import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import type { Store } from "./storage";

const PREFIX = "enc:v1:";
const KDF = { N: 16384, r: 8, p: 1 };
const SCRYPT_MAX = 64 * 1024 * 1024;

export type VaultStatus = {
  configured: boolean;
  unlocked: boolean;
};

type Wrap = {
  salt: string;
  iv: string;
  tag: string;
  ct: string;
  kdf: typeof KDF;
  createdAt: string;
};

function kek(password: string, salt: Buffer) {
  return scryptSync(password, salt, 32, { ...KDF, maxmem: SCRYPT_MAX });
}

/**
 * Password-gated encryption for the historical archive.
 *
 * A random 256-bit data key encrypts archived rows. The key itself is stored
 * wrapped by a scrypt-derived key encryption key, so nothing in the database
 * reveals history without the password. The controller holds the data key in
 * memory only while unlocked.
 *
 * This is an archive, not a whole-database cipher: terminal replay, task text
 * and delivery state stay readable so recovery works without the password.
 */
export class Vault {
  private meta: Wrap | undefined;
  private key: Buffer | undefined;

  constructor(private store: Store) {
    const row = store.db
      .prepare("SELECT json FROM resources WHERE kind='vault' AND id='vault'")
      .get() as any;
    if (row) {
      try {
        this.meta = JSON.parse(row.json).wrap as Wrap;
      } catch {
        this.meta = undefined;
      }
    }
  }

  get configured() {
    return !!this.meta;
  }
  get unlocked() {
    return !!this.key;
  }
  status(): VaultStatus {
    return { configured: this.configured, unlocked: this.unlocked };
  }

  seal(text: string) {
    if (!this.key) return text;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ct = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return (
      PREFIX +
      [
        iv.toString("base64"),
        cipher.getAuthTag().toString("base64"),
        ct.toString("base64"),
      ].join(":")
    );
  }

  /** Decrypt archive text. Plaintext values pass through unchanged. */
  open(text: string) {
    if (!text || !text.startsWith(PREFIX)) return text;
    if (!this.key)
      throw Object.assign(
        new Error("History is locked. Unlock it with your password."),
        { status: 423 },
      );
    const parts = text.slice(PREFIX.length).split(":");
    if (parts.length !== 3) throw new Error("Unreadable archived entry");
    const [iv, tag, ct] = parts;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(ct, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }

  /** Decrypt when possible, without throwing while the vault is locked. */
  peek(text: string) {
    try {
      return this.open(text);
    } catch {
      return "";
    }
  }

  setup(password: string, store: Store) {
    if (this.meta)
      throw new Error("A history password is already set. Unlock it first.");
    if (password.length < 8)
      throw new Error("Choose a password of at least 8 characters.");
    const dataKey = randomBytes(32);
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", kek(password, salt), iv);
    const ct = Buffer.concat([cipher.update(dataKey), cipher.final()]);
    const wrap: Wrap = {
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ct: ct.toString("base64"),
      kdf: KDF,
      createdAt: new Date().toISOString(),
    };
    this.key = dataKey;
    this.meta = wrap;
    this.persist();
    this.migrate(store);
    return this.status();
  }

  unlock(password: string) {
    if (!this.meta) throw new Error("No history password is set.");
    const { salt, iv, tag, ct } = this.meta;
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        kek(password, Buffer.from(salt, "base64")),
        Buffer.from(iv, "base64"),
      );
      decipher.setAuthTag(Buffer.from(tag, "base64"));
      this.key = Buffer.concat([
        decipher.update(Buffer.from(ct, "base64")),
        decipher.final(),
      ]);
    } catch {
      throw Object.assign(new Error("That password does not unlock history."), {
        status: 401,
      });
    }
    return this.status();
  }

  lock() {
    this.key = undefined;
    return this.status();
  }

  /** Re-encrypt every archived row after the key or gate changes. */
  migrate(store: Store) {
    if (!this.key) return { events: 0, chats: 0, notes: 0 };
    let events = 0,
      chats = 0,
      notes = 0;
    store.transaction(() => {
      for (const row of store.db
        .prepare("SELECT seq, text FROM events")
        .all() as any[]) {
        if (String(row.text).startsWith(PREFIX)) continue;
        store.db
          .prepare("UPDATE events SET text=? WHERE seq=?")
          .run(this.seal(row.text), row.seq);
        events++;
      }
      for (const row of store.db
        .prepare("SELECT id, title, body FROM chat_doc")
        .all() as any[]) {
        if (!String(row.body).startsWith(PREFIX)) {
          store.db
            .prepare("UPDATE chat_doc SET body=? WHERE id=?")
            .run(this.seal(row.body), row.id);
          chats++;
        }
        if (!String(row.title).startsWith(PREFIX))
          store.db
            .prepare("UPDATE chat_doc SET title=? WHERE id=?")
            .run(this.seal(row.title), row.id);
      }
      for (const row of store.all<any>("chat")) {
        if (typeof row.text !== "string" || row.text.startsWith(PREFIX))
          continue;
        store.put("chat", { ...row, text: this.seal(row.text) });
        notes++;
      }
      // The plaintext FTS index must not outlive the plaintext rows.
      store.db.exec("INSERT INTO event_search(event_search) VALUES('rebuild')");
    });
    return { events, chats, notes };
  }

  /** Remove the password and store history in the clear again. */
  remove(password: string) {
    this.unlock(password);
    this.store.transaction(() => {
      for (const row of this.store.db
        .prepare("SELECT seq, text FROM events")
        .all() as any[]) {
        if (!String(row.text).startsWith(PREFIX)) continue;
        this.store.db
          .prepare("UPDATE events SET text=? WHERE seq=?")
          .run(this.open(row.text), row.seq);
      }
      for (const row of this.store.db
        .prepare("SELECT id, title, body FROM chat_doc")
        .all() as any[]) {
        if (String(row.body).startsWith(PREFIX))
          this.store.db
            .prepare("UPDATE chat_doc SET body=? WHERE id=?")
            .run(this.open(row.body), row.id);
        if (String(row.title).startsWith(PREFIX))
          this.store.db
            .prepare("UPDATE chat_doc SET title=? WHERE id=?")
            .run(this.open(row.title), row.id);
      }
      for (const row of this.store.all<any>("chat")) {
        if (typeof row.text !== "string" || !row.text.startsWith(PREFIX))
          continue;
        this.store.put("chat", { ...row, text: this.open(row.text) });
      }
      // Keep the structured-event search index consistent with the rows.
      this.store.db.exec("INSERT INTO event_search(event_search) VALUES('rebuild')");
    });
    this.key = undefined;
    this.meta = undefined;
    this.store.db
      .prepare("DELETE FROM resources WHERE kind='vault' AND id='vault'")
      .run();
    return this.status();
  }

  private persist() {
    this.store.put("vault", {
      id: "vault",
      projectId: "",
      wrap: this.meta,
    });
  }
}
