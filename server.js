
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const sqlite3 = require("sqlite3").verbose();
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");

const app = express();

const PORT = process.env.PORT || 3000;

const required = [
  "SESSION_SECRET",
  "DISCORD_CLIENT_ID",
  "DISCORD_CLIENT_SECRET",
  "DISCORD_REDIRECT_URI",
  "DISCORD_BOT_TOKEN",
  "ADMIN_GUILD_IDS",
  "ADMIN_ROLE_IDS"
];

for (const key of required) {
  if (!process.env[key]) {
    console.error(`Falta configurar ${key} en .env`);
    process.exit(1);
  }
}

const db = new sqlite3.Database(
  path.join(__dirname, "tournament.db")
);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true }));

app.use(session({
  store: new SQLiteStore({
    db: "sessions.db",
    dir: __dirname
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 24 * 60 * 60 * 1000
  }
}));

app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 200,
  standardHeaders: true,
  legacyHeaders: false
}));

const guildIds = process.env.ADMIN_GUILD_IDS
  .split(",").map(x => x.trim()).filter(Boolean);

const roleIds = process.env.ADMIN_ROLE_IDS
  .split(",").map(x => x.trim()).filter(Boolean);

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ id: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS tournaments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT DEFAULT 'open',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tournament_id INTEGER NOT NULL,
      discord_id TEXT NOT NULL,
      username TEXT NOT NULL,
      team_name TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tournament_id, discord_id),
      FOREIGN KEY(tournament_id) REFERENCES tournaments(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tournament_id INTEGER NOT NULL,
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      winner TEXT,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(tournament_id) REFERENCES tournaments(id)
    )
  `);
});

async function discordRequest(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || "Error de Discord");
  }

  return data;
}

function requireLogin(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Debes iniciar sesión con Discord."
    });
  }
  next();
}

async function isAdmin(userId) {
  for (const guildId of guildIds) {
    try {
      const member = await discordRequest(
        `https://discord.com/api/v10/guilds/${guildId}/members/${userId}`,
        {
          headers: {
            Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`
          }
        }
      );

      if (member.roles?.some(role => roleIds.includes(role))) {
        return true;
      }
    } catch (error) {
      // El usuario puede no pertenecer a este servidor.
    }
  }

  return false;
}

async function requireAdmin(req, res, next) {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: "No has iniciado sesión." });
    }

    const admin = await isAdmin(req.session.user.id);

    if (!admin) {
      return res.status(403).json({
        error: "No tienes permisos de administrador."
      });
    }

    next();
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudieron verificar los permisos." });
  }
}

// SALUD DEL SERVIDOR
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    project: "Tournament Hunter"
  });
});

// INICIO DE SESIÓN DISCORD
app.get("/api/auth/discord", (req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID,
    redirect_uri: process.env.DISCORD_REDIRECT_URI,
    response_type: "code",
    scope: "identify"
  });

  res.redirect(
    `https://discord.com/oauth2/authorize?${params}`
  );
});

