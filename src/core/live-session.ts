import * as pronote from "@blockshub/pawnote-lts";
import { closeSession, getSession, interactiveLogin } from "./auth.ts";

/**
 * Keeps one Pronote session open for the server, so actions (ticking
 * homework...) are instant instead of opening a browser each time.
 * Presence pings keep it alive; if Pronote drops it anyway, the next
 * call opens a new one and retries once.
 *
 * The pings are ours, not pawnote's startPresenceInterval: its timer doesn't
 * catch errors, so a ping failing after sleep or a network change was an
 * unhandled rejection, which stops Node (the server died, without logging out).
 */
const PRESENCE_MS = 2 * 60_000;

export class LiveSession {
  private session: pronote.SessionHandle | null = null;
  private opening: Promise<pronote.SessionHandle> | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private presence: ReturnType<typeof setInterval> | null = null;

  /** Runs `fn` with a working session, one call at a time. */
  use<T>(fn: (session: pronote.SessionHandle) => Promise<T>, { interactive = false, url }: { interactive?: boolean; url?: string } = {}): Promise<T> {
    const run = async () => {
      if (interactive) await this.reset();
      let session = await this.get(interactive, url);
      try {
        return await fn(session);
      } catch (err) {
        if (!isSessionError(err)) throw err;
        // Session died server-side: open a fresh one and retry once.
        await this.reset();
        session = await this.get(false);
        return fn(session);
      }
    };
    // A request Pronote never answers must not block every later call (sync,
    // ticks, files) forever: past the limit (counted from when this call starts)
    // the caller gets an error and the queue moves on; the stuck call is
    // abandoned and its session dropped.
    const limit = interactive ? 20 * 60_000 : 10 * 60_000;
    const limited = () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void this.reset().catch(() => {});
          reject(new Error("Pronote ne répond pas (délai dépassé)."));
        }, limit);
      });
      return Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
    };
    const result = this.lock.then(limited, limited);
    this.lock = result.catch(() => {});
    return result;
  }

  get isOpen(): boolean {
    return this.session !== null;
  }

  async reset(): Promise<void> {
    const old = this.session;
    this.session = null;
    if (this.presence) clearInterval(this.presence);
    this.presence = null;
    if (old) await closeSession(old);
  }

  private async get(interactive: boolean, url?: string): Promise<pronote.SessionHandle> {
    if (this.session) return this.session;
    this.opening ??= (interactive ? interactiveLogin(url) : getSession({ allowWindow: false })).finally(
      () => (this.opening = null),
    );
    const session = await this.opening;
    this.session = session;
    this.startPresence(session);
    return session;
  }

  private startPresence(session: pronote.SessionHandle): void {
    if (this.presence) clearInterval(this.presence);
    this.presence = setInterval(() => {
      pronote.presence(session).catch((err) => {
        // Dead: forget it (the next call logs in again). Network errors: keep it, the next ping may work.
        if (isSessionError(err) && this.session === session) {
          console.log("[session] Pronote ended the session; the next request will log in again");
          void this.reset().catch(() => {});
        }
      });
    }, PRESENCE_MS);
    this.presence.unref?.();
  }
}

function isSessionError(err: unknown): boolean {
  if (err instanceof pronote.SessionExpiredError) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /session|déconnect|expir|PageUnavailable|connexion/i.test(message) && !/ENT wants you to log in/.test(message);
}
