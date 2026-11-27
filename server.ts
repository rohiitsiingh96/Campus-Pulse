import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { randomBytes } from "node:crypto";
import dotenv from "dotenv";
import cron from "node-cron";
import {
  hashClubPassword,
  hashSessionToken,
  verifyAdminPassword,
  verifyClubPassword,
} from "./server/auth.js";
import { deleteStoredPoster, InvalidPosterError, storePoster } from "./server/poster-storage.js";

dotenv.config();

const projectRoot = process.cwd();
const vercelDataDir = process.env.VERCEL ? "/tmp/campus-pulse" : projectRoot;
const databasePath = path.resolve(process.env.DATABASE_PATH ?? path.join(vercelDataDir, "campus_pulse.db"));
const uploadDir = path.resolve(process.env.UPLOAD_DIR ?? path.join(vercelDataDir, "uploads"));
let db: any;

const initializeDb = (database: any) => {
  database.exec(`
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      organizer TEXT,
      location TEXT NOT NULL,
      description TEXT,
      poster TEXT,
      eventDate TEXT,
      endDate TEXT,
      registrationDeadline TEXT,
      registrationLink TEXT,
      status TEXT,
      contactNumber TEXT,
      authorEmail TEXT,
      ownerClubId TEXT,
      completedAt TEXT,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      postId INTEGER NOT NULL,
      reason TEXT NOT NULL,
      reporterEmail TEXT NOT NULL,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(postId) REFERENCES posts(id)
    );

    CREATE TABLE IF NOT EXISTS clubs (
      id TEXT PRIMARY KEY COLLATE NOCASE,
      name TEXT NOT NULL DEFAULT '',
      salt TEXT NOT NULL,
      passwordHash TEXT NOT NULL,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      tokenHash TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'club')),
      expiresAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_login_attempts (
      identifier TEXT NOT NULL,
      ipAddress TEXT NOT NULL,
      attemptedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiration ON auth_sessions(expiresAt);
    CREATE INDEX IF NOT EXISTS idx_auth_login_attempts_time ON auth_login_attempts(attemptedAt);

  `);

  const existingColumns = new Set(
    (database.pragma("table_info(posts)") as Array<{ name: string }>).map(column => column.name)
  );
  const migrations = [
    ["registrationLink", "TEXT"],
    ["status", "TEXT"],
    ["contactNumber", "TEXT"],
    ["authorEmail", "TEXT"],
    ["ownerClubId", "TEXT"],
    ["completedAt", "TEXT"],
    ["isPinned", "INTEGER DEFAULT 0"],
  ] as const;

  for (const [name, definition] of migrations) {
    if (!existingColumns.has(name)) {
      database.exec(`ALTER TABLE posts ADD COLUMN ${name} ${definition}`);
    }
  }

  const clubColumns = new Set(
    (database.pragma("table_info(clubs)") as Array<{ name: string }>).map(column => column.name)
  );
  if (!clubColumns.has("name")) {
    database.exec("ALTER TABLE clubs ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  }
  database.exec("UPDATE clubs SET name = id WHERE TRIM(name) = ''");
};

fs.mkdirSync(path.dirname(databasePath), { recursive: true });
db = new Database(databasePath);
initializeDb(db);

const legacyPosters = db.prepare("SELECT id, poster FROM posts WHERE poster LIKE 'data:image/%'").all() as Array<{
  id: number;
  poster: string;
}>;
const updatePoster = db.prepare("UPDATE posts SET poster = ? WHERE id = ?");
for (const post of legacyPosters) {
  const storedPoster = storePoster(post.poster, uploadDir);
  updatePoster.run(storedPoster.url, post.id);
}
if (legacyPosters.length > 0) {
  db.exec("VACUUM");
}

type AuthRole = "admin" | "club";
interface AuthUser {
  id: string;
  role: AuthRole;
  name?: string;
}

const SESSION_COOKIE = "campus_pulse_session";
const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 10;
const adminLoginId = (process.env.ADMIN_LOGIN_ID || "admin").trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD || "";
const authPepper = process.env.AUTH_PEPPER || "";
const authConfigurationError =
  !/^.{3,64}$/.test(adminLoginId) ||
  adminPassword.length < 16 ||
  authPepper.length < 32;

if (process.env.NODE_ENV === "production" && authConfigurationError) {
  throw new Error("Set ADMIN_LOGIN_ID, an ADMIN_PASSWORD of at least 16 characters, and an AUTH_PEPPER of at least 32 characters.");
}

function getSessionToken(req: express.Request): string | null {
  const cookie = req.headers.cookie
    ?.split(";")
    .map(value => value.trim())
    .find(value => value.startsWith(`${SESSION_COOKIE}=`));
  return cookie?.slice(SESSION_COOKIE.length + 1) || null;
}

function getAuthenticatedUser(req: express.Request): AuthUser | null {
  const token = getSessionToken(req);
  if (!token) {
    return null;
  }

  const tokenHash = hashSessionToken(token);
  const session = db.prepare(
    "SELECT userId, role, expiresAt FROM auth_sessions WHERE tokenHash = ?"
  ).get(tokenHash) as { userId: string; role: AuthRole; expiresAt: number } | undefined;

  if (!session) {
    return null;
  }
  if (session.expiresAt <= Date.now()) {
    db.prepare("DELETE FROM auth_sessions WHERE tokenHash = ?").run(tokenHash);
    return null;
  }
  if (session.role === "admin" && session.userId !== adminLoginId) {
    return null;
  }
  let name: string | undefined;
  if (session.role === "club") {
    const club = db.prepare("SELECT name FROM clubs WHERE id = ?").get(session.userId) as
      | { name: string }
      | undefined;
    if (!club) {
      return null;
    }
    name = club.name || session.userId;
  }

  return { id: session.userId, role: session.role, ...(name ? { name } : {}) };
}

function requireRole(
  req: express.Request,
  res: express.Response,
  role: AuthRole,
): AuthUser | null {
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: "Authentication required." });
    return null;
  }
  if (user.role !== role) {
    res.status(403).json({ error: "You are not allowed to perform this action." });
    return null;
  }
  return user;
}

