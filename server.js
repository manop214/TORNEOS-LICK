require("dotenv").config();

const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const sqlite3 = require("sqlite3").verbose();
const path = require("path");
const crypto = require("crypto");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const requiredEnv = [
  "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_BOT_TOKEN",
  "DISCORD_GUILD_ID", "DISCORD_ADMIN_ROLE_ID", "SESSION_SECRET",
  "DISCORD_REDIRECT_URI"
];

const missing = requiredEnv.filter((key) => !process.env[key] || process.env[key].startsWith("YOUR_"));
if (missing.length) {
  console.warn("Configuration missing in .env:", missing.join(", "));
}

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "https://cdn.discordapp.com", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: null
    }
  }
}));
app.use(express.json({ limit: "20kb" }));
app.use(express.urlencoded({ extended: false, limit: "20kb" }));

app.use(session({
  store: new SQLiteStore({ db: "sessions.sqlite", dir: path.join(__dirname, "data") }),
  name: "th.sid",
  secret: process.env.SESSION_SECRET || "development-only-change-this-secret",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 1000 * 60 * 60 * 8
  }
}));

const dbDir = path.join(__dirname, "data");
require("fs").mkdirSync(dbDir, { recursive: true });
const db = new sqlite3.Database(path.join(dbDir, "tournament.sqlite"));

db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    discord_id TEXT NOT NULL UNIQUE,
    discord_name TEXT NOT NULL,
    team_name TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    round_name TEXT NOT NULL,
    match_number INTEGER NOT NULL,
    player_a TEXT,
    player_b TEXT,
    winner TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(round_name, match_number)
  )`);
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });

function configReady() {
  return requiredEnv.every((key) => process.env[key] && !process.env[key].startsWith("YOUR_"));
}
function randomState() {
  return crypto.randomBytes(24).toString("hex");
}
function requireLogin(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: "Inicia sesión con Discord primero." });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.user || !req.session.user.isAdmin) {
    return res.status(403).json({ error: "Acceso denegado. Se requiere el rol administrador de Discord." });
  }
  next();
}
function cleanText(value, max = 50) {
  return String(value || "").trim().replace(/[<>]/g, "").slice(0, max);
}
function discordAvatar(user) {
  if (!user.avatar) return null;
  const ext = user.avatar.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=128`;
}

app.get("/auth/discord", authLimiter, (req, res) => {
  if (!configReady()) return res.status(503).send("Configura las variables de Discord en el archivo .env primero.");
  req.session.oauthState = randomState();
  const params = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID,
    response_type: "code",
    redirect_uri: process.env.DISCORD_REDIRECT_URI,
    scope: "identify",
    state: req.session.oauthState
  });
  res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