// REGRESO DE DISCORD
app.get("/api/auth/discord/callback", async (req, res) => {
  try {
    const code = req.query.code;

    if (!code) {
      return res.status(400).send("Falta el código de Discord.");
    }

    const tokenData = await discordRequest(
      "https://discord.com/api/v10/oauth2/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          client_id: process.env.DISCORD_CLIENT_ID,
          client_secret: process.env.DISCORD_CLIENT_SECRET,
          grant_type: "authorization_code",
          code,
          redirect_uri: process.env.DISCORD_REDIRECT_URI
        })
      }
    );

    const user = await discordRequest(
      "https://discord.com/api/v10/users/@me",
      {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`
        }
      }
    );

    req.session.user = {
      id: user.id,
      username: user.username,
      avatar: user.avatar
    };

    res.redirect("/");
  } catch (error) {
    console.error("Discord login:", error);
    res.status(500).send("No se pudo iniciar sesión con Discord.");
  }
});

// USUARIO ACTUAL
app.get("/api/me", requireLogin, async (req, res) => {
  const admin = await isAdmin(req.session.user.id);

  res.json({
    user: req.session.user,
    admin
  });
});

// CERRAR SESIÓN
app.post("/api/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

// LISTAR TORNEOS
app.get("/api/tournaments", async (req, res) => {
  try {
    const tournaments = await all(
      "SELECT * FROM tournaments ORDER BY id DESC"
    );
    res.json(tournaments);
  } catch (error) {
    res.status(500).json({ error: "Error al cargar torneos." });
  }
});

// CREAR TORNEO
app.post("/api/tournaments", requireAdmin, async (req, res) => {
  try {
    const { name, mode } = req.body;
    const validModes = ["1v1", "2v2", "3v3"];

    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 100 ||
      !validModes.includes(mode)
    ) {
      return res.status(400).json({ error: "Datos del torneo inválidos." });
    }

    const result = await run(
      "INSERT INTO tournaments (name, mode) VALUES (?, ?)",
      [name.trim(), mode]
    );

    res.status(201).json({
      success: true,
      id: result.id
    });
  } catch (error) {
    res.status(500).json({ error: "No se pudo crear el torneo." });
  }
});

// CERRAR O ABRIR TORNEO
app.patch("/api/tournaments/:id/status", requireAdmin, async (req, res) => {
  try {
    const { status } = req.body;

    if (!["open", "closed", "finished"].includes(status)) {
      return res.status(400).json({ error: "Estado inválido." });
    }

    const result = await run(
      "UPDATE tournaments SET status = ? WHERE id = ?",
      [status, req.params.id]
    );

    if (!result.changes) {
      return res.status(404).json({ error: "Torneo no encontrado." });
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: "No se pudo actualizar." });
  }
});

// INSCRIPCIÓN
app.post("/api/tournaments/:id/register", requireLogin, async (req, res) => {
  try {
    const tournament = await get(
      "SELECT * FROM tournaments WHERE id = ?",
      [req.params.id]
    );

    if (!tournament || tournament.status !== "open") {
      return res.status(400).json({
        error: "El torneo no está disponible."
      });
    }

    const teamName = typeof req.body.team_name === "string"
      ? req.body.team_name.trim().slice(0, 60)
      : "";

    await run(
      `INSERT INTO registrations
       (tournament_id, discord_id, username, team_name)
       VALUES (?, ?, ?, ?)`,
      [
        tournament.id,
        req.session.user.id,
        req.session.user.username,
        teamName
      ]
    );

    res.status(201).json({ success: true });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      return res.status(409).json({
        error: "Ya estás inscrito en este torneo."
      });
    }

    res.status(500).json({ error: "No se pudo completar la inscripción." });
  }
});

// VER INSCRITOS
app.get("/api/tournaments/:id/registrations", requireAdmin, async (req, res) => {
  try {
    const registrations = await all(
      "SELECT * FROM registrations WHERE tournament_id = ? ORDER BY id ASC",
      [req.params.id]
    );

    res.json(registrations);
  } catch (error) {
    res.status(500).json({ error: "Error al cargar inscritos." });
  }
});

// CREAR PARTIDA
app.post("/api/matches", requireAdmin, async (req, res) => {
  try {
    const { tournament_id, team_a, team_b } = req.body;

    if (
      !Number.isInteger(Number(tournament_id)) ||
      typeof team_a !== "string" ||
      typeof team_b !== "string" ||
      !team_a.trim() ||
      !team_b.trim() ||
      team_a.length > 100 ||
      team_b.length > 100 ||
      team_a.trim() === team_b.trim()
    ) {
      return res.status(400).json({ error: "Datos de partida inválidos." });
    }

    const tournament = await get(
      "SELECT id FROM tournaments WHERE id = ?",
      [tournament_id]
    );

    if (!tournament) {
      return res.status(404).json({ error: "Torneo no encontrado." });
    }

    const result = await run(
      "INSERT INTO matches (tournament_id, team_a, team_b) VALUES (?, ?, ?)",
      [tournament_id, team_a.trim(), team_b.trim()]
    );

    res.status(201).json({ success: true, id: result.id });
  } catch (error) {
    res.status(500).json({ error: "No se pudo crear la partida." });
  }
});

// LISTAR PARTIDAS
app.get("/api/tournaments/:id/matches", async (req, res) => {
  try {
    const matches = await all(
      "SELECT * FROM matches WHERE tournament_id = ? ORDER BY id ASC",
      [req.params.id]
    );

    res.json(matches);
  } catch (error) {
    res.status(500).json({ error: "Error al cargar partidas." });
  }
});

// REGISTRAR GANADOR
app.patch("/api/matches/:id/winner", requireAdmin, async (req, res) => {
  try {
    const { winner } = req.body;

    if (typeof winner !== "string" || !winner.trim() || winner.length > 100) {
      return res.status(400).json({ error: "Ganador inválido." });
    }

    const match = await get(
      "SELECT * FROM matches WHERE id = ?",
      [req.params.id]
    );

    if (!match) {
      return res.status(404).json({ error: "Partida no encontrada." });
    }

    if (![match.team_a, match.team_b].includes(winner.trim())) {
      return res.status(400).json({ error: "El ganador debe ser uno de los equipos." });
    }

    await run(
      "UPDATE matches SET winner = ?, status = 'finished' WHERE id = ?",
      [winner.trim(), req.params.id]
    );

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: "No se pudo registrar el ganador." });
  }
});

// ARCHIVOS DE LA PÁGINA
app.use(express.static(path.join(__dirname, "public")));

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ERRORES
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Error interno del servidor." });
});

app.listen(PORT, () => {
  console.log(`Tournament Hunter activo en puerto ${PORT}`);
});