function setSessionCookie(res: express.Response, token: string): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.append(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DURATION_MS / 1000}${secure}`,
  );
}

function clearSessionCookie(res: express.Response): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.append("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
}

function isLoginRateLimited(identifier: string, ipAddress: string, now: number): boolean {
  db.prepare("DELETE FROM auth_login_attempts WHERE attemptedAt < ?").run(now - LOGIN_WINDOW_MS);
  const attempts = db.prepare(`
    SELECT COUNT(*) AS count
    FROM auth_login_attempts
    WHERE attemptedAt >= ? AND (identifier = ? OR ipAddress = ?)
  `).get(now - LOGIN_WINDOW_MS, identifier, ipAddress) as { count: number };
  return attempts.count >= MAX_LOGIN_ATTEMPTS;
}

function recordLoginFailure(identifier: string, ipAddress: string, now: number): void {
  db.prepare(
    "INSERT INTO auth_login_attempts (identifier, ipAddress, attemptedAt) VALUES (?, ?, ?)"
  ).run(identifier, ipAddress, now);
}

function deletePostForUser(postId: string, user: AuthUser): boolean {
  const post = user.role === "admin"
    ? db.prepare("SELECT poster FROM posts WHERE id = ?").get(postId) as { poster?: string } | undefined
    : db.prepare("SELECT poster FROM posts WHERE id = ? AND ownerClubId = ? AND type = 'event'")
      .get(postId, user.id) as { poster?: string } | undefined;

  if (!post) {
    return false;
  }

  db.transaction(() => {
    db.prepare("DELETE FROM reports WHERE postId = ?").run(postId);
    db.prepare("DELETE FROM posts WHERE id = ?").run(postId);
  })();
  deleteStoredPoster(post.poster, uploadDir);
  return true;
}

let cachedApp: express.Express | null = null;

async function startServer(listen: boolean = true): Promise<express.Express> {
  if (cachedApp) {
    return cachedApp;
  }

  console.log('Starting server...');
  console.log('NODE_ENV:', process.env.NODE_ENV);
  const app = express();
  app.set("trust proxy", process.env.TRUST_PROXY === "loopback" ? "loopback" : false);
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: "*",
    },
  });
  app.use(express.json({ limit: "10mb" }));

  app.use("/uploads", express.static(uploadDir, { immutable: true, maxAge: "1y" }));
  app.use("/uploads", (_req, res) => {
    res.sendStatus(404);
  });

  // Global logging middleware
  app.use((req, res, next) => {
    console.log(`[Server] ${req.method} ${req.url}`);
    next();
  });

  app.use("/api", (req, res, next) => {
    const origin = req.get("origin");
    if (!origin) {
      return next();
    }

    try {
      if (new URL(origin).host !== req.get("host")) {
        return res.status(403).json({ error: "Cross-origin API requests are not allowed." });
      }
    } catch {
      return res.status(403).json({ error: "Invalid request origin." });
    }
    next();
  });

  app.get("/api/health", (req, res) => {
    try {
      db.prepare("SELECT 1").get();
      res.json({ status: "ok" });
    } catch (error) {
      console.error("[Server] Health check DB error:", error);
      res.status(503).json({ status: "error" });
    }
  });

  app.get("/api/auth/session", (req, res) => {
    res.json({ user: getAuthenticatedUser(req) });
  });

  app.post("/api/auth/login", async (req, res) => {
    const { role, id, password } = req.body ?? {};
    if (
      (role !== "admin" && role !== "club") ||
      typeof id !== "string" ||
      typeof password !== "string" ||
      !id.trim() ||
      password.length > 128
    ) {
      return res.status(400).json({ error: "Invalid sign-in details." });
    }

    const loginId = role === "club" ? id.trim().toUpperCase() : id.trim().toLowerCase();
    const identifier = `${role}:${loginId}`;
    const ipAddress = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();

    if (isLoginRateLimited(identifier, ipAddress, now)) {
      return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
    }

    let isValid = false;
    let clubName: string | undefined;
    if (role === "admin") {
      if (authConfigurationError) {
        return res.status(503).json({ error: "Staff authentication is not configured on this server." });
      }
      isValid = loginId === adminLoginId && verifyAdminPassword(password, adminPassword);
    } else {
      if (authPepper.length < 32) {
        return res.status(503).json({ error: "Club authentication is not configured on this server." });
      }
      if (/^CUP\d{3}$/.test(loginId) && /^\d{6}$/.test(password)) {
        const club = db.prepare("SELECT name, salt, passwordHash FROM clubs WHERE id = ?").get(loginId) as
          | { name: string; salt: string; passwordHash: string }
          | undefined;
        if (club) {
          isValid = await verifyClubPassword(password, authPepper, club.salt, club.passwordHash);
          if (isValid) {
            clubName = club.name || loginId;
          }
        }
      }
    }

    if (!isValid) {
      recordLoginFailure(identifier, ipAddress, now);
      return res.status(401).json({ error: "Invalid ID or password." });
    }

    db.prepare("DELETE FROM auth_login_attempts WHERE ipAddress = ? OR identifier = ?")
      .run(ipAddress, identifier);
    db.prepare("DELETE FROM auth_sessions WHERE expiresAt <= ?").run(now);

    const token = randomBytes(32).toString("base64url");
    const user: AuthUser = {
      id: loginId,
      role,
      ...(role === "club" ? { name: clubName } : {}),
    };
    db.prepare("INSERT INTO auth_sessions (tokenHash, userId, role, expiresAt) VALUES (?, ?, ?, ?)")
      .run(hashSessionToken(token), user.id, user.role, now + SESSION_DURATION_MS);
    setSessionCookie(res, token);
    res.json({ user });
  });

  app.post("/api/auth/logout", (req, res) => {
    const token = getSessionToken(req);
    if (token) {
      db.prepare("DELETE FROM auth_sessions WHERE tokenHash = ?").run(hashSessionToken(token));
    }
    clearSessionCookie(res);
    res.sendStatus(204);
  });

  app.post("/api/admin/clubs", async (req, res) => {
    if (!requireRole(req, res, "admin")) {
      return;
    }
    if (authPepper.length < 32) {
      return res.status(503).json({ error: "Club authentication is not configured on this server." });
    }

    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const id = typeof req.body?.id === "string" ? req.body.id.trim().toUpperCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!name || name.length > 100) {
      return res.status(400).json({ error: "Club name is required and must be 100 characters or fewer." });
    }
    if (!/^CUP\d{3}$/.test(id)) {
      return res.status(400).json({ error: "Club ID must use the format CUP123." });
    }
    if (!/^\d{6}$/.test(password)) {
      return res.status(400).json({ error: "Club password must contain exactly six digits." });
    }

    try {
      const credentials = await hashClubPassword(password, authPepper);
      db.prepare("INSERT INTO clubs (id, name, salt, passwordHash) VALUES (?, ?, ?, ?)")
        .run(id, name, credentials.salt, credentials.passwordHash);
      res.status(201).json({ id, name });
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed: clubs.id")) {
        return res.status(409).json({ error: "That club ID is already registered." });
      }
      console.error("Failed to register club:", error);
      res.status(500).json({ error: "Could not register the club." });
    }
  });

  app.get("/api/club/posts", (req, res) => {
    const user = requireRole(req, res, "club");
    if (!user) {
      return;
    }

    const posts = db.prepare(`
      SELECT id, type, title, createdAt, status
      FROM posts
      WHERE ownerClubId = ? AND type = 'event'
      ORDER BY createdAt DESC
    `).all(user.id);
    res.json(posts);
  });

  // API Routes
  app.get("/api/posts", (req, res) => {
    console.log("[Server] GET /api/posts requested");
    try {
      if (!db) {
        console.error("Database object is undefined in /api/posts");
        return res.status(500).json({ error: "Database not initialized" });
      }
      
      // Events remain visible through the third calendar day after their end date.
      // They are removed at the start of the fourth calendar day.
      const cutoff = new Date();
      cutoff.setUTCDate(cutoff.getUTCDate() - 4);
      cutoff.setUTCHours(0, 0, 0, 0);
      const visibilityBuffer = cutoff.toISOString();

      const query = `
        SELECT * FROM posts 
        WHERE 
          (type = 'event' AND endDate IS NOT NULL AND date(endDate) > date(?))
          OR type != 'event'
        ORDER BY isPinned DESC, createdAt DESC
      `;
      
      const posts = db.prepare(query).all(visibilityBuffer);
      res.json(posts);
    } catch (error) {
      console.error("Error fetching posts:", error);
      res.status(500).json({ error: "Failed to fetch posts", details: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/posts", (req, res) => {
    let createdPosterUrl: string | undefined;
    try {
      let { 
        type, title, organizer, location, description, 
        poster, eventDate, endDate, registrationDeadline,
        registrationLink, status, contactNumber, authorEmail
      } = req.body;
      const authenticatedUser = getAuthenticatedUser(req);
      if (authenticatedUser) {
        authorEmail = authenticatedUser.id;
      }
      const ownerClubId = authenticatedUser?.role === "club" ? authenticatedUser.id : null;

      // Basic spam filtering: check if the same user has posted in the last minute
      const recentPost = db.prepare("SELECT * FROM posts WHERE authorEmail = ? AND createdAt > datetime('now', '-1 minute')").get(authorEmail);
      if (recentPost) {
        return res.status(429).json({ error: "You are posting too frequently. Please wait a minute." });
      }

      // Server-side validation and defaults for events
      // CRITICAL: All timestamps stored in the database MUST be in UTC ISO format.
      if (type === "event") {
        const nowUTC = new Date();
        const todayStrUTC = nowUTC.toISOString().split('T')[0];
        
        // Apply defaults if missing (using UTC times)
        // Default Start: 09:30 UTC
        // Default End: 16:25 UTC
        // Default Reg: 17:00 UTC
        if (!eventDate) eventDate = `${todayStrUTC}T09:30:00.000Z`;
        if (!endDate) endDate = `${eventDate.split('T')[0]}T16:25:00.000Z`;
        if (!registrationDeadline) registrationDeadline = `${eventDate.split('T')[0]}T17:00:00.000Z`;

        // Ensure they are valid ISO strings and in UTC
        const ensureUTC = (dateStr: string) => {
          const d = new Date(dateStr);
          return d.toISOString();
        };

        try {
          eventDate = ensureUTC(eventDate);
          endDate = ensureUTC(endDate);
          registrationDeadline = ensureUTC(registrationDeadline);
        } catch (e) {
          return res.status(400).json({ error: "Invalid date format provided." });
        }

        // Validation logic (UTC comparisons)
        if (new Date(eventDate) >= new Date(endDate)) {
          return res.status(400).json({ error: "Event end time must be strictly after start time." });
        }
        if (new Date(registrationDeadline) > new Date(endDate)) {
          return res.status(400).json({ error: "Registration deadline cannot exceed the event end time." });
        }
      }

      const stmt = db.prepare(`
        INSERT INTO posts (
          type, title, organizer, location, description, 
          poster, eventDate, endDate, registrationDeadline,
          registrationLink, status, contactNumber, authorEmail, ownerClubId
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const storedPoster = storePoster(poster, uploadDir);
      createdPosterUrl = storedPoster.url ?? undefined;
      const info = stmt.run(
        type, title, organizer, location, description, 
        storedPoster.url, eventDate, endDate, registrationDeadline,
        registrationLink, status, contactNumber, authorEmail, ownerClubId
      );

      const newPost = { 
        id: info.lastInsertRowid, 
        type, title, organizer, location, description, 
        poster: storedPoster.url, eventDate, endDate, registrationDeadline,
        registrationLink, status, contactNumber, authorEmail,
        ownerClubId,
        createdAt: new Date().toISOString() // Stored as UTC ISO
      };
      
      io.emit("new_post", newPost);
      res.json(newPost);
    } catch (error) {
      if (createdPosterUrl) {
        try {
          deleteStoredPoster(createdPosterUrl, uploadDir);
        } catch (cleanupError) {
          console.error("Failed to remove an unassociated poster file:", cleanupError);
        }
      }
      if (error instanceof InvalidPosterError) {
        return res.status(400).json({ error: error.message });
      }
      console.error("Error creating post:", error);
      res.status(500).json({ error: "Failed to create post", details: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete("/api/posts/:id", (req, res) => {
    try {
      const user = getAuthenticatedUser(req);
      if (!user) {
        return res.status(401).json({ error: "Authentication required." });
      }
      if (!deletePostForUser(req.params.id, user)) {
        return res.status(404).json({ error: "Post not found or you cannot delete it." });
      }
      io.emit("posts_updated");
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting post:", error);
      res.status(500).json({ error: "Failed to delete post", details: error instanceof Error ? error.message : String(error) });
    }
  });

  // Update post status (e.g., mark as completed)
  app.patch("/api/posts/:id/status", (req, res) => {
    try {
      const user = getAuthenticatedUser(req);
      if (!user) {
        return res.status(401).json({ error: "Authentication required." });
      }
      const { status } = req.body;
      if (status !== "completed") {
        return res.status(400).json({ error: "Invalid post status." });
      }
      const postId = req.params.id;

      // Check if post exists and if user is authorized
      const post = db.prepare("SELECT * FROM posts WHERE id = ?").get(postId) as any;
      if (!post) {
        return res.status(404).json({ error: "Post not found" });
      }

      const canUpdate = user.role === "admin" ||
        (user.role === "club" && post.type === "event" && post.ownerClubId === user.id);
      if (!canUpdate) {
        return res.status(403).json({ error: "You cannot update this post." });
      }

      const completedAt = status === "completed" ? new Date().toISOString() : null;

      db.prepare("UPDATE posts SET status = ?, completedAt = ? WHERE id = ?")
        .run(status, completedAt, postId);

      const updatedPost = db.prepare("SELECT * FROM posts WHERE id = ?").get(postId);
      io.emit("posts_updated");
      res.json(updatedPost);
    } catch (error) {
      console.error("Error updating post status:", error);
      res.status(500).json({ error: "Failed to update status" });
    }
  });

  // Report a post
  app.post("/api/posts/report", (req, res) => {
    const { postId, reason, reporterEmail } = req.body;
    db.prepare("INSERT INTO reports (postId, reason, reporterEmail) VALUES (?, ?, ?)").run(postId, reason, reporterEmail);
    res.json({ success: true });
  });

  // Admin: Get reports
  app.get("/api/admin/reports", (req, res) => {
    if (!requireRole(req, res, "admin")) {
      return;
    }
    const reports = db.prepare("SELECT r.*, p.title as postTitle FROM reports r JOIN posts p ON r.postId = p.id").all();
    res.json(reports);
  });

  // Admin: Get all posts with report details
  app.get("/api/admin/posts", (req, res) => {
    if (!requireRole(req, res, "admin")) {
      return;
    }
    
    // Events remain visible for 4 days after their end date.
    // We use UTC normalization to avoid timezone-related visibility bugs.
    const cutoff = new Date();
    cutoff.setUTCDate(cutoff.getUTCDate() - 4);
    cutoff.setUTCHours(0, 0, 0, 0);
    const visibilityBuffer = cutoff.toISOString();

    const query = `
      SELECT * FROM posts 
      WHERE 
        (type = 'event' AND endDate IS NOT NULL AND endDate >= ?)
        OR type != 'event'
      ORDER BY isPinned DESC, createdAt DESC
    `;
    
    const posts = db.prepare(query).all(visibilityBuffer);
    
    // Get all reports
    const reports = db.prepare("SELECT * FROM reports").all();
    
    // Combine them
    const postsWithReports = posts.map((post: any) => {
      const postReports = reports.filter((r: any) => r.postId === post.id);
      return {
        ...post,
        reports: postReports,
        reportCount: postReports.length
      };
    });
    
    // Sort: Pinned first, then Reported posts, then by date
    postsWithReports.sort((a: any, b: any) => {
      if (a.isPinned !== b.isPinned) return b.isPinned - a.isPinned;
      if (a.reportCount > 0 && b.reportCount === 0) return -1;
      if (a.reportCount === 0 && b.reportCount > 0) return 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    
    res.json(postsWithReports);
  });

  // Admin: Toggle pin status
  app.patch("/api/admin/posts/:id/pin", (req, res) => {
    if (!requireRole(req, res, "admin")) {
      return;
    }
    const { id } = req.params;
    const { isPinned } = req.body;
    
    try {
      db.prepare("UPDATE posts SET isPinned = ? WHERE id = ?").run(isPinned ? 1 : 0, id);
      io.emit("posts_updated");
      res.json({ success: true });
    } catch (error) {
      console.error("Error updating pin status:", error);
      res.status(500).json({ error: "Failed to update pin status" });
    }
  });

  // Admin: Delete a post
  app.delete("/api/admin/posts/:id", (req, res) => {
    const user = requireRole(req, res, "admin");
    if (!user) {
      return;
    }
    if (!deletePostForUser(req.params.id, user)) {
      return res.status(404).json({ error: "Post not found." });
    }
    io.emit("posts_updated");
    res.json({ success: true });
  });

  // Production-grade Auto-deletion logic using node-cron
  // Runs once every hour at the top of the hour
  cron.schedule("0 * * * *", () => {
    const now = new Date();
    const timestamp = now.toISOString();
    
    try {
      // Events ending four or more calendar days ago are permanently removed.
      // Remove each expired post's associated poster file as well.
      const fourCalendarDaysAgo = new Date(now);
      fourCalendarDaysAgo.setUTCDate(fourCalendarDaysAgo.getUTCDate() - 4);
      fourCalendarDaysAgo.setUTCHours(0, 0, 0, 0);
      const expiredEvents = db.prepare(`
        SELECT id, poster FROM posts
        WHERE type = 'event'
          AND endDate IS NOT NULL
          AND date(endDate) <= date(?)
      `).all(fourCalendarDaysAgo.toISOString()) as Array<{ id: number; poster?: string }>;

      for (const event of expiredEvents) {
        db.prepare("DELETE FROM reports WHERE postId = ?").run(event.id);
        db.prepare("DELETE FROM posts WHERE id = ?").run(event.id);
        deleteStoredPoster(event.poster, uploadDir);
      }

      // Lost and found posts older than 72 hours (3 days) are removed.
      const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString();
      const expiredLostFound = db.prepare(`
        SELECT id, poster FROM posts
        WHERE type = 'lost_found' AND createdAt < ?
      `).all(threeDaysAgo) as Array<{ id: number; poster?: string }>;

      for (const post of expiredLostFound) {
        db.prepare("DELETE FROM posts WHERE id = ?").run(post.id);
        deleteStoredPoster(post.poster, uploadDir);
      }

      const totalChanges = expiredEvents.length + expiredLostFound.length;
      
      if (totalChanges > 0) {
        console.log(`[Cleanup Job] Executed at ${timestamp}, deleted ${expiredEvents.length} expired events and ${expiredLostFound.length} old lost/found posts.`);
        io.emit("posts_updated");
      } else {
        console.log(`[Cleanup Job] Executed at ${timestamp}, no expired content found.`);
      }
    } catch (error) {
      console.error(`[Cleanup Job] Error encountered at ${timestamp}:`, error);
    }
  });

  // Vite middleware for development
  const isProduction = process.env.NODE_ENV === "production";
  const distPath = path.join(projectRoot, "dist");
  const distExists = fs.existsSync(distPath);

  if (!isProduction) {
    console.log('Initializing Vite...');
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    
    // Explicitly serve index.html for SPA fallback in dev mode
    app.get("*", async (req, res, next) => {
      const url = req.originalUrl;
      console.log(`[Server] Handling request for: ${url}`);
      try {
        const indexPath = path.join(projectRoot, "index.html");
        console.log(`[Server] Reading index.html from: ${indexPath}`);
        let template = fs.readFileSync(indexPath, "utf-8");
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ "Content-Type": "text/html" }).end(template);
      } catch (e) {
        console.error(`[Server] Error serving index.html:`, e);
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  } else {
    if (!distExists) {
      throw new Error("Production build not found. Run npm run build before npm start.");
    }
    console.log('Serving static files from dist...');
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  cachedApp = app;
  if (listen) {
    const PORT = Number(process.env.PORT ?? 3000);
    const host = process.env.HOST ?? (isProduction ? "127.0.0.1" : "0.0.0.0");
    httpServer.listen(PORT, host, () => {
      console.log(`Server running on http://${host}:${PORT}`);
    });
  }
  return app;
}

export async function createServerApp(): Promise<express.Express> {
  return startServer(false);
}

if (!process.env.VERCEL) {
  void startServer(true);
}