app.get("/auth/discord/callback", authLimiter, async (req, res) => {
  try {
    const { code, state, error } = req.query;
    if (error) return res.redirect("/?login=cancelled");
    if (!code || !state || state !== req.session.oauthState) return res.status(400).send("Estado de inicio de sesión inválido.");
    delete req.session.oauthState;

    const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: process.env.DISCORD_REDIRECT_URI
      })
    });
    if (!tokenResponse.ok) throw new Error("Discord OAuth token exchange failed");
    const tokenData = await tokenResponse.json();

    const userResponse = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    if (!userResponse.ok) throw new Error("Could not get Discord user");
    const user = await userResponse.json();

    const memberResponse = await fetch(
      `https://discord.com/api/guilds/${process.env.DISCORD_GUILD_ID}/members/${user.id}`,
      { headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` } }
    );

    let isAdmin = false;
    if (memberResponse.ok) {
      const member = await memberResponse.json();
      isAdmin = Array.isArray(member.roles) && member.roles.includes(process.env.DISCORD_ADMIN_ROLE_ID);
    }

    req.session.regenerate((err) => {
      if (err) return res.status(500).send("No se pudo iniciar la sesión.");
      req.session.user = {
        id: user.id,
        username: user.username,
        globalName: user.global_name || user.username,
        avatar: discordAvatar(user),
        isAdmin
      };
      req.session.save(() => res.redirect(isAdmin ? "/admin.html" : "/"));
    });
  } catch (err) {
    console.error("Discord login error:", err.message);
    res.status(500).send("No se pudo completar el inicio de sesión con Discord. Revisa la configuración.");
  }
});

app.post("/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("th.sid");
    res.json({ ok: true });
  });
});

app.get("/api/me", (req, res) => {
  res.json({ user: req.session.user || null });
});

app.post("/api/register", requireLogin, registerLimiter, (req, res) => {
  const teamName = cleanText(req.body.teamName, 40);
  const mode = cleanText(req.body.mode, 10);
  const allowedModes = ["1v1", "2v2", "3v3"];
  if (teamName.length < 2) return res.status(400).json({ error: "El nombre del equipo debe tener al menos 2 caracteres." });
  if (!allowedModes.includes(mode)) return res.status(400).json({ error: "Selecciona un modo válido." });

  db.run(
    `INSERT INTO participants (discord_id, discord_name, team_name, mode) VALUES (?, ?, ?, ?)`,
    [req.session.user.id, req.session.user.globalName, teamName, mode],
    function (err) {
      if (err && err.code === "SQLITE_CONSTRAINT") return res.status(409).json({ error: "Ya tienes una inscripción registrada." });
      if (err) return res.status(500).json({ error: "No se pudo guardar la inscripción." });
      res.json({ ok: true, message: "¡Inscripción enviada! Queda pendiente de revisión." });
    }
  );
});

app.get("/api/public/matches", (req, res) => {
  db.all(
    `SELECT id, round_name, match_number, player_a, player_b, winner FROM matches ORDER BY id ASC`,
    [],
    (err, rows) => {
      if (err) return res.status(500).json({ error: "No se pudieron cargar los partidos." });
      res.json({ matches: rows });
    }
  );
});

app.get("/api/admin/participants", requireAdmin, (req, res) => {
  db.all(
    `SELECT id, discord_name, team_name, mode, status, created_at FROM participants ORDER BY created_at DESC`,
    [],
    (err, rows) => {
      if (err) return res.status(500).json({ error: "No se pudo cargar el registro." });
      res.json({ participants: rows });
    }
  );
});

app.patch("/api/admin/participants/:id", requireAdmin, (req, res) => {
  const status = cleanText(req.body.status, 20);
  if (!["pending", "approved", "rejected"].includes(status)) return res.status(400).json({ error: "Estado inválido." });
  db.run("UPDATE participants SET status = ? WHERE id = ?", [status, Number(req.params.id)], function (err) {
    if (err) return res.status(500).json({ error: "No se pudo actualizar el participante." });
    if (!this.changes) return res.status(404).json({ error: "Participante no encontrado." });
    res.json({ ok: true });
  });
});

app.get("/api/admin/matches", requireAdmin, (req, res) => {
  db.all("SELECT * FROM matches ORDER BY id ASC", [], (err, rows) => {
    if (err) return res.status(500).json({ error: "No se pudieron cargar los partidos." });
    res.json({ matches: rows });
  });
});

app.post("/api/admin/matches", requireAdmin, (req, res) => {
  const roundName = cleanText(req.body.roundName, 30);
  const matchNumber = Number(req.body.matchNumber);
  const playerA = cleanText(req.body.playerA, 40);
  const playerB = cleanText(req.body.playerB, 40);
  const winner = cleanText(req.body.winner, 40);
  if (!roundName || !Number.isInteger(matchNumber) || matchNumber < 1) return res.status(400).json({ error: "Ronda y número de partido son obligatorios." });
  if (winner && winner !== playerA && winner !== playerB) return res.status(400).json({ error: "El ganador debe ser uno de los participantes del partido." });

  db.run(
    `INSERT INTO matches (round_name, match_number, player_a, player_b, winner)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(round_name, match_number) DO UPDATE SET
       player_a=excluded.player_a, player_b=excluded.player_b, winner=excluded.winner, updated_at=CURRENT_TIMESTAMP`,
    [roundName, matchNumber, playerA || null, playerB || null, winner || null],
    function (err) {
      if (err) return res.status(500).json({ error: "No se pudo guardar el partido." });
      res.json({ ok: true });
    }
  );
});

app.delete("/api/admin/matches/:id", requireAdmin, (req, res) => {
  db.run("DELETE FROM matches WHERE id = ?", [Number(req.params.id)], function (err) {
    if (err) return res.status(500).json({ error: "No se pudo eliminar el partido." });
    if (!this.changes) return res.status(404).json({ error: "Partido no encontrado." });
    res.json({ ok: true });
  });
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`Tournament Hunter running on http://localhost:${PORT}`));
